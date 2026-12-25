import type { ClosedByWords, StoredAnsweredDecisionsState } from '@dusk/shared/decisions';
import type { AskRead, NeededItem } from '@dusk/shared/types';
import { ASKED_AGAIN } from '../activity.js';
import { keeping } from '../long-texts.js';
import { personToday } from '../person-time.js';
import { extractValidAnsweredDecisions, hashDecisionItem, plain, showedAll } from '../services/decisions.js';
import { closedByThread } from '../t3-host/linked-source.js';
import type { InboxCard, NeedsOperatorItem } from '../types.js';
import { isSignIn } from './closing-card.js';

/**
 * An agent that goes on names its open questions in every report, each time in other words. This says which
 * question is which, what the person has dealt with, and which card shows the rest. It works on what a
 * reader hands it, so both readers of T3 file such questions alike.
 *
 * In doubt a question shows: a card too many costs a press, one too few costs an answer.
 */

/** A message of a thread. */
export interface Turn {
  id: string;
  at: string;
  /** The run T3 names on it. */
  runId: string | null;
  /** Whether a person wrote it. */
  person: boolean;
  /** What its closing lines ask: nothing when they say so, null when they do not say. */
  asks: readonly NeedsOperatorItem[] | null;
}

/** Something the person answered to a card: on it, or in words typed in T3 that closed it. */
export interface Answer {
  /** When it went out, by the clock that the card has it from. */
  sentAt: string;
  /** Where it stands among the turns. Infinity while T3 does not show it. */
  at: number;
}

export interface Talk {
  turns: readonly Turn[];
  /** By the ID of the card, oldest first. */
  said: ReadonlyMap<string, readonly Answer[]>;
}

type NewCard = Omit<InboxCard, 'id' | 'updatedAt'>;
/** A question of a card, with the time of the answer it had. */
export interface Answered {
  item: NeedsOperatorItem;
  answeredAt: string;
  /** The message with that answer, where the person's own words were read. */
  said?: string;
}

/** What was answered on a card before it moved on to a newer message. */
const answeredOn = (metadata: InboxCard['metadata']) => (metadata.answeredBefore ?? []) as Answered[];

/** Whether a card shows what an agent asks while it goes on, or once it is done. A draft waits for an answer of its own. */
export const asksInPassing = ({ metadata }: Pick<InboxCard, 'metadata'>): boolean =>
  !metadata.draftId && !metadata.draftBody && (metadata.closingState === 'RUNNING' || metadata.closingState === 'DONE');

/** T3 shows a reply within this time after it went out, or never. */
export const REPLY_SHOWS_MS = 60 * 60_000;

/** The note of words typed in T3, and of a thread that went on by itself. */
const IN_T3 = 'answered_in_t3';

/** The words of the person that were read as the answer to all of a card. */
const closedWith = ({ metadata }: InboxCard) => metadata.closedByWords as ClosedByWords | undefined;
/** The messages with an answer to something on a card, where the person's own words were read. */
function saidOn(card: InboxCard): { said: string; sentAt: string }[] {
  const { items = {} } = (card.metadata.answeredDecisions ?? {}) as Partial<StoredAnsweredDecisionsState>;
  const whole = card.resolvedAt ? [{ answeredAt: card.resolvedAt, said: closedWith(card)?.said }] : [];
  return [...Object.values(items), ...answeredOn(card.metadata), ...whole]
    .flatMap(({ answeredAt, said }) => (said ? [{ said, sentAt: answeredAt }] : []));
}

/** A thread and what was said to its cards: `replies` went out from a card, and other words were typed in T3. */
export function talkOf(turns: readonly Turn[], cards: readonly InboxCard[], replies: Iterable<Answer & { cardId: string }>): Talk {
  const said = new Map<string, Answer[]>();
  const add = (cardId: string, answer: Answer) => said.set(cardId, [...(said.get(cardId) ?? []), answer]);
  for (const { cardId, ...answer } of replies) add(cardId, answer);
  const typed = new Map(turns.flatMap(({ person, at }, i) => (person ? [[at, i] as const] : [])));
  // Nobody waits for words from before the first message that was read.
  const mayShowFrom = Math.max(Date.parse(turns[0]?.at), Date.now() - REPLY_SHOWS_MS);
  for (const card of cards) {
    const { id, resolutionNote, resolvedAt, metadata } = card;
    for (const { said: messageId, sentAt } of saidOn(card)) {
      const at = turns.findIndex((turn) => turn.id === messageId);
      add(id, { sentAt, at: at < 0 && Date.parse(sentAt) > mayShowFrom ? Infinity : at });
    }
    const times = [...(resolutionNote === IN_T3 && resolvedAt ? [resolvedAt] : []), ...answeredOn(metadata).map(({ answeredAt }) => answeredAt)];
    for (const sentAt of new Set(times)) {
      const at = typed.get(sentAt);
      if (at !== undefined) add(id, { sentAt, at });
    }
  }
  for (const answers of said.values()) answers.sort((a, b) => Date.parse(a.sentAt) - Date.parse(b.sentAt));
  return { turns, said };
}

