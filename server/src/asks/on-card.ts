import { createHash } from 'node:crypto';
import { hashDecisionItem } from '@dusk/shared/decisions';
import type { AskRead, InboxCard, NeedsOperatorItem } from '@dusk/shared/types';
import { asksForPassword } from '../answers/question.js';
import { extractDecisionProgress, withTheirDays } from '../services/decisions.js';
import { allItems, laidOn, whatSays, type FoundItem, type LaidReading, type ReadWords } from './laid.js';
import { asksOf } from './outcome.js';
import type { ReadAsk } from './reading.js';
import { loose, plainWords } from './words.js';

/**
 * A card as a page shows it: in the words of the plan that read it, and with what only the plan found. Its answers stay kept by the
 * places of `allItems`, which are the same.
 */
export function withReading(card: InboxCard): InboxCard {
  const laid = laidOn(card);
  if (!laid || card.askReading) return card;
  const words = [...card.items.map((_, index) => laid.items[index]?.words), ...laid.more.map((one) => one.words)];
  const items = allItems(card).map((item, index) => (item.reading ? { ...item, mark: item.mark ?? laid.items[index].itemHash, ...words[index] } : item));
  const { id, title, by, at } = laid;
  const read = card.metadata.askRead as AskRead | undefined;
  return {
    ...card, items: withTheirDays({ ...card, items }),
    askReading: { id, title: title || card.summary, needsYou: read?.askMessageId === laid.askMessageId ? read.needsYou : true, by, at },
  };
}

const marksOf = (items: readonly NeedsOperatorItem[]) => items.map((item) => hashDecisionItem(item));
const wordsOf = ({ ask, context, defaultAction, hasDefault, reversible }: NeedsOperatorItem): ReadWords => ({ ask, context, defaultAction, hasDefault, reversible });

/** What the answer to something that only a plan found is kept by: the words of the message that it was read from. */
const foundMark = ({ reading }: NeedsOperatorItem): string =>
  hashDecisionItem({ ask: reading!.quote, context: `${reading!.nth ?? 1}`, defaultAction: reading!.default?.does ?? '' });

function foundItem({ defaultAction, hasDefault, reversible, reading }: NeedsOperatorItem, after: number, mark: string): FoundItem {
  const { number, quote } = reading!;
  return { ...(number !== null && { itemNumber: number }), ask: quote, defaultAction, hasDefault, reversible, deadlinePkt: null, deadlineAt: null, reading: reading!, mark, after };
}

/** What of an item the person acts by. A plan words the rest anew each time that it reads the same. */
const substanceOf = ({ reading }: Pick<NeedsOperatorItem, 'reading'>): string => {
  const { kind, number, quote, open, answers, default: agent, brings, missing } = reading!;
  return JSON.stringify([kind, number, quote, open, answers, agent, brings, missing]);
};

/** Whether a reading says no more of an item than the card does without it. */
const saysNoMore = ({ ask, reading }: NeedsOperatorItem, item: NeedsOperatorItem): boolean => {
  const { kind, number, answers, brings, missing } = reading!;
  return kind === 'ask' && number === (item.itemNumber ?? null) && !answers.length && !brings.length && !missing && loose(plainWords(ask)).text === loose(plainWords(item.ask)).text;
};

/**
 * What a card shows of a new reading, and that reading by the places of the items that the card has with it. An item that has an
 * answer stays as it was, and so does one in which nothing changed that the person acts by. An ask for a password keeps the words of
 * the rules, and what the agent asks in a later message belongs to the card of that one. `isTouched`: the person wrote about the card
 * before, and what they said of the whole of it fits no part.
 */
