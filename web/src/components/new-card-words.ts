import { plainWords } from '@dusk/shared/markdown';
import { neededTogether, neededWords, whenCardNeeded } from '@dusk/shared/when-needed';
import { cardHeadline, cardSource } from '@/lib/card-kinds';
import { agentState } from '@/lib/card-request';
import { cardToastRef } from '@/lib/cardToast';
import type { groupNamer } from '@/lib/groups';
import type { InboxCard } from '@/lib/types';
import { rowsOfCard, type CardRow } from '@/lib/urgency';

/** What a notice of new cards says. The page shows it, and T3's window for the page in it. */

/** What asks on a card: the agent that it went to, or else the card itself. */
export const asking = (card: InboxCard) => card.request?.ask ?? card;

const nameOf = (card: InboxCard) => {
  const { cardTitle: raw, exact } = cardToastRef(card);
  return raw ? (exact ? raw : plainWords(raw)) : cardSource(card);
};

/**
 * What a notice says of the cards: the one card, or how many they are and where they come from. `ofTheDay` says of one
 * that it is not new but its day has come. When that is so for all, they are named. `beside` one that is on the screen
 * and for today as well, they are so many more.
 */
export function newCardWords(
  cards: InboxCard[], groupOf: ReturnType<typeof groupNamer>, ofTheDay: (card: InboxCard) => boolean = () => false, beside = false
): { title: string; from: string } {
  const [card, ...others] = cards;
  if (others.length > 0) {
    const [areNew, areOfTheDay] = [!cards.some(ofTheDay), cards.every(ofTheDay)];
    const parts = [...new Set(cards.map(areOfTheDay ? nameOf : cardSource))];
    const more = parts.length - 3;
    const when = areOfTheDay ? neededTogether(cards.map(asking)) : '';
    return {
      title: `${cards.length} ${beside && when === 'today' ? 'more ' : ''}${areNew ? 'new ' : ''}cards need you${when && ` ${when}`}`,
      from: more > 0 ? `${parts.slice(0, 3).join(', ')} and ${more} more` : parts.join(', '),
    };
  }
  const source = cardSource(card);
  const title = nameOf(card);
  // Where the thread names the card, its headline is only a state, such as "Run failed".
  const from = [
    ofTheDay(card) && neededWords(asking(card)),
    (card.request && agentState(card.request)?.words) ?? (title === source ? plainWords(cardHeadline(card)) : source),
    groupOf(card),
  ];
  return { title, from: from.filter((words) => words && words !== title).join(' · ') };
}

/** For when a card is needed, as a text that changes once the card is moved. */
export function dueOf(card: InboxCard): string {
  const { item } = whenCardNeeded(asking(card));
  return `${item?.day.iso} ${item?.atMs}`;
}

/** The row of a card whose day has come, with the questions of that day alone. */
export function rowOfDay(card: InboxCard, day: string): CardRow {
  return rowsOfCard(card).find((row) => {
    const { item } = whenCardNeeded(row);
    return item !== null && (item.day.iso === day || (item.atMs !== null && item.atMs === Date.parse(day)));
  }) ?? card;
}
