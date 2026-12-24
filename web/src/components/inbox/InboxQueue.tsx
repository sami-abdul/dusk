import { isHostAlert } from '@dusk/shared';
import { plainWords } from '@dusk/shared/markdown';
import { useCallback, useEffect, useLayoutEffect, useRef, type ReactNode, type Ref } from 'react';
import { AnimatePresence, LayoutGroup, motion, useIsPresent } from 'motion/react';
import { AlertCircle, AlertTriangle, Check, CheckCheck, Clock, Loader2, RotateCcw, Search, X } from 'lucide-react';
import { useOutboxBadges, type CardOutboxBadge } from '@/components/composer/useOutbox';
import { FluidHoverHighlight } from '@/components/fluid-hover-highlight';
import { InlineMarkdown } from '@/components/MarkdownText';
import { SectionLabel, type SectionTone } from '@/components/SectionLabel';
import { SignalMeter } from '@/components/SignalMeter';
import { ToneBadge } from '@/components/ToneBadge';
import { Button } from '@/components/ui/button';
import { Tabs, TabsItem } from '@/components/ui/tabs';
import { useFluidHover, useRegisterFluidHoverItem, type UseFluidHoverReturn } from '@/hooks/use-fluid-hover';
import { useFinger } from '@/hooks/useMediaQuery';
import { formatLocalTime, tomorrowMorningIso } from '@/lib/api';
import { cardHeadline, cardSource } from '@/lib/card-kinds';
import { closedAt, howClosed } from '@/lib/closed-reason';
import { plannedWords } from '@/lib/comms-words';
import type { Source } from '@/lib/environments-api';
import { spring } from '@/lib/springs';
import type { CardStatus, InboxCard } from '@/lib/types';
import {
  formatDueChip,
  formatElapsedShort,
  formatNextNeededLine,
  getRemainingDecisionItems,
  getUrgencyLevel,
  getUrgencyStyle,
  type OpenCardSection,
  type WhenBucketKind,
} from '@/lib/urgency';
import { cn } from '@/lib/utils';
import { listScrolls, revealQueueRow } from './queue-place';

export type QueueStatusTab = 'open' | 'later' | 'closed';
const TAB_ORDER: QueueStatusTab[] = ['open', 'later', 'closed'];
const TAB_LABELS: Record<QueueStatusTab, string> = { open: 'Open', later: 'Later', closed: 'Closed' };

/** The head of the list stays low, so more of the list shows: a finger may also hit 4px above and below these. */
const REACH = 'pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-1';
type RegisterItem = UseFluidHoverReturn['registerItem'];

