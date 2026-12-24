import type { InboxCard, NeededItem, NeedsOperatorItem } from '@dusk/shared/types';
import { itemsOf } from '../answers/question.js';
import { extractDecisionProgress } from '../services/decisions.js';
import type { ReadAsk, SettlingWords } from './reading.js';

/** What a reading changes on a card that shows the items of the rules. */

export interface CardOutcome {
  /** Nothing of it waits any more. `by` are the last words that settled something of it, and null when it never asked for anything. */
  closes: { by: SettlingWords | null } | null;
  /** Items that later words settled, by their index, while others still wait. */
  folds: { index: number; by: SettlingWords }[];
  /** When each of the others is needed, by its index. */
  needed: Record<string, NeededItem>;
  needsYou: boolean;
}

type ReadCard = Pick<InboxCard, 'kind' | 'askMessageId' | 'items' | 'summary' | 'recommendedDefault' | 'metadata' | 'reopenedAt'> & Partial<Pick<InboxCard, 'dueAt' | 'defaultDeadlinePkt'>>;

/** The asks of a card as the question gives them to the plan. One without items asks what its summary says. */
export function asksOf(card: ReadCard): NeedsOperatorItem[] {
  if (card.items.length) return card.items;
  const action = card.recommendedDefault ?? '';
  return [{ ask: card.summary, defaultAction: action, hasDefault: Boolean(action), reversible: false, deadlinePkt: card.defaultDeadlinePkt ?? null, deadlineAt: card.dueAt ?? null }];
}

/** Whether these words were written after what the person did to the item last. */
const isAfter = (words: SettlingWords, revision: string | undefined) => !revision || Date.parse(words.at ?? '') > Date.parse(revision);

/**
 * `reading` was made with `asksOf` the same card. `counts` says of the person's own words whether they may settle something here:
 * those that a plan has read as an answer to this ask did all they do.
 */
export function outcomeOf(card: ReadCard, reading: ReadAsk, counts: (words: SettlingWords) => boolean = () => true): CardOutcome {
  const progress = extractDecisionProgress(card);
  const asks = itemsOf(card);
  const isOpen = (index: number) => !progress.items[index];
  // Who opened a card again wants to see it, so only what was written after that settles anything.
  const over = reading.gone.filter(({ rule, settledBy }) => isOpen(rule) && !progress.moved?.[rule] && (settledBy
    ? isAfter(settledBy, progress.revisions[rule]) && isAfter(settledBy, card.reopenedAt) && (settledBy.by === 'agent' || counts(settledBy))
    : !card.reopenedAt));
  const waits = asks.filter(({ index }) => isOpen(index) && !over.some(({ rule }) => rule === index));
  // What the plan alone found, in the message or in a later one, waits too. The card does not show it, so it stays as it is.
  const others = reading.items.filter((_, place) => !reading.ofRules.some((places) => places.includes(place)));
  const partsOf = (index: number) => reading.ofRules[index].map((place) => reading.items[place]);
  const isOffer = ({ reading: item }: NeedsOperatorItem) => item!.kind === 'offer';
  const words = over.flatMap(({ settledBy }) => settledBy ?? []).sort((a, b) => Date.parse(a.at ?? '') - Date.parse(b.at ?? ''));
  // A run that failed is news also when it asks for nothing.
  const mayClose = card.kind !== 'failed_run' || words.length === over.length;
  const closes = mayClose && over.length > 0 && !waits.length && !others.length ? { by: words.at(-1) ?? null } : null;
  const needed: CardOutcome['needed'] = {};
  for (const { index, mark } of card.items.length ? asks : []) {
    if (!isOpen(index)) continue;
    const parts = partsOf(index);
    // While a part of it has no day, it waits now.
    const [first] = parts.every((part) => part.needed) ? [...parts].sort((a, b) => dueOf(a) - dueOf(b)) : [];
    if (first) needed[index] = { ...first.needed!, itemHash: mark, deadlinePkt: first.deadlinePkt, deadlineAt: first.deadlineAt ?? null };
  }
  return {
    closes, needed,
    needsYou: !others.every(isOffer) || waits.some(({ index }) => !partsOf(index).length || !partsOf(index).every(isOffer)),
    folds: closes || !waits.length || !card.items.length ? [] : over.flatMap(({ rule, settledBy }) => (settledBy ? [{ index: rule, by: settledBy }] : [])),
  };
}

const dueOf = ({ needed }: NeedsOperatorItem): number => Date.parse(needed!.at ?? needed!.day);
