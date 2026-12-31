/**
 * Finds and words what stands in a Flow list. The page, the cards in Needs you and the message to the agent all go by this,
 * so that they never say two things about one entry. The server hands on a clean list, and nothing here checks it again.
 */

import {
  FLOW_ANSWER_STANDS_MS, FLOW_STATES, type FlowAnswer, type FlowAnswerRequest, type FlowAsk, type FlowChange, type FlowEntry, type FlowGroup,
  type FlowList, type FlowPoint, type FlowPointState, type FlowProduct, type FlowQuestion, type FlowStandardQuestion,
} from './contracts/flow.js';
import { sha256Hex } from './decisions.js';

/** What the card of a question carries for its row, so that no list has to be there for it. A card from an earlier server has only the ID. */
export interface OnFlowCard { flowAsk: string; flowPlace?: string; flowTitle?: string; flowSince?: string }
export function isFlowCard(card: { metadata?: Record<string, unknown> }): card is { metadata: Record<string, unknown> & OnFlowCard } {
  return typeof card.metadata?.flowAsk === 'string';
}

export const STATE_WORDS: Record<FlowPointState, string> = {
  proven: 'Proven', built: 'Built', being_built: 'Being built', waiting: 'Waiting', stuck: 'Stuck', not_started: 'Not started',
};
/** The same words beside the colors, where they also have to say what sets "built" apart from "proven". */
export const LEGEND_WORDS: Record<FlowPointState, string> = { ...STATE_WORDS, built: 'Built, not proven' };
/** What each color means for somebody who opens one of its points. */
export const STATE_MEANS: Record<Exclude<FlowPointState, 'stuck'>, string> = {
  proven: 'It works, and that has been checked.', built: 'Nobody has checked yet that it works.', being_built: 'An agent is at work on it.',
  waiting: 'Something else has to come first.', not_started: 'No agent has begun with it.',
};

/** A point with its place found. */
export interface Point extends FlowPoint {
  product: string;
  /** The line it is counted in: its part, or the last line of its product. */
  line: string;
  /** The step it has reached. What is stuck stands on the way from this one to the next. Null when nobody knows. */
  step: string | null;
}
/** A question about a whole product or a whole part, as a row of its own. Its ID and its title are the question's. */
export interface WholeAsk extends FlowEntry {
  ask: FlowAsk;
  /** The product, by its ID. */
  about: string;
  /** The line of the part that it is about, when it is not about all of the product. */
  ofPart?: string;
}
export type Entry = Point | FlowChange | WholeAsk;

export interface Line {
  /** Apart from every other line, also from a part of another product. */
  id: string;
  name: string;
  points: Point[];
  /** Not so for the last line of a product, which holds what belongs to no part. */
  linked: boolean;
  questions: WholeAsk[];
}
export interface PlacedProduct extends FlowProduct { lines: Line[]; points: Point[]; questions: WholeAsk[] }
export interface PlacedGroup extends FlowGroup { changes: FlowChange[] }

/** A list with the place of each entry found once, so that everybody after that only counts. */
export interface PlacedList {
  from?: string;
  changesMade?: string;
  threads: FlowList['threads'];
  products: PlacedProduct[];
  points: Point[];
  groups: PlacedGroup[];
  changes: FlowChange[];
  /** The points and the changes, by their ID. */
  entries: ReadonlyMap<string, Point | FlowChange>;
  /** Where each question of an agent stands, by the ID of the question. */
  asks: ReadonlyMap<string, Entry>;
  /** Every line of every product, by its ID. */
  lines: ReadonlyMap<string, { product: PlacedProduct; line: Line }>;
  /** The questions that stand on each entry with their reason. */
  standard: ReadonlyMap<string, FlowStandardQuestion>;
}

export const NOT_LINKED = 'Not linked to a part';
export const isWholeAsk = (entry: Entry): entry is WholeAsk => 'about' in entry;
export const isPoint = (entry: Entry): entry is Point => 'line' in entry;
export const hasGivenUp = (entry: Entry): boolean => 'gaveUp' in entry && entry.gaveUp === true;

