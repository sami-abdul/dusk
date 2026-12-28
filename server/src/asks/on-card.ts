import { createHash } from 'node:crypto';
import { hashDecisionItem } from '@dusk/shared/decisions';
import type { AskItem, AskRead, InboxCard, NeedsOperatorItem } from '@dusk/shared/types';
import { withoutSecrets } from '../answers/question.js';
import { stripMaskedMarkdownLinks } from '../collectors/t3-sign-in-links.js';
import { extractDecisionProgress, withTheirDays } from '../services/decisions.js';
import { agentsWords, type AgentsWords, type FiledAsk, type PlanRow } from './agents-words.js';
import { allItems, asksOf, laidOn, PLAIN, whatSays, type FoundItem, type LaidReading, type ReadWords } from './laid.js';
import { standingIn } from './places.js';
import { asksForSecret, defaultOfRule, type ReadAsk } from './reading.js';
import { loose, plainWords } from './words.js';

/** For so many cards they are kept, the ones wanted last. */
const MOST_KEPT = 300;
/** Every look at the inbox wants the same of a card, and it takes a millisecond a card. */
function remembered<Asked extends unknown[], Found>(find: (...asked: Asked) => Found): (...asked: Asked) => Found {
  const kept = new Map<string, Found>();
  return (...asked) => {
    const key = JSON.stringify(asked);
    const found = kept.get(key) ?? find(...asked);
    kept.delete(key);
    if (kept.set(key, found).size > MOST_KEPT) kept.delete(kept.keys().next().value!);
    return found;
  };
}
/** The agent's words for the rows of a card. */
const wordsBeside: (...asked: Parameters<typeof agentsWords>) => AgentsWords[] = remembered(agentsWords);
const placesIn = remembered((body: string, items: NeedsOperatorItem[]) => standingIn(body, items).map(({ place, apart }) => ({ place, apart })));
/** The places of items, those that wait before those that have an answer. */
const waitingFirst = (places: Iterable<number>, answered: Record<string, unknown>) =>
  [...places].sort((a, b) => Number(Boolean(answered[a])) - Number(Boolean(answered[b])));
/** For the line above a reply. A plan reads the message without its passwords and codes, and could still name one. */
const privacyOf = (words: string) => withoutSecrets(words, false) !== words && { isPrivate: true as const };
/** The words of the message that a button both shows and sends. */
const buttonsOf = ({ answers }: AskItem) => answers.flatMap(({ label, says }) => (!PLAIN.has(says) && loose(says).text === loose(label).text ? [label] : []));

/**
 * A card as a page shows it: in the words of the plan that read it, with those of the agent that these leave out, and with what only the
 * plan found. Its answers stay kept by the places of `allItems`, which are the same.
 */
export function withReading(card: InboxCard): InboxCard {
  const laid = laidOn(card);
  if (!laid || card.askReading) return card;
  const own = card.items.length;
  const words = [...card.items.map((_, index) => laid.items[index]?.words), ...laid.more.map((one) => one.words)];
  const items = allItems(card).map((item, index) => (item.reading ? { ...item, mark: item.mark ?? laid.items[index].itemHash, ...words[index] } : item));
  // An item with an answer folds to one line, so what the agent wrote above a whole list goes with the first one that waits.
  const read = waitingFirst(items.keys(), extractDecisionProgress(card).items).filter((index) => items[index].reading);
  const filed = (own ? card.items : asksOf(card)).map(({ ask, context }): FiledAsk => ({ ask, context }));
  const rows = read.map((index): PlanRow => {
    const { ask, reading } = items[index];
    return { ask, about: reading!.about, quote: reading!.quote, buttons: buttonsOf(reading!), of: index < own ? index : null };
  });
  wordsBeside(filed, rows, own > 0).forEach(({ context, wrote }, place) => {
    const { [read[place]]: item } = items;
    items[read[place]] = { ...item, context: context || undefined, reading: { ...item.reading!, ...(wrote && { wrote }), ...privacyOf(`${item.ask} ${item.reading!.about}`) } };
  });
  // The words of a plan can change with each reading, so the places go by those of the agent.
  placesIn(stripMaskedMarkdownLinks(card.body), allItems(card)).forEach(({ place, apart }, index) => {
    const { reading } = items[index];
    // Of two that a page words the same, nobody can say which one the person saw.
    const isAlone = reading && !items.some((other, at) => at !== index && other.reading?.quote === reading.quote && other.ask === items[index].ask && (other.context ?? '') === (items[index].context ?? ''));
    if (reading && place !== undefined) items[index] = { ...items[index], reading: { ...reading, place, ...(isAlone && apart && { apart }) } };
  });
  const { id, by, at } = laid;
  const title = laid.title || card.summary;
  const facts = card.metadata.askRead as AskRead | undefined;
  return {
    ...card, items: withTheirDays({ ...card, items }),
    askReading: { id, title, ...privacyOf(title), needsYou: facts?.askMessageId === laid.askMessageId ? facts.needsYou : true, by, at },
  };
}

