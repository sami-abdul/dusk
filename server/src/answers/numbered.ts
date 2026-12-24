import { proposedDefaultAction } from '@dusk/shared/decision-policy';
import { movesAway, namesDay, NUMBERED_LINE } from '@dusk/shared/moves';
import { parseDeadlineToIso } from '../collectors/deadlines.js';
import { isExplicitAuthCompletion, isGeneralFollowUp } from '../collectors/t3.js';
import { personClock, personToday } from '../person-time.js';
import { DEFERS, extractDecisionProgress, hashDecisionItem, isDecisionItemSensitive, isHold, type DecisionRequestPayload } from '../services/decisions.js';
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
const ASKS_LEAVE = /\b(?:may|shall|should|can|could) (?:i|we)\b.*\?/i;
const ASKS_THEM = /\b(?:can|could|would|will) you\b|\bplease\b/i;
/** Says what shall become of something that only the person can do. */
const ORDERS = /^(?:please )?(?:cancel|drop|forget|leave|remove|do not|don'?t|stop|use|take)\b/i;
/** Moves something to a day, and says nothing else. */
const MOVES_TO = /^(?:please )?(?:move|shift|push|reschedule)(?: (?:it|this|that|these|them|both|all))? (?:to|until|till) (\S.{2,30}?)[\s.!]*$/i;

export interface NumberedAnswers {
  /** By the index of the item, the words that answer it. */
  settled: Map<number, string>;
  /** The items whose line moves them, with the day of an exact date such as "Move to 31 Dec.". Only a plan can tell any other. */
  moved: Map<number, { words: string; day?: string; time?: string | null }>;
  /** The items whose line asks something or puts them off, also to another day. */
  leftOpen: number[];
  /** Those of them that have only what Hold writes, as on a card of the same ask on another computer. */
  held: number[];
  /** Nothing in the message is left to be read. */
  isWhole: boolean;
}

/**
 * The lines of a text by their numbers, or null when it says anything else, or something twice for one number. What Defer writes
 * for an item gives way to the line that the person typed for it.
 */
function linesOf(text: string): Map<number, string> | null {
  const lines = new Map<number, string>();
  for (const line of text.split(/\r?\n/).map((one) => one.trim()).filter(Boolean)) {
    const [, number, words] = NUMBERED_LINE.exec(line) ?? [];
    if (!number || !isHold(lines.get(Number(number)) ?? DEFERS)) return null;
    lines.set(Number(number), words);
  }
  return lines.size ? lines : null;
}

/**
 * What a person answered in lines with the numbers of the items, one for each: "1. yes", "2. the blue one". Such a line
 * needs nobody to read it. One that puts its item off, moves it, asks something or could mean something else is left to a plan.
 * Null for a message that says anything beside such lines, or has a number that the card does not have.
 */
export function numberedAnswers(ask: Pick<InboxCard, 'kind' | 'items' | 'summary' | 'recommendedDefault'>, text: string,
  writtenAt = new Date().toISOString()): NumberedAnswers | null {
  const own = ownWords(text);
  const items = new Map(itemsOf(ask).map((item) => [item.number, item]));
  const [only, ...others] = items.keys();
  // Whoever moves the only thing there is needs no number for it.
  const lines = linesOf(own) ?? (!others.length && movesAway(own) && !own.includes('\n') ? new Map([[only, own]]) : null);
  if (!lines || [...lines.keys()].some((number) => !items.has(number))) return null;
  const said: NumberedAnswers = { settled: new Map(), moved: new Map(), leftOpen: [], held: [], isWhole: false };
  for (const [number, words] of lines) {
    const item = items.get(number)!;
    const isMove = movesAway(words);
    if (isHold(words)) said.held.push(item.index);
    if (!isMove && isAnswer(item, words, isTheirs(ask, item))) said.settled.set(item.index, safeWords(words));
    else if (isMove || isHold(words) || words.includes('?') || isGeneralFollowUp(words) || namesDay(words)) said.leftOpen.push(item.index);
    if (isMove) said.moved.set(item.index, { words: safeWords(words), ...exactDay(words, writtenAt) });
  }
  said.isWhole = said.settled.size + said.held.length === lines.size;
  return said;
}

/** What only a button writes for an item. */
const PRESSED = /^(?:(?:Answer|Approved|Default|Done)[.:]|I approve the plan\.|your default is fine:)/;

/**
 * What the line above an answer quotes when it goes out from the card of this ask. That is the first of the `items` that a button or a
 * line answers, or the one of the first line, when the person moved it right where it stands. Words that answer none have the `name`
 * of the card above them, which is what its first item asks for.
 */
export function quotedAbove(ask: Pick<InboxCard, 'kind' | 'items' | 'summary' | 'recommendedDefault'>, text: string): { items: string[]; name: string[] } {
  const items = itemsOf(ask);
  const lines: { item: AskItem; words: string }[] = [];
  for (const line of ownWords(text).split(/\r?\n/).map((one) => one.trim()).filter(Boolean)) {
    const [, number, words] = NUMBERED_LINE.exec(line.replace(/^Item (?=\d)/, '')) ?? [];
    if (!number) break;
    const item = items.find((one) => one.number === Number(number));
    // From another card.
    if (!item) return { items: [], name: [] };
    lines.push({ item, words });
  }
  const answered = lines.filter(({ item, words }) => PRESSED.test(words) || isHold(words) || (!movesAway(words) && isAnswer(item, words, isTheirs(ask, item))));
  const first = Math.min(...answered.map(({ item }) => item.index));
  return {
    items: lines.filter(({ item, words }, i) => item.index === first || (!i && item.index < first && movesAway(words))).map(({ item }) => item.ask),
    name: answered.length ? [] : [ask.summary, items[0].ask],
  };
}

/** The day in a line that moves its item to an exact date and says nothing else, by the reader of dates for the words of agents. */
function exactDay(words: string, writtenAt: string): { day: string; time: string | null } | null {
  // That one knows "31 Dec", and people write "Dec 31st" too.
  const date = MOVES_TO.exec(words)?.[1].replace(/(\d)(?:st|nd|rd|th)\b/i, '$1').replace(/^([a-z]{3,9})\.? (\d{1,2})\b/i, '$2 $1');
  const at = date && /^\d/.test(date) ? parseDeadlineToIso(date, writtenAt) : null;
  if (!at) return null;
  const ms = Date.parse(at);
  return laterDay(personToday(new Date(ms)), /\d:\d|\d\s*[ap]\.?m\b/i.test(date!) ? personClock(ms) : null, writtenAt);
}

/**
 * Buttons that go out together with a text. A line in it with the number of an item is an answer like one that the person typed on
 * the item itself, and it counts more than a button for the same item, also when it asks something or puts the item off. Any other
 * words are read for the items that the buttons leave open. What the person typed on an item to move it to another day is no
 * answer to it. The text goes out as it is.
 */
export function withTypedAnswers<Payload extends DecisionRequestPayload>(card: InboxCard, payload: Payload): Payload & Pick<DecisionRequestPayload, 'typed' | 'moved' | 'toRead'> {
  const note = (payload.note ?? '').trim();
  const said = note && card.items.length ? numberedAnswers(card, note) : null;
  const changed = new Set(Array.isArray(card.metadata.changedItemIndices) ? card.metadata.changedItemIndices as unknown[] : []);
  const typed = [...said?.settled ?? []].filter(([index]) => !changed.has(index));
  const { items: answered, revisions } = extractDecisionProgress(card);
  const indices = typed.map(([index]) => index);
  const pressed = payload.decisions.filter(({ index }) => !indices.includes(index) && !said?.leftOpen.includes(index));
  const moved = pressed.filter(({ choice, overrideText }) => choice === 'override' && movesAway(overrideText ?? '')).map(({ index }) => index);
  // One that the person puts on Hold, or wants to do first, can get its day from words that move something.
  const waits = movesAway(note) ? pressed.filter(({ choice, awaitOperator }) => choice === 'hold' || awaitOperator).map(({ index }) => index) : [];
  const isOver = new Set([...indices, ...pressed.map(({ index }) => index).filter((index) => !moved.includes(index) && !waits.includes(index))]);
  const open = card.items.map((_, index) => index).filter((index) => !isOver.has(index));
  const isRead = moved.length > 0 || (said ? !said.isWhole : note !== '' && open.some((index) => !answered[index]));
  return {
    ...payload, typed: indices, moved, toRead: isRead ? open : [],
    decisions: [...pressed, ...typed.map(([index, overrideText]) => ({
      index, choice: 'override' as const, overrideText, expectedItemHash: hashDecisionItem(card.items[index]), expectedPriorAnsweredAt: revisions[index] ?? null,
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
