import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { MessageCircleQuestion } from 'lucide-react';
import { plainWords } from '@dusk/shared/markdown';
import { whenWordsInSentence } from '@dusk/shared/when-needed';
import { useOutboxBadges, type CardOutboxBadge } from '@/components/composer/useOutbox';
import { FluidHoverHighlight } from '@/components/fluid-hover-highlight';
import { CardDetail, type CardDetailProps } from '@/components/inbox/CardDetail';
import { newerInThread } from '@/components/inbox/NewerInThread';
import { OutboxMark } from '@/components/inbox/OutboxMark';
import { openCardFor, type ListPlace } from '@/components/inbox/queue-place';
import { findReplacementCard, handleInboxQueueNavigationKey } from '@/components/InboxView';
import { InlineMarkdown } from '@/components/MarkdownText';
import { useFluidHover, useRegisterFluidHoverItem } from '@/hooks/use-fluid-hover';
import { useHandIn, useSteadyPlaces } from '@/hooks/useSteadyPlaces';
import { cardHeadline } from '@/lib/card-kinds';
import { linkedCard } from '@/lib/card-request';
import { fullMoment, sinceWords } from '@/lib/comms-words';
import { cardKeysClaimed, claimCardKeys, isOverlayTarget, isTypingTarget, onCardKeys } from '@/lib/key-scope';
import { isShortcutSuppressedAfterInvoluntaryBlur } from '@/lib/shortcut-guard';
import type { InboxCard } from '@/lib/types';
import { cn } from '@/lib/utils';
import { asksInOrder, countWords } from './asks';
import './asks.css';

const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

/** What a card needs from the app around the page. */
export type AsksFromApp = Pick<
  CardDetailProps,
  'snapshot' | 'onSnapshot' | 'onOpenHealth' | 'onBusyChange' | 'keysEnabled' | 'providerCatalog' | 'onRefreshCatalog' | 'connectorNudges' | 'onOpenComms' | 'onOpenConnectors' | 'onOpenCard'
> & {
  /** The card that Undo has just brought back. It opens here. */
  wanted?: string | null;
  onWanted?: () => void;
};

export interface WorkAsksProps extends AsksFromApp {
  /** The workstream or the group. Each one remembers which of its asks was open. */
  of: string;
  /** Everything that waits there, in any order. */
  cards: readonly InboxCard[];
  nowMs: number;
  /** What to call the place of a card where several are together, such as the workstream in the panel of a group. */
  nameOf?: (card: InboxCard) => string | null;
  /** The last one left while the person was in it. The keys go back to the list. */
  onLeave?: () => void;
  /** What waits too and is no question, such as a review. It stands under the asks. */
  children?: ReactNode;
}

/** Which ask was open in each panel, so that a look at another row loses nothing. */
const places = new Map<string, ListPlace>();
export const forgetAsksForTest = () => places.clear();

