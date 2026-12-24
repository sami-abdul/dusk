import { parseT3RuntimeRequest } from '@/components/inbox/SecretRequestBanner';
import { tomorrowMorningIso } from '@/lib/api';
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
 * Whether a card has its questions below it, each to decide by itself. A draft has a bar of its own, what T3 itself
 * asks has its form, tracker items have their rows, a linked account's item is answered at its service, and a card
 * that comes over a link has one box for its whole answer.
 */
export const listsDecisions = (card: InboxCard, trackers: TrackerItem[]): boolean =>
  card.status === 'open' && card.items.length > 0 && card.kind !== 'outbound_draft' && card.kind !== 'linked_item' &&
  !card.metadata.environment && !parseT3RuntimeRequest(card.metadata) && trackersOf(card, trackers).length === 0;
