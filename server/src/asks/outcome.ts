import type { InboxCard, NeededItem, NeedsOperatorItem } from '@dusk/shared/types';
import { itemsOf } from '../answers/question.js';
import { extractDecisionProgress } from '../services/decisions.js';
import { allItems, asksOf } from './laid.js';
import type { ReadAsk, SettlingWords } from './reading.js';
import { loose, plainWords } from './words.js';

/** What a reading changes on a card that shows the items of the rules. */

export interface CardOutcome {
  /**
   * Nothing of it waits any more. `by` are the last words that settled something of it. Without any the agent asked again, and a
   * newer card of its thread has that, or all that is left has an answer, or else it never asked for anything.
   */
  closes: { by: SettlingWords | null; isAskedAgain: boolean; isAnswered: boolean } | null;
  /** Items that later words settled, by their index, while others still wait. */
  folds: { index: number; by: SettlingWords }[];
  /** When each item is needed that no words settled, by its index. */
  needed: Record<string, NeededItem>;
  /** Items that wait now, though the rules found a time for them: by the index, the mark. */
  undated: Record<string, string>;
  needsYou: boolean;
}

type ReadCard = Pick<InboxCard, 'kind' | 'askMessageId' | 'items' | 'summary' | 'recommendedDefault' | 'metadata' | 'reopenedAt'> & Partial<Pick<InboxCard, 'dueAt' | 'defaultDeadlinePkt'>>;

/** Whether these words were written after what the person did to the item last. */
const isAfter = (words: SettlingWords, revision: string | undefined) => !revision || Date.parse(words.at ?? '') > Date.parse(revision);

/** What counts for a card beside itself. */
export interface Around {
  /** Whether these words of the person may settle something here. An answer to another ask does not, and one that a plan read as an answer to this ask did all it does. */
  counts?: (words: SettlingWords) => boolean;
  /** Whether the person has put the item with this mark off to another day, also when nobody could read to which. Then only the reader of their answers settles it. */
  isPutOff?: (mark: string) => boolean;
  /** Whether words of the person keep the card open that may move an item which has an answer. Then nothing else closes it. */
  isKept?: boolean;
  /** Whether a day that this message of the person names holds for the item with this mark. */
  givesDay?: (mark: string, messageId: string) => boolean;
  /** Whether this is the newest eligible ending and its check or card is still to come. */
  pending?: (messageId: string) => boolean;
  cardOf?: (messageId: string) => OtherCard | null;
}
type OtherCard = Pick<InboxCard, 'status' | 'items' | 'summary' | 'recommendedDefault'>;

const waitsStill = (card: OtherCard | null): card is OtherCard => card?.status === 'open' || card?.status === 'snoozed';

/** Whether a card shows this ask, in the words of the rules. */
function shows(card: OtherCard | null, quote: string): card is OtherCard {
  const words = loose(quote).text;
  return card !== null && itemsOf(card).some(({ ask }) => {
    const own = loose(plainWords(ask)).text;
    return own !== '' && (own.includes(words) || words.includes(own));
  });
}

