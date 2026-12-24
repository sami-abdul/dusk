import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, CheckCheck, Clock, ExternalLink, EyeOff, RotateCcw, Send, SlidersHorizontal } from 'lucide-react';
import { findCommsPerson, isPendingDraft, REPLY_MAX_CHARS } from '@dusk/shared';
import { DraftComposer } from '@/components/comms/DraftComposer';
import { draftConfirmKey } from '@/components/comms/useDraftActions';
import { AskChangedLine } from '@/components/composer/AskChangedLine';
import { buildExpectedReplyItems } from '@/components/composer/useCardReply';
import { typedText, withTypedText } from '@/components/decision/logic';
import { keptText, useDecisionDraft } from '@/components/decision/useDecisionDraft';
import { PRIORITIES, PRIORITY_LABELS, SNOOZE_CHOICES } from '@/components/inbox/card-actions';
import { buildCardStatusGuard, buildUndoCardStatusGuard } from '@/components/inbox/CardDetail';
import { Banner, BannerDescription, BannerTitle } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { DropdownContent, DropdownLabel, DropdownMenu, DropdownTrigger } from '@/components/ui/dropdown';
import { MenuItem } from '@/components/ui/menu-item';
import { useActionFeedback } from '@/hooks/useActionFeedback';
import { api, ApiError, formatLocalTime, replyFailure } from '@/lib/api';
import { cardToast, cardToastRef } from '@/lib/cardToast';
import { closedReason } from '@/lib/closed-reason';
import { rememberDraft } from '@/lib/comms-held-drafts';
import { draftOfCard, type CommsPerson } from '@/lib/comms-people';
import { readCardDraft, sha256Hex, writeCardDraft } from '@/lib/draft-store';
import { askKey, openThread, type Source } from '@/lib/environments-api';
import { useCanReach } from '@/lib/reach';
import type { CommsItem, DashboardSnapshot, InboxCard, Priority, ReplyFailure } from '@/lib/types';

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