export function placeList(list: FlowList): PlacedList {
  const entries = new Map<string, Point | FlowChange>();
  const asks = new Map<string, Entry>();
  const lines = new Map<string, { product: PlacedProduct; line: Line }>();
  const wholes = (of: readonly FlowAsk[] = [], about: string, ofPart?: string) => of.map((ask): WholeAsk => {
    const one: WholeAsk = { id: ask.id, title: ask.question, ask, about, ...(ofPart && { ofPart }) };
    asks.set(ask.id, one);
    return one;
  });
  const take = <One extends Point | FlowChange>(one: One) => {
    entries.set(one.id, one);
    if (one.ask) asks.set(one.ask.id, one);
    return one;
  };

  const products = list.products.map((one): PlacedProduct => {
    const product: PlacedProduct = { ...one, questions: wholes(one.asks, one.id), points: [], lines: [] };
    for (const { id, name, asks: own } of one.parts) {
      const line: Line = { id: `part:${id}`, name, points: [], linked: true, questions: wholes(own, one.id, `part:${id}`) };
      product.lines.push(line);
      lines.set(line.id, { product, line });
    }
    return product;
  });
  /** The last line of a product. It is there only when a point stands in it. */
  const restOf = (id: string) => {
    const known = lines.get(`rest:${id}`);
    if (known) return known;
    const product = products.find((one) => one.id === id)!;
    const place = { product, line: { id: `rest:${id}`, name: NOT_LINKED, points: [], linked: false, questions: [] } satisfies Line };
    product.lines.push(place.line);
    lines.set(place.line.id, place);
    return place;
  };
  const points = list.points.map((one) => {
    const { product, line } = one.part === undefined ? restOf(one.product!) : lines.get(`part:${one.part}`)!;
    // What has not been begun stands at the first step. Nothing is stuck behind the last one
    const at = one.at ?? (one.state === 'not_started' ? product.steps[0] : undefined);
    const point = take<Point>({ ...one, product: product.id, line: line.id, step: at === undefined || (one.state === 'stuck' && at === product.steps.at(-1)) ? null : at });
    product.points.push(point);
    line.points.push(point);
    return point;
  });
  const groups = list.groups.map((group): PlacedGroup => ({ ...group, changes: [] }));
  const byGroup = new Map(groups.map((group) => [group.id, group]));
  for (const one of list.changes) byGroup.get(one.group)!.changes.push(take(one));

  const standard = new Map<string, FlowStandardQuestion>();
  for (const one of list.questions) if (!standard.has(one.reason)) standard.set(one.reason, one);
  const { from, changesMade, threads, changes } = list;
  return { from, changesMade, threads, products, points, groups, changes, entries, asks, lines, standard };
}

/** Prepare long titles once per list. Which questions have open cards can change between searches. */
export function pointSearch({ points }: PlacedList) {
  const index = points.map((point) => ({
    point, id: point.id.toLowerCase(), number: point.number?.toLowerCase(), title: point.title.toLowerCase(),
  }));
  return (text: string, openQuestions?: ReadonlySet<string>): Point[] => {
    const query = text.trim().toLowerCase();
    if (!query) return [];
    const words = query.split(/\s+/u);
    const exact: Point[] = [];
    const byIdOrNumber: Point[] = [];
    const byTitle: Point[] = [];
    const rest: Point[] = [];
    for (const { point, id, number, title } of index) {
      if (point.ask && openQuestions?.has(point.ask.id)) continue;
      if (id === query || number === query) exact.push(point);
      else if (id.startsWith(query) || number?.startsWith(query)) byIdOrNumber.push(point);
      else if (title.startsWith(query)) byTitle.push(point);
      else if (words.every((word) => id.includes(word) || number?.includes(word) || title.includes(word))) rest.push(point);
    }
    return exact.concat(byIdOrNumber, byTitle, rest);
  };
}

/** What the person sees asked there: the question of an agent, else the one that stands on every entry with this reason. */
export const questionOf = (entry: Entry, { standard }: PlacedList): FlowQuestion | null => entry.ask ?? (entry.why?.reason ? standard.get(entry.why.reason) : undefined) ?? null;

/** Who gets what the person writes there. Null when the list names no thread. */
export function threadOf(entry: Entry, list: PlacedList): { name: string; id: string } | null {
  const to = questionOf(entry, list)?.to;
  return list.threads.find(({ name }) => name === to) ?? list.threads[0] ?? null;
}

/** What an answer was for, even when the program keeps a question's ID while changing its wording. */
export function asRead(question: FlowQuestion | null, thread: PlacedList['threads'][number] | null): string {
  return sha256Hex(JSON.stringify([
    question?.question, question?.advice, question?.answers.map(({ label, recommended }) => [label, !!recommended]),
    thread?.name, thread?.id,
  ]));
}

