import type { InboxCard, Priority, Workstream } from './types';

export type UrgencyLevel = 'urgent' | 'high' | 'normal' | 'low';

export interface UrgencyStyle {
  level: UrgencyLevel;
  label: string;
  /** Lit bars in the four-bar signal meter. The count carries the level without colour. */
  bars: 1 | 2 | 3 | 4;
  /** Only Urgent earns a text badge; the meter carries the other levels. */
  showPill: boolean;
  /** Non-text marks: meter bars, dots, rings. */
  fill: string;
  /** Text on a surface or on `soft`. Passes 4.5:1 in both themes. */
  ink: string;
  /** Whisper tint wash behind a row, pill or bubble. */
  soft: string;
  /** Hairline in the level's hue. */
  edge: string;
  pulse: boolean;
}

export interface DueChipInfo {
  label: string;
  tone: 'overdue' | 'soon' | 'later';
  ms: number | null;
}

export interface OpenCardSection {
  id: 'urgent' | 'due' | 'waiting';
  label: string;
  cards: InboxCard[];
}

/** Extracts the answered decision index map whether stored under `{ askMessageId, items }` or flat. */
export function getAnsweredDecisionMap(
  card: Pick<InboxCard, 'askMessageId' | 'metadata'>
): Record<string, unknown> {
  const raw = card.metadata?.answeredDecisions;
  if (!raw || typeof raw !== 'object') return {};
  const obj = raw as Record<string, unknown>;
  if ('items' in obj && obj.items && typeof obj.items === 'object') {
    const storedAskId = typeof obj.askMessageId === 'string' ? obj.askMessageId : null;
    const currentAskId = card.askMessageId ?? null;
    if (storedAskId !== currentAskId) return {};
    return obj.items as Record<string, unknown>;
  }
  return obj;
}

/** Returns only the decision items that have not yet been answered on the current ask. */
export function getRemainingDecisionItems(
  card: Pick<InboxCard, 'askMessageId' | 'items' | 'metadata'>
): InboxCard['items'] {
  const items = Array.isArray(card.items) ? card.items : [];
  if (items.length === 0) return [];
  const answered = getAnsweredDecisionMap(card);
  const hasAnswered = Object.keys(answered).length > 0;
  return items.filter(
    (item, idx) =>
      Boolean(item && typeof item === 'object') && (!hasAnswered || !(String(idx) in answered))
  );
}

type DueCard = Pick<InboxCard, 'dueAt' | 'items'> &
  Partial<Pick<InboxCard, 'askMessageId' | 'metadata' | 'defaultDeadlinePkt'>>;

/** Use the same clock and its own label for the badge, queue, and rail. */
function effectiveDeadline(card: DueCard, nowMs: number): { ms: number | null; label: string | null } {
  const rawItems = Array.isArray(card.items) ? card.items : [];
  const items = getRemainingDecisionItems({
    askMessageId: card.askMessageId, metadata: card.metadata ?? {}, items: rawItems,
  });
  let ms: number | null = null;
  let label: string | null = null;
  function consider(at: string | null | undefined, pkt: string | null | undefined) {
    const timestamp = at ? Date.parse(at) : NaN;
    if (Number.isFinite(timestamp) && (ms === null || timestamp < ms)) {
      ms = timestamp;
      label = pkt ?? null;
    }
    if (pkt === 'Now' && (ms === null || nowMs < ms)) {
      ms = nowMs;
      label = 'Now';
    }
  }
  // dueAt can be a cached roll-up of an already answered decision.
  if (!rawItems.length) {
    consider(card.dueAt, card.defaultDeadlinePkt);
  } else {
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      consider(item.deadlineAt, item.deadlinePkt);
    }
    // Some older cards have a clock only at card level.
    if (
      items.length > 0 &&
      !rawItems.some((item) => Boolean(item && typeof item === 'object' && item.deadlineAt))
    ) {
      consider(card.dueAt, null);
    }
  }
  return { ms, label };
}

export function getNearestDueMs(card: DueCard, nowMs = Date.now()): number | null {
  return effectiveDeadline(card, nowMs).ms;
}

