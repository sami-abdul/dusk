import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Check, Loader2 } from 'lucide-react';
import { DELIVERY_ICONS, deliveryOf, removeMessage, useDeliveryClock } from '@/components/chat/OutgoingRows';
import { Button } from '@/components/comms/controls';
import { PromptComposer } from '@/components/composer/PromptComposer';
import { useCardReply } from '@/components/composer/useCardReply';
import { useOutbox } from '@/components/composer/useOutbox';
import { useDecisionDraft } from '@/components/decision/useDecisionDraft';
import { Banner, BannerTitle } from '@/components/ui/banner';
import { whenCut } from '@/lib/cut-text';
import { finishedCard } from '@/lib/finished-card';
import { isTypingTarget } from '@/lib/key-scope';
import { outgoing, useOutgoing, type Outgoing } from '@/lib/outgoing';
import { useCanReach } from '@/lib/reach';
import { isShortcutSuppressedAfterInvoluntaryBlur, notifyEditableContainerUnmounting } from '@/lib/shortcut-guard';
import type { FinishedWork, InboxCard } from '@/lib/types';
import { cn } from '@/lib/utils';
import type { AsksFromApp } from './WorkAsks';

const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

const onSight = (tell: () => void) => {
  if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return () => {};
  document.addEventListener('visibilitychange', tell);
  return () => document.removeEventListener('visibilitychange', tell);
};
const inSight = () => typeof document === 'undefined' || !document.hidden;

/** What the button beside it does. While T3 does not have what the person wrote to the agent, that and how far it is. */
function BesideGood({ messages, card, onEdit }: { messages: readonly Outgoing[]; card: InboxCard; onEdit: (id: string) => void }) {
  const now = useDeliveryClock(messages);
  const canReach = useCanReach();
  const [first] = messages;
  const { state, label, why, busy = false } = first ? deliveryOf(first, undefined, now, canReach) : {};
  const spins = busy && state !== 'failed';
  const Icon = spins || !state ? Loader2 : DELIVERY_ICONS[state];
  const words = messages.length === 1 ? `“${first.text}”` : `${messages.length} messages`;
  return (
    <div data-work-told={state} className="min-w-0 flex-1 self-center text-[12px] leading-[17px] text-[var(--ink-secondary)]">
      <div role="status">
        {state ? (
          <>
            <p className="flex min-w-0 items-center gap-1.5">
              <Icon className={cn('size-3 shrink-0', spins && 'motion-safe:animate-spin', state === 'failed' ? 'text-[var(--u-urgent-ink)]' : 'text-[var(--ink-tertiary)]')} strokeWidth={2} aria-hidden />
              <span className="shrink-0">{label}</span>
              {state !== 'sending' && <span className="min-w-0 truncate text-[var(--ink)]" {...whenCut(words)}>{words}</span>}
            </p>
            {state !== 'sending' && why && <p className="[overflow-wrap:anywhere]">{why}</p>}
          </>
        ) : <p className="text-[var(--ink-tertiary)]">Takes it off the list. Nothing is sent.</p>}
      </div>
      {state && state !== 'sending' && (
        <span className="-ml-2 flex flex-wrap">
          <Button type="button" variant="ghost" disabled={busy} onClick={() => onEdit(first.id)}>Edit</Button>
          <Button type="button" variant="ghost" disabled={busy} onClick={() => removeMessage(first.id, card, true)}>Remove</Button>
        </span>
      )}
    </div>
  );
}

export interface WorkDoneFootProps extends Pick<AsksFromApp, 'snapshot' | 'onSnapshot' | 'providerCatalog' | 'onRefreshCatalog' | 'onOpenHealth' | 'onBusyChange'> {
  piece: FinishedWork;
  groupId: string;
  /** It was looked at, and nothing has to change. */
  onGood: () => void;
  /** It goes away while the focus is in it. */
  onLeave?: () => void;
}

