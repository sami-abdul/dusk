import { proposedDefaultAction } from '@dusk/shared/decision-policy';
import { quotedAnswer } from '@dusk/shared/decisions';
import { lineThatMovesIt, movesAway, MOVES_IT, movesItem, namesDay, numberedAnswer } from '@dusk/shared/moves';
import { allItems } from '../asks/laid.js';
import { parseDeadlineToIso } from '../collectors/deadlines.js';
import { isExplicitAuthCompletion, isGeneralFollowUp } from '../collectors/t3.js';
import { personClock, personToday } from '../person-time.js';
import { DEFERS, extractDecisionProgress, hashDecisionItem, heldUntil, isDecisionItemSensitive, isHold, type DecisionRequestPayload } from '../services/decisions.js';
import type { InboxCard } from '../types.js';
import { itemsOf, laterDay, ownWords, safeWords, saysAll, type AskItem } from './question.js';

/** Another number begins further on in the line, as in "1. yes 2. no". The day in "Move to Dec 31." does not. */
const ANOTHER = /(?:^|\s)\d{1,3}[.):](?=\s+\S|[a-z])/i;
/** More than this in one line is no plain answer. */
const LONGEST = 200;

const anyOf = (...words: string[]) => new RegExp(`(?<![\\w'])(?:${words.join('|')})(?![\\w'])`, 'i');
/** What a person writes who puts it off, has not decided, wants to know or do something first, or points at something else. */
const DOUBT = anyOf(
  "later|tomorrow|tonight|soon|yet|still|wait(?:ing)?|hold|paused?|defer(?:red)?|postponed?|pending|open|tbd|todo|skip|park|snooze|remind|for now|in a (?:bit|moment|minute|while)|not (?:now|today|sure|done|ready|decided|working|possible)",
  "unsure|maybe|perhaps|probably|might|depends?|idk|know|think|thinking|unclear|either|whatever|hmm+|noted|interesting|no (?:idea|clue)|good (?:question|point)|n/a",
  "i'?ll|we'?ll|(?:i|we) (?:will|need|want|have to|would|should|might)|i'?m|i am|we are|let me|going to|gonna|will do|ask|tell|show|explain|check|look(?:ing)?|send me|needs?|questions?|which|what|why|how|who|where",
  "if|when|once|until|till|unless|after|before|first|but|except|same|ditto|above|below|see|like",
  "haven'?t|hasn'?t|isn'?t|didn'?t|can'?t|cannot|could not|couldn'?t|won'?t|wasn'?t|doesn'?t|broken|fail(?:s|ed|ing)?|errors?|wrong|problems?|issues?",
  'morgen|nachher|spaeter|warte[nt]?|vielleicht|weiss|domani|dopo|forse|demain|plus tard|peut|luego|espera|depois|talvez|baad|kal|pata',
);
/** No question, nothing left out by dots, and only letters that the words above are written with. */
const UNCLEAR = /[?\u061f\u2026]|\.\.|(?![a-z])\p{L}/iu;
const THANKS = /^(?:thanks|thank you|thx)[\s.!]*$/i;
/** Agrees, and says nothing else. To something that the person has to do themselves it is no more than a plan. */
const AGREES = /^(?:(?:ok(?:ay)?|yes|yep|yeah|yup|sure|fine|good|great|perfect|agreed|approved?|accept(?:ed)?|go(?: ahead)?|do it|proceed|please(?: do)?|sounds good|all good|right|correct|no|nope)[\s,.!]*)+$/i;
export const ASKS_LEAVE = /\b(?:may|shall|should|can|could) (?:i|we)\b.*\?/i;
const ASKS_THEM = /\b(?:can|could|would|will) you\b|\bplease\b/i;
/** Moves more than one thing, as in "Move both to Tuesday". */
const MOVES_SEVERAL = /^(?:please )?[a-z]+ (?:these|them|both|all) /i;
/** Says what shall become of something that only the person can do. */
const ORDERS = /^(?:please )?(?:cancel|drop|forget|leave|remove|do not|don'?t|stop|use|take)\b/i;

export interface NumberedAnswers {
  /** By the index of the item, the words that answer it. */
  settled: Map<number, string>;
  /** The items whose line moves them, with the day of an exact date such as "Move to 31 Dec." or of "Not now". Only a plan can tell any other. */
  moved: Map<number, { words: string; day?: string; time?: string | null }>;
  /** The items whose line asks something or puts them off, also to another day. */
  leftOpen: number[];
  /** Those of them that have only what Hold writes, as on a card of the same ask on another computer. */
  held: number[];
  /** Nothing in the message is left to be read. */
  isWhole: boolean;
}

const nonemptyLines = (text: string) => text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);