function QueueRow({
  ref,
  card,
  index,
  nowMs,
  selected,
  selectMode,
  checked,
  workspaceLabel,
  outboxBadge,
  registerItem,
  onSelect,
}: {
  /** From `AnimatePresence`, which lifts the row out of the list with it when the card leaves. */
  ref?: Ref<HTMLButtonElement>;
  card: InboxCard;
  index: number;
  nowMs: number;
  selected: boolean;
  selectMode: boolean;
  checked: boolean;
  /** The group it stands in, shown when the queue mixes groups. */
  workspaceLabel: string | null;
  outboxBadge: CardOutboxBadge | null;
  registerItem: RegisterItem;
  onSelect: () => void;
}) {
  const rowRef = useRef<HTMLButtonElement>(null);
  const setRow = useCallback(
    (el: HTMLButtonElement | null) => {
      rowRef.current = el;
      if (typeof ref === 'function') ref(el);
      else if (ref) ref.current = el;
    },
    [ref]
  );
  // A leaving row gives its index to the row that takes its place.
  const present = useIsPresent();
  useRegisterFluidHoverItem(registerItem, present ? index : undefined, rowRef);
  const level = getUrgencyLevel(card, nowMs);
  const urgency = getUrgencyStyle(level);
  const open = card.status === 'open';
  // An alert has no deadline, and its sender is the machine or the tool itself.
  const alert = isHostAlert(card);
  const { environmentName, stale } = card as Partial<Source>;
  // Only a card that came over a link has a source. What this computer read by itself names no machine, and neither does its own link.
  const source = card.metadata?.environment as Source | undefined;
  const machine = !alert && source && !source.thisDevice ? environmentName : undefined;
  const closed = card.status === 'done' || card.status === 'hidden';
  const at = closed ? closedAt(card) : card.askCreatedAt;
  const back = card.status === 'snoozed' ? card.snoozedUntil : null;
  const deadline = formatDueChip(card, nowMs);
  // A card in Later shows its deadline only when that passes before the card is back.
  const due = !alert && deadline.ms !== null &&
    (open || (back !== null && deadline.ms > nowMs && deadline.ms < Date.parse(back))) ? deadline : null;
  // Day headings replace "Urgent", so every open urgent card carries its own Urgent pill.
  const urgentPill = open && urgency.showPill;
  const how = closed ? howClosed(card) : null;
  const trackerCount =
    card.kind === 'tracker_triage' && Array.isArray(card.metadata?.trackerItemIds)
      ? card.metadata.trackerItemIds.length
      : 0;
  const remainingDecisions = closed
    ? 0
    : card.kind === 'tracker_triage' && trackerCount > 0
      ? trackerCount
      : card.items.length > 1
        ? getRemainingDecisionItems(card).length
        : card.items.length;

  return (
    <motion.button
      ref={setRow}
      layout="position"
      initial={{ opacity: 0, y: -4 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, transition: spring.fast.exit }}
      transition={spring.moderate}
      type="button"
      onClick={onSelect}
      tabIndex={present ? undefined : -1}
      aria-pressed={selectMode ? checked : undefined}
      aria-current={!selectMode && selected ? 'true' : undefined}
      data-queue-row
      data-card-id={card.id}
      data-urgency={open ? level : undefined}
      className={cn(
        'relative flex w-full scroll-my-2 gap-2.5 rounded-xl py-2.5 pr-3 pl-2.5 text-left focus-ring-on-top',
        // The first row of a group brings the group's heading into view with it.
        '[[data-queue-section]+&]:scroll-mt-10',
        (selected || checked) && 'z-10'
      )}
    >
      {/* Urgent rows carry a whisper of their colour, under the selection plate. */}
      {open && level === 'urgent' && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 rounded-xl bg-[var(--u-urgent-wash)]"
        />
      )}
      {selectMode && checked ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 rounded-xl bg-[var(--brand-soft)] shadow-[inset_0_0_0_1px_var(--brand)]"
        />
      ) : (
        selected && (
          <motion.span
            layoutId="queue-selected"
            transition={spring.moderate}
            className="pointer-events-none absolute inset-0 rounded-xl bg-[var(--selected)] shadow-[inset_0_0_0_1px_var(--hairline-strong)]"
          />
        )
      )}

      <span className="relative z-10 flex h-[19px] w-4 shrink-0 items-center justify-center">
        {selectMode ? (
          <span
            aria-hidden="true"
            className={cn(
              'flex size-4 items-center justify-center rounded-[5px] border transition-colors',
              checked
                ? 'border-[var(--brand)] bg-[var(--brand)] text-[var(--on-brand)]'
                : 'border-[var(--hairline-strong)] bg-[var(--surface-raised)]'
            )}
          >
            {checked && <Check className="size-3" strokeWidth={3} />}
          </span>
        ) : open ? (
          <SignalMeter level={level} pulse={selected} />
        ) : (
          <span aria-hidden="true" className="size-1.5 rounded-full bg-[var(--hairline-strong)]" />
        )}
      </span>

      <span className="relative z-10 flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex items-baseline justify-between gap-2">
          <span className="flex min-w-0 items-baseline gap-1 text-[12px] leading-[19px] text-[var(--ink-secondary)]">
            <span className="truncate">{cardSource(card)}</span>
            {machine && <span className="max-w-[45%] shrink-0 truncate">· {machine}</span>}
            {!alert && !closed && stale && <strong className="shrink-0 text-[var(--u-high-ink)]">· Out of date</strong>}
          </span>
          <time
            dateTime={at}
            title={`${closed ? 'Closed' : 'Asked'} ${formatLocalTime(at)}`}
            className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--ink-tertiary)]"
          >
            {formatElapsedShort(at, nowMs)}
          </time>
        </span>
        {/* One weight for every row: a bolder open row would wrap and push the list down. */}
        <span
          className="line-clamp-2 text-[13.5px] leading-[19px] text-[var(--ink)]"
          style={{ fontVariationSettings: '"wght" 440' }}
        >
          <InlineMarkdown plainLinks text={cardHeadline(card)} />
        </span>
        {(urgentPill || due || back || how || workspaceLabel || remainingDecisions > 1 || outboxBadge) && (
          <span className="mt-0.5 flex flex-wrap items-center gap-1">
            {outboxBadge?.status === 'sending' && (
              <ToneBadge
                tone="brand"
                data-queue-outbox="sending"
                icon={<Loader2 className="size-2.5 motion-safe:animate-spin" strokeWidth={2.2} aria-hidden />}
              >
                Sending
              </ToneBadge>
            )}
            {outboxBadge?.status === 'queued' && (
              <ToneBadge tone="neutral" data-queue-outbox="queued" numeric>
                {outboxBadge.count} queued
              </ToneBadge>
            )}
            {outboxBadge?.status === 'unconfirmed' && (
              <ToneBadge
                tone="high"
                data-queue-outbox="unconfirmed"
                icon={<AlertTriangle className="size-2.5" strokeWidth={2.2} aria-hidden />}
              >
                Unconfirmed
              </ToneBadge>
            )}
            {outboxBadge?.status === 'failed' && (
              <ToneBadge
                tone="urgent"
                data-queue-outbox="failed"
                icon={<AlertCircle className="size-2.5" strokeWidth={2.2} aria-hidden />}
              >
                Send failed
              </ToneBadge>
            )}
            {urgentPill && <ToneBadge tone="urgent">Urgent</ToneBadge>}
            {back && (
              <ToneBadge data-queue-back tone="neutral" numeric icon={<Clock className="size-2.5" strokeWidth={2} aria-hidden />}>
                Back {plannedWords(back, nowMs)}
              </ToneBadge>
            )}
            {how && <ToneBadge data-queue-closed tone="neutral">{how}</ToneBadge>}
            {due && (
              <ToneBadge
                data-queue-deadline
                tone={due.tone === 'overdue' ? 'urgent' : due.tone === 'soon' ? 'high' : 'neutral'}
                numeric
                icon={<Clock className="size-2.5" strokeWidth={2} aria-hidden />}
              >
                {due.label}
              </ToneBadge>
            )}
            {remainingDecisions > 1 && (
              <ToneBadge tone="brand" numeric>
                {remainingDecisions} {card.kind === 'tracker_triage' ? 'due items' : 'decisions'}
              </ToneBadge>
            )}
            {workspaceLabel && <ToneBadge tone="neutral">{workspaceLabel}</ToneBadge>}
          </span>
        )}
      </span>
    </motion.button>
  );
}