const marksOf = (items: readonly NeedsOperatorItem[]) => items.map((item) => hashDecisionItem(item));
const wordsOf = ({ ask, context, defaultAction, hasDefault, reversible }: NeedsOperatorItem): ReadWords => ({ ask, context, defaultAction, hasDefault, reversible });

/** What the answer to something that only a plan found is kept by: the words of the message that it was read from. */
const foundMark = ({ reading }: NeedsOperatorItem): string =>
  hashDecisionItem({ ask: reading!.quote, context: `${reading!.nth ?? 1}`, defaultAction: reading!.default?.does ?? '' });

/** What was read of an ask, in the words of the agent alone. */
const inItsWords = (read: NeedsOperatorItem): NeedsOperatorItem =>
  ({ ...read, ask: read.reading!.quote, context: undefined, reading: { ...read.reading!, about: '' } });

/** `due`: the ask of the rules that gives it its time. What a plan read of that lies over it, as over all items. */
function foundItem({ defaultAction, hasDefault, reversible, reading }: NeedsOperatorItem, after: number, mark: string, due?: NeedsOperatorItem): FoundItem {
  const { number, quote } = reading!;
  const { deadlinePkt = null, deadlineAt = null } = due ?? {};
  return { ...(number !== null && { itemNumber: number }), ask: quote, defaultAction, hasDefault, reversible, deadlinePkt, deadlineAt, reading: reading!, mark, after };
}

/** What of an item the person acts by. A plan words the rest anew each time that it reads the same. */
const substanceOf = ({ reading }: Pick<NeedsOperatorItem, 'reading'>): string => {
  const { kind, number, sharesNumber, nth, quote, open, answers, default: agent, brings, missing } = reading!;
  return JSON.stringify([kind, number, sharesNumber, nth, quote, open, answers, agent, brings, missing]);
};

/** Whether a card shows the default that was read of an item. It can be for another ask now, or for this one again. */
const showsDefault = ({ reading }: NeedsOperatorItem, item: NeedsOperatorItem): boolean => (!item.reading && !item.hasDefault) ||
  loose(reading!.default?.does ?? '').text === loose((item.reading ? item.reading.default : defaultOfRule(item))?.does ?? '').text;

/** Whether a reading says no more of an item than the card does without it. */
const saysNoMore = (read: NeedsOperatorItem, item: NeedsOperatorItem): boolean => {
  const { ask, reading } = read;
  const { kind, number, sharesNumber, nth, answers, brings, missing } = reading!;
  // An answer to one of two that are called the same has to say which. What the plan said nothing about has no number either.
  return kind === 'ask' && showsDefault(read, item) && (number === null || number === item.itemNumber) && !sharesNumber && !nth && !answers.length && !brings.length && !missing &&
    loose(plainWords(ask)).text === loose(plainWords(item.ask)).text;
};

/**
 * What was read of a card, for what is filed for it now. It stays while the message says all of that. After that it goes, unless the
 * card would close without it: all else there has an answer, and nobody has answered what only the plan found.
 */
export function keptReading(card: Pick<InboxCard, 'askMessageId' | 'items' | 'metadata' | 'body'>, { items, body }: Pick<InboxCard, 'items' | 'body'>): LaidReading | undefined {
  const laid = laidOn(card);
  if (!laid || card.body === body || [...Object.values(laid.items), ...laid.more.map(({ item }) => item)].every(whatSays(body))) return laid;
  const { items: answered } = extractDecisionProgress(card);
  const { items: without } = extractDecisionProgress({ ...card, items, metadata: { ...card.metadata, askReading: undefined } }, card.items);
  const isOpen = laid.more.some((_, at) => !answered[card.items.length + at]);
  return isOpen && items.length > 0 && items.every((_, index) => without[index]) ? laid : undefined;
}

