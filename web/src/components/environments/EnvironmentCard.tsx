import { useRef, useState } from 'react';
import { ExternalLink, Globe, Send } from 'lucide-react';
import { askTextHash, REPLY_MAX_CHARS } from '@dusk/shared';
import { AskChangedLine } from '@/components/composer/AskChangedLine';
import { buildExpectedReplyItems } from '@/components/composer/useCardReply';
import { typedText, withTypedText } from '@/components/decision/logic';
import { keptText, type useDecisionDraft } from '@/components/decision/useDecisionDraft';
import { Banner, BannerDescription, BannerTitle } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { useCardKeys } from '@/hooks/useCardKeys';
import { api, ApiError, replyFailure } from '@/lib/api';
import { cardToast, cardToastRef } from '@/lib/cardToast';
import { readCardDraft, writeCardDraft } from '@/lib/draft-store';
import { askKey, type Source } from '@/lib/environments-api';
import { IN_THE_BROWSER, threadWords, useOpenInT3 } from '@/lib/open-in-t3';
import type { DashboardSnapshot, InboxCard, ReplyFailure } from '@/lib/types';

// crypto.randomUUID is unavailable on an HTTP LAN origin.
function newRequestId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  return Array.from(bytes, (byte, i) => ([4, 6, 8, 10].includes(i) ? '-' : '') + byte.toString(16).padStart(2, '0')).join('');
}

/** The last answer that set out from a card and is not known to be in T3. `missed`: it surely is not. */
interface Tried { id: string; ask: string | null; answer: string; missed?: boolean }
// Its key is no draft's: the text is one, and a reload of the page loses nothing here.
const triedKey = (card: InboxCard) => 'ci.tried.' + card.id;
const noteTried = (card: InboxCard, last: Tried | null) => writeCardDraft(triedKey(card), last && JSON.stringify(last));
function triedLast(card: InboxCard): Tried | null {
  try {
    return JSON.parse(readCardDraft(triedKey(card)) ?? 'null') as Tried | null;
  } catch {
    return null;
  }
}

/**
 * Notes the name a card's answer goes out under. The same words for the same ask keep it until they are
 * through, also after a reload, so sending them again never posts them twice.
 */
function requestFor(card: InboxCard, answer: string): Tried {
  const last = triedLast(card);
  const ask = card.askMessageId ?? null;
  const request = { id: last?.ask === ask && last.answer === answer ? last.id : newRequestId(), ask, answer };
  noteTried(card, request);
  return request;
}

/** Why an answer did not go through, and what sending it again would do. */
function NotSent({ failure: { error, repeat, mayHaveArrived } }: { failure: ReplyFailure }) {
  return <Banner role="alert" status="warning" size="compact" data-reply-failed>
    <BannerTitle>
      {!mayHaveArrived ? 'Not sent' : repeat ? 'Not known yet whether it arrived' : 'It may have arrived. Look in T3 before you send it again.'}
    </BannerTitle>
    <BannerDescription>{error}{repeat && ' You can send it again. It arrives only once.'}</BannerDescription>
  </Banner>;
}

export function MachineBadge({ item }: { item: object }) {
  const { environmentName, stale } = item as Partial<Source>;
  return environmentName ? <span className="text-xs text-ink-secondary">
    {environmentName}{stale && <strong className="text-[var(--u-high-ink)]"> · Out of date</strong>}
  </span> : null;
}