/** The items with the numbers that one row of a card shows: those of its own questions, and none where it has a single one. */
const onRow = (all: readonly AskItem[], row?: readonly number[]): readonly AskItem[] => (!row?.length ? all
  : all.map((item) => (row.length > 1 && row.includes(item.index) ? item : { ...item, shown: null })));

/**
 * The lines of a text by the index of the item that each is for, or null when it says anything else, or something twice for one item. What
 * Defer writes for an item gives way to the line that the person typed for it. Only a reply read from the thread
 * can name a question by a quote. A note beside a button follows the same rule as the page.
 */
function linesOf(text: readonly string[], all: readonly AskItem[], items?: InboxCard['items']): Map<number, string> | null {
  const lines = new Map<number, string>();
  const shown = all.map((item) => item.shown);
  for (const line of text) {
    const said = numberedAnswer(line, shown, items ? 'thread' : 'note') ?? (items && quotedAnswer(items, line));
    if (!said || !isHold(lines.get(said.index) ?? DEFERS)) return null;
    lines.set(said.index, said.words);
  }
  return lines.size ? lines : null;
}

/**
 * What a person answered in lines with the numbers of the items, one for each: "1. yes", "2. the blue one". Such a line
 * needs nobody to read it. One that puts its item off, moves it, asks something or could mean something else is left to a plan.
 * An item without a number is named by the agent's words there, as Dusk writes it. Null for a message that says anything beside
 * such lines, or has a number that the card does not have, or has twice. `row` are the questions of the row that it was typed on.
 */
export function numberedAnswers(ask: Asked, text: string, writtenAt = new Date().toISOString(), row?: readonly number[]): NumberedAnswers | null {
  const own = ownWords(text);
  const all = onRow(itemsOf(ask), row);
  const [only, ...others] = all;
  // A single "Not now" has no number. Thanks on a separate line leaves the day alone. Other words can take it back.
  const lines = nonemptyLines(own);
  const hold = lines.length === 2 && THANKS.test(lines[1]) ? lines[0] : own;
  const move = others.length ? null : heldUntil(hold, writtenAt) ? hold : lineThatMovesIt(lines.at(-1) ?? '');
  const byLine = linesOf(lines, all, allItems(ask));
  if (row?.length && [...byLine?.keys() ?? []].some((index) => !row.includes(index))) return null;
  return whatLinesSay(ask, all, byLine ?? (move === null ? null : new Map([[only.index, move]])), writtenAt);
}

type Asked = Pick<InboxCard, 'kind' | 'items' | 'summary' | 'recommendedDefault'> & Partial<Pick<InboxCard, 'askMessageId' | 'metadata'>>;
function whatLinesSay(ask: Asked, all: readonly AskItem[], lines: ReadonlyMap<number, string> | null, writtenAt: string): NumberedAnswers | null {
  if (!lines) return null;
  const said: NumberedAnswers = { settled: new Map(), moved: new Map(), leftOpen: [], held: [], isWhole: false };
  for (const [index, words] of lines) {
    const item = all[index];
    const isMove = movesAway(words);
    if (isHold(words)) said.held.push(index);
    if (!isMove && isAnswer(item, words, isTheirs(ask, item))) said.settled.set(index, safeWords(words));
    else if (isMove || isHold(words) || words.includes('?') || isGeneralFollowUp(words) || namesDay(words)) said.leftOpen.push(index);
    const until = heldUntil(words, writtenAt);
    // A day from a button has no words of theirs.
    if (until) said.moved.set(index, { words: '', day: until, time: null });
    else if (isMove) said.moved.set(index, { words: safeWords(words), ...exactDay(words, writtenAt) });
  }
  said.isWhole = said.settled.size + said.held.length === lines.size;
  return said;
}