// ---- Which question is which ----

const listed = (words: string) => new Set(words.trim().split(/\s+/));
/** Words that only ask. All count as one, so "pick the day" is "which day", and "confirm it" is not "cancel it". */
const ASKING = listed(`pick picked choose select decide decision decisions say tell confirm confirmation answer reply respond response approve
  approved approval approvals ok okay yes which what who when where how whether should shall want prefer choice question ask`);
/** Words that say the opposite of the same line without them. */
const OPPOSITE = listed('not never no without cannot off out down back');
const FILLER = listed(`a an the this that these those it its they them their there here i we you he she me us him her my our your yours his of for to
  in on at by with from into onto about over under as than then so if while once until till before after since between through per via up again
  and or but nor plus also both either each any all some other another more is are was were be been being am do does did done has have had having
  can could may might must will would need needs needed let know give get go goes going make makes please just only still yet now open wait waits
  waiting pending left required necessary outstanding fine ready operator etc`);
/** Words that only say how one signs in. */
const SIGNING_IN = listed(`sign signin log login logon finish complete resume continue proceed connector connection connect reconnect account link page
  session auth authorize authenticate authentication credentials renew refresh expired`);
const SAYS_YES = /\b(?:sign(?:ing|ed)?[- ]?off|go[- ]ahead|green[- ]light|yes\s*(?:or|\/)\s*no|or\s+not)\b/gi;
/** A time that moves on with every report. In a default every time does. */
const [DEADLINE, TIME] = ['by|until|till|before', 'at|by|from|until|till|before'].map((words) => new RegExp(
  `\\b(?:${words.split('|').map((word) => `[${word[0].toUpperCase()}${word[0]}]${word.slice(1)}`).join('|')})\\s+(?:(?:today|tomorrow|tonight)(?:\\s+at)?\\s+)?` +
  '(?:\\d{1,2}[:.]\\d{2}(?:\\s?[ap]m)?|\\d{1,2}\\s?[ap]m)\\b(?:\\s+(?:[A-Z]{2,5}|today|tomorrow|tonight)\\b)*', 'g'));

interface Words {
  all: Set<string>;
  /** Those that name one thing and no other: a number, a name, a file, a link, what stands in quotes. */
  names: Set<string>;
  opposite: string;
}

/** A word without its ending, so that "approve", "approved" and "approval" are one. */
function stem(word: string): string {
  let short = word;
  for (const ending of [/(?<!s|u|i)s$/, /(?:ing|ed|ment|al|ly|ion)$/, /e+$/]) {
    if (short.replace(ending, '').length >= 3) short = short.replace(ending, '');
  }
  return short.replace(/y$/, 'i').replace(/([^aeiou])\1$/, '$1');
}

const signingIn = new Set([...SIGNING_IN].map(stem));

