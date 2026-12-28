import type { NeedsOperatorItem } from '@dusk/shared/types';
import { stripMaskedMarkdownLinks } from '../collectors/t3-sign-in-links.js';
import { numberAt } from './reading.js';
import { loose, sentencesOf, wholePlacesIn, type Span } from './words.js';

/** The agent's words that an item was made of. */
export const agentsWordsOf = ({ ask, reading }: Pick<NeedsOperatorItem, 'ask' | 'reading'>): string => stripMaskedMarkdownLinks(reading?.quote ?? ask);

/** Where the words of a question stand in its message. */
export interface Standing {
  spots: Span[];
  /** The place of this question itself, where that is certain. */
  own?: Span;
  /** What a page brings back with an answer: which of the `spots` it is, from 1 on, or 0 where nobody can say. Missing when the words stand once and are of one question. */
  place?: number;
  /** With a `place` of 0: what tells this question from the others with its words, as its number, its order and how many there are. */
  apart?: string;
}

/** The number that the agent gave the sentence in which these words stand. */
function numberOf(body: string, { start }: Span): number | null {
  const from = body.lastIndexOf('\n', start - 1) + 1;
  const end = body.indexOf('\n', start);
  const sentence = sentencesOf(body.slice(from, end < 0 ? body.length : end)).find((one) => from + one.start <= start && start < from + one.end);
  return sentence ? numberAt(body, from + sentence.start, from + sentence.end) : null;
}

/** The same for many places. Questions can share one, and each look cuts a whole line into sentences. */
export function numbersIn(body: string): (spot: Span) => number | null {
  const found = new Map<number, number | null>();
  return (spot) => {
    const number = found.has(spot.start) ? found.get(spot.start)! : numberOf(body, spot);
    found.set(spot.start, number);
    return number;
  };
}

/**
 * Where each question stands in `body`. Words that stand more than once are told apart by the number of their question, and by `nth`
 * where several have that number too. That is certain only while each of these places is a question here: a plan that finds one more
 * of them counts anew.
 */
export function standingIn(body: string, items: readonly NeedsOperatorItem[]): Standing[] {
  const text = loose(body);
  const words = items.map((item) => loose(agentsWordsOf(item)).text);
  const numberAtSpot = numbersIn(body);
  return items.map((item, index) => {
    const spots = [...wholePlacesIn(body, text, agentsWordsOf(item))];
    const alike = items.filter((_, at) => words[at] === words[index]);
    if (spots.length < 2 && alike.length === 1) return { spots, own: spots[0] };
    const given = (one: NeedsOperatorItem) => (one.reading ? one.reading.number : one.itemNumber ?? null);
    const there = spots.filter((spot) => numberAtSpot(spot) === given(item));
    const same = alike.filter((one) => given(one) === given(item));
    const nths = same.map(({ reading }) => reading?.nth).sort((a, b) => (a ?? 0) - (b ?? 0));
    const isCertain = spots.length > 1 && same.length === there.length && (same.length === 1 || nths.every((nth, at) => nth === at + 1));
    const own = isCertain ? there[same.length === 1 ? 0 : item.reading!.nth! - 1] : undefined;
    if (own) return { spots, own, place: spots.indexOf(own) + 1 };
    return { spots, place: 0, apart: [given(item) ?? '', item.reading?.nth ?? '', alike.length].join('/') };
  });
}