/** What a button writes before the default that it takes, and behind one that only waits. */
const [TAKES_DEFAULT, LEAVES_IT] = [/^(?:go with your default|approved|your default is fine): /i, /\. Leave it so and ask again only when something changes\.$/];
/** The notes about a draft: that it went out, and what shall change in it. */
const WENT_OUT = /^sent message to [^\n]{1,300}?\. this is about your /i;
const ASKS_CHANGE = /^revise the draft for /i;

/** Whether words are what a button on the card of an only item writes. Its default can say "I wait", so nothing is read into them. */
function isPress({ items: [item], recommendedDefault }: Pick<InboxCard, 'items' | 'recommendedDefault'>, { ask, context, default: action }: AskItem, words: string): boolean {
  if (/^(?:go with your default|approved\. please proceed)\.$/i.test(words)) return true;
  const flat = (text?: string | null) => (text ?? '').replace(/\s+/g, ' ').trim().replace(/\.$/, '');
  const [first = ''] = TAKES_DEFAULT.exec(words) ?? [];
  const taken = flat(words.slice(first.length).replace(LEAVES_IT, ''));
  const defaults = [action, item?.defaultNote, recommendedDefault].map(flat);
  // An agent can name the default in the item itself.
  return taken !== '' && (first ? [...defaults, flat(ask), flat(context)].some((one) => one.includes(taken)) : defaults.includes(taken));
}

const settles = (ask: Asked, words: string): NumberedAnswers =>
  ({ settled: new Map(itemsOf(ask).map(({ index }) => [index, safeWords(words)])), moved: new Map(), leftOpen: [], held: [], isWhole: true });

/**
 * The same for words without a number from the card of an ask with one item. Null when they could mean something else than an answer.
 * With `isPlanAsked` only what a button writes counts, since a plan tells more of all other words.
 */
export function onlyAnswer(ask: Asked, text: string, isPlanAsked: boolean): NumberedAnswers | null {
  const [only, ...others] = itemsOf(ask);
  const words = ownWords(text);
  if (others.length || movesAway(words) || (ask.kind === 'outbound_draft' && ASKS_CHANGE.test(words))) return null;
  return isPress(ask, only, words) || (!isPlanAsked && isAnswer(only, words, isTheirs(ask, only))) ? settles(ask, words) : null;
}

/** Whether a message is a note about a draft, that it went out or that its text shall change. */
export const isDraftNote = (text: string): boolean => [WENT_OUT, ASKS_CHANGE].some((note) => note.test(ownWords(text)));

/** The same for the note that the draft of an ask went out, which names that ask only when nothing else there waits. */
export function draftWentOut(ask: Asked, text: string): NumberedAnswers | null {
  const words = ownWords(text);
  return ask.kind === 'outbound_draft' && WENT_OUT.test(words) ? settles(ask, words) : null;
}

/** The day in a line that moves its item to an exact date and says nothing else, by the reader of dates for the words of agents. */
function exactDay(words: string, writtenAt: string): { day: string; time: string | null } | null {
  // That one knows "31 Dec", and people write "Dec 31st" too.
  const date = MOVES_IT.exec(words)?.[1].replace(/(\d)(?:st|nd|rd|th)\b/i, '$1').replace(/^([a-z]{3,9})\.? (\d{1,2})\b/i, '$2 $1');
  const at = date && /^\d/.test(date) ? parseDeadlineToIso(date, writtenAt) : null;
  if (!at) return null;
  const ms = Date.parse(at);
  return laterDay(personToday(new Date(ms)), /\d:\d|\d\s*[ap]\.?m\b/i.test(date!) ? personClock(ms) : null, writtenAt);
}

/**
 * Buttons that go out together with a text. A line in it with the number of an item is an answer like one that the person typed on
 * the item itself, and it counts more than a button for the same item, also when it asks something or puts the item off. Any other
 * words leave each button as it was pressed, and are read for the items that the buttons leave open. What the person typed on an item
 * to move it to another day is no answer to it. Words that may move an item although it has an answer are read for that one too.
 * The text goes out as it is.
 */