const SECTION_TONE: Record<WhenBucketKind, SectionTone> = {
  overdue: 'urgent',
  today: 'high',
  tomorrow: 'muted',
  day: 'muted',
  month: 'muted',
  no_date: 'muted',
};

/**
 * The cards of one tab in one group, narrowed down by a filter. Another list is another
 * `QueueList`, so it is there at once instead of moving its rows out of the last one.
 */
function QueueList({
  placeKey,
  statusTab,
  cards,
  sections,
  nothingToday,
  activeCardId,
  hidden,
  selectMode,
  empty,
  row,
}: {
  /** Where the scroll position is kept. Null while a filter narrows the list: it starts at its top. */
  placeKey: string | null;
  statusTab: QueueStatusTab;
  cards: InboxCard[];
  sections: OpenCardSection[] | null;
  /** Shown at the top of the open list when no card is Overdue or Today. */
  nothingToday: string | null;
  activeCardId: string | null;
  /** On a tablet the open card stands in place of the list. */
  hidden: boolean;
  selectMode: boolean;
  empty: ReactNode;
  row: (card: InboxCard, index: number, registerItem: RegisterItem) => ReactNode;
}) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const hover = useFluidHover(listRef, { axis: 'y' });
  const shownRef = useRef(false);
  const openRowInViewRef = useRef(false);
  /** Another card opened while cards were being ticked, so its row still has to be shown. */
  const revealOwedRef = useRef(false);

  const openRow = () =>
    Array.from(listRef.current?.querySelectorAll<HTMLElement>('[data-queue-row]') ?? []).find(
      (el) => el.getAttribute('data-card-id') === activeCardId
    );
  /**
   * How far the open row stands above (below zero) or below the part of the list on the screen, and
   * 0 when it is in view. Measured where it comes to rest, not where it is while it glides.
   */
  const openRowOff = () => {
    const row = openRow();
    if (!row || !listRef.current || !scrollerRef.current) return null;
    const view = scrollerRef.current.getBoundingClientRect();
    const top = listRef.current.getBoundingClientRect().top + row.offsetTop;
    return top < view.top ? top - view.top : Math.max(0, top + row.offsetHeight - view.bottom);
  };

  const keepPlace = () => {
    const scroller = scrollerRef.current;
    // Behind an open card on a tablet the list has no size, and no position to keep.
    if (!scroller?.clientHeight) return;
    openRowInViewRef.current = openRowOff() === 0;
    if (placeKey) listScrolls.set(placeKey, { top: scroller.scrollTop, openId: activeCardId });
  };

  // The list stands where the person left it, and moves only to show the row of another open card,
  // or of the open card when a new priority gives it another place. While cards are being ticked it
  // stays still: a jump, or the focus on another row, would tick the wrong one. The row shows after that.
  const openPriority = cards.find((card) => card.id === activeCardId)?.priority;
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    // Behind an open card on a tablet nothing can scroll. This runs again once the list shows.
    if (!scroller?.clientHeight) return;
    const left = placeKey ? listScrolls.get(placeKey) : undefined;
    if (!shownRef.current && left) scroller.scrollTop = left.top;
    const anotherCard = shownRef.current || (placeKey !== null && left?.openId !== activeCardId);
    if (activeCardId && anotherCard) {
      revealOwedRef.current = selectMode;
      if (!selectMode) revealQueueRow(activeCardId, scroller);
    }
    shownRef.current = true;
    keepPlace();
  }, [activeCardId, openPriority, hidden]);

  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (selectMode || !revealOwedRef.current || !activeCardId || !scroller?.clientHeight) return;
    revealOwedRef.current = false;
    revealQueueRow(activeCardId, scroller);
    keepPlace();
  }, [selectMode]);

  /** When the open row was in view it stays in view. When the person had scrolled away from it, the list stays where it is. */
  const holdOpenRow = () => {
    const scroller = scrollerRef.current;
    if (!scroller?.clientHeight) return;
    const off = openRowOff();
    if (openRowInViewRef.current && !selectMode && off) scroller.scrollTop += off + Math.sign(off) * 8;
    keepPlace();
  };
  const holdOpenRowRef = useRef(holdOpenRow);
  holdOpenRowRef.current = holdOpenRow;

  // Cards and headings that come in above, such as after Undo, push the open row down.
  const groups: Pick<OpenCardSection, 'cards'>[] = sections ?? [{ cards }];
  const order = groups.map((group) => group.cards.map((card) => card.id).join('|')).join('||');
  useLayoutEffect(holdOpenRow, [order]);

  // So does a list that loses room, such as to the bar that says that T3 is not connected, or to a smaller window.
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller || typeof ResizeObserver === 'undefined') return;
    const watching = new ResizeObserver(() => holdOpenRowRef.current());
    watching.observe(scroller);
    return () => watching.disconnect();
  }, []);

  let rowIndex = 0;
  const panel = TAB_ORDER.indexOf(statusTab);

  return (
    <div
      ref={scrollerRef}
      id={`queue-status-panel-${panel}`}
      role="tabpanel"
      aria-labelledby={`queue-status-tab-${panel}`}
      onScroll={keepPlace}
      className="min-h-0 flex-1 overflow-y-auto px-2 pb-3"
    >
      {cards.length === 0 ? (
        empty || (
          <p data-queue-empty className="px-4 py-10 text-center text-[13px] text-[var(--ink-tertiary)]">
            {selectMode ? 'No cards to select here.' : `No ${statusTab} cards in this view.`}
          </p>
        )
      ) : (
        <>
          {nothingToday && (
            <p
              data-nothing-today
              role="status"
              className="mb-1.5 rounded-xl border border-[var(--hairline)] bg-[var(--surface-raised)] px-3 py-2 text-[12.5px] leading-[18px] text-[var(--ink-secondary)]"
            >
              {nothingToday}
            </p>
          )}
          <div
            ref={listRef}
            {...hover.handlers}
            className={cn('relative flex flex-col gap-0.5', sections && !nothingToday && '-mt-2')}
          >
            <FluidHoverHighlight hover={hover} className="rounded-xl" />
            {/* Headings and rows are one list, so whatever leaves gives up its place at once and all
                that stood below moves up together. */}
            <AnimatePresence mode="popLayout" initial={false}>
              {sections
                ? sections.flatMap((section) => [
                    <motion.div
                      key={`section-${section.id}`}
                      data-queue-section={section.id}
                      data-queue-section-kind={section.kind}
                      layout="position"
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      exit={{ opacity: 0, transition: spring.fast.exit }}
                      transition={spring.moderate}
                      className="px-2.5 pt-3 pb-1"
                    >
                      <SectionLabel
                        as="div"
                        tone={SECTION_TONE[section.kind] ?? 'muted'}
                        count={section.cards.length}
                      >
                        {section.label}
                      </SectionLabel>
                    </motion.div>,
                    ...section.cards.map((card) => row(card, rowIndex++, hover.registerItem)),
                  ])
                : cards.map((card, index) => row(card, index, hover.registerItem))}
            </AnimatePresence>
          </div>
        </>
      )}
    </div>
  );
}