export function getUrgencyLevel(
  card: Partial<Pick<InboxCard, 'askMessageId' | 'metadata'>> & Pick<InboxCard, 'priority' | 'kind' | 'dueAt' | 'items'>,
  nowMs = Date.now()
): UrgencyLevel {
  if (card.priority === 'urgent') {
    return 'urgent';
  }
  const dueMs = getNearestDueMs(card, nowMs);
  if (
    card.priority === 'high' ||
    card.kind === 'connector_alert' ||
    card.kind === 'failed_run' ||
    (dueMs !== null && dueMs - nowMs <= 6 * 3600 * 1000)
  ) {
    return 'high';
  }
  return card.priority === 'low' ? 'low' : 'normal';
}

const URGENCY_STYLES: Record<UrgencyLevel, UrgencyStyle> = {
  urgent: {
    level: 'urgent',
    label: 'Urgent',
    bars: 4,
    showPill: true,
    fill: 'var(--u-urgent)',
    ink: 'var(--u-urgent-ink)',
    soft: 'var(--u-urgent-soft)',
    edge: 'var(--u-urgent-edge)',
    pulse: true,
  },
  high: {
    level: 'high',
    label: 'High',
    bars: 3,
    showPill: false,
    fill: 'var(--u-high)',
    ink: 'var(--u-high-ink)',
    soft: 'var(--u-high-soft)',
    edge: 'var(--u-high-edge)',
    pulse: false,
  },
  normal: {
    level: 'normal',
    label: 'Normal',
    bars: 2,
    showPill: false,
    fill: 'var(--u-normal)',
    ink: 'var(--u-normal-ink)',
    soft: 'var(--u-normal-soft)',
    edge: 'var(--u-normal-edge)',
    pulse: false,
  },
  low: {
    level: 'low',
    label: 'Low',
    bars: 1,
    showPill: false,
    fill: 'var(--u-low)',
    ink: 'var(--u-low-ink)',
    soft: 'var(--u-low-soft)',
    edge: 'var(--u-low-edge)',
    pulse: false,
  },
};

export function getUrgencyStyle(level: UrgencyLevel | Priority): UrgencyStyle {
  return URGENCY_STYLES[level] ?? URGENCY_STYLES.low;
}

function formatDurationCompact(absMs: number): string {
  const mins = Math.max(1, Math.round(absMs / 60_000));
  if (mins < 60) return `${mins}m`;
  const hrs = Math.round(mins / 60);
  if (hrs < 36) return `${hrs}h`;
  const days = Math.round(hrs / 24);
  return `${days}d`;
}

const pktDay = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Karachi', day: 'numeric', month: 'short' });
const pktWeekday = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Karachi', weekday: 'short' });
const pktClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Karachi', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

export function formatDueChip(card: DueCard, nowMs = Date.now()): DueChipInfo {
  const { ms: dueMs, label } = effectiveDeadline(card, nowMs);
  if (dueMs === null) return { label: 'No deadline', tone: 'later', ms: null };
  const delta = dueMs - nowMs;
  if (delta < 0) return { label: `Overdue ${formatDurationCompact(-delta)}`, tone: 'overdue', ms: dueMs };
  if (delta === 0) return { label: 'Now', tone: 'soon', ms: dueMs };

  // Date-only asks have a sort time, but the operator never specified that clock.
  const dateOnly = label && !/:|\d\s*(?:am|pm)\b/i.test(label);
  const today = delta < 86400_000 && pktDay.format(dueMs) === pktDay.format(nowMs);
  const day = today ? 'Today' : dateOnly || delta >= 6 * 86400_000 ? pktDay.format(dueMs) : pktWeekday.format(dueMs);
  return {
    label: dateOnly ? `Due ${day}` : `Due ${day} ${pktClock.format(dueMs)} PKT`,
    tone: delta <= 86400_000 ? 'soon' : 'later',
    ms: dueMs,
  };
}

export function formatElapsedShort(iso: string | null | undefined, nowMs = Date.now()): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 60) return 'now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  const days = Math.floor(hrs / 24);
  return `${days}d`;
}

const PRIORITY_ORDER = { urgent: 0, high: 1, normal: 2, low: 3 };
const SECTION_LABELS = { due: 'Due', urgent: 'Urgent', waiting: 'Waiting' } as const;

