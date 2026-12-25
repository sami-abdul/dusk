import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { AlertCircle, Check, Clock, Loader2, Pencil, RotateCw, X, type LucideIcon } from 'lucide-react';
import { localClock } from '@/components/chat/grouping';
import { CopyAction } from '@/components/rich/CopyAction';
import { RichContent } from '@/components/rich/RichContent';
import { Button } from '@/components/ui/button';
import { useMessageScroller } from '@/components/ui/message-scroller';
import { cardToast, cardToastRef } from '@/lib/cardToast';
import {
  askOf, isHeld, isUnstored, NO_ASK, noteShown, putBack, sendAgain, take, underWay, useArrived, useOutgoing, type Arrived, type Outgoing,
} from '@/lib/outgoing';
import { unreachable, useCanReach } from '@/lib/reach';
import { spring } from '@/lib/springs';
import type { InboxCard, ThreadMessageItem } from '@/lib/types';
import { cn } from '@/lib/utils';

/** After this long, a message that is still on its way says whom it waits for. */
const SLOW_MS = 12_000;
/** Past the 15-second card-box read limit, any remaining wait is for T3 rather than the tidying plan. */
const READ_SLOW_MS = 16_000;

/** How far a message is, in the words of its row. */
export interface Delivery {
  state: 'sending' | 'queued' | 'failed' | 'sent';
  label: string;
  /** Why it is not through, and what comes next. */
  why?: string;
  /** A try is under way, which may bring it to T3, so nothing can be done with it now. */
  busy?: boolean;
}

/** `before` is the message of the same conversation that has to go first. `readsFirst`: the tidying plan reads the words before any agent. */
export function deliveryOf(
  message: Pick<Outgoing, 'stopped' | 'mayHaveArrived' | 'reason' | 'since' | 'machine'>, before: Pick<Outgoing, 'stopped'> | undefined, now: number, online: boolean,
  readsFirst = false,
): Delivery {
  const { stopped, mayHaveArrived, reason, since, machine } = message;
  if (stopped) {
    if (!mayHaveArrived) return { state: 'failed', label: 'Not sent', why: reason };
    const look = 'Look in T3 before you send it again.';
    return { state: 'failed', label: 'It may have arrived', why: reason?.includes('before you send it again') ? reason : `${reason ?? ''} ${look}`.trim() };
  }
  if (before) {
    return { state: 'queued', label: 'Waiting', why: before.stopped ? 'It waits for the one above.' : 'It goes out after the one above.' };
  }
  const busy = underWay(message, now);
  const why = online ? reason : unreachable();
  if (!why) {
    const waited = since !== undefined ? now - since : 0;
    if (readsFirst && waited < READ_SLOW_MS) {
      return { state: 'sending', label: waited >= SLOW_MS ? 'Still reading' : 'Reading', busy: true };
    }
    const slow = since !== undefined && waited >= SLOW_MS;
    return { state: 'sending', label: slow ? `Sending, still waiting for ${machine ?? 'T3'}` : 'Sending', busy: true };
  }
  const next = mayHaveArrived ? 'It goes out again by itself, and arrives only once.' : 'It goes out by itself.';
  return { state: 'queued', label: busy ? 'Sending' : 'Waiting', why: `${why} ${next}`, busy };
}