export function lay(card: InboxCard, reading: ReadAsk, { by, at, isTouched = false }: Pick<LaidReading, 'by' | 'at'> & { isTouched?: boolean }): { askReading: LaidReading | undefined; reading: ReadAsk } {
  const { items: own } = card;
  const all = allItems(card);
  const before = laidOn(card);
  const answered = extractDecisionProgress(card).items;
  // A card without items asks what its summary says.
  const asks = all.length ? all : asksOf(card);
  const marks = marksOf(asks);
  const guesses = reading.marks ?? marksOf(asksOf(card));
  const foundMarks = reading.items.map(foundMark);
  const says = whatSays(card.body);
  const isHere = (place: number) => reading.askedIn[place] === card.askMessageId && says({ reading: reading.items[place].reading });
  const isAccess = (place: number) => asksForPassword([{ ask: reading.items[place].reading!.quote }]);

  // What was read for each item, and the one item that shows each of these. An item that has nothing else to show comes first.
  const meant = marks.map((mark) => reading.ofRules[guesses.indexOf(mark)] ?? []);
  const homes = new Map<number, number>();
  for (let index = own.length; index < all.length; index += 1) if (foundMarks.includes(marks[index])) homes.set(foundMarks.indexOf(marks[index]), index);
  all.forEach((_, index) => {
    if ([...homes.values()].includes(index)) return;
    const free = meant[index].filter((place) => !homes.has(place));
    const place = free.find((one) => !meant.some((places, other) => other !== index && places.includes(one))) ?? free[0];
    if (place !== undefined) homes.set(place, index);
  });
  const placeOf = (index: number) => [...homes].find(([, home]) => home === index)?.[0];

  /** What an item gets that it did not have, or null where it stays as it was. */
  const news = (index: number, had: Pick<NeedsOperatorItem, 'reading'> | undefined): NeedsOperatorItem | null => {
    const place = placeOf(index);
    if (place === undefined || answered[index] || !isHere(place) || isAccess(place) || asksForPassword([asks[index]])) return null;
    const read = reading.items[place];
    return (meant[index].length < 2 && saysNoMore(read, asks[index])) || (had && substanceOf(had) === substanceOf(read)) ? null : read;
  };
  const items: LaidReading['items'] = {};
  own.forEach((_, index) => {
    const had = before?.items[index]?.itemHash === marks[index] ? before.items[index] : undefined;
    const read = news(index, had);
    const laid = read ? { itemHash: marks[index], words: wordsOf(read), reading: read.reading! } : had;
    if (laid) items[index] = laid;
  });
  const more = (before?.more ?? []).flatMap((had, at): LaidReading['more'] => {
    const index = own.length + at;
    const read = news(index, had.item);
    if (read) return [{ item: foundItem(read, had.item.after, had.item.mark), words: wordsOf(read) }];
    // It never was an ask, or another item says it by now.
    const isOver = reading.gone.some(({ rule, settledBy }) => guesses[rule] === marks[index] && !settledBy) || (meant[index].length > 0 && placeOf(index) === undefined);
    return isOver && !answered[index] ? [] : [had];
  });

  const others = reading.items.flatMap((_, place) => (homes.has(place) || !isHere(place) ? [] : [place]));
  // With one item the card asks for the same as before, so what the person wrote about it counts for that.
  const isWhole = !all.length && others.length === 1 && meant[0].includes(others[0]);
  // Where a card has no items, the page shows these in place of its message, so none may be missing.
  const isShown = all.length > 0 || !(others.some(isAccess) || asksForPassword(asks) || (isWhole ? saysNoMore(reading.items[others[0]], asks[0]) : isTouched));
  for (const place of isShown ? others.filter((one) => !isAccess(one)) : []) {
    const { [place]: read } = reading.items;
    const part = all.length ? meant.findIndex((places) => places.includes(place)) : -1;
    // An item in the words of the rules, or with an answer, says all that was read of it.
    if (part >= 0 && part < own.length && (!items[part] || answered[part])) continue;
    const above = [...homes].filter(([other, home]) => other < place && home < own.length).map(([, home]) => home);
    more.push({ item: foundItem(read, part < 0 ? Math.max(-1, ...above) : asks[part].after ?? part, isWhole ? marks[0] : foundMarks[place]), words: wordsOf(read) });
  }

  const { title } = reading;
  const isLike = <Part>(now: readonly Part[], then: readonly Part[]) => now.length === then.length && now.every((one, index) => one === then[index]);
  const isSame = before !== undefined && Boolean(before.title) === Boolean(title) && isLike(more, before.more) && isLike(Object.values(items), Object.values(before.items));
  const id = createHash('sha1').update(JSON.stringify([title, items, more])).digest('hex').slice(0, 16);
  const isAny = title !== '' || more.length > 0 || Object.keys(items).length > 0;
  const askReading = isSame ? before : isAny ? { askMessageId: card.askMessageId ?? null, id, title, by, at, items, more } : undefined;
  return { askReading, reading: byItems(allItems({ ...card, metadata: { askReading } }), reading, guesses, foundMarks) };
}

/** A reading by the places of these items, in place of the asks that went with the question. */
function byItems(items: readonly NeedsOperatorItem[], reading: ReadAsk, guesses: readonly string[], foundMarks: readonly string[]): ReadAsk {
  if (!items.length) return reading;
  const marks = marksOf(items);
  // A part that has an item of its own is none of the item that it was a part of.
  const isOwn = (place: number, but: number) => items.some(({ mark, after }, index) => index !== but && after !== undefined && mark === foundMarks[place]);
  return {
    ...reading, marks,
    ofRules: items.map(({ after }, index) => {
      const meant = (reading.ofRules[guesses.indexOf(marks[index])] ?? []).filter((place) => !isOwn(place, index));
      const place = after === undefined ? -1 : foundMarks.indexOf(marks[index]);
      return place < 0 || meant.includes(place) ? meant : [place, ...meant];
    }),
    gone: reading.gone.flatMap((one) => {
      const rule = marks.indexOf(guesses[one.rule]);
      return rule < 0 ? [] : [{ ...one, rule }];
    }),
  };
}