/** The reply box under the conversation of a paired machine's thread. */
export function LinkedReply({ card, keysEnabled, decision, onSnapshot }: {
  card: InboxCard;
  /** False while another surface owns the keyboard (batch select, the palette). */
  keysEnabled: boolean;
  decision: Pick<ReturnType<typeof useDecisionDraft>, 'draft' | 'replaceDraft' | 'clear'>;
  onSnapshot(snapshot: DashboardSnapshot): void;
}) {
  const source = card.metadata.environment as Source;
  // What was typed is kept for Undo and a later look, in the place where the box of every other card keeps it:
  // this computer's own card has that box while its history can be read, and this one while it cannot.
  const { draft, replaceDraft, clear } = decision;
  const text = typedText(draft, card.items);
  const answer = text.trim();
  const over = answer.length - REPLY_MAX_CHARS;
  // Another ask can take over this card, and the agent can change the words of the one it shows. What was reviewed
  // or sent was for what stood here before, so both name it.
  const ask = askKey(source);
  const read = JSON.stringify([ask, source.textHash ?? card.body]);
  const [reviewed, setReviewed] = useState<string | null>(null);
  const [reply, setReply] = useState<{ read: string; state: 'sending' | 'sent' | 'stays open' } | null>(null);
  // Its text is in the box, so it stands until that is edited or sent again, or another ask comes.
  const [failed, setFailed] = useState<{ ask: string; failure: ReplyFailure } | null>(null);
  const failure = failed?.ask === ask ? failed.failure : null;
  const last = draft.askChanged ? triedLast(card) : null;
  const mayHaveArrived = last && !last.missed && last.answer === answer && last.ask !== (card.askMessageId ?? null);
  const reviewing = reviewed === read;
  const askChanged = draft.askChanged ?? (reviewed !== null && !reviewing ? 'text' : undefined);
  const state = reply?.read === read ? reply.state : 'editing';
  // The buttons below the text come and go, so with each change the focus stays with the text and Tab leads on.
  const box = useRef<HTMLTextAreaElement>(null);
  const thread = useOpenInT3()(card.threadLink);
  const review = (of: string | null) => {
    setReviewed(of);
    box.current?.focus({ preventScroll: true });
  };
  const write = () => {
    box.current?.focus();
    box.current?.setSelectionRange(text.length, text.length);
  };
  // R and / belong to the box, so they do nothing where there is none.
  const shown = !source.request && !(source.readOnly && !text) && state !== 'sent';
  useCardKeys(keysEnabled && shown, { r: write, '/': write });
  const send = async () => {
    if (!reviewing || state === 'sending') return;
    setReply({ read, state: 'sending' });
    setFailed(null);
    const request = requestFor(card, answer);
    try {
      const { keptOpen, snapshot } = await api.replyCard(card.id, answer, {
        expectedAskMessageId: card.askMessageId ?? null, expectedTextHash: askTextHash(card), expectedItems: buildExpectedReplyItems(card),
        clientRequestId: request.id, markDone: card.kind !== 'outbound_draft',
      });
      noteTried(card, null);
      // Kept until now, so a reply that did not go out is there again.
      if (keptText(card) === text) clear();
      setReviewed(null);
      setReply({ read, state: keptOpen ? 'stays open' : 'sent' });
      // The answered card closes and the next one opens, so the page says it where it stays.
      cardToast.success('Reply sent to ' + source.environmentName, cardToastRef(card));
      onSnapshot(snapshot);
    } catch (e) {
      setReply(null);
      const why = replyFailure(e);
      noteTried(card, { ...request, missed: !why.mayHaveArrived });
      setFailed({ ask, failure: why });
      // The card is no longer what the person answered. It shows what it says now, with their text in the box.
      if (e instanceof ApiError && e.status === 409) void api.getSnapshot().then(onSnapshot, () => undefined);
      // The button that was pressed took the focus with it, unless the person has gone on to something else.
      const at = box.current;
      if (at && at.ownerDocument.activeElement === at.ownerDocument.body) at.focus({ preventScroll: true });
    }
  };
  return <div data-linked-reply className="shrink-0 text-sm text-ink">
    {source.request ? <div className="flex flex-wrap items-center justify-between gap-2">
      <p>Answer this one in {thread.place ?? 'T3'}.</p>
      {thread.link && <Button asChild variant="secondary" trailingIcon={ExternalLink}>
        <a {...thread.link}>{threadWords(thread.inBrowser)}</a>
      </Button>}
      {thread.inBrowser && <Button asChild variant="secondary" trailingIcon={Globe}>
        <a {...thread.inBrowser}>{IN_THE_BROWSER}</a>
      </Button>}
    </div>
      : source.readOnly && !text ? <p data-read-only>{source.environmentName} can be read, but not answered from here.{' '}
        <a className="text-brand-ink" href="?view=settings&tab=connections">Allow replies in Connections</a></p>
      : state === 'sent' ? <p role="status">Reply sent to {source.environmentName}.</p>
      : <div className="space-y-2">
        {state === 'stays open' && <p role="status">Sent to {source.environmentName}. This card stays open.</p>}
        {askChanged && <AskChangedLine mark={mayHaveArrived ? 'reply' : askChanged} />}
        {failure && <NotSent failure={failure} />}
        <label className="block font-medium">Reply to {source.environmentName}
          <textarea ref={box} className="mt-1.5 block w-full rounded-xl border border-hairline-strong bg-surface p-3 font-normal pointer-coarse:text-[16px]"
            rows={3} value={text} readOnly={reviewing} aria-invalid={over > 0}
            onKeyDown={(e) => {
              if (e.key === 'Escape') e.currentTarget.blur();
            }}
            onChange={(e) => {
              replaceDraft(withTypedText(draft, e.target.value));
              setReviewed(null);
              setReply(null);
              setFailed(null);
            }} />
        </label>
        {over > 0 && <p role="alert" className="text-xs text-[var(--u-urgent-ink)]">
          {over.toLocaleString()} {over === 1 ? 'character' : 'characters'} too long. Shorten it before you send it.
        </p>}
        <div className="flex justify-end gap-2">
          {reviewing ? <>
            <Button type="button" variant="tertiary" disabled={state === 'sending'} onClick={() => review(null)}>Edit</Button>
            <Button type="button" leadingIcon={Send} loading={state === 'sending'} onClick={send}>
              {failure ? 'Send again' : 'Confirm and send'}
            </Button>
          </> : <Button type="button" disabled={!answer || over > 0} onClick={() => review(read)}>Review reply</Button>}
        </div>
      </div>}
  </div>;
}