const wordsOf = keeping((text): Words => {
  const all = new Set<string>();
  const names = new Set<string>();
  const opposite = new Set<string>();
  const add = (word: string, isName: boolean) => {
    all.add(word);
    if (isName) names.add(word);
  };
  const plain = text.normalize('NFKC').replace(/[\u2018\u2019]/g, "'").replace(DEADLINE, ' ').replace(SAYS_YES, ' yes ');
  if (/[?\uff1f]/.test(plain)) all.add('?');
  let quoted = false;
  let starts = true;
  for (const [word] of plain.matchAll(/\S+/g)) {
    quoted ||= /^[(*_]*["`\u201c\u201e\u00ab]/.test(word);
    if (/https?:\/\//i.test(word)) add(word.replace(/^[^\p{L}]+|[^\p{L}\p{N}/]+$/gu, ''), true);
    else for (const part of word.split('/')) {
      const core = part.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
      if (/\p{N}|[\p{L}\p{N}][._@#:=+~][\p{L}\p{N}]/u.test(core)) add(core.toLowerCase(), true);
      else {
        // A capital letter inside a sentence, or a word in capitals.
        const isName = quoted || /^\p{Lu}[\p{Lu}-]+$/u.test(core) || (!starts && /^\p{Lu}/u.test(core));
        for (const one of core.toLowerCase().split(/[^\p{L}']+/u)) {
          if (/n't$/.test(one) || OPPOSITE.has(one)) opposite.add(/^(?:off|out|down|back)$/.test(one) ? one : 'not');
          else if (core === 'May' && isName) add('may', true);
          else if (ASKING.has(one)) all.add('?');
          else {
            const base = one.replace(/'(?:s|re|ll|ve|d|m)?$/, '');
            if (base && !FILLER.has(base)) add(stem(base), isName);
          }
        }
      }
    }
    if (/["`\u201c\u201d\u00bb][^\p{L}\p{N}]*$/u.test(word)) quoted = false;
    starts = /[.!?:;][^\p{L}\p{N}]*$/u.test(word);
  }
  return { all, names, opposite: [...opposite].sort().join() };
});

/** How many words say what it is about. */
const countAbout = (words: Iterable<string>) => [...words].filter((word) => word !== '?').length;
/** A question in the words of its agent, and what it said below that. A plan that read the message has words of its own for both. */
const askOf = ({ ask, reading }: NeedsOperatorItem) => reading?.quote ?? ask;
const contextOf = ({ context, reading }: NeedsOperatorItem) => (reading ? '' : context ?? '');
const inFull = (item: NeedsOperatorItem) => `${askOf(item)}\n${contextOf(item)}`;
/** Says it also where the question does not count as one of signing in: "Signing in to Paper needs you." */
const SAYS_SIGN_IN = /\b(?:sign(?:ing)?|log(?:ging)?)[- ]?[io]n(?:to)?\b|\bauth/i;

/** A question as it is compared with others. */
interface Read {
  /** Every word, without its marks. */
  written: string;
  /** The words of the question. "Approve this:" says little, so the lines below it count there as well. */
  subject: Words;
  /** Whether it asks for a sign-in, or only speaks of one. */
  signIn: 'asked' | 'named' | null;
  /** The words that say where to sign in, or an empty text. */
  place: string;
}

/** A thread is read again with every message, and each of its open questions is compared with each new one. */
const read = new WeakMap<NeedsOperatorItem, Read>();
function readOf(item: NeedsOperatorItem): Read {
  const known = read.get(item);
  if (known) return known;
  const ask = askOf(item);
  const context = contextOf(item);
  const words = wordsOf(ask);
  const subject = countAbout(words.all) >= 2 || !context ? words : wordsOf(inFull(item));
  const found: Read = {
    written: inFull(item).replace(/[^\p{L}\p{N}]+/gu, ' ').trim().toLowerCase(), subject,
    signIn: isSignIn({ ...item, ask, context }) ? 'asked' : SAYS_SIGN_IN.test(ask) ? 'named' : null,
    place: [...subject.all].filter((word) => word !== '?' && !signingIn.has(word)).sort().join('\n'),
  };
  read.set(item, found);
  return found;
}

/** The words that both have, or null when each has one that the other lacks. */
function sharedBy(a: Words, b: Words): string[] | null {
  const [few, many] = a.all.size <= b.all.size ? [a.all, b.all] : [b.all, a.all];
  if (a.opposite !== b.opposite) return null;
  for (const word of few) if (!many.has(word)) return null;
  return [...few];
}

/** Whether both ask to sign in at one place, however each of them says so. */
const signInAtOnePlace = (a: Read, b: Read) => Boolean(a.signIn && b.signIn && (a.signIn === 'asked' || b.signIn === 'asked') &&
  a.place && a.place === b.place && a.subject.opposite === b.subject.opposite);

/** How alike two questions are, from 0, which is two questions, to 1. */
function likeness(newer: NeedsOperatorItem, older: NeedsOperatorItem): number {
  const [one, other] = [readOf(newer), readOf(older)];
  if (one.written === other.written || signInAtOnePlace(one, other)) return 1;
  const [a, b] = [one.subject, other.subject];
  const shared = sharedBy(a, b);
  const most = Math.max(a.all.size, b.all.size);
  if (!shared || shared.length * 2 < most || countAbout(shared) < 2) return 0;
  return [...a.names].every((name) => b.all.has(name)) ? shared.length / most : 0;
}

/** Whether a newer question is an older one in other words. */
export const repeats = (newer: NeedsOperatorItem, older: NeedsOperatorItem) => likeness(newer, older) > 0;

/** Whether it says what the older one did not: another default, or another thing in the lines below it. */
function bringsNews(newer: NeedsOperatorItem, older: NeedsOperatorItem): boolean {
  const defaultOf = (item: NeedsOperatorItem) => wordsOf(item.defaultAction.replace(TIME, ' '));
  const lacks = (item: NeedsOperatorItem, { names }: Words) => {
    const known = [wordsOf(inFull(item)).all, defaultOf(item).all];
    return [...names].filter((name) => !known.some((words) => words.has(name)));
  };
  if (newer.hasDefault) {
    const [a, b] = [defaultOf(newer), defaultOf(older)];
    // In a few words every word counts. In many, other words are mostly the same default.
    const differs = Math.min(a.all.size, b.all.size) <= 3 ? !sharedBy(a, b) : a.opposite !== b.opposite;
    if (!older.hasDefault || (older.reversible && !newer.reversible) || differs || lacks(older, a).length) return true;
  }
  // A count in there moves on with every report. A name does not.
  const isOther = (names: string[]) => names.some((name) => !/^[\d.,:%]+$/.test(name));
  return isOther(lacks(older, wordsOf(contextOf(newer)))) && isOther(lacks(newer, wordsOf(contextOf(older))));
}

/** When and why something is asked. Those words change from report to report. */
const WHEN_AND_WHY = /\b(?:before|after|until|till|because|since|while|once|unless|by|so(?=\s+(?:that|we|i|it|they|the)\b))\b[^.,;:?!\n]*/gi;

const BETWEEN_THINGS = new RegExp(`[.,;:?!]+(?=\\s|$)|[()\\n]|\\b(?:${[...FILLER, ...ASKING, ...OPPOSITE].join('|')})\\b`, 'gi');

/**
 * Whether it names a thing that the older one does not speak of. The last word says which: "the spring workshop" is the
 * workshop, and "the deploy rollback" is not the deploy.
 */
function namesMore(newer: NeedsOperatorItem, older: NeedsOperatorItem): boolean {
  if (signInAtOnePlace(readOf(newer), readOf(older))) return false;
  const known = wordsOf(`${inFull(older)}\n${older.defaultAction}`).all;
  // "Pick one" names nothing, and "phase one" does.
  const things = askOf(newer).replace(DEADLINE, ' ').replace(WHEN_AND_WHY, ' ').split(BETWEEN_THINGS).filter((thing) => !/^\s*ones?\s*$/i.test(thing));
  return things.some((thing) => [...wordsOf(thing.trim().split(/\s+/).at(-1)!).all].some((word) => word !== '?' && !known.has(word)));
}

/** The same question with nothing new to it. */
function sameness(newer: NeedsOperatorItem, older: NeedsOperatorItem): number {
  const alike = likeness(newer, older);
  return alike && !bringsNews(newer, older) ? alike : 0;
}
/** Whether one of these questions is the same, with nothing new to it. */
export const isAskedIn = (item: NeedsOperatorItem, items: readonly NeedsOperatorItem[]) => items.some((one) => sameness(item, one) > 0);
/** The same question, or one about the same thing in quite other words. */
function nearness(newer: NeedsOperatorItem, older: NeedsOperatorItem): number {
  const alike = likeness(newer, older);
  if (alike) return 1 + alike;
  const [a, b] = [readOf(newer).subject.all, readOf(older).subject.all];
  const share = countAbout([...a].filter((word) => b.has(word))) / Math.max(1, Math.min(countAbout(a), countAbout(b)));
  return share >= 1 / 3 ? share : 0;
}

/** The same question of the same message. Another version may take other words from it. */
const sameIn = (item: NeedsOperatorItem, its: NeedsOperatorItem) => (hashDecisionItem(item) === hashDecisionItem(its) ? 2 : likeness(item, its));

/** What became of each older question among the newer ones, the most alike first. Null for one that is gone. */
function partners(older: readonly (NeedsOperatorItem | null)[], newer: readonly NeedsOperatorItem[],
  score: (newer: NeedsOperatorItem, older: NeedsOperatorItem) => number): (NeedsOperatorItem | null)[] {
  const pairs = older.flatMap((one, at) => (one ? newer.map((item) => ({ at, item, score: score(item, one) })) : []))
    .filter((pair) => pair.score > 0).sort((a, b) => b.score - a.score);
  const found: (NeedsOperatorItem | null)[] = older.map(() => null);
  for (const { at, item } of pairs) if (!found[at] && !found.includes(item)) found[at] = item;
  return found;
}

// ---- What the person has dealt with ----

/** Whether the agent had one message when it wrote a later one: in the run of it, or in one that began after it. */
export function hadRead(turns: readonly Pick<Turn, 'runId'>[], message: number, later: number): boolean {
  if (message > later) return false;
  const run = turns[later]?.runId;
  const its = turns[message]?.runId;
  return !run || !its || run === its || !turns.slice(0, message).some((turn) => turn.runId === run);
}

/** Notes of the buttons that close a card without an answer. */
const PUT_AWAY = ['', 'marked_done_in_inbox', 'batch_done_in_inbox', 'manual_done'];
/** Notes of an answer, beside the answer's own words. */
const ANSWERED = ['operator_confirmed', 'all_decisions_answered', 'answered_in_dusk'];

/** What became of a card. `gone`: its thread, a rule or a pull request closed it, and nobody dealt with it. */
function fateOf(card: InboxCard, { said }: Talk): 'open' | 'answered' | 'put away' | 'gone' {
  const note = card.resolutionNote ?? '';
  if (card.status === 'open' || card.status === 'snoozed') return 'open';
  if (card.status === 'hidden') return note === 'suppressed_by_rule' ? 'gone' : 'put away';
  if (PUT_AWAY.includes(note)) return 'put away';
  if (note === IN_T3) return said.get(card.id)?.some((answer) => answer.sentAt === card.resolvedAt) ? 'answered' : 'gone';
  return ANSWERED.includes(note) || !/^[a-z0-9]+(?:_[a-z0-9]+)+$/.test(note) ? 'answered' : 'gone';
}

type Point = Omit<Answered, 'answeredAt'> & { answeredAt: string | null };
/** Every question of a card, also those that were answered on it before it moved on to a newer message. */
function pointsOf(card: InboxCard, fate: ReturnType<typeof fateOf>): Point[] {
  const given = extractValidAnsweredDecisions(card);
  const whole = fate === 'answered' ? { answeredAt: card.resolvedAt, said: closedWith(card)?.said } : { answeredAt: null };
  return [...card.items.map((item, i) => ({ item, ...(given[i] ? { answeredAt: given[i].answeredAt, said: given[i].said } : whole) })),
    ...answeredOn(card.metadata)];
}

/** What keeps a question of a new message from being shown: the card that has it, and its answer if it had one. */
type Verdict = { card: InboxCard } & Omit<Point, 'item'> | null;

/** `its` are the cards that this message goes on with. */
function dealtWithBy(found: NewCard, its: readonly InboxCard[], cards: readonly InboxCard[], talk: Talk): Verdict[] {
  const { turns, said } = talk;
  const placeOf = (id: string | null | undefined) => turns.findLastIndex((turn) => turn.id === id);
  const at = placeOf(found.askMessageId) < 0 ? turns.length : placeOf(found.askMessageId);
  const known = cards.filter((card) => card.items.length > 0 && !card.metadata.t3RuntimeRequest)
    .map((card) => ({ card, from: placeOf(card.askMessageId) }))
    // What became of a question last counts.
    .sort((a, b) => b.from - a.from || Date.parse(b.card.updatedAt) - Date.parse(a.card.updatedAt));
  const verdicts = new Map<NeedsOperatorItem, Verdict>();
  for (const { card, from } of known) {
    if (verdicts.size === found.items.length) break;
    const fate = fateOf(card, talk);
    const points = pointsOf(card, fate);
    // The words move on from message to message, as long as every message that says what is open names it.
    let now: (NeedsOperatorItem | null)[] = points.map(({ item }) => item);
    for (const { asks } of turns.slice(from + 1, at)) {
      if (!now.some(Boolean)) break;
      if (asks) now = partners(now, asks, sameness);
    }
    now = partners(now, found.items, sameness);
    points.forEach(({ item, answeredAt, said: messageId }, i) => {
      const isOpen = fate === 'open' && !answeredAt;
      // An answer goes out right after the time that the card keeps for it. One that went out on a second try has the time of the first.
      const sent = answeredAt ? said.get(card.id) : undefined;
      const answer = sent?.find(({ sentAt }) => sentAt >= answeredAt!) ?? sent?.at(-1);
      const keeps = answeredAt ? !hadRead(turns, answer?.at ?? -1, at) : isOpen ? !its.includes(card) : fate === 'put away';
      for (const one of new Set([now[i], ...(isOpen || answeredAt ? found.items.filter((other) => sameness(other, item) > 0) : [])])) {
        // Whoever dealt with a question did not deal with more than it asked. While it is open, the person still gets there.
        if (one && !verdicts.has(one) && (isOpen || !namesMore(one, item))) verdicts.set(one, keeps ? { card, answeredAt, said: messageId } : null);
      }
    });
  }
  return found.items.map((item) => verdicts.get(item) ?? null);
}

// ---- When it is needed ----

const dayOf = ({ askCreatedAt }: Pick<InboxCard, 'askCreatedAt'>) => personToday(new Date(askCreatedAt));

/**
 * The days that a plan read for the questions of a card, for those that a newer message asks again. They hold until a plan has read
 * that one too. A day that the older message named holds where the newer one says it in the same words on the same day, because
 * "tomorrow" moves on. One that the person took back stays known as that.
 */
function daysFor(found: NewCard, items: readonly NeedsOperatorItem[], card: InboxCard): AskRead | null {
  const { askMessageId } = found;
  const read = card.metadata.askRead as AskRead | undefined;
  if (!read || !askMessageId || read.askMessageId !== card.askMessageId) return null;
  const holds = ({ takenBack, messageId, quote }: NeededItem) => takenBack || messageId !== card.askMessageId ||
    (dayOf(found) === dayOf(card) && plain(found.body).includes(plain(quote)));
  const { undated: without = {}, ...rest } = read;
  const again = partners(card.items, items, sameness);
  const needed = again.flatMap((item, i) => {
    const day = item && read.needed[i];
    return day && holds(day) ? [[items.indexOf(item), { ...day, itemHash: hashDecisionItem(item) }] as const] : [];
  });
  // The rules find the same time in the same words again.
  const undated = again.flatMap((item, i) => {
    const mark = item && hashDecisionItem(item);
    return mark && without[i] === mark ? [[items.indexOf(item), mark] as const] : [];
  });
  return {
    ...rest, askMessageId, needsYou: read.needsYou || items.some((item) => !again.includes(item)), needed: Object.fromEntries(needed),
    ...(undated.length > 0 && { undated: Object.fromEntries(undated) }),
  };
}

// ---- Which card shows the rest ----

/** Whether a newer message asks everything again that an older one asked. */
export const asksAllOf = (newer: readonly NeedsOperatorItem[], older: readonly NeedsOperatorItem[]): boolean =>
  older.length > 0 && older.every((item) => newer.some((one) => repeats(one, item)));

/**
 * Whether a newer message goes on with the card of what an agent asked in passing before it. One that is asked in passing
 * as well does so as soon as both speak of one thing. Any other has to ask one of its questions again.
 */
export const goesOnWith = (newer: Pick<InboxCard, 'items'>, older: Pick<InboxCard, 'items'>, inPassing: boolean): boolean =>
  older.items.some((item) => newer.items.some((one) => (inPassing ? nearness(one, item) > 0 : repeats(one, item))));

export interface Plan {
  /** The questions the card shows. None: this message shows no card. */
  items: NeedsOperatorItem[];
  /** The card that shows them, or null for a new one. Without it the store finds the card, as for any question. */
  link?: { card: InboxCard | null; askedAgain: boolean };
  /** Open cards that this message leaves without a question. */
  over?: InboxCard[];
  /** A card that stays as it is, so that the one that shows these questions takes its fingerprint. */
  retired?: InboxCard;
  /** What its card keeps of answers that the agent did not know when it wrote this. */
  answeredBefore?: Answered[];
  /** What a plan read of the same questions, until it has read this message. */
  askRead?: AskRead;
}

/**
 * Which card a message with questions goes to, and which of them it shows. `takes` are the open cards that
 * the message takes over, the newest first. `cards` are all of its thread.
 */
export function planAsk(found: NewCard, cards: readonly InboxCard[], talk: Talk, takes: readonly InboxCard[] = []): Plan {
  const named = cards.find((card) => card.fingerprint === found.fingerprint) ?? null;
  const without = (own: InboxCard | null, open = takes) => {
    const over = open.filter((card) => card !== own);
    return over.length ? { over } : {};
  };
  if (!asksInPassing(found)) {
    // An agent that stops asks as always, and on the card of its report when these words have none.
    const own = takes.find((card) => card === named) ?? (named ? null : takes[0]);
    return { items: found.items, ...without(own ?? null), ...(own ? { link: { card: own, askedAgain: true } } : {}) };
  }

  const isShut = (card: InboxCard) => ['answered', 'put away'].includes(fateOf(card, talk));
  const shown = cards.find((card) => card.askMessageId === found.askMessageId && card.body === found.body && !card.metadata.t3RuntimeRequest);
  if (shown) {
    // What a message shows is decided once, by this rule. A version before it may have stopped before one of the questions.
    const isLeftOut = shown.metadata.reportedAt === undefined && shown.status !== 'hidden' && !showedAll(shown.items, found.items);
    if (isShut(shown) && !isLeftOut) return { items: [], ...without(shown) };
    const elsewhere = isLeftOut ? dealtWithBy(found, [shown, ...takes], cards.filter((card) => card !== shown), talk) : [];
    // Each point there is one of the message, so what was left out stays out, however much another point is like it.
    const stands = partners(shown.items, found.items, sameIn);
    const kept = found.items.filter((item, i) => stands.includes(item) || (isLeftOut && !elsewhere[i]));
    // What a plan closed stays closed, also when it says there that the agent asked again: it had read that a newer card has it.
    const back = closedByThread(shown) !== null ||
      (!shown.metadata.closedByReading && ['superseded_in_t3', ASKED_AGAIN, IN_T3].includes(shown.resolutionNote ?? ''));
    const answered = answeredOn(shown.metadata);
    return {
      items: kept.length ? kept : found.items, link: { card: shown, askedAgain: fateOf(shown, talk) === 'gone' && back }, ...without(shown),
      ...(named && named !== shown ? { retired: named } : {}), ...(answered.length ? { answeredBefore: answered } : {}),
    };
  }

  // An open card that this message does not go on with stays as it is.
  const isAnother = named !== null && fateOf(named, talk) === 'open' && !takes.includes(named);
  const own = takes[0] ?? (isAnother ? null : named);
  const its = own ? [...new Set([own, ...takes])] : [];
  const verdicts = dealtWithBy(found, its, cards, talk);
  if (verdicts.every(Boolean)) return { items: [], ...without(null, its.filter((card) => fateOf(card, talk) === 'open')) };
  // What the person's words settle here stays on the card, for it is open again when the agent never gets them.
  const settled = extractValidAnsweredDecisions(found);
  const items = found.items.filter((_, i) => !verdicts[i] || settled[i]);
  // The card stays as the person closed it, or as a newer question left it. Words typed in T3 are only taken for an answer.
  const isLeft = own && !takes.includes(own) && (own.resolutionNote === ASKED_AGAIN || (isShut(own) && own.resolutionNote !== IN_T3));
  if (!own || isLeft) return { items, link: { card: null, askedAgain: false }, ...(named ? { retired: named } : {}) };
  const answeredBefore = found.items.flatMap((item, i): Answered[] => {
    const { card, answeredAt, said } = verdicts[i] ?? {};
    return card === own && answeredAt && !settled[i] ? [{ item, answeredAt, ...(said ? { said } : {}) }] : [];
  });
  const before = partners(own.items, items, nearness);
  const isNew = (item: NeedsOperatorItem) => !before.includes(item) && (own.status === 'snoozed' || isSignIn(item));
  const isOpen = fateOf(own, talk) === 'open';
  const askRead = isOpen ? daysFor(found, items, own) : null;
  return {
    items, link: { card: own, askedAgain: !isOpen || items.some(isNew) }, ...without(own), ...(named && named !== own ? { retired: named } : {}),
    ...(answeredBefore.length ? { answeredBefore } : {}), ...(askRead ? { askRead } : {}),
  };
}
