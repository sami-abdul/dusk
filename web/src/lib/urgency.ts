import type { InboxCard, Priority } from './types';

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
  ms: number;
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
  const items = card.items ?? [];
  if (items.length === 0) return [];
  const answered = getAnsweredDecisionMap(card);
  if (Object.keys(answered).length === 0) return items;
  return items.filter((_, idx) => !(String(idx) in answered));
}

export function getNearestDueMs(
  card: Partial<Pick<InboxCard, 'askMessageId' | 'metadata'>> & Pick<InboxCard, 'dueAt' | 'items'>
): number | null {
  const candidates: number[] = [];
  if (card.dueAt) {
    const ms = Date.parse(card.dueAt);
    if (Number.isFinite(ms)) candidates.push(ms);
  }
  const activeItems = getRemainingDecisionItems({
    askMessageId: card.askMessageId ?? null,
    items: card.items ?? [],
    metadata: card.metadata ?? {},
  });
  for (const it of activeItems) {
    if (it.deadlineAt) {
      const ms = Date.parse(it.deadlineAt);
      if (Number.isFinite(ms)) candidates.push(ms);
    }
  }
  if (candidates.length === 0) return null;
  return Math.min(...candidates);
}

export function getUrgencyLevel(
  card: Partial<Pick<InboxCard, 'askMessageId' | 'metadata'>> & Pick<InboxCard, 'priority' | 'kind' | 'dueAt' | 'items'>,
  nowMs = Date.now()
): UrgencyLevel {
  if (card.priority === 'urgent') {
    return 'urgent';
  }
  const dueMs = getNearestDueMs(card);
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

export function formatDueChip(
  card: Partial<Pick<InboxCard, 'askMessageId' | 'metadata'>> & Pick<InboxCard, 'dueAt' | 'items'>,
  nowMs = Date.now()
): DueChipInfo | null {
  const dueMs = getNearestDueMs(card);
  if (dueMs === null) return null;
  const delta = dueMs - nowMs;

  if (delta <= 0) {
    return {
      label: `Overdue ${formatDurationCompact(-delta)}`,
      tone: 'overdue',
      ms: dueMs,
    };
  }
  if (delta <= 24 * 3600 * 1000) {
    return {
      label: `Due ${formatDurationCompact(delta)}`,
      tone: 'soon',
      ms: dueMs,
    };
  }
  try {
    const dt = new Date(dueMs);
    const label = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Karachi',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(dt);
    return { label, tone: 'later', ms: dueMs };
  } catch {
    return { label: `Due ${formatDurationCompact(delta)}`, tone: 'later', ms: dueMs };
  }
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

/**
 * Strict Open queue order requested by the operator:
 * 1. Urgent first (yes/no)
 * 2. When it is needed by (earliest dueAt first, undated last)
 * 3. Longest elapsed wait time since askCreatedAt (oldest first)
 * 4. Stable ID tie-breaker
 */
export function sortOpenCards(cards: InboxCard[]): InboxCard[] {
  const urgentRank = (c: InboxCard) => (c.priority === 'urgent' ? 0 : 1);
  const dueKey = (c: InboxCard) => getNearestDueMs(c) ?? Number.POSITIVE_INFINITY;
  const askKey = (c: InboxCard) => {
    const ms = Date.parse(c.askCreatedAt);
    return Number.isFinite(ms) ? ms : Number.POSITIVE_INFINITY;
  };
  return cards.slice().sort((a, b) => {
    return (
      urgentRank(a) - urgentRank(b) ||
      dueKey(a) - dueKey(b) ||
      askKey(a) - askKey(b) ||
      a.id.localeCompare(b.id)
    );
  });
}

export function groupOpenCards(sortedCards: InboxCard[]): OpenCardSection[] {
  const urgent: InboxCard[] = [];
  const due: InboxCard[] = [];
  const waiting: InboxCard[] = [];

  for (const c of sortedCards) {
    if (c.priority === 'urgent') {
      urgent.push(c);
    } else if (getNearestDueMs(c) !== null) {
      due.push(c);
    } else {
      waiting.push(c);
    }
  }

  const sections: OpenCardSection[] = [];
  if (urgent.length > 0) sections.push({ id: 'urgent', label: 'Urgent', cards: urgent });
  if (due.length > 0) sections.push({ id: 'due', label: 'Due', cards: due });
  if (waiting.length > 0) sections.push({ id: 'waiting', label: 'Waiting', cards: waiting });
  return sections;
}
