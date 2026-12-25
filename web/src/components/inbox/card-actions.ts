import { asksInT3 } from '@/components/inbox/T3Question';
import { tomorrowMorningIso } from '@/lib/api';
import { cardFace } from '@/lib/card-kinds';
import type { Source } from '@/lib/environments-api';
import type { InboxCard, Priority, TrackerItem } from '@/lib/types';

export const PRIORITIES: Priority[] = ['urgent', 'high', 'normal', 'low'];
export const PRIORITY_LABELS: Record<Priority, string> = { urgent: 'Urgent', high: 'High', normal: 'Normal', low: 'Low' };

const inHours = (hours: number) => () => new Date(Date.now() + hours * 3600_000).toISOString();

/** When a snoozed card comes back. The time is worked out at the press. */
export const SNOOZE_CHOICES: { label: string; until: () => string }[] = [
  { label: 'In 1 hour', until: inHours(1) },
  { label: 'In 4 hours', until: inHours(4) },
  { label: 'Tomorrow 09:00', until: tomorrowMorningIso },
  { label: 'In 24 hours', until: inHours(24) },
];

/** The tracker items a card is about, as far as the page has them. */
export function trackersOf({ kind, metadata }: InboxCard, trackers: TrackerItem[]): TrackerItem[] {
  if (kind !== 'tracker_triage') return [];
  const ids = new Set((metadata.trackerItemIds as string[] | undefined) ?? []);
  return trackers.filter(({ id }) => ids.has(id));
}

/**
 * The machine of a card that is answered somewhere else, or null: T3 asks this one by itself, or that machine may
 * only be read. What is typed for it already stays in reach.
 */
export function answeredElsewhere({ metadata }: InboxCard, typed: boolean): Source | null {
  const source = metadata.environment as Source | undefined;
  return source && (source.request || (source.readOnly && !typed)) ? source : null;
}

/** Whether a card's plan reading already shows a message to a person inside its decision items. */
export const hasBroughtMessage = (card: Pick<InboxCard, 'askReading' | 'items'>): boolean =>
  Boolean(card.askReading) && Boolean(card.items?.some((item) => item.reading?.brings.some((b) => b.what === 'message')));

/** Whether a card's plan reading handles an outbound ask inside its decision items (brought text or missing text). */
export const hasReadOutbound = (card: Pick<InboxCard, 'askReading' | 'items'>): boolean =>
  hasBroughtMessage(card) || (Boolean(card.askReading) && Boolean(card.items?.some((item) => Boolean(item.reading?.missing))));

/**
 * Whether a card that is answered here has its questions below it, each to decide by itself. A draft has a bar of
 * its own unless the reading shows the message or missing-text prompt inside its questions, and what T3 itself asks has its form.
 */
export const listsDecisions = (card: InboxCard): boolean =>
  card.status === 'open' && card.items.length > 0 && cardFace(card).agent &&
  (card.kind !== 'outbound_draft' || hasReadOutbound(card)) && !asksInT3(card);
