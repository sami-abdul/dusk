import { draftIdsOf, isCut, isHostAlert } from '@dusk/shared';
import { asksInT3 } from '@/components/inbox/T3Question';
import { tomorrowMorningIso } from '@/lib/api';
import { cardFace } from '@/lib/card-kinds';
import { readScopedDraft, scopedDraftKey, simpleTextHash } from '@/lib/draft-store';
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

/** Whether a card's plan reading handles an outbound ask inside its decision items. */
export const hasReadOutbound = (card: Pick<InboxCard, 'askReading' | 'items' | 'metadata'>): boolean =>
  Boolean(card.askReading) &&
  (hasBroughtMessage(card) ||
    Boolean(card.items?.some((item) => Boolean(item.reading?.missing))) ||
    (draftIdsOf(card.metadata).length === 0 && !(typeof card.metadata.draftBody === 'string' && card.metadata.draftBody.trim())));

/**
 * Whether a card that is answered here has its questions below it, each to decide by itself. A draft has a bar of
 * its own unless the reading shows the message or missing-text prompt inside its questions, and what T3 itself asks has its form.
 */
export const listsDecisions = (card: InboxCard): boolean =>
  card.status === 'open' && card.items.length > 0 && cardFace(card).agent &&
  (card.kind !== 'outbound_draft' || hasReadOutbound(card)) && !asksInT3(card);

/** How a card came on the screen that nobody opened: as the next ask of the one before it, or in the place of one that closed. */
export type CameAs = 'along' | 'instead';

/** A card closes with one of these when a newer one of its thread took its place. */
const GAVE_WAY = ['superseded_in_t3', 'superseded_duplicate'];
/** The clocks of two computers can differ by this much. */
const CLOCKS_MS = 60_000;

/** Whether this card shows a single editable draft whose text was changed here. */
export function hasEditedDraft(card: InboxCard): boolean {
  if (card.kind !== 'outbound_draft') return false;
  const original = typeof card.metadata.draftBody === 'string' ? card.metadata.draftBody.trim() : '';
  if (card.metadata.environment || draftIdsOf(card.metadata).length > 1 || isCut(original)) return false;
  const saved = readScopedDraft(scopedDraftKey(card.workspace, 'card-draft', card.id), simpleTextHash(original));
  return saved !== null && saved.value !== original;
}

/**
 * The open card that took the place of a closed one, which is where words for the closed one go. Null when the agent
 * went on without another question, when somebody answered, and when the newer card takes no words.
 */
export function nextAskOf(card: InboxCard, cards: readonly InboxCard[], seen: ReadonlySet<string> = new Set()): InboxCard | null {
  if (card.status !== 'done' || !card.threadId || !GAVE_WAY.includes(card.resolutionNote ?? '') || seen.has(card.id)) return null;
  const visited = new Set(seen);
  visited.add(card.id);
  const askedAt = (one: InboxCard) => Date.parse(one.askCreatedAt);
  const resolvedAt = (one: InboxCard) => Date.parse(one.resolvedAt ?? '');
  const cardAsked = askedAt(card);
  const cardResolved = resolvedAt(card);
  // What the agent asked only later has nothing to do with this one any more.
  const until = cardResolved + CLOCKS_MS;
  const sameAsk = card.resolutionNote === 'superseded_duplicate';
  const sameMessage = (one: InboxCard) => (card.askMessageId && one.askMessageId === card.askMessageId ? 0 : 1);
  const [next] = cards
    .filter((one) => {
      if (one.id === card.id || visited.has(one.id) || one.threadId !== card.threadId) return false;
      const t = askedAt(one);
      if (!(t <= until)) return false;
      if (t > cardAsked) return true;
      // An ask edited in place closes the old card as superseded_duplicate and opens a new card with the same askCreatedAt.
      return sameAsk && t === cardAsked && (one.status === 'open' || resolvedAt(one) >= cardResolved);
    })
    .sort((a, b) =>
      askedAt(a) - askedAt(b) ||
      sameMessage(a) - sameMessage(b) ||
      (a.status === 'open' ? 1 : 0) - (b.status === 'open' ? 1 : 0) ||
      (resolvedAt(a) || 0) - (resolvedAt(b) || 0)
    );
  if (!next) return null;
  if (next.status !== 'open') return nextAskOf(next, cards, visited);
  return isHostAlert(next) || asksInT3(next) ? null : next;
}