/** The time, which goes on as long as a message is under way. */
export function useDeliveryClock(messages: readonly Outgoing[]): number {
  const [now, setNow] = useState(Date.now);
  const going = messages.some(({ since }) => since !== undefined);
  useEffect(() => {
    if (!going) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [going]);
  return now;
}

/** Takes a message out for good, unless a try is under way. `withLater` takes what was written after it along. */
export function removeMessage(id: string, card: InboxCard, withLater = false): void {
  const taken = take(id, withLater);
  if (taken.length === 0) return;
  cardToast.info(taken.length === 1 ? 'Message removed' : `${taken.length} messages removed`, {
    ...cardToastRef(card),
    ...(taken.some(({ mayHaveArrived }) => mayHaveArrived) && { description: 'It may already have reached the agent.' }),
    action: { label: 'Undo', onAction: () => taken.forEach(putBack) },
  });
}

export const DELIVERY_ICONS: Record<Delivery['state'], LucideIcon> = { sending: Loader2, queued: Clock, failed: AlertCircle, sent: Check };

/** One message of the person's, in the look of the conversation, with what became of it so far. */
export function OutgoingRow({ ref, id, at, text, delivery: { state, label, why, busy = false }, footer, children }: {
  ref?: Ref<HTMLDivElement>; id: string; at: number; text: string; delivery: Delivery;
  /** Under the text, such as what it is about. */
  footer?: ReactNode;
  /** What the person can do with it. */
  children?: ReactNode;
}) {
  const sentAt = new Date(at).toISOString();
  const spins = busy && state !== 'failed';
  const Icon = spins ? Loader2 : DELIVERY_ICONS[state];
  return (
    <motion.div
      ref={ref}
      data-chat-row
      data-chat-side="out"
      data-optimistic-id={id}
      data-delivery={state}
      initial={{ opacity: 0, y: 8, scale: 0.97 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, scale: 0.97, transition: spring.fast.exit }}
      transition={spring.fast}
      className="mt-2 flex flex-col items-end pl-8"
    >
      <div
        data-chat-bubble
        style={{ borderRadius: '18px 18px 5px 18px' }}
        className={cn(
          'relative min-w-0 max-w-[min(100%,640px)] border px-3.5 py-2.5 transition-colors',
          state === 'failed'
            ? 'border-[var(--u-urgent-edge)] bg-[var(--u-urgent-wash)]'
            : state === 'queued'
              ? 'border-dashed border-[var(--hairline-strong)] bg-[var(--surface-subtle)]'
              : 'border-[var(--bubble-out-edge)] bg-[var(--bubble-out)]'
        )}
      >
        <div className="text-[13px] leading-[20px] text-[var(--ink)]">
          <RichContent content={text} />
          {footer}
        </div>
        <div className="mt-1.5 flex flex-wrap items-center justify-end gap-2 text-[11px] leading-[14px] text-[var(--ink-tertiary)]">
          <time dateTime={sentAt} className="font-mono text-[10.5px] tabular-nums">{localClock(sentAt)}</time>
          <span
            className={cn(
              'inline-flex items-center gap-1',
              state === 'failed' ? 'font-medium text-[var(--u-urgent-ink)]' : state === 'queued' ? 'font-medium text-[var(--u-high-ink)]' : state === 'sending' && 'text-[var(--brand-ink)]'
            )}
          >
            <Icon className={cn('size-3', spins && 'motion-safe:animate-spin')} aria-hidden />
            {label}
          </span>
        </div>
      </div>
      {(why || children) && (
        <div
          role={state === 'failed' ? 'alert' : undefined}
          data-failed-controls={state === 'failed' ? id : undefined}
          className="mt-1.5 flex max-w-[min(100%,640px)] flex-wrap items-center justify-end gap-x-2 gap-y-1 text-[12px] leading-[17px]"
        >
          {why && (
            <span data-delivery-reason className={cn('min-w-0 text-right [overflow-wrap:anywhere]', state === 'failed' ? 'text-[var(--u-urgent-ink)]' : 'text-[var(--ink-secondary)]')}>
              {why}
            </span>
          )}
          {children && <span className="flex flex-wrap items-center justify-end gap-1">{children}</span>}
        </div>
      )}
    </motion.div>
  );
}

export interface OutgoingRowsProps {
  card: InboxCard;
  /** What the conversation shows by itself. */
  shown: readonly Pick<ThreadMessageItem, 'id' | 'dispatchedRequestId'>[];
  /** Takes a message that the person just sent, and says whether it is in sight now. If not, the conversation goes to its end. */
  onSent?: (row: Element) => boolean;
  /** Puts a message back into the reply box. A card without a box has none, and its messages can be copied. */
  onEdit?: (id: string) => void;
  /** The tidying plan reads card-box words first (up to 15 seconds) before any agent starts. */
  readsFirst?: boolean;
}

/**
 * The messages of a card that are on their way to T3, under its conversation, until the conversation shows them.
 * A message needs a decision from the person only once it stopped.
 */
export function OutgoingRows({ card, shown, onSent, onEdit, readsFirst = false }: OutgoingRowsProps) {
  const messages = useOutgoing();
  const through = useArrived();
  const online = useCanReach();
  const { scrollToEnd } = useMessageScroller();
  const there = useMemo(() => new Set(shown.flatMap(({ id, dispatchedRequestId }) => [id, dispatchedRequestId ?? id])), [shown]);
  useEffect(() => noteShown(there), [there, through, messages]);

  const mine = messages.filter(({ cardId, id }) => cardId === card.id && !there.has(id));
  const sent = through.filter(({ cardId, id, messageId }) => cardId === card.id && !there.has(id) && !there.has(messageId));

  const now = useDeliveryClock(mine);

  // Whoever sends wants to see it go, wherever they were reading.
  const list = useRef<HTMLDivElement | null>(null);
  const newest = mine.at(-1)?.id;
  // By its ID, because the time of a new one can be earlier than that of one before it: the clock can be set back.
  const seen = useRef(new Set(mine.map(({ id }) => id)));
  useLayoutEffect(() => {
    const isNew = newest !== undefined && !seen.current.has(newest);
    for (const { id } of mine) seen.current.add(id);
    const row = list.current?.lastElementChild;
    if (isNew && !(row && onSent?.(row))) scrollToEnd();
  });

  const open = card.status === 'open';
  const stuck = mine.some(({ stopped }) => stopped);
  const ask = useMemo(() => (open && stuck ? askOf(card) : null), [open, stuck, card]);

  const rowOf = (message: Outgoing) => {
    const { id, at, text, stopped, needsEdit, later, ask: answers } = message;
    // One that is held back itself keeps nobody waiting who answers another ask.
    const before = mine.findLast((one) => one.at < at && (one.ask === answers || !isHeld(one, mine)));
    const hasFiles = message.request.to === 'reply' && Boolean(message.request.options.attachments?.length);
    const delivery = deliveryOf(message, before, now, online, readsFirst && answers === NO_ASK && !hasFiles);
    // The browser had no room for it, and most phones let a page go without a question.
    if (isUnstored(id)) delivery.why = [delivery.why, 'Keep this page open until it is sent.'].filter(Boolean).join(' ');
    const off = delivery.busy;
    return (
      <OutgoingRow key={id} id={id} at={message.pressedAt ?? at} text={text} delivery={delivery}>
        {delivery.state !== 'sending' && (
          <>
            {/* About a draft that something came after, the card itself asks first. */}
            {stopped && !needsEdit && !later && answers === ask && (
              <Button type="button" size="compact" variant="secondary" leadingIcon={RotateCw} data-retry-message={id} onClick={() => sendAgain(id)}>
                Send again
              </Button>
            )}
            {onEdit ? (
              <Button type="button" size="compact" variant="tertiary" leadingIcon={Pencil} disabled={off} data-edit-message={id} onClick={() => onEdit(id)}>
                Edit
              </Button>
            ) : (
              <CopyAction label="Copy" getText={() => text} />
            )}
            <Button type="button" size="compact" variant="ghost" leadingIcon={X} disabled={off} data-cancel-queued={id} onClick={() => removeMessage(id, card)}>
              Remove
            </Button>
          </>
        )}
      </OutgoingRow>
    );
  };

  const rows: (Arrived | Outgoing)[] = [...sent, ...mine].sort((a, b) => a.at - b.at);
  return (
    <div ref={list} data-outgoing-rows className="flex flex-col">
      {/* The conversation shows the message where this one stood, so this one fades without room of its own. */}
      <AnimatePresence initial={false} mode="popLayout">
        {rows.map((one) =>
          'request' in one ? rowOf(one) : <OutgoingRow key={one.id} id={one.id} at={one.pressedAt ?? one.at} text={one.text} delivery={{ state: 'sent', label: 'Sent' }} />
        )}
      </AnimatePresence>
    </div>
  );
}
