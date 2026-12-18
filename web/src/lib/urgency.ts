import type { InboxCard, Priority } from './types';

export type UrgencyLevel = 'urgent' | 'high' | 'normal' | 'low';

export interface UrgencyStyle {
  level: UrgencyLevel;
  label: string;
  showPill: boolean;
  capsuleColor: string | null;
  capsuleOpacity: number;
  dotColor: string;
  dotSizeClass: string;
  dotGlow: string | null;
  pulse: boolean;
  iconColor: string;
  softBg: string;
  textColor: string;
  ringColor: string;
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

export function getNearestDueMs(card: Pick<InboxCard, 'dueAt' | 'items'>): number | null {
  const candidates: number[] = [];
  if (card.dueAt) {
    const ms = Date.parse(card.dueAt);
    if (Number.isFinite(ms)) candidates.push(ms);
  }
  for (const it of card.items ?? []) {
    if (it.deadlineAt) {
      const ms = Date.parse(it.deadlineAt);
      if (Number.isFinite(ms)) candidates.push(ms);
    }
  }
  if (candidates.length === 0) return null;
  return Math.min(...candidates);
}

export function getUrgencyLevel(card: Pick<InboxCard, 'priority' | 'kind' | 'dueAt' | 'items'>, nowMs = Date.now()): UrgencyLevel {
  const dueMs = getNearestDueMs(card);
  if (
    card.priority === 'urgent' ||
    card.kind === 'connector_alert' ||
    card.kind === 'failed_run' ||
    (dueMs !== null && dueMs - nowMs <= 0)
  ) {
    return 'urgent';
  }
  if (card.priority === 'high' || (dueMs !== null && dueMs - nowMs <= 6 * 3600 * 1000)) {
    return 'high';
  }
  return card.priority === 'low' ? 'low' : 'normal';
}

export function getUrgencyStyle(level: UrgencyLevel | Priority): UrgencyStyle {
  switch (level) {
    case 'urgent':
      return {
        level: 'urgent',
        label: 'Urgent',
        showPill: true,
        capsuleColor: 'var(--u-urgent)',
        capsuleOpacity: 1,
        dotColor: 'var(--u-urgent)',
        dotSizeClass: 'size-2',
        dotGlow: '0 0 10px var(--u-urgent-glow)',
        pulse: true,
        iconColor: 'var(--u-urgent-ink)',
        softBg: 'var(--u-urgent-soft)',
        textColor: 'var(--u-urgent-ink)',
        ringColor: 'var(--u-urgent)',
      };
    case 'high':
      return {
        level: 'high',
        label: 'High',
        showPill: false,
        capsuleColor: 'var(--u-high)',
        capsuleOpacity: 1,
        dotColor: 'var(--u-high)',
        dotSizeClass: 'size-2',
        dotGlow: '0 0 8px var(--u-high-glow)',
        pulse: false,
        iconColor: 'var(--u-high-ink)',
        softBg: 'var(--u-high-soft)',
        textColor: 'var(--u-high-ink)',
        ringColor: 'var(--u-high)',
      };
    case 'normal':
      return {
        level: 'normal',
        label: 'Normal',
        showPill: false,
        capsuleColor: 'var(--u-normal)',
        capsuleOpacity: 0.6,
        dotColor: 'var(--u-normal)',
        dotSizeClass: 'size-1.5',
        dotGlow: null,
        pulse: false,
        iconColor: 'var(--ink-muted)',
        softBg: 'var(--u-normal-soft)',
        textColor: 'var(--u-normal-ink)',
        ringColor: 'var(--u-normal)',
      };
    default:
      return {
        level: 'low',
        label: 'Low',
        showPill: false,
        capsuleColor: null,
        capsuleOpacity: 0,
        dotColor: 'var(--u-low)',
        dotSizeClass: 'size-1.5',
        dotGlow: null,
        pulse: false,
        iconColor: 'var(--ink-muted)',
        softBg: 'var(--u-low-soft)',
        textColor: 'var(--u-low-ink)',
        ringColor: 'var(--hairline-strong)',
      };
  }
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
  card: Pick<InboxCard, 'dueAt' | 'items'>,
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
