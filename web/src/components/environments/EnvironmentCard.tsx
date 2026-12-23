import { useState } from 'react';
import { ArrowLeft, CheckCheck, Clock, ExternalLink, EyeOff, RotateCcw, Send, SlidersHorizontal } from 'lucide-react';
import { PRIORITIES, PRIORITY_LABELS, SNOOZE_CHOICES } from '@/components/inbox/card-actions';
import { buildCardStatusGuard, buildUndoCardStatusGuard } from '@/components/inbox/CardDetail';
import { Button } from '@/components/ui/button';
import { DropdownContent, DropdownLabel, DropdownMenu, DropdownTrigger } from '@/components/ui/dropdown';
import { MenuItem } from '@/components/ui/menu-item';
import { useActionFeedback } from '@/hooks/useActionFeedback';
import { api, ApiError, formatLocalTime } from '@/lib/api';
import { cardToast, cardToastRef } from '@/lib/cardToast';
import { closedReason } from '@/lib/closed-reason';
import { clearScopedDraft, readScopedDraft, scopedDraftKey, writeScopedDraft } from '@/lib/draft-store';
import { askKey, environmentsApi, openThread, type Source } from '@/lib/environments-api';
import type { DashboardSnapshot, InboxCard, Priority } from '@/lib/types';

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

type LinkedCard = Pick<InboxCard, 'id' | 'title' | 'summary' | 'threadTitle' | 'threadLink' | 'body' | 'metadata' | 'status' | 'priority' | 'updatedAt'
  | 'askMessageId' | 'snoozedUntil' | 'resolutionNote'>;

/** Done, Snooze, Priority and Hide, and Reopen for a card a person took off the list, as every other card has them. */
function LinkedCardActions({ card, onSnapshot }: { card: LinkedCard; onSnapshot(snapshot: DashboardSnapshot): void }) {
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

export function EnvironmentCard({ card, onBack, onSnapshot }: {
  card: LinkedCard; onBack(): void; onSnapshot(snapshot: DashboardSnapshot): void;
}) {
  const source = card.metadata.environment as Source;
  // Done, Snooze and Hide take the card off the page, so what was typed is kept for Undo and a later look.
  const kept = scopedDraftKey('linked', 'reply', card.id);
  const [text, setText] = useState(() => readScopedDraft(kept, '')?.value ?? '');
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
      if (readScopedDraft(kept, '')?.value === text) clearScopedDraft(kept);
      setReply({ ask, state: 'sent' });
      setText((now) => (now === text ? '' : now));
      // The answered card closes and the next one opens, so the page says it where it stays.
      cardToast.success('Reply sent to ' + source.environmentName, { ...cardToastRef(card), description: card.summary.slice(0, 80) });
    } catch (e) {
      setReply({ ask, state: 'uncertain', error: (e as Error).message });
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
      {source.stale ? <p>Replies are paused until this machine reconnects.</p>
        : state === 'sent' ? <p role="status">Reply sent to {source.environmentName}.</p>
        : state === 'uncertain' ? <p role="alert">{reply?.error} Check the thread in T3 before sending again.</p>
        : <div className="mt-auto space-y-3">
          <label className="block font-medium">Reply to {source.environmentName}
            <textarea className="mt-2 block w-full rounded-xl border border-hairline-strong bg-surface p-3 font-normal"
              rows={5} maxLength={64000} value={text} readOnly={reviewing} onChange={(e) => {
                setText(e.target.value);
                writeScopedDraft(kept, e.target.value, '');
              }} />
          </label>
          <div className="flex justify-end gap-2">
            {reviewing ? <>
              <Button type="button" variant="tertiary" disabled={state === 'sending'} onClick={() => setReviewed(null)}>Edit</Button>
              <Button type="button" leadingIcon={Send} loading={state === 'sending'} onClick={send}>Confirm and send</Button>
            </> : <Button type="button" disabled={!text.trim()} onClick={() => setReviewed(ask)}>Review reply</Button>}
          </div>
        </div>}
    </>}
  </article>;
}