/** The name of the part, for a list in which the product is known. */
export const partOf = (entry: Entry, { lines }: PlacedList): string => (isPoint(entry) ? lines.get(entry.line)!.line.name : '');

/** What a question about a whole is about: its product, or its product and its part. */
export const wholeOf = ({ about, ofPart }: WholeAsk, { products, lines }: PlacedList): string =>
  [products.find(({ id }) => id === about)!.name, ofPart && lines.get(ofPart)!.line.name].filter(Boolean).join(', ');

/** What stands under the name of an entry: its product and its part, or its group. */
export function placeOf(entry: Entry, { lines, groups }: PlacedList): string {
  if (isWholeAsk(entry)) return `A question about the whole ${entry.ofPart ? 'part' : 'product'}`;
  if (!isPoint(entry)) return groups.find(({ id }) => id === entry.group)!.name;
  const { product, line } = lines.get(entry.line)!;
  return `${product.name}, ${line.linked ? line.name : NOT_LINKED.toLowerCase()}`;
}

/** What an answer is known by. A question and an entry can have the same ID, and are two things all the same. */
export const answerKey = ({ ask, entry }: Pick<FlowAnswer, 'ask' | 'entry'>): string => (ask === undefined ? `entry:${entry}` : `ask:${ask}`);
/** What an answer to this entry is known by: its question, and without one the entry itself. */
export const keyOf = ({ id, ask }: Entry): string => answerKey(ask ? { ask: ask.id } : { entry: id });
export const isAnswered = (answered: { has(key: string): boolean }, entry: Entry): boolean => answered.has(keyOf(entry));

/** Whether an answer still stands, so that its question counts as answered. */
export const answerStands = ({ state, at }: FlowAnswer, nowMs: number): boolean => state !== 'back' && nowMs - Date.parse(at) < FLOW_ANSWER_STANDS_MS;

/** What an answer belongs to, by the ID of the question or of the entry. Null when that is not in the list any more. That is also so
    for an entry where an agent has asked since, or whose reason is another one now: the person has not seen that question. */
export function answerPlace(list: PlacedList, of: Pick<FlowAnswerRequest, 'ask' | 'entry' | 'reason'>): {
  /** The question of an agent. Null for a standard question and for words alone. */
  ask: FlowAsk | null;
  /** What the person sees asked there: the agent's question, else the standard one for its reason, else nothing. */
  question: FlowQuestion | null;
  /** The point or the change. Null for a question about a product or a part. */
  entry: FlowEntry | null;
  /** As the first line of the message names it: "cart-2 (3.2)", "Web shop, Cart and checkout" or "Web shop". */
  about: string;
  /** Who gets the answer. Null when the list names no thread. */
  thread: { name: string; id: string } | null;
} | null {
  const entry = of.ask === undefined ? list.entries.get(of.entry ?? '') : list.asks.get(of.ask);
  if (!entry || (of.ask === undefined && (entry.ask || entry.why?.reason !== of.reason))) return null;
  const whole = isWholeAsk(entry);
  return {
    ask: entry.ask ?? null, question: questionOf(entry, list), entry: whole ? null : entry, thread: threadOf(entry, list),
    about: whole ? wholeOf(entry, list) : entry.number ? `${entry.id} (${entry.number})` : entry.id,
  };
}

/** A time of the list. A day alone begins at midnight where this runs, not in London, or it is the day before in California. */
export const momentOf = (at: string): number => Date.parse(/^\d{4}-\d\d-\d\d$/.test(at) ? `${at}T00:00` : at);

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export const inNumbers = (count: number): string => count.toLocaleString('en');

/** For how long, as a row says it. */
export function forWords(since: string, nowMs: number): string {
  const ms = Math.max(0, nowMs - momentOf(since));
  const [count, unit] = ms < DAY ? [Math.max(1, Math.floor(ms / HOUR)), 'hour'] : [Math.floor(ms / DAY), 'day'];
  return `${count} ${unit}${count === 1 ? '' : 's'}`;
}

/** How long ago the list was written. */
export function madeWords(made: string, nowMs: number): string {
  const minutes = Math.max(0, Math.floor((nowMs - momentOf(made)) / 60_000));
  if (minutes === 0) return 'just now';
  if (minutes < 60) return minutes === 1 ? '1 minute ago' : `${minutes} minutes ago`;
  return `${forWords(made, nowMs)} ago`;
}

