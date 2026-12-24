import { proposedDefaultAction } from '@dusk/shared/decision-policy';
import { isExplicitAuthCompletion, isGeneralFollowUp } from '../collectors/t3.js';
import { DEFERS, extractDecisionProgress, hashDecisionItem, isDecisionItemSensitive, type DecisionRequestPayload } from '../services/decisions.js';
import type { InboxCard } from '../types.js';
import { itemsOf, ownWords, safeWords, saysAll, type AskItem } from './question.js';

/** The number of an item, and what the person says of it: "2. no", "2) no", "2: no" or "2 - no". */
const LINE = /^(\d{1,3})(?:[.):]| [-\u2013\u2014](?= ))(?:\s+|(?=[a-z]))(\S.*)$/i;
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
const ORDERS = /^(?:please )?(?:move|shift|push|reschedule|cancel|drop|forget|leave|remove|do not|don'?t|stop|use|take)\b/i;

export interface NumberedAnswers {
  /** By the index of the item, the words that answer it. */
  settled: Map<number, string>;
  /** The items whose line asks something or puts them off. */
  leftOpen: number[];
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
    const [, number, words] = LINE.exec(line) ?? [];
    if (!number || (lines.get(Number(number)) ?? DEFERS) !== DEFERS) return null;
    lines.set(Number(number), words);
  }
  return lines.size ? lines : null;
}

/**
 * What a person answered in lines with the numbers of the items, one for each: "1. yes", "2. the blue one". Such a line
 * needs nobody to read it. One that puts its item off, asks something or could mean something else is left to a plan. Null for
 * a message that says anything beside such lines, or has a number that the card does not have.
 */
export function numberedAnswers(ask: Pick<InboxCard, 'kind' | 'items' | 'summary' | 'recommendedDefault'>, text: string): NumberedAnswers | null {
  const lines = linesOf(ownWords(text));
  if (!lines) return null;
  const items = new Map(itemsOf(ask).map((item) => [item.number, item]));
  if ([...lines.keys()].some((number) => !items.has(number))) return null;
  const settled = new Map<number, string>();
  const leftOpen: number[] = [];
  for (const [number, words] of lines) {
    const item = items.get(number)!;
    if (isAnswer(item, words, isTheirs(ask, item))) settled.set(item.index, safeWords(words));
    else if (words.includes('?') || isGeneralFollowUp(words)) leftOpen.push(item.index);
  }
  return { settled, leftOpen, isWhole: settled.size === lines.size };
}

/**
 * Buttons that go out together with a text in which the person answered items by their numbers. Such a line is an answer like
 * one that they typed on the item itself, and it counts more than a button for the same item, also when it asks something or
 * puts the item off. The text goes out as it is.
 */
export function withTypedAnswers<Payload extends DecisionRequestPayload>(card: InboxCard, payload: Payload): Payload {
  const said = payload.note && card.items.length ? numberedAnswers(card, payload.note) : null;
  if (!said) return payload;
  const changed = new Set(Array.isArray(card.metadata.changedItemIndices) ? card.metadata.changedItemIndices as unknown[] : []);
  const typed = [...said.settled].filter(([index]) => !changed.has(index));
  const { revisions } = extractDecisionProgress(card);
  const indices = typed.map(([index]) => index);
  return {
    ...payload, typed: indices,
    decisions: [...payload.decisions.filter(({ index }) => !indices.includes(index) && !said.leftOpen.includes(index)), ...typed.map(([index, overrideText]) => ({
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