export function withTypedAnswers<Payload extends DecisionRequestPayload>(card: InboxCard, payload: Payload): Payload & Pick<DecisionRequestPayload, 'typed' | 'moved' | 'toRead' | 'mayMove'> {
  const note = (payload.note ?? '').trim();
  const all = onRow(itemsOf(card), payload.questions);
  const items = allItems(card);
  const said = note && items.length ? whatLinesSay(card, all, linesOf(nonemptyLines(ownWords(note)), all), new Date().toISOString()) : null;
  const changed = new Set(Array.isArray(card.metadata.changedItemIndices) ? card.metadata.changedItemIndices as unknown[] : []);
  const typed = [...said?.settled ?? []].filter(([index]) => !changed.has(index));
  const { items: answered, revisions } = extractDecisionProgress(card);
  const indices = typed.map(([index]) => index);
  const pressed = payload.decisions.filter(({ index }) => !indices.includes(index) && !said?.leftOpen.includes(index));
  const wordsOn = ({ choice, overrideText }: (typeof pressed)[number]) => (choice === 'override' ? overrideText ?? '' : '');
  const isMove = !said && movesAway(note);
  // One that the person puts on Hold without a day, or wants to do first, can get its day from words that move something.
  const waits = movesAway(note) ? pressed.filter(({ choice, until, awaitOperator }) => (choice === 'hold' && !until) || awaitOperator).map(({ index }) => index) : [];
  // "Move it to Tuesday" is about what was put off in the same message, or about the only item there is. "Both" can be about others too.
  const isOnlyIt = (line: string | null) => line !== null && !MOVES_SEVERAL.test(line);
  const movesIt = isMove && lineThatMovesIt(note) !== null &&
    (items.length === 1 || (waits.length > 0 && note.split(/\r?\n/).filter(movesAway).every((line) => isOnlyIt(lineThatMovesIt(line)))));
  const moved = pressed.filter((one) => movesItem(wordsOn(one)) || (movesIt && items.length === 1)).map(({ index }) => index);
  const isOver = new Set([...indices, ...pressed.map(({ index }) => index).filter((index) => !moved.includes(index) && !waits.includes(index))]);
  const open = items.map((_, index) => index).filter((index) => !isOver.has(index));
  // A line with its number can move an item that was answered before.
  const mayMove = (isMove && !movesIt) || pressed.some((one) => movesAway(wordsOn(one)) && !moved.includes(one.index)) ||
    [...said?.moved.keys() ?? []].some((index) => answered[index]);
  const isRead = moved.length > 0 || mayMove || (said ? !said.isWhole : note !== '' && open.some((index) => !answered[index]));
  return {
    ...payload, typed: indices, moved, toRead: isRead ? open : [], mayMove: mayMove && (isOver.size > 0 || open.some((index) => answered[index])),
    decisions: [...pressed, ...typed.map(([index, overrideText]) => ({
      index, choice: 'override' as const, overrideText, expectedItemHash: hashDecisionItem(items[index]), expectedPriorAnsweredAt: revisions[index] ?? null,
    }))],
  };
}

/** Whether only the person can do what an item asks for, such as a sign-in or a message to somebody. "Shall I send it?" is answered by a yes. */
const isTheirs = ({ kind, items }: Pick<InboxCard, 'kind' | 'items'>, { index, ask, context, default: action }: AskItem) =>
  !ASKS_LEAVE.test(ask) && ((kind === 'auth_grant' && items.length < 2) || isDecisionItemSensitive(items[index] ?? { ask, context, defaultAction: action ?? '' }));

function isAnswer(item: AskItem, words: string, isTheirsToDo: boolean): boolean {
  if (words.length > LONGEST || ANOTHER.test(words) || UNCLEAR.test(words) || !/[a-z\d]/i.test(words) || THANKS.test(words)) return false;
  const plain = words.replace(/[\u2018\u2019]/g, "'");
  if (DOUBT.test(plain) || isGeneralFollowUp(plain) || !saysAll(words)) return false;
  // Who copies the question has not answered it.
  if (plain.toLowerCase().startsWith(item.ask.slice(0, 40).toLowerCase())) return false;
  const hasStep = proposedDefaultAction(item.default) !== '';
  if (!hasStep && /\bdefaults?\b/i.test(plain)) return false;
  if (isTheirsToDo) return isExplicitAuthCompletion(plain) || ORDERS.test(plain);
  return !AGREES.test(plain) || hasStep || (item.ask.includes('?') && !ASKS_THEM.test(item.ask));
}
