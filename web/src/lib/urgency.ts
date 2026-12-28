import type { CardPart, Priority, UrgencyLevel } from '@dusk/shared';

// The ordering rules live in the shared package. Only the colours are defined here.
export {
  getAnsweredDecisionMap,
  getRemainingDecisionItems,
  getNearestDueMs,
  getUrgencyLevel,
  goesOnByItself,
  formatDueChip,
  formatElapsedShort,
  formatNextNeededLine,
  formatWhenChip,
  isNeededTodayOrOverdue,
  msUntilNextMidnight,
  sortOpenCards,
  groupOpenCards,
  getWorkstreamBlockingMap,
  openPlacesOf,
  placeKey,
  rowKey,
  rowsOfCard,
  sortBlockedWorkstreams,
  whenCardNeeded,
  whenItemNeeded,
} from '@dusk/shared';
export type {
  CardPart,
  CardRow,
  CardWhen,
  ItemWhen,
  UrgencyLevel,
  DueChipInfo,
  OpenCardSection,
  WhenBucketKind,
  WhenHeading,
  WhenPoint,
  WhenStanding,
  WorkstreamBlockingMeta,
} from '@dusk/shared';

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

/** All of a card with so many questions, as one row of it. */
export const allOf = (count: number): CardPart => ({ first: 0, shows: Array.from({ length: Math.max(1, count) }, (_, index) => index) });

/** Whether a row lacks a question that another one has. */
export const lacksSome = (before: CardPart | undefined, now: CardPart | undefined): boolean =>
  before !== undefined && now !== undefined && before.shows.some((index) => !now.shows.includes(index));