/**
 * The two ways on from what is finished. They stay in sight while the report scrolls above them. What the person writes
 * goes to the agent as a reply to a card does. The piece leaves with it, as soon as T3 has the words, and not before.
 */
export function WorkDoneFoot({ piece, groupId, onGood, onLeave, snapshot, onSnapshot, providerCatalog, onRefreshCatalog, onOpenHealth, onBusyChange }: WorkDoneFootProps) {
  const here = snapshot.t3?.openIn?.here;
  const card = useMemo(() => finishedCard(piece, groupId, here), [piece, groupId, here]);
  const decision = useDecisionDraft(card);
  const outbox = useOutbox(card, decision);
  const reply = useCardReply({ card, decision, send: outbox.send, lanes: snapshot.lanes && !card.metadata.environment });
  const mine = useOutgoing().filter(({ cardId }) => cardId === card.id);

  /** Why the words that are back in the box did not go out. */
  const [refused, setRefused] = useState<string | null>(null);
  const empty = !reply.hasNote && reply.files.length === 0;
  useEffect(() => {
    if (empty) setRefused(null);
  }, [empty]);
  const takeBack = useRef((_: Outgoing) => {});
  takeBack.current = ({ id, reason, mayHaveArrived }) => {
    setRefused(mayHaveArrived ? null : reason ?? null);
    outbox.edit(id, reply);
  };
  const stopped = mine.find((message) => message.stopped)?.id;
  // The box of a window that nobody sees is none that the words can stay in
  const seen = useSyncExternalStore(onSight, inSight, inSight);
  useEffect(() => {
    const message = seen && stopped ? outgoing().find(({ id }) => id === stopped) : undefined;
    if (message) takeBack.current(message);
  }, [seen, stopped]);

  const busy = reply.files.length > 0 || reply.lane !== null;
  useEffect(() => onBusyChange?.(busy), [busy, onBusyChange]);
  useEffect(() => () => onBusyChange?.(false), [onBusyChange]);

  const root = useRef<HTMLDivElement>(null);
  const leave = useRef(onLeave);
  leave.current = onLeave;
  useIsoLayoutEffect(() => {
    const node = root.current;
    return () => {
      const here = Boolean(node?.contains(document.activeElement));
      notifyEditableContainerUnmounting(node);
      if (!here) return;
      // Once the field is gone, because a focus on something else would let the rest of a sentence through as keys, and only where nothing else took it
      queueMicrotask(() => {
        const at = document.activeElement;
        if ((!at || at === document.body || !at.isConnected) && !isShortcutSuppressedAfterInvoluntaryBlur()) leave.current?.();
      });
    };
  }, []);

  return (
    <div
      ref={root}
      data-work-done-foot
      onKeyDownCapture={({ key, target }) => {
        // Escape leaves the field, and the next key is for the list
        if (key === 'Escape' && isTypingTarget(target)) setTimeout(() => leave.current?.(), 0);
      }}
      className="shrink-0 border-t border-[var(--hairline)] px-3 pt-2.5 pb-[max(12px,env(safe-area-inset-bottom))]"
    >
      <div className="mb-2.5 flex items-start gap-2.5">
        <Button type="button" variant="primary" size="default" leadingIcon={Check} disabled={mine.length > 0} data-work-good className="work-good" onClick={onGood}>Looks good</Button>
        <BesideGood messages={mine} card={card} onEdit={(id) => outbox.edit(id, reply)} />
      </div>
      {refused && !reply.askChangedLine && (
        <Banner role="status" status="warning" size="compact" className="mb-2" data-work-refused><BannerTitle>Not sent. {refused}</BannerTitle></Banner>
      )}
      <PromptComposer
        card={card}
        reply={reply}
        snapshot={snapshot}
        onSnapshot={onSnapshot}
        keysEnabled={false}
        placeholder="Say what to change"
        label="Say what to change"
        providerCatalog={providerCatalog}
        onRefreshCatalog={onRefreshCatalog}
        onOpenHealth={onOpenHealth}
      />
    </div>
  );
}