/** Done, Snooze, Priority and Hide, and Reopen for a card a person took off the list, as every other card has them. */
function LinkedCardActions({ card, onSnapshot }: { card: InboxCard; onSnapshot(snapshot: DashboardSnapshot): void }) {
  const actions = useActionFeedback();
  const link = cardToastRef(card);
  const busy = actions.isBusy('card');
  const failed = (title: string) => (error: unknown) => {
    const changed = error instanceof ApiError && error.status === 409;
    cardToast.error(changed ? 'This card just changed' : title,
      { ...link, description: changed ? 'You now see it as it is. Try again.' : (error as Error).message });
    if (changed) void api.getSnapshot().then(onSnapshot, () => undefined);
  };
  const move = (status: 'done' | 'hidden' | 'snoozed' | 'open', title: string, opts: { note?: string; snoozedUntil?: string } = {}) =>
    actions.runAction('card', status, async () => {
      const { snapshot } = await api.setCardStatus(card.id, status, { ...opts, ...buildCardStatusGuard(card) });
      const undo = buildUndoCardStatusGuard(card, status, snapshot);
      onSnapshot(snapshot);
      cardToast(title, {
        ...link,
        description: opts.snoozedUntil ? 'Returns ' + formatLocalTime(opts.snoozedUntil) : card.summary.slice(0, 80),
        ...(status === 'open' ? {} : { action: { label: 'Undo', onAction: () =>
          api.setCardStatus(card.id, 'open', undo).then((back) => onSnapshot(back.snapshot), failed('Could not undo')) } }),
      });
    }, { onError: failed('That did not work') });
  const rank = (priority: Priority) => actions.runAction('card', 'priority', async () => {
    onSnapshot((await api.setCardPriority(card.id, priority, true, buildCardStatusGuard(card))).snapshot);
    cardToast.success('Priority set to ' + PRIORITY_LABELS[priority].toLowerCase(), { ...link, description: 'Remembered for this thread.' });
  }, { onError: failed('The priority was not changed') });

  if (card.status !== 'open') {
    const reason = closedReason(card.resolutionNote);
    // The agent no longer waits for this one, so an opened card would close again at once.
    const over = card.status === 'done' && (card.metadata.closedByThread as { note?: string } | undefined)?.note === card.resolutionNote;
    return <div data-reopen-bar className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-hairline bg-surface px-3 py-2 text-ink-secondary">
      <span>
        {{ snoozed: 'Snoozed', done: 'Done', hidden: 'Hidden' }[card.status]}
        {card.snoozedUntil ? ' until ' + formatLocalTime(card.snoozedUntil) : ''}
        {reason && ' · ' + reason}
      </span>
      {!over && <Button type="button" size="compact" variant="secondary" leadingIcon={RotateCcw} loading={busy}
        onClick={() => void move('open', 'Card reopened')}>Reopen</Button>}
    </div>;
  }
  return <div data-card-actions className="flex flex-wrap items-center gap-1.5">
    <Button type="button" size="compact" variant="secondary" data-action="done" leadingIcon={CheckCheck} disabled={busy}
      onClick={() => void move('done', 'Marked done', { note: 'marked_done_in_inbox' })}>Done</Button>
    <DropdownMenu size="compact">
      <DropdownTrigger render={<Button type="button" size="compact" variant="tertiary" data-action="snooze" leadingIcon={Clock} disabled={busy}>Snooze</Button>} />
      <DropdownContent align="start">
        <DropdownLabel>Snooze until</DropdownLabel>
        {SNOOZE_CHOICES.map(({ label, until }, index) => <MenuItem key={label} index={index} label={label}
          onSelect={() => void move('snoozed', 'Card snoozed', { snoozedUntil: until() })} />)}
      </DropdownContent>
    </DropdownMenu>
    <DropdownMenu size="compact">
      <DropdownTrigger render={<Button type="button" size="compact" variant="tertiary" data-action="priority" leadingIcon={SlidersHorizontal} disabled={busy}>Priority</Button>} />
      <DropdownContent align="start" checkedIndex={PRIORITIES.indexOf(card.priority)}>
        <DropdownLabel>Priority, remembered for this thread</DropdownLabel>
        {PRIORITIES.map((priority, index) => <MenuItem key={priority} index={index} label={PRIORITY_LABELS[priority]}
          checked={card.priority === priority} onSelect={() => void rank(priority)} />)}
      </DropdownContent>
    </DropdownMenu>
    <Button type="button" size="compact" variant="tertiary" data-action="hide" leadingIcon={EyeOff} disabled={busy}
      onClick={() => void move('hidden', 'Card hidden', { note: 'hidden_by_operator' })}>Hide</Button>
  </div>;
}

const NO_DRAFTS: readonly CommsItem[] = [];
const NOBODY: readonly CommsPerson[] = [];
/** A card closes with its draft, and what was typed is kept, so there is nothing left to do here. */
const nothing = () => {};