/**
 * What a card shows of a new reading, and that reading by the places of the items that the card has with it. An item that has an
 * answer stays as it was, and so does one in which nothing changed that the person acts by. An ask for a password or a key keeps the
 * words of the agent, and what the agent asks in a later message belongs to the card of that one. `isTouched`: the person wrote about
 * the card before, and what they said of the whole of it fits no part.
 */
export function lay(card: InboxCard, reading: ReadAsk, { by, at, isTouched = false }: Pick<LaidReading, 'by' | 'at'> & { isTouched?: boolean }): { askReading: LaidReading | undefined; reading: ReadAsk } {
  const { items: own } = card;
  const all = allItems(card);
  const before = laidOn(card);
  const { items: answered, revisions } = extractDecisionProgress(card);
  // A card without items asks what its summary says.
  const rules = asksOf(card);
  const asks = all.length ? all : rules;
  const [marks, ruleMarks] = [asks, rules].map(marksOf);
  const guesses = reading.marks ?? (reading.ofRules.length === marks.length ? marks : ruleMarks);
  const found = before?.more.map(({ item }) => item) ?? [];
  const isSameAsk = (one: AskItem, other: AskItem) => one.quote === other.quote && one.nth === other.nth;
  // The words of a default are in a mark. What a plan found before keeps its mark, and so its answer, when that goes to another ask or comes back.
  const foundMarks = reading.items.map((item) => {
    const mark = foundMark(item);
    return (found.some((one) => one.mark === mark) ? undefined : found.find((one) => isSameAsk(one.reading!, item.reading!)))?.mark ?? mark;
  });
  const says = whatSays(card.body);
  const isHere = (place: number) => reading.askedIn[place] === card.askMessageId && says({ reading: reading.items[place].reading });
  const isSecret = (place: number) => asksForSecret(reading.items[place].reading!.quote);
  const areSecret = rules.some(({ ask }) => asksForSecret(ask));

  // What was read for each item, and the one item that shows each of these. One that waits comes before one that has an answer, since
  // what is left of an ask in two parts is the other part, and before that comes the item that has nothing else to show.
  const meant = marks.map((mark) => reading.ofRules[guesses.indexOf(mark)] ?? []);
  const homes = new Map<number, number>();
  for (let index = own.length; index < all.length; index += 1) if (foundMarks.includes(marks[index])) homes.set(foundMarks.indexOf(marks[index]), index);
  // An answer may have arrived since the reading began. A quote that still includes that part
  // cannot replace a different part of the same sentence.
  for (const index of all.keys()) {
    const part = all[index].reading?.quote;
    if (!answered[index] || !part) continue;
    for (const place of meant[index]) {
      if (!homes.has(place) && isHere(place) && loose(reading.items[place].reading!.quote).text.includes(loose(part).text)) homes.set(place, index);
    }
  }
  for (const index of waitingFirst(all.keys(), answered)) {
    if ([...homes.values()].includes(index)) continue;
    const free = meant[index].filter((place) => !homes.has(place));
    const place = free.find((one) => !meant.some((places, other) => other !== index && places.includes(one))) ?? free[0];
    if (place !== undefined) homes.set(place, index);
  }
  const placeOf = (index: number) => [...homes].find(([, home]) => home === index)?.[0];
  /** The ask of the rules whose time goes with this one. Of several parts it is the ones that have a time, or all where none has. */
  const dueBy = (place: number) => asks.filter(({ deadlineAt }, index) => {
    const timed = meant[index].filter((one) => reading.items[one].deadlineAt);
    return deadlineAt && (timed.length ? timed : meant[index]).includes(place);
  }).sort((a, b) => Date.parse(a.deadlineAt!) - Date.parse(b.deadlineAt!))[0];

  /** The place of what an item gets that it did not have. Without one it stays as it was. */
  const news = (index: number, had: Pick<NeedsOperatorItem, 'reading'> | undefined): number | undefined => {
    const place = placeOf(index);
    if (place === undefined || answered[index] || !isHere(place) || isSecret(place) || asksForSecret(asks[index].ask)) return undefined;
    const read = reading.items[place];
    // A fallback to the entire line cannot undo an earlier split.
    if (had?.reading && read.ask === asks[index].ask && had.reading.quote !== read.reading!.quote &&
      loose(read.reading!.quote).text.includes(loose(had.reading.quote).text)) return undefined;
    return (meant[index].length < 2 && saysNoMore(read, asks[index])) || (had && substanceOf(had) === substanceOf(read)) ? undefined : place;
  };
  const items: LaidReading['items'] = {};
  own.forEach((_, index) => {
    const had = before?.items[index]?.itemHash === marks[index] ? before.items[index] : undefined;
    const place = news(index, had);
    const laid = place === undefined ? had : { itemHash: marks[index], words: wordsOf(reading.items[place]), reading: reading.items[place].reading! };
    if (laid) items[index] = laid;
  });
  const more = (before?.more ?? []).flatMap((had, at): LaidReading['more'] => {
    const index = own.length + at;
    const place = news(index, had.item);
    if (place !== undefined) return [{ item: foundItem(reading.items[place], had.item.after, had.item.mark, dueBy(place)), words: wordsOf(reading.items[place]) }];
    // An item that waits says it only when that one got the place which both mean, or when its words hold these.
    const isSaidAt = (one: number) => {
      const home = homes.get(one)!;
      const { ask, reading: shown } = all[home];
      return !answered[home] && (news(home, shown && all[home]) === one || loose(shown?.quote ?? plainWords(ask)).text.includes(loose(had.item.ask).text));
    };
    // It never was an ask, or another item says it by now. What the person did something with stays.
    const isSaid = meant[index].length > 0 && placeOf(index) === undefined && meant[index].every(isSaidAt);
    const isOver = isSaid || reading.gone.some(({ rule, settledBy }) => guesses[rule] === marks[index] && !settledBy);
    return isOver && !answered[index] && !revisions[index] ? [] : [had];
  });

  const others = reading.items.flatMap((_, place) => (homes.has(place) || !isHere(place) ? [] : [place]));
  // With one item the card asks for the same as it does without, so what the person wrote about it counts for that. This can also be
  // what is left once a reading took back the parts that an earlier one found in it.
  const isWhole = !own.length && !more.length && others.length === 1 && Boolean(reading.ofRules[guesses.indexOf(ruleMarks[0])]?.includes(others[0]));
  // Where a card has no items, the page shows these in place of its message, so none may be missing.
  const isShown = isWhole ? !(isSecret(others[0]) || areSecret || saysNoMore(reading.items[others[0]], rules[0]))
    : all.length > 0 || !(others.some(isSecret) || areSecret || isTouched);
  for (const place of isShown ? others : []) {
    const read = isSecret(place) ? inItsWords(reading.items[place]) : reading.items[place];
    const part = all.length ? meant.findIndex((places) => places.includes(place)) : -1;
    // An item in the words of the rules, or with an answer, says all that was read of it.
    if (part >= 0 && part < own.length && (!items[part] || answered[part])) continue;
    const above = [...homes].filter(([other, home]) => other < place && home < own.length).map(([, home]) => home);
    more.push({ item: foundItem(read, part < 0 ? Math.max(-1, ...above) : asks[part].after ?? part, isWhole ? ruleMarks[0] : foundMarks[place], dueBy(place)), words: wordsOf(read) });
  }

  const { title } = reading;
  const isLike = <Part>(now: readonly Part[], then: readonly Part[]) => now.length === then.length && now.every((one, index) => one === then[index]);
  const isSame = before !== undefined && Boolean(before.title) === Boolean(title) && isLike(more, before.more) && isLike(Object.values(items), Object.values(before.items));
  const id = createHash('sha1').update(JSON.stringify([title, items, more])).digest('hex').slice(0, 16);
  const isAny = title !== '' || more.length > 0 || Object.keys(items).length > 0;
  const askReading = isSame ? before : isAny ? { askMessageId: card.askMessageId ?? null, id, title, by, at, items, more } : undefined;
  const shown = allItems({ ...card, metadata: { askReading } });
  return { askReading, reading: byItems(shown.length ? shown : rules, reading, guesses, foundMarks) };
}

/** A reading by the places of these items, in place of the asks that went with the question. */
function byItems(items: readonly NeedsOperatorItem[], reading: ReadAsk, guesses: readonly string[], foundMarks: readonly string[]): ReadAsk {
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