/** `reading` is by the places of the items of this card, as `lay` gives it. */
export function outcomeOf(card: ReadCard, reading: ReadAsk, { counts = () => true, isPutOff = () => false, isKept = false, givesDay = () => true, pending = () => false, cardOf = () => null }: Around = {}): CardOutcome {
  const progress = extractDecisionProgress(card);
  const asks = itemsOf(card);
  const hasItems = allItems(card).length > 0;
  const isOpen = (index: number) => !progress.items[index];
  // Pressed "Not now", moved, or said so in their own words.
  const isMoved = (index: number) => Boolean(progress.moved?.[index] || progress.held?.[index]) || isPutOff(asks[index].mark);
  const newerCard = (place: number) => (reading.askedIn[place] === card.askMessageId ? null : cardOf(reading.askedIn[place]));
  // Who opened a card again wants to see it, so only what was written after that settles anything. The same goes for an item that
  // the person did something with, such as taking an answer back.
  const over = reading.gone.filter(({ rule, settledBy }) => isOpen(rule) && !isMoved(rule) && (settledBy
    ? isAfter(settledBy, progress.revisions[rule]) && isAfter(settledBy, card.reopenedAt) && (settledBy.by === 'agent' || counts(settledBy))
    : !card.reopenedAt && !progress.revisions[rule]));
  // The agent asked for it once more, and the card of that message has it. A failure is told by the first one, and who opened that again wants to see it.
  const isAskedAgain = (index: number) => !card.reopenedAt && card.kind !== 'failed_run' && !isMoved(index) && reading.ofRules[index].length > 0 &&
    reading.ofRules[index].every((place) => waitsStill(newerCard(place)) && shows(newerCard(place), reading.items[place].reading!.quote));
  const again = asks.filter(({ index }) => isOpen(index) && !over.some(({ rule }) => rule === index) && isAskedAgain(index));
  const waits = asks.filter(({ index }) => isOpen(index) && !over.some(({ rule }) => rule === index) && !again.some((one) => one.index === index));
  // Only the newest eligible ending can still turn into a new card.
  const isElsewhere = (place: number) => reading.askedIn[place] !== card.askMessageId &&
    (Boolean(newerCard(place)) || !pending(reading.askedIn[place]));
  const others = reading.items.filter((_, place) => !reading.ofRules.some((places) => places.includes(place)) && !isElsewhere(place));
  const partsOf = (index: number) => reading.ofRules[index].map((place) => reading.items[place]);
  const isOffer = ({ reading: item }: NeedsOperatorItem) => item!.kind === 'offer';
  const words = over.flatMap(({ settledBy }) => settledBy ?? []).sort((a, b) => Date.parse(a.at ?? '') - Date.parse(b.at ?? ''));
  // If the last row was folded while another message was checked, keep its evidence in Recent activity.
  if (!words.length && !waits.length) {
    for (const { rule, settledBy } of reading.gone) {
      if (settledBy && progress.items[rule]?.said === settledBy.messageId) words.push(settledBy);
    }
  }
  // A run that failed is news also when it asks for nothing.
  const mayClose = !isKept && (card.kind !== 'failed_run' || words.length === over.length);
  // With an answer to all that is left, such as when the reading took back the last open item. Who opened that again wants to see it.
  const isAnswered = !over.length && !again.length && !waits.length;
  const closes = mayClose && !waits.length && !others.length && !(isAnswered && card.reopenedAt)
    ? { by: words.at(-1) ?? null, isAskedAgain: again.length > 0, isAnswered } : null;
  const needed: CardOutcome['needed'] = {};
  const undated: CardOutcome['undated'] = {};
  const filed = hasItems ? allItems(card) : asksOf(card);
  for (const { index, mark } of asks) {
    const parts = partsOf(index);
    // A day that the person gave something else, or took back, is none here. The one that the rules found stays then.
    const hasDay = ({ needed }: NeedsOperatorItem) => Boolean(needed && (needed.saidBy === 'agent' || !needed.messageId || givesDay(mark, needed.messageId)));
    const [first] = parts.every(hasDay) ? [...parts].sort((a, b) => dueOf(a) - dueOf(b)) : [];
    if (first) needed[index] = { ...first.needed!, itemHash: mark, deadlinePkt: first.deadlinePkt, deadlineAt: first.deadlineAt ?? null };
    // While a part of it has no day, it waits now. A time of the rules that counts for a part is the one that it was filed with.
    else if (parts.length && (filed[index].deadlineAt || filed[index].deadlinePkt) && parts.every((part) => hasDay(part) || !(part.needed || part.deadlineAt))) undated[index] = mark;
  }
  return {
    closes, needed, undated,
    needsYou: card.kind === 'failed_run' || !others.every(isOffer) || waits.some(({ index }) => !partsOf(index).length || !partsOf(index).every(isOffer)),
    folds: closes || !hasItems ? [] : over.flatMap(({ rule, settledBy }) => (settledBy ? [{ index: rule, by: settledBy }] : [])),
  };
}

const dueOf = ({ needed }: NeedsOperatorItem): number => Date.parse(needed!.at ?? needed!.day);