export interface InboxQueueProps {
  /** On a tablet the queue gives way to the open card. */
  hiddenOnMobile: boolean;
  /** On a phone the open card lies over the queue, which stays where it is. */
  covered?: boolean;
  /** Names the list on the screen by its tab and workspace. */
  placeKey: string;
  statusTab: QueueStatusTab;
  onStatusTab: (tab: QueueStatusTab) => void;
  query: string;
  onQuery: (value: string) => void;
  threadFilter: { threadId: string; title: string } | null;
  onClearThreadFilter: () => void;
  cards: InboxCard[];
  /** The open queue grouped by day (Overdue, Today, Tomorrow, day, month, No date). Null on the other tabs. */
  sections: OpenCardSection[] | null;
  activeCardId: string | null;
  /** False where a finger works the list and it has the screen to itself: no card is open there. */
  marksOpenCard?: boolean;
  nowMs: number;
  /** Called when pointer, touch or focus enters or leaves the queue, so midnight rollover never moves rows under the hand. */
  onInteractChange?: (interacting: boolean) => void;
  workspaceLabelFor: ((card: InboxCard) => string | null) | null;
  selectMode: boolean;
  selectedIds: Set<string>;
  selectedCount: number;
  batchBusy: boolean;
  /** What to say of an empty list where no card can stand next to it. */
  empty?: ReactNode;
  onToggleSelectMode: () => void;
  onToggleSelected: (id: string) => void;
  onSelectAll: (all: boolean) => void;
  onBatch: (to: CardStatus, snoozedUntil?: string) => void;
  onOpenCard: (id: string) => void;
}