/** The day of a list, such as "December 29". */
export const dayWords = (at: string): string => new Date(momentOf(at)).toLocaleDateString('en-US', { month: 'long', day: 'numeric' });

/** What a link leads to, by its address. */
export function linkWords(link: string): string {
  const [, kind, number] = /\/(pull|issues)\/(\d+)/.exec(link) ?? [];
  return kind ? `${kind === 'pull' ? 'Pull request' : 'Issue'} ${number}` : 'Open its page';
}

/** Where something is stuck that has reached this step. A step has the name that the list gives it, so it stands in marks. */
export const onTheWay = (steps: readonly string[], at: string): string => `on the way to “${steps[steps.indexOf(at) + 1]}”`;

/** The points of each state, in the order of the bar. A state without any is left out. */
export function tally(points: readonly Point[]): { state: FlowPointState; points: Point[] }[] {
  const by = new Map<FlowPointState, Point[]>(FLOW_STATES.map((state) => [state, []]));
  for (const point of points) by.get(point.state)!.push(point);
  return [...by].map(([state, those]) => ({ state, points: those })).filter(({ points: those }) => those.length > 0);
}

/** The time that a row shows and that gives it its turn: of a question when it was asked, else when the entry last moved. */
export const sinceOf = ({ ask, since }: Entry): string | undefined => (ask ? ask.since : since);
const byAge = (a: Entry, b: Entry) => {
  const [first, second] = [a, b].map((one) => momentOf(sinceOf(one) ?? '') || Infinity);
  return first === second ? 0 : first - second;
};
const byAskId = (a: Entry, b: Entry) => (a.ask && b.ask ? a.ask.id.localeCompare(b.ask.id, 'en', { numeric: true }) : 0);
/** Questions, the longest asked first, then those without a time by their ID. Nothing here looks at their text, which changes. */
export const askedFirst = (entries: Iterable<Entry>): Entry[] => [...entries].filter(({ ask }) => ask).sort((a, b) => byAge(a, b) || byAskId(a, b));
/** In a list, what is asked about the whole comes first, then the other questions, then what has been there the longest, then what has no date, as the list has it. */
export const inTurn = <One extends Entry>(entries: readonly One[]): One[] => {
  const rank = (one: Entry) => (isWholeAsk(one) ? 0 : one.ask ? 1 : 2);
  return [...entries].sort((a, b) => rank(a) - rank(b) || byAge(a, b) || byAskId(a, b));
};

const NEEDS_ANSWER = 'Needs your answer';
export const NO_REASON = 'No reason given';
/** By what a list is narrowed. While a point has a question of an agent, that one is the reason, whatever else is wrong. An open change keeps the
    reason of the list, because that says how much work it is. */
export const reasonOf = (entry: Entry): string => (entry.ask && (isPoint(entry) || isWholeAsk(entry)) ? NEEDS_ANSWER : entry.why?.reason || NO_REASON);

/** The reasons: first what needs the person, then the most frequent one, and last what has none. A question with an answer counts no more. */
export function reasonsOf(entries: readonly Entry[], answered: { has(key: string): boolean }): { reason: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    const reason = reasonOf(entry);
    counts.set(reason, (counts.get(reason) ?? 0) + (reason === NEEDS_ANSWER && isAnswered(answered, entry) ? 0 : 1));
  }
  const rank = (reason: string) => (reason === NEEDS_ANSWER ? 0 : reason === NO_REASON ? 2 : 1);
  return [...counts].map(([reason, count]) => ({ reason, count })).sort((a, b) => rank(a.reason) - rank(b.reason) || b.count - a.count);
}

/** The answers of a question in one line, for its row. */
export const answersWords = ({ ask }: Entry): string => ask?.answers.map(({ label }) => label).join(' / ') ?? '';
/** What is longer than this hides what it says. A title then stands in full at the end of the card, and a question has what it asks on top. */
export const LONG_TEXT = 160;

/** The number of a point, unless its title begins with it already. A title such as "3 days to pay" does not begin with the number 3. */
export function numberOf({ number, title }: Entry): string | undefined {
  if (!number || !title.startsWith(number)) return number;
  const after = title.slice(number.length);
  return (/^\d+$/.test(number) ? /^[.):]\s/.test(after) : !/^([.,:]?[\p{L}\p{N}]|[-%])/u.test(after)) ? undefined : number;
}