function AskLine({ card, open, index, register, name, outbox, nowMs, onOpen }: {
  card: InboxCard; open: boolean; index: number; register: (index: number, el: HTMLElement | null) => void; name: string | null;
  /** The answer that is not in T3 yet. */
  outbox: CardOutboxBadge | null;
  nowMs: number; onOpen: (id: string) => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  useRegisterFluidHoverItem(register, index, ref);
  const words = cardHeadline(card);
  /** Until when the person put it off. */
  const until = card.status === 'snoozed' ? card.snoozedUntil : null;
  return (
    <button
      ref={ref}
      type="button"
      data-work-ask={card.id}
      aria-current={open ? 'true' : undefined}
      title={plainWords(words)}
      onClick={() => onOpen(card.id)}
      className={cn(
        'relative z-10 grid w-full cursor-pointer grid-cols-[18px_minmax(0,1fr)_auto] items-start gap-x-1.5 rounded-lg py-1.5 pr-2 pl-1.5 text-left outline-none',
        'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--brand)] max-md:min-h-11 max-md:content-center pointer-coarse:min-h-11 pointer-coarse:content-center',
        open && 'bg-[var(--selected)]'
      )}
    >
      <span className="grid h-[18px] place-items-center"><MessageCircleQuestion className="size-3.5 text-[var(--ink-tertiary)]" strokeWidth={1.8} aria-hidden /></span>
      <span className="min-w-0">
        <span className="block truncate text-[13px] leading-[18px] text-[var(--ink)] max-md:line-clamp-2 max-md:whitespace-normal" style={{ fontVariationSettings: open ? '"wght" 560' : undefined }}>
          <InlineMarkdown plainLinks text={words} />
        </span>
        {name && <span className="block truncate text-[12px] leading-[17px] text-[var(--ink-tertiary)]">{name}</span>}
      </span>
      {outbox ? <span className="-my-px ml-1.5 flex"><OutboxMark badge={outbox} /></span> : (
        <span title={fullMoment(until ?? card.askCreatedAt)} className="ml-1.5 text-[12px] leading-[18px] whitespace-nowrap text-[var(--ink-tertiary)]">
          {until ? whenWordsInSentence({ day: null, at: until, is: 'from' }, nowMs) : sinceWords(card.askCreatedAt, nowMs)}
        </span>
      )}
    </button>
  );
}

/**
 * Everything that waits on the person in a workstream or a group, answered right here: a short list where there are
 * several, and the open one under it, which is the card of Needs you itself. After an answer the next one opens.
 *
 * The page around it has keys of its own. While the person is in the card, its keys are the ones of Needs you.
 */
export function WorkAsks({ of, cards, nowMs, nameOf, onLeave, children, wanted = null, onWanted, keysEnabled, onOpenCard, ...app }: WorkAsksProps) {
  const { snapshot } = app;
  const { nowMs: listNowMs, asPlaced, asItIs, onHand } = useSteadyPlaces(cards, nowMs);
  const hand = useHandIn(onHand);
  const asks = useMemo(() => asksInOrder(cards.map(asPlaced), listNowMs).map(asItIs), [cards, listNowMs, asPlaced, asItIs]);
  const outbox = useOutboxBadges();
  const isHere = (id: string | null) => id !== null && asks.some((card) => card.id === id);
  const [picked, setPicked] = useState<string | null>(null);
  const open = openCardFor({
    listed: asks,
    tab: asks,
    chosenId: isHere(wanted) ? wanted : picked,
    place: places.get(of),
    replacementFor: (gone, { ids }) => linkedCard(asks, gone.id) ?? findReplacementCard(gone, asks, new Set(ids)),
  });
  /** Every card that was in the list, to say how many of them are dealt with. */
  const seen = useRef(new Set<string>());
  const count = open && countWords(open, asks, seen.current, snapshot.cards);
  useEffect(() => {
    for (const { id } of asks) seen.current.add(id);
    if (!open) return;
    places.set(of, { ids: asks.map(({ id }) => id), open });
    // The one that is open stays open, also when a card comes back that was picked before it
    setPicked(open.id);
    if (open.id === wanted) onWanted?.();
  }, [of, asks, open, wanted, onWanted]);

  // ---- Whose keys they are ----
  const root = useRef<HTMLDivElement>(null);
  const region = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const here = useSyncExternalStore(onCardKeys, cardKeysClaimed, () => false);
  useIsoLayoutEffect(() => {
    if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;
    const look = ({ target }: Event) => {
      // A menu of the card or a toast is drawn somewhere else on the page, and pressing a toast keeps focus in the card.
      if (!isOverlayTarget(target) && !(target instanceof Element && target.closest('[data-slot="toast-region"]'))) {
        claimCardKeys(Boolean(root.current?.contains(target as Node)));
      }
    };
    document.addEventListener('focusin', look, true);
    document.addEventListener('pointerdown', look, true);
    if (root.current?.contains(document.activeElement)) claimCardKeys(true);
    return () => {
      document.removeEventListener('focusin', look, true);
      document.removeEventListener('pointerdown', look, true);
    };
  }, []);
  const leave = useRef(onLeave);
  leave.current = onLeave;
  useIsoLayoutEffect(() => () => {
    if (!cardKeysClaimed()) return;
    claimCardKeys(false);
    // Once the field is gone, because a focus on something else would let the rest of a sentence through as keys.
    // Leave the focus where it is when another view or control already took it.
    queueMicrotask(() => {
      const at = document.activeElement;
      if ((!at || at === document.body || at.isConnected === false) && !isShortcutSuppressedAfterInvoluntaryBlur()) leave.current?.();
    });
  }, []);

  /** The next key is for the card, unless the letters are still the rest of a sentence whose field went away. */
  const takeFocus = useCallback(() => {
    const at = document.activeElement;
    if ((!at || at === document.body) && cardKeysClaimed() && !isShortcutSuppressedAfterInvoluntaryBlur()) region.current?.focus({ preventScroll: true });
  }, []);
  const pick = useCallback((id: string) => setPicked(id), []);
  const openCard = useCallback((id: string) => {
    if (asks.some((card) => card.id === id)) pick(id);
    else onOpenCard?.(id);
  }, [asks, pick, onOpenCard]);
  /** The line in the list was pressed, so the list stays where it is. */
  const pressed = useRef(false);
  const openId = open?.id;
  const shownId = useRef(openId);
  const press = useCallback((id: string) => {
    // A press on the one that is open changes nothing, so it says nothing about the next one either
    pressed.current = id !== shownId.current;
    pick(id);
  }, [pick]);
  useIsoLayoutEffect(() => {
    const line = list.current?.querySelector<HTMLElement>('[aria-current]');
    const view = list.current;
    if (line && view) {
      const [one, room] = [line.getBoundingClientRect(), view.getBoundingClientRect()];
      // With the ones before and after it, unless a press put it there: nothing moves under the hand
      const beside = pressed.current ? 12 : Math.min(one.height, (room.height - one.height) / 2);
      view.scrollTop += Math.min(0, one.top - room.top - beside) + Math.max(0, one.bottom - room.bottom + beside);
    }
    pressed.current = false;
    if (shownId.current === openId) return;
    shownId.current = openId;
    takeFocus();
  }, [openId, takeFocus]);

  useEffect(() => {
    if (!here || !keysEnabled || asks.length < 2 || typeof window === 'undefined') return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isShortcutSuppressedAfterInvoluntaryBlur()) return;
      const inList = list.current?.contains(document.activeElement) ?? false;
      const { selectedId } = handleInboxQueueNavigationKey({ event, cards: asks, activeCardId: openId ?? null, selectMode: false, container: null, onSelectCard: pick });
      if (selectedId && inList) list.current?.querySelector<HTMLElement>(`[data-work-ask="${CSS.escape(selectedId)}"]`)?.focus({ preventScroll: true });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [here, keysEnabled, asks, openId, pick]);

  const hoverBox = useRef<HTMLDivElement>(null);
  const hover = useFluidHover(hoverBox, { axis: 'y' });
  const newer = open ? newerInThread(snapshot.cards, open) : null;
  if (!open) return null;
  return (
    <div ref={root} data-work-asks={asks.length} className="work-asks flex min-h-0 flex-1 flex-col">
      {(asks.length > 1 || children) && (
        <div ref={list} {...hand} data-work-ask-list data-named={nameOf ? '' : undefined} className="work-ask-list scroll-fade shrink-0 overflow-y-auto overscroll-contain px-3 py-2 max-md:px-2.5">
          {asks.length > 1 && (
            <div ref={hoverBox} {...hover.handlers} role="group" aria-label="What waits on you" className="relative">
              <FluidHoverHighlight hover={hover} className="rounded-lg" />
              {asks.map((card, at) => (
                <AskLine key={card.id} card={card} open={card.id === open.id} index={at} register={hover.registerItem} name={nameOf?.(card) ?? null} outbox={outbox.get(card.id) ?? null} nowMs={nowMs} onOpen={press} />
              ))}
            </div>
          )}
          {children}
        </div>
      )}
      <div
        ref={region}
        tabIndex={-1}
        role="group"
        aria-label={count ? `Question ${count}` : 'The question'}
        data-work-ask-card={open.id}
        onKeyDownCapture={(event) => {
          // Escape leaves the field, and the next key is for the card
          if (event.key === 'Escape' && !event.nativeEvent.isComposing && isTypingTarget(event.target)) setTimeout(takeFocus, 0);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing && isTypingTarget(event.target) && event.target instanceof HTMLElement) {
            event.target.blur();
          }
        }}
        className="work-ask-card flex min-h-0 flex-1 flex-col outline-none"
      >
        <CardDetail
          key={open.id}
          {...app}
          side
          card={open}
          count={count}
          nowMs={nowMs}
          workspaceLabel={nameOf?.(open) ?? null}
          threadCount={1}
          threadFilterActive={false}
          onToggleThreadFilter={() => {}}
          keysEnabled={keysEnabled && here}
          onOpenCard={newer && !isHere(newer.id) && !onOpenCard ? undefined : openCard}
        />
      </div>
    </div>
  );
}