/** The left pane: what needs the operator, most pressing first. */
export function InboxQueue({
  hiddenOnMobile,
  covered = false,
  placeKey,
  statusTab,
  onStatusTab,
  query,
  onQuery,
  threadFilter,
  onClearThreadFilter,
  cards,
  sections,
  activeCardId,
  marksOpenCard = true,
  nowMs,
  onInteractChange,
  workspaceLabelFor,
  selectMode,
  selectedIds,
  selectedCount,
  batchBusy,
  empty,
  onToggleSelectMode,
  onToggleSelected,
  onSelectAll,
  onBatch,
  onOpenCard,
}: InboxQueueProps) {
  const outboxBadges = useOutboxBadges();
  const touch = useFinger();
  const noneSelected = batchBusy || selectedCount === 0;
  const filter = `${threadFilter?.threadId ?? ''}|${query.trim().toLowerCase()}`;
  const filtered = filter !== '|';
  const listKey = `${placeKey}|${filter}`;
  const interactingRef = useRef({ pointer: false, touch: false, focus: false, reported: false });
  const syncInteracting = useCallback(() => {
    const state = interactingRef.current;
    const active = state.pointer || state.touch || state.focus;
    if (active !== state.reported) {
      state.reported = active;
      onInteractChange?.(active);
    }
  }, [onInteractChange]);
  useEffect(() => () => {
    if (interactingRef.current.reported) {
      interactingRef.current.reported = false;
      onInteractChange?.(false);
    }
  }, [onInteractChange]);

  const nothingToday =
    statusTab === 'open' && !filtered && cards.length > 0 && sections !== null &&
    !sections.some((section) => section.kind === 'overdue' || section.kind === 'today')
      ? formatNextNeededLine(cards[0], plainWords(cardHeadline(cards[0])), nowMs)
      : null;

  const row = (card: InboxCard, index: number, registerItem: RegisterItem) => (
    <QueueRow
      key={card.id}
      card={card}
      index={index}
      nowMs={nowMs}
      selected={marksOpenCard && card.id === activeCardId}
      selectMode={selectMode}
      checked={selectedIds.has(card.id)}
      workspaceLabel={workspaceLabelFor ? workspaceLabelFor(card) : null}
      outboxBadge={outboxBadges.get(card.id) ?? null}
      registerItem={registerItem}
      onSelect={() => (selectMode ? onToggleSelected(card.id) : onOpenCard(card.id))}
    />
  );

  return (
    <aside
      data-inbox-queue
      aria-label="Needs you queue"
      inert={covered || undefined}
      onPointerEnter={(event) => {
        if (event.pointerType !== 'touch') {
          interactingRef.current.pointer = true;
          syncInteracting();
        }
      }}
      onPointerLeave={() => {
        interactingRef.current.pointer = false;
        syncInteracting();
      }}
      onTouchStart={() => {
        interactingRef.current.touch = true;
        syncInteracting();
      }}
      onTouchEnd={() => {
        interactingRef.current.touch = false;
        syncInteracting();
      }}
      onTouchCancel={() => {
        interactingRef.current.touch = false;
        syncInteracting();
      }}
      onFocus={() => {
        interactingRef.current.focus = true;
        syncInteracting();
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          interactingRef.current.focus = false;
          syncInteracting();
        }
      }}
      className={cn(
        hiddenOnMobile ? 'hidden lg:flex' : 'flex',
        'min-h-0 w-full flex-1 flex-col border-[var(--hairline)] lg:w-[360px] lg:flex-none lg:border-r'
      )}
    >
      {/* On a phone that lies on its side all of this is one line, or it leaves room for a single card. The side bar names the list there. */}
      <div className="px-3.5 pt-3.5 pb-2.5 turned:flex turned:flex-wrap turned:items-center turned:gap-x-3 turned:gap-y-2 turned:pt-2 turned:pb-1.5">
        <div className="flex min-h-7 items-center justify-between gap-2 turned:contents">
          <h1 className="text-[17px] leading-none text-[var(--ink)] turned:sr-only" style={{ fontVariationSettings: '"wght" 620' }}>
            Needs you
          </h1>
          {(selectMode || cards.length > 0) && (
            <Button
              type="button"
              size={touch ? 'default' : 'compact'}
              variant={selectMode ? 'primary' : 'tertiary'}
              className={cn(REACH, 'turned:order-3')}
              data-select-toggle
              onClick={onToggleSelectMode}
            >
              {selectMode ? 'Cancel' : 'Select'}
            </Button>
          )}
        </div>

        <Tabs
          size={touch ? 'default' : 'compact'}
          className="mt-2.5 turned:order-1 turned:mt-0"
          aria-label="Queue status"
          idPrefix="queue-status"
          selectedIndex={TAB_ORDER.indexOf(statusTab)}
          onSelect={(index) => onStatusTab(TAB_ORDER[index] ?? 'open')}
        >
          {TAB_ORDER.map((tab, index) => (
            <TabsItem key={tab} index={index} label={TAB_LABELS[tab]} className={REACH} />
          ))}
        </Tabs>

        <div className="mt-2.5 space-y-2 turned:contents turned:space-y-0">
          <div className="relative turned:order-2 turned:min-w-32 turned:flex-1">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-[var(--ink-tertiary)]"
              aria-hidden
            />
            <input
              type="text"
              value={query}
              onChange={(event) => onQuery(event.target.value)}
              onKeyDown={(event) => {
                // Typing leaves the open card alone. Enter goes to the first hit. On a phone, where a card
                // would cover the list, it puts the keyboard away instead.
                if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
                if (touch) event.currentTarget.blur();
                else if (query.trim() && !selectMode && cards.length > 0) onOpenCard(cards[0].id);
              }}
              placeholder="Filter queue"
              aria-label="Filter queue"
              className="h-8 w-full rounded-lg border border-[var(--hairline)] bg-[var(--surface-raised)] pr-7 pl-8 pointer-coarse:pr-11 text-[12.5px] text-[var(--ink)] outline-none transition-[border-color,box-shadow] placeholder:text-[var(--ink-muted)] focus:border-[var(--brand)] focus:shadow-[0_0_0_3px_var(--brand-soft)]"
            />
            {query && (
              <button
                type="button"
                aria-label="Clear queue filter"
                onClick={() => onQuery('')}
                className="absolute top-1/2 right-1.5 flex size-5 -translate-y-1/2 pointer-coarse:right-0.5 items-center justify-center rounded text-[var(--ink-tertiary)] hover:text-[var(--ink)]"
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>

          {threadFilter && (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--brand)]/30 bg-[var(--brand-soft)] px-2.5 py-1.5 text-[11.5px] text-[var(--brand-ink)] turned:order-4 turned:w-full">
              <span className="truncate" style={{ fontVariationSettings: '"wght" 560' }}>
                Thread: <InlineMarkdown plainLinks text={threadFilter.title} /> ({cards.length})
              </span>
              <button
                type="button"
                aria-label="Clear thread filter"
                onClick={onClearThreadFilter}
                className="relative flex size-5 shrink-0 items-center justify-center rounded pointer-coarse:after:absolute pointer-coarse:after:-inset-3 hover:bg-[var(--brand)]/15"
              >
                <X className="size-3" />
              </button>
            </div>
          )}

          {selectMode && (
            <div data-batch-bar className="space-y-2 rounded-xl border border-[var(--hairline-strong)] bg-[var(--surface-raised)] p-2.5 turned:order-4 turned:w-full turned:space-y-1 turned:pt-0">
              <div className="flex items-center justify-between gap-2 text-[11.5px]">
                <span className="font-mono tabular-nums text-[var(--ink)]" data-selected-count>
                  {selectedCount} selected
                </span>
                <button
                  type="button"
                  onClick={() => onSelectAll(selectedCount !== cards.length)}
                  className="rounded px-1 text-[var(--brand-ink)] underline-offset-2 hover:underline"
                >
                  {selectedCount === cards.length ? 'Clear all' : `Select all (${cards.length})`}
                </button>
              </div>
              {/* Four actions do not fit one line in this column, except on a turned phone: two even rows read better than an orphan. */}
              <div className="grid grid-cols-2 gap-1.5 turned:grid-cols-4">
                {statusTab === 'open' ? (
                  <>
                    <Button
                      type="button"
                      size="compact"
                      variant="primary"
                      className="w-full"
                      leadingIcon={CheckCheck}
                      disabled={noneSelected}
                      onClick={() => onBatch('done')}
                    >
                      Mark done
                    </Button>
                    <Button
                      type="button"
                      size="compact"
                      variant="tertiary"
                      className="w-full"
                      disabled={noneSelected}
                      onClick={() => onBatch('snoozed', new Date(Date.now() + 4 * 3600 * 1000).toISOString())}
                    >
                      Snooze 4h
                    </Button>
                    <Button
                      type="button"
                      size="compact"
                      variant="tertiary"
                      className="w-full"
                      disabled={noneSelected}
                      onClick={() => onBatch('snoozed', tomorrowMorningIso())}
                    >
                      Tomorrow 09:00
                    </Button>
                    <Button
                      type="button"
                      size="compact"
                      variant="tertiary"
                      className="w-full"
                      disabled={noneSelected}
                      onClick={() => onBatch('hidden')}
                    >
                      Hide
                    </Button>
                  </>
                ) : (
                  <>
                    <Button
                      type="button"
                      size="compact"
                      variant="primary"
                      className="w-full"
                      leadingIcon={RotateCcw}
                      disabled={noneSelected}
                      onClick={() => onBatch('open')}
                    >
                      Reopen
                    </Button>
                    {statusTab !== 'closed' && (
                      <Button
                        type="button"
                        size="compact"
                        variant="tertiary"
                        className="w-full"
                        disabled={noneSelected}
                        onClick={() => onBatch('done')}
                      >
                        Mark done
                      </Button>
                    )}
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      <LayoutGroup key={listKey} id={listKey}>
        <QueueList
          placeKey={filtered ? null : placeKey}
          statusTab={statusTab}
          cards={cards}
          sections={sections}
          nothingToday={nothingToday}
          activeCardId={activeCardId}
          hidden={hiddenOnMobile}
          selectMode={selectMode}
          empty={empty}
          row={row}
        />
      </LayoutGroup>
      {TAB_ORDER.map((tab, idx) =>
        tab === statusTab ? null : (
          <div
            key={`panel-placeholder-${tab}`}
            id={`queue-status-panel-${idx}`}
            role="tabpanel"
            aria-labelledby={`queue-status-tab-${idx}`}
            hidden
          />
        )
      )}
    </aside>
  );
}