/** Of a long question, the first sentence with a question mark stands on its own, and the rest under it in its order. */
export function askedIn(question: string): { asks: string; rest: string } {
  if (question.length <= LONG_TEXT) return { asks: question, rest: '' };
  // After "Dr." and a letter alone, as in "z. B.", the sentence goes on
  const asks = question.split(/(?<=[.?!])(?<!(?<!\p{L})(?:\p{L}|Dr|Mr|Mrs|Ms|Prof|St|vs|etc)\.)\s+(?=[\p{Lu}"“])|(?<=[?!])\s+(?=\p{N})|(?<=[.?!])\s*\n\s*/u)
    .find((one) => one.endsWith('?') && one.length <= LONG_TEXT);
  if (!asks) return { asks: question, rest: '' };
  const [before, after] = [question.slice(0, question.indexOf(asks)), question.slice(question.indexOf(asks) + asks.length)];
  // An empty line on either side stays one
  return { asks, rest: (/^\s*\n/.test(after) ? before.trimEnd() + after : before + after.trimStart()).trim() };
}

/** What a question asks and the rest of it. One about a whole part begins with what it asks and then names points, fewer and fewer of them, so
    its first sentence stands on its own however short the text gets. The title of a point stands above its question already. */
export function wordsOf(entry: Entry, { question }: FlowQuestion): { asks: string; rest: string } {
  const at = isWholeAsk(entry) && entry.ofPart ? question.search(/\?\s/) : -1;
  if (at >= 0 && at < LONG_TEXT) return { asks: question.slice(0, at + 1), rest: question.slice(at + 1).trim() };
  return askedIn(question.replace(` (${entry.title})`, ''));
}
/** The title of an entry in a row: for a question about a part what it asks. */
export const titleOf = (entry: Entry): string => (isWholeAsk(entry) && entry.ofPart ? wordsOf(entry, entry.ask).asks : entry.title);

/** The points that a text names by their whole ID. Those behind a colon stay together under the words before it, all others come last.
    In `text`, more than three in a row are only "…", because the list has them all. */
export function namedIn(text: string, entry: Entry, { entries }: PlacedList): { text: string; groups: { words: string; points: Point[] }[] } {
  const runs: { from: number; to: number; points: Point[] }[] = [];
  for (const { 0: found, index } of text.matchAll(/[^\s,;()[\]`"“”„'‘’«»*]+/g)) {
    // A word such as "checkout" can be an ID as well, and says nothing of that point
    if (!/\d/.test(found)) continue;
    const id = entries.has(found) ? found : found.replace(/[.:?!]+$/, '');
    const point = entries.get(id);
    if (!point || !isPoint(point)) continue;
    const last = runs.at(-1);
    if (last && /^[\s,;]+(and |or )?$/.test(text.slice(last.to, index))) {
      last.to = index + id.length;
      last.points.push(point);
    } else runs.push({ from: index, to: index + id.length, points: [point] });
  }
  const groups = new Map<string, Set<Point>>();
  let short = '', at = 0, words = '';
  for (const { from, to, points } of runs) {
    const before = text.slice(at, from);
    // The words can name a point themselves. And they hold to the end of their sentence, also behind something that is no point
    if (/:\s*$/.test(before)) words = text.slice(words ? at : 0, from).trim().slice(0, -1).split(/(?<=[.?!])\s+/).at(-1)!.replace(/^[^\p{L}\p{N}]+/u, '');
    else if (/[.?!:]\s/.test(text.slice(at && at - 1, from))) words = '';
    groups.set(words, new Set([...(groups.get(words) ?? []), ...points]));
    const cut = points.length > 3;
    // A line never breaks inside an ID such as "cart-12": a sign without width stands behind each hyphen
    short += cut ? `${before.trimEnd()}\u00a0…` : before + text.slice(from, to).replace(/-(?=\S)/g, '-\u2060');
    at = cut && text[to] === '.' ? to + 1 : to;
  }
  const under = new Set([...groups].flatMap(([words, points]) => (words ? [...points] : [])));
  return {
    text: short + text.slice(at),
    groups: [...groups].map(([words, points]) => ({ words, points: [...points].filter((point) => words || (point !== entry && !under.has(point))) }))
      .filter(({ points }) => points.length > 0).sort((a, b) => Number(!a.words) - Number(!b.words)),
  };
}