export function EnvironmentCard({ card, comms = NO_DRAFTS, people = NOBODY, stamp = '', onBack, onSnapshot }: {
  card: InboxCard;
  /** Every conversation of the snapshot. The draft that this card is about is one of them. */
  comms?: readonly CommsItem[];
  /** Everybody in Comms. */
  people?: readonly CommsPerson[];
  /** Changes with every sync. */
  stamp?: string;
  onBack(): void; onSnapshot(snapshot: DashboardSnapshot): void;
}) {
  const source = card.metadata.environment as Source;
  const online = useCanReach();
  const message = useMemo(() => draftOfCard(card, comms), [card, comms]);
  const waiting = useMemo(() => new Set(comms.filter(isPendingDraft).map(({ id }) => id)), [comms]);
  // The card goes when its draft closes. One that was copied here goes on in Comms, which asks whether it was sent.
  const person = useMemo(() => (message && findCommsPerson(people, message.id)?.person) ?? null, [message, people]);
  useEffect(() => {
    if (message && person) rememberDraft({ item: message, person, place: `${person.workspace}:${person.id}` });
  }, [message, person]);
  // What was typed is kept for Undo and a later look, in the place where the full card keeps it: this
  // computer's own card is shown there while its history can be read, and here while it cannot.
  const { draft, replaceDraft, clear } = useDecisionDraft(card);
  const text = typedText(draft, card.items);
  const answer = text.trim();
  const over = answer.length - REPLY_MAX_CHARS;
  // Another ask can take over this card, and the agent can change the words of the one it shows. What was reviewed
  // or sent was for what stood here before, so both name it.
  const ask = askKey(source);
  const read = JSON.stringify([ask, card.body]);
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
  const review = (of: string | null) => {
    setReviewed(of);
    box.current?.focus({ preventScroll: true });
  };
  const send = async () => {
    if (!reviewing || state === 'sending') return;
    setReply({ read, state: 'sending' });
    setFailed(null);
    const request = requestFor(card, answer);
    try {
      const { keptOpen, snapshot } = await api.replyCard(card.id, answer, {
        expectedAskMessageId: card.askMessageId ?? null, expectedTextHash: sha256Hex(card.body), expectedItems: buildExpectedReplyItems(card),
        clientRequestId: request.id, markDone: card.kind !== 'outbound_draft',
      });
      noteTried(card, null);
      // Kept until now, so a reply that did not go out is there again.
      if (keptText(card) === text) clear();
      setReviewed(null);
      setReply({ read, state: keptOpen ? 'stays open' : 'sent' });
      // The answered card closes and the next one opens, so the page says it where it stays.
      cardToast.success('Reply sent to ' + source.environmentName, { ...cardToastRef(card), description: card.summary.slice(0, 80) });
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
  return <article className="flex flex-1 flex-col gap-5 overflow-y-auto p-6 text-sm text-ink">
    <header className="flex flex-wrap items-center gap-3">
      <button className="-my-3 -ml-3 grid size-11 shrink-0 place-items-center lg:hidden" aria-label="Back to inbox" onClick={onBack}><ArrowLeft size={18} /></button>
      <MachineBadge item={source} />
      {card.threadLink && <a className="ml-auto inline-flex items-center gap-1 text-brand-ink"
        href={openThread(card.threadLink, source)}>Open in T3 <ExternalLink size={14} /></a>}
    </header>
    {!source.signIn && <LinkedCardActions card={card} onSnapshot={onSnapshot} />}
    <h2 className="text-xl font-semibold">{card.threadTitle ?? card.title}</h2>
    {Boolean(card.metadata.runFailed) && <p data-run-failed className="text-[var(--u-urgent-ink)]">The run failed after this message.</p>}
    {source.signIn ? <a className="text-brand-ink" href="?view=settings&tab=connections">Manage connections</a>
      : <div className="max-w-prose whitespace-pre-wrap break-words leading-relaxed">{card.body}</div>}
    {!source.signIn && !source.request && card.status === 'open' && <>
      {message && <DraftComposer key={draftConfirmKey(message)} item={message} closed={false} waiting={waiting} to={message.contact} account={null}
        offline={!online} stamp={stamp} onSnapshot={onSnapshot} onConfirmed={nothing} onUnsaved={nothing} />}
      {source.readOnly && !text ? <p data-read-only>{source.environmentName} can be read, but not answered from here.{' '}
          <a className="text-brand-ink" href="?view=settings&tab=connections">Allow replies in Connections</a></p>
        : state === 'sent' ? <p role="status">Reply sent to {source.environmentName}.</p>
        : <div className="mt-auto space-y-3">
          {state === 'stays open' && <p role="status">Sent to {source.environmentName}. This card stays open.</p>}
          {askChanged && <AskChangedLine mark={mayHaveArrived ? 'reply' : askChanged} />}
          {failure && <NotSent failure={failure} />}
          <label className="block font-medium">Reply to {source.environmentName}
            <textarea ref={box} className="mt-2 block w-full rounded-xl border border-hairline-strong bg-surface p-3 font-normal"
              rows={5} value={text} readOnly={reviewing} aria-invalid={over > 0}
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
    </>}
  </article>;
}