function queueSection(card: InboxCard, dueMs: number | null): OpenCardSection['id'] {
  if (dueMs !== null) return 'due';
  return card.priority === 'urgent' ? 'urgent' : 'waiting';
}

export function sortOpenCards(cards: InboxCard[], nowMs = Date.now()): InboxCard[] {
  const ranks = { due: 0, urgent: 1, waiting: 2 };
  return cards.map((card) => {
    const dueMs = getNearestDueMs(card, nowMs);
    const ask = Date.parse(card.askCreatedAt);
    return {
      card, group: ranks[queueSection(card, dueMs)], due: dueMs ?? Infinity,
      priority: PRIORITY_ORDER[card.priority], ask: Number.isFinite(ask) ? ask : Infinity,
    };
  }).sort((a, b) =>
    a.group - b.group || a.due - b.due || a.priority - b.priority || a.ask - b.ask ||
    a.card.id.localeCompare(b.card.id)
  ).map(({ card }) => card);
}

/** Preserve the sorted queue so visible rows and keyboard navigation agree. */
export function groupOpenCards(sortedCards: InboxCard[], nowMs = Date.now()): OpenCardSection[] {
  const sections: OpenCardSection[] = [];
  for (const card of sortedCards) {
    const id = queueSection(card, getNearestDueMs(card, nowMs));
    if (sections.at(-1)?.id !== id) sections.push({ id, label: SECTION_LABELS[id], cards: [] });
    sections.at(-1)!.cards.push(card);
  }
  return sections;
}

export interface WorkstreamBlockingMeta {
  primaryCard: InboxCard | null;
  due: DueChipInfo | null;
}

/** Resolves each thread's highest-priority open blocking card and its matching fulfillment due chip. */
export function getWorkstreamBlockingMap(
  cards: InboxCard[],
  nowMs = Date.now()
): Map<string, WorkstreamBlockingMeta> {
  const byThread = new Map<string, InboxCard[]>();
  for (const card of cards) {
    if (!card || card.status !== 'open' || !card.threadId) continue;
    const list = byThread.get(card.threadId);
    if (list) list.push(card);
    else byThread.set(card.threadId, [card]);
  }
  const result = new Map<string, WorkstreamBlockingMeta>();
  for (const [threadId, threadCards] of byThread) {
    const primaryCard = sortOpenCards(threadCards, nowMs)[0] ?? null;
    result.set(threadId, {
      primaryCard,
      due: primaryCard ? formatDueChip(primaryCard, nowMs) : null,
    });
  }
  return result;
}

/**
 * Sorts `Blocked on you` workstreams in the exact same deadline priority order as `Needs you`:
 * overdue -> now -> future -> undated (urgent/failed before waiting), older-first tie-break.
 */
export function sortBlockedWorkstreams(
  workstreams: Workstream[],
  cards: InboxCard[],
  nowMs = Date.now()
): Workstream[] {
  const blockingByThread = getWorkstreamBlockingMap(cards, nowMs);
  const ranks = { due: 0, urgent: 1, waiting: 2 };
  return workstreams
    .map((ws) => {
      const primary = blockingByThread.get(ws.threadId)?.primaryCard ?? null;
      const dueMs = primary ? getNearestDueMs(primary, nowMs) : null;
      const group =
        dueMs !== null
          ? ranks.due
          : primary?.priority === 'urgent' || ws.status === 'failed'
            ? ranks.urgent
            : ranks.waiting;
      const priority = primary
        ? PRIORITY_ORDER[primary.priority]
        : ws.status === 'failed'
          ? PRIORITY_ORDER.urgent
          : PRIORITY_ORDER.normal;
      const failedRank = ws.status === 'failed' ? 0 : 1;
      const rawTime = primary ? Date.parse(primary.askCreatedAt) : Date.parse(ws.lastActivityAt);
      const ask = Number.isFinite(rawTime) ? rawTime : Infinity;
      return { ws, group, due: dueMs ?? Infinity, priority, failedRank, ask };
    })
    .sort(
      (a, b) =>
        a.group - b.group ||
        a.due - b.due ||
        a.priority - b.priority ||
        a.ask - b.ask ||
        a.failedRank - b.failedRank ||
        a.ws.id.localeCompare(b.ws.id)
    )
    .map(({ ws }) => ws);
}
