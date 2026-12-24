import { useState } from 'react';
import { ArrowLeft, ExternalLink, Send } from 'lucide-react';
import { typedText, withTypedText } from '@/components/decision/logic';
import { keptText, type useDecisionDraft } from '@/components/decision/useDecisionDraft';
import { Button } from '@/components/ui/button';
import { cardToast, cardToastRef } from '@/lib/cardToast';
import { askKey, environmentsApi, type Source } from '@/lib/environments-api';
import type { InboxCard } from '@/lib/types';

// crypto.randomUUID is unavailable on an HTTP LAN origin.
function newRequestId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  return Array.from(bytes, (byte, i) => ([4, 6, 8, 10].includes(i) ? '-' : '') + byte.toString(16).padStart(2, '0')).join('');
}

export function MachineBadge({ item }: { item: object }) {
  const { environmentName, stale } = item as Partial<Source>;
  return environmentName ? <span className="text-xs text-ink-secondary">
    {environmentName}{stale && <strong className="text-[var(--u-high-ink)]"> · Out of date</strong>}
  </span> : null;
}

/** The card of a machine that has to be paired again. */
export function SignInCard({ card, onBack }: { card: InboxCard; onBack(): void }) {
  return <article className="flex flex-1 flex-col gap-5 overflow-y-auto p-6 text-sm text-ink">
    <header className="flex flex-wrap items-center gap-3">
      <button className="-my-3 -ml-3 grid size-11 shrink-0 place-items-center lg:hidden" aria-label="Back to inbox" onClick={onBack}><ArrowLeft size={18} /></button>
      <MachineBadge item={card.metadata.environment as Source} />
    </header>
    <h2 className="text-xl font-semibold">{card.threadTitle ?? card.title}</h2>
    <a className="text-brand-ink" href="?view=settings&tab=connections">Manage connections</a>
  </article>;
}

/** The reply box under the conversation of a paired machine's thread. */
export function LinkedReply({ card, decision, threadUrl }: {
  card: InboxCard; decision: Pick<ReturnType<typeof useDecisionDraft>, 'draft' | 'replaceDraft' | 'clear'>; threadUrl: string | null;
}) {
  const source = card.metadata.environment as Source;
  // What was typed is kept for Undo and a later look, in the place where the box of every other card keeps it:
  // this computer's own card has that box while its history can be read, and this one while it cannot.
  const { draft, replaceDraft, clear } = decision;
  const text = typedText(draft, card.items);
  // Another ask can take over this card. What was reviewed or sent was for the ask before, so both name theirs.
  const ask = askKey(source);
  const [reviewed, setReviewed] = useState<string | null>(null);
  const [reply, setReply] = useState<{ ask: string; state: 'sending' | 'sent' | 'uncertain'; error?: string } | null>(null);
  const reviewing = reviewed === ask;
  const state = reply?.ask === ask ? reply.state : 'editing';
  const send = async () => {
    if (source.stale || !reviewing || state !== 'editing') return;
    setReply({ ask, state: 'sending' });
    try {
      await environmentsApi.reply(source, ask, text.trim(), newRequestId());
      // Kept until now, so a reply that did not go out is there again. The server refuses a second one to an answered ask.
      if (keptText(card) === text) clear();
      setReply({ ask, state: 'sent' });
      // The answered card closes and the next one opens, so the page says it where it stays.
      cardToast.success('Reply sent to ' + source.environmentName, { ...cardToastRef(card), description: card.summary.slice(0, 80) });
    } catch (e) {
      setReply({ ask, state: 'uncertain', error: (e as Error).message });
    }
  };
  return <div data-linked-reply className="shrink-0 text-sm text-ink">
    {source.request ? <div className="flex flex-wrap items-center justify-between gap-2">
      <p>Answer this one in T3.</p>
      {threadUrl && <Button asChild variant="secondary" trailingIcon={ExternalLink}>
        <a href={threadUrl} target="_blank" rel="noopener noreferrer">Open in T3</a>
      </Button>}
    </div>
      : source.stale ? <p>Replies are paused until this machine reconnects.</p>
      : source.readOnly ? <p data-read-only>{source.environmentName} can be read, but not answered from here.{' '}
        <a className="text-brand-ink" href="?view=settings&tab=connections">Allow replies in Connections</a></p>
      : state === 'sent' ? <p role="status">Reply sent to {source.environmentName}.</p>
      : state === 'uncertain' ? <p role="alert">{reply?.error} Check the thread in T3 before sending again.</p>
      : <div className="space-y-2">
        <label className="block font-medium">Reply to {source.environmentName}
          <textarea className="mt-1.5 block w-full rounded-xl border border-hairline-strong bg-surface p-3 font-normal pointer-coarse:text-[16px]"
            rows={3} maxLength={64000} value={text} readOnly={reviewing}
            onChange={(e) => replaceDraft(withTypedText(draft, e.target.value))} />
        </label>
        <div className="flex justify-end gap-2">
          {reviewing ? <>
            <Button type="button" variant="tertiary" disabled={state === 'sending'} onClick={() => setReviewed(null)}>Edit</Button>
            <Button type="button" leadingIcon={Send} loading={state === 'sending'} onClick={send}>Confirm and send</Button>
          </> : <Button type="button" disabled={!text.trim()} onClick={() => setReviewed(ask)}>Review reply</Button>}
        </div>
      </div>}
  </div>;
}
