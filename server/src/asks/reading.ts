import { isShown, sourceMessageId } from '../shown-text.js';
import {
  asksTwice, BROUGHT_NAMES, LONGEST_BROUGHT, PLAIN_ANSWERS,
  type AnswerEffect, type AskItem, type AskItemKind, type AskReading, type Brought, type Needed, type NeedsOperatorItem, type NextNeeded, type OfferedAnswer, type OfferedDefault,
  type Priority,
} from '@dusk/shared/types';
import { OBJECTION, ownDefault, proposedDefaultAction, saysNoDefault } from '@dusk/shared/decision-policy';
import { hashDecisionItem, itemPrefix, sentWords, sha256Hex } from '@dusk/shared/decisions';
import { ASKS_LEAVE } from '../answers/numbered.js';
import { asksForPassword } from '../answers/question.js';
import { extractDeadlineLabel } from '../collectors/deadlines.js';
import { personToday } from '../person-time.js';
import { withoutLinksAndKeys } from '../services/automation-llm.js';
import { asksOnceMore, isDecisionItemSensitive } from '../services/decisions.js';
import { FIGURE, figureNames, sharesWord } from './agents-words.js';
import { passage, passedOn, theirParts, wordToHear } from './cited.js';
import { deadlineOf, firstMoment, neededBy, type GivenNeed } from './needed.js';
import type { LookEnd } from '../look/look.js';
import type { Need } from '../look/question.js';
import type { AskQuestion, PlanAnswer, Sentence, SentMessage } from './question.js';
import { citedParts, hidesSomething, holdsMost, isMasked, isWhole, loose, placeOf, plainWords, sentencesOf, short, touches, type Span } from './words.js';

/**
 * Turns what a plan pointed at into the items of a card. Every word that a button says or sends is cut out of the thread
 * here. What does not hold is left out, and an ask that the rules found and the plan says nothing about stays on the card
 * in the words of the rules.
 */

/** Words of the thread, with the message they stand in. */
export interface Quoted { messageId: string; quote: string }

/** Later words that settle an ask, whose they are, and when they were written. The quote is empty where the person gave only a link or a code. */
export interface SettlingWords extends Quoted { by: 'agent' | 'person'; at: string | null }

/** An ask of the rules that waits no more. */
export interface GoneAsk {
  /** Its place among those that the rules found. */
  rule: number;
  /** Null when it never was an ask. */
  settledBy: SettlingWords | null;
}

/** Work that the agent has finished and that the person may look at or try. `what` and `look` are the plan's words. */
export interface FinishedPiece {
  what: string;
  look: string | null;
  url: string | null;
  /** The message in which the agent says so. */
  messageId: string;
  at: string | null;
}

export interface ReadAsk extends Pick<AskReading, 'title' | 'needsYou'> {
  items: NeedsOperatorItem[];
  /** For each of them the message in which it stands: the one that asks, or a later one. */
  askedIn: string[];
  /** For each ask of the rules the places of its items in `items`: several for one that asks for two things, none for one that is gone. */
  ofRules: number[][];
  /** The marks of these asks. A reading from before a card showed what was read has none, and was made with the items of the rules alone. */
  marks?: string[];
  gone: GoneAsk[];
  finished: FinishedPiece | null;
  /** The next time that the agent needs the person for something that waits for nothing now. An item has its own `needed`. */
  next: NextNeeded | null;
}
/** `wrong`: why nothing of the answer can go on a card, which then stays as the rules made it. */
export type Reading = ReadAsk | { wrong: string };

const MOST = { items: 8, answers: 4, brings: 3, title: 90, ask: 200, about: 300, quote: 300, label: 40, does: 600, to: 60, finished: 120, look: 200, next: 120 };
const LONGEST_ANSWER = 200;
const PRIORITY: Record<PlanAnswer['items'][number]['urgency'], Priority> = { now: 'urgent', today: 'high', normal: 'normal', low: 'low' };
const APPS: Record<string, RegExp> = {
  WhatsApp: /whats\s?app/i, Slack: /slack/i, Signal: /signal/i, Telegram: /telegram/i, iMessage: /imessage/i, SMS: /\bsms\b|text message/i,
  Email: /e-?mail|gmail|outlook/i, Teams: /\bteams\b/i, Discord: /discord/i, LinkedIn: /linkedin/i, Instagram: /instagram/i,
  Messenger: /messenger/i, Linear: /\blinear\b/i, GitHub: /github/i,
};
/** What the plan writes for an answer that needs no words of the message. */
const PLAIN = new Map<string, { label: string; says: string; all?: true }>([
  ['yes', { label: 'Yes', says: PLAIN_ANSWERS.yes }],
  ['no', { label: 'No', says: PLAIN_ANSWERS.no }],
  ['yes to all', { label: 'Yes to all', says: PLAIN_ANSWERS.yesToAll, all: true }],
  ['no to all', { label: 'No to all', says: PLAIN_ANSWERS.noToAll, all: true }],
]);

/** `rules` are the items that the rules found in the same message, in the order in which the question gave them as guesses. */
export function readAnswer(answer: PlanAnswer, question: AskQuestion, rules: readonly NeedsOperatorItem[] = []): Reading {
  const items = answer.items.filter(({ kind }) => kind !== 'aside').length;
  return items > MOST.items ? { wrong: 'It found more than eight things to do.' } : new Reader(question, rules).read(answer);
}

/**
 * The same for the `parts` that an earlier reading found in the only ask of a card, which is `own`. Where this reading takes all of them
 * back, that ask is judged by itself: the agent can say there that it needs the person, and no plan takes that back.
 */
export function readParts(answer: PlanAnswer, question: AskQuestion, parts: readonly NeedsOperatorItem[], own: NeedsOperatorItem): Reading {
  const reading = readAnswer(answer, question, parts);
  if ('wrong' in reading || reading.gone.length < parts.length || reading.gone.some(({ settledBy }) => settledBy)) return reading;
  const whole = readAnswer({ ...answer, guesses: [{ guess: 1, is: 'no ask', line: 0 }] }, question, [own]) as ReadAsk;
  return {
    ...whole, marks: [own, ...parts].map((one) => hashDecisionItem(one)), ofRules: [...whole.ofRules, ...reading.ofRules],
    gone: [...whole.gone, ...reading.gone.map((one) => ({ ...one, rule: one.rule + 1 }))],
  };
}

/** An item that belongs on a card. */
type WaitingItem = PlanAnswer['items'][number] & { kind: AskItemKind };
/** Where somebody says something themselves, and their words without what leads up to them. */
interface Place extends Span { message: SentMessage; words: string; number: number | null }
/** An item on its way to the card, with the rules' asks that it means. */
interface Read { item: WaitingItem; place: Place }

class Reader {
  private readonly asked: SentMessage;
  private readonly thread: string;
  /** What the agent and the person say themselves. */
  private readonly ownWords: string;
  private readonly figures: Set<string>;
  private readonly partsOf = new Map<SentMessage, { cited: Span[]; reported: Span[]; doubtful: Span[] }>();

  constructor(private readonly question: AskQuestion, private readonly rules: readonly NeedsOperatorItem[]) {
    this.asked = question.messages[question.asked];
    this.thread = question.messages.map(({ sent }) => loose(sent.text).text).join('\n');
    this.figures = new Set(this.thread.match(FIGURE)?.flatMap(figureNames));
    this.ownWords = question.sentences.filter(({ message, span }) => message.by !== 'other' && !this.isOthers(message, span))
      .map(({ message, span }) => loose(message.text.slice(span.start, span.end)).text).join('\n');
  }

  read({ guesses, items, title, finished, next }: PlanAnswer): ReadAsk {
    const candidates = items.flatMap(({ kind, ...item }): Read[] => {
      const place = kind !== 'aside' && this.asking(item);
      return place ? [{ item: { ...item, kind }, place }] : [];
    });
    const holders = this.rules.map((): Read[] => []);
    /** The defaults that the plan names for asks that have an answer. They go, and still say whose default it is. */
    const ofAnswered = this.rules.map((): string[] => []);
    const pointed = candidates.filter((one) => {
      const split = candidates.some((other) => one !== other && one.place.message === other.place.message && touches(one.place, other.place));
      const matches = this.partsOfAsk(one, split);
      // A later message can ask again. The answer to this one is final, even if the plan calls it open.
      if (!matches.length && one.item.guesses.length && this.rules.some((rule) => rule.reading && this.holds(one.place, rule))) return false;
      if (one.place.message === this.asked && matches.some((index) => this.question.answered.has(index))) {
        for (const index of matches) ofAnswered[index].push(...one.item.default.slice(0, 1).map(({ lines }) => this.own(lines).map(({ words }) => words).join(' ... ')));
        return false;
      }
      if (!matches.length && one.place.message !== this.asked && (one.item.kind === 'offer' || this.question.past?.(one.place.message))) return false;
      for (const index of matches) holders[index].push(one);
      return true;
    });
    const gone = this.rules.flatMap((_, index) => {
      const said = holders[index].length ? undefined : guesses.find(({ guess }) => guess === index + 1);
      return said ? this.gone(index, said) : [];
    });
    const left = this.rules.filter((_, index) => !holders[index].length && !gone.some(({ rule }) => rule === index));
    const isAlone = pointed.length + left.length === 1;
    const several = !isAlone || this.rules.length > 1;
    const made = new Map(pointed.map((one) => [one, this.item(one.item, one.place, several, isAlone)]));
    for (const [{ place }, item] of made) {
      // A time in the sentence that asks for another item belongs to that one.
      const isElsewhere = pointed.some((other) => other.place.words === item.needed?.quote && other.place.words !== place.words);
      if (isElsewhere) Object.assign(item, { needed: null, deadlinePkt: null, deadlineAt: null });
    }
    const later = this.next(next[0]);
    // What the plan takes for the next time that the person is needed is the day of an ask that waits in the same words.
    const dayOf = ({ words, message }: Pick<Place, 'words' | 'message'>): Needed | null => {
      if (!later || later.messageId !== message.id || !loose(later.quote).text.includes(loose(short(words, MOST.quote)).text)) return null;
      const { what: _, ...needed } = later;
      return needed;
    };
    for (const [{ place }, item] of made) {
      const needed = item.needed ? null : dayOf(place);
      if (needed) Object.assign(item, { needed, ...deadlineOf(needed) });
    }
    const elsewhere = this.keepOfRules(pointed.map((one) => ({ one, item: made.get(one)! })), holders, ofAnswered);
    const kept = new Map(left.map((rule) => [rule, this.byRules(rule, several, dayOf({ words: plainWords(rule.ask), message: this.asked }), elsewhere.has(rule))]));
    const sorted = [
      ...pointed.map((one) => ({ item: made.get(one)!, at: this.order(one.place), message: one.place.message })),
      ...left.map((rule) => ({ item: kept.get(rule)!, at: this.order({ message: this.asked, start: this.asked.sent.find(rule.ask)[0]?.start ?? Infinity }), message: this.asked })),
    ].sort((a, b) => a.at[0] - b.at[0] || a.at[1] - b.at[1]);
    const read = sorted.map(({ item }) => item);
    const ofRules = this.rules.map((rule, index) => [...holders[index].map((one) => made.get(one)!), ...(kept.has(rule) ? [kept.get(rule)!] : [])].map((item) => read.indexOf(item)));
    const numbers = read.map(({ reading }) => reading!.number);
    for (const { reading } of read) {
      if (reading!.number !== null && numbers.filter((one) => one === reading!.number).length > 1) reading!.sharesNumber = true;
    }
    // Two asks in one sentence can have the same words, so a number tells them apart.
    const names = read.map((item, index) => itemPrefix(item, index, true));
    names.forEach((name, index) => {
      if (names.filter((one) => one === name).length > 1) read[index].reading!.nth = names.slice(0, index + 1).filter((one) => one === name).length;
    });
    return {
      title: this.said(title, MOST.title) || short(read[0]?.ask ?? plainWords(this.asked.text), MOST.title),
      needsYou: read.some(({ reading }) => reading!.kind !== 'offer'),
      items: read, askedIn: sorted.map(({ message }) => message.id), ofRules, gone, finished: this.finished(finished[0]),
      // An item with the same words says it already.
      next: later && !read.some((item) => item.needed?.quote === later.quote) ? later : null,
    };
  }

  private finished(piece: PlanAnswer['finished'][number] | undefined): FinishedPiece | null {
    if (!piece) return null;
    const [place] = this.own([piece.line], true);
    const what = place && this.said(piece.what, MOST.finished);
    if (!what) return null;
    const url = this.question.links[piece.link - 1] ?? null;
    // How to look at it leads nowhere without the link that it speaks of.
    const holds = url === null || this.givenBy(url) !== null;
    return {
      what, look: (holds && this.said(piece.look, MOST.look, this.ownWords)) || null, url: holds ? url : null, messageId: place.message.id, at: place.message.at,
    };
  }

  private next(given: PlanAnswer['next'][number] | undefined): NextNeeded | null {
    const what = given && this.said(given.what, MOST.next);
    const needed = what && this.needed(given, () => true);
    return needed ? { ...needed, what } : null;
  }

  private order({ message, start }: Pick<Place, 'message' | 'start'>): [message: number, letter: number] {
    return [this.question.messages.indexOf(message), start];
  }

  private item(item: WaitingItem, place: Place, several: boolean, isAlone: boolean): NeedsOperatorItem {
    // The agent's own words stand in for a sentence of the plan that does not hold.
    const ask = this.said(item.ask, MOST.ask) || short(place.words, MOST.ask);
    const about = this.said(item.about, MOST.about);
    const found = item.brings.slice(0, MOST.brings).map((given) => {
      const outbound = item.kind === 'do' && (given.what === 'question' || given.what === 'text') && this.name(given.to);
      const one = outbound ? { ...given, what: 'message' as const } : given;
      return { one, brought: this.brought(one, item.kind === 'do', place) };
    });
    const brings = found.flatMap(({ brought }) => (brought === 'hidden' ? [] : brought ?? []));
    // Texts for two people are no message that went out with one press.
    if (brings.filter(({ what }) => what === 'message').length > 1) {
      for (const one of brings) if (one.what === 'message') one.what = 'text';
    }
    const lost = found.find(({ one: { what }, brought }) => !brought && !brings.some((other) => what === 'message' ? other.what === 'message' : BROUGHT_NAMES[other.what] === BROUGHT_NAMES[what]) &&
      !(what === 'file' && NAMES_A_FILE.test(loose(place.message.text).text)))?.one;
    const missing = lost ? { what: lost.what, to: this.name(lost.to), says: '' } : null;
    if (missing) missing.says = askFor(missing);
    const message = brings.find(({ what }) => what === 'message');
    const [without] = item.default;
    // Below a mail nobody can say whose word it is, and it has to be seen.
    const sure = without ? this.own(without.lines) : [];
    const from = sure.length || !without ? sure : this.own(without.lines, true);
    const does = from.map(({ words }) => words).join(' ... ');
    const recommended = item.kind === 'do' ? null : this.recommended(item);
    const answers = item.kind === 'do' ? [this.whenDone(item.answers, place, message)] : this.answers(item.answers, place.message, isAlone, recommended);
    // What was said before the ask is about something else, or the ask itself says it again.
    const needed = item.needed[0] && this.needed(item.needed[0], ({ by }, at) => (by === 'agent' ? at >= this.question.asked : at > this.question.asked));
    const reading: AskItem = {
      kind: item.kind, number: place.number, oneOfSeveral: several, about, quote: short(place.words, MOST.quote), open: item.words || !answers.length,
      answers, default: does && !saysNoDefault(does) ? byItself(does, sure.length ? without.effect : heaviest([without.effect, 'unsure']), from.map(({ message, start, end }) => message.text.slice(start, end))) : null, brings, missing, priority: item.kind === 'offer' ? 'low' : PRIORITY[item.urgency],
    };
    if (recommended === 0 && reading.default && !reading.default.waits) reading.default.recommended = true;
    const whole = { ask, ...(about && { context: about }), ...withDefault(reading), deadlinePkt: null, deadlineAt: null, ...(needed && { ...deadlineOf(needed), needed }), reading };
    // The rules know words that go outside or cannot be taken back. Where they find one, a press asks once more whatever the plan says.
    const isSensitive = isDecisionItemSensitive(whole);
    reading.answers = answers.map((one, index) => ({ ...one, confirm: asksOnceMore(whole, index, isSensitive) }));
    if (reading.default) {
      reading.default.confirm = asksOnceMore(whole, 'default', isSensitive);
      whole.reversible &&= !reading.default.confirm;
    }
    return whole;
  }

  /** The place of the answer that the agent recommends, from 1 on, or 0 for its default. Null when it says so nowhere itself, or names two. */
  private recommended({ recommends }: WaitingItem): number | null {
    const [one] = recommends;
    if (!one || recommends.length > 1) return null;
    const [place] = this.own([one.line]);
    if (!place) return null;
    // "## My recommendation" stands above the sentence that has the answer.
    const above = place.message.text.slice(0, place.start).trimEnd().split('\n').at(-1)!.trim();
    const heading = /^#|[:*]$/.test(above) ? above : '';
    return recommendsIt(place.words) || (recommendsIt(heading) && !SPEAKS_AGAINST.test(place.words)) ? one.answer : null;
  }

  private answers(given: PlanAnswer['items'][number]['answers'], message: SentMessage, isAlone: boolean, recommended: number | null): OfferedAnswer[] {
    const offered = given.map(({ says, effect }) => ({ plain: PLAIN.get(says.trim().toLowerCase().replace(/[.!]$/, '')), words: this.offered(says, message), effect }));
    const all = offered.map(({ plain, words, effect }, index) => {
      const mark = recommended === index + 1 ? { recommended: true as const } : {};
      if (!plain) return words ? answer(short(words, MOST.label), words, effect, mark) : null;
      // One word for several items would answer only the one it stands on.
      if (plain.all && !isAlone) return null;
      // The agent can have another default, so a bare yes could be one to that.
      const says = !mark.recommended ? plain.says : plain.says === PLAIN_ANSWERS.yes ? PLAIN_ANSWERS.yesAsRecommended : plain.says === PLAIN_ANSWERS.no ? PLAIN_ANSWERS.noAsRecommended : plain.says;
      return answer(plain.label, says, effect, mark);
    }).filter((one) => one !== null);
    const best = all.find((one) => one.recommended)?.says.toLowerCase();
    const answers = eachOnce(all).map((one) => (one.says.toLowerCase() === best ? { ...one, recommended: true as const } : one));
    // Some of the choices would look like all of them.
    return answers.length <= MOST.answers && offered.every(({ plain, words }) => plain || words) ? answers : [];
  }

  /** For something that the person does themselves: "Done", which says the word that the agent wants to hear then, where it names one. */
  private whenDone(given: PlanAnswer['items'][number]['answers'], { message, start, end }: Place, text: Brought | undefined): OfferedAnswer {
    // Of several words nobody can say which one tells that it is done. The button does not show what it says, so it is only the
    // word that the agent puts in quotation marks where it asks for this.
    const isAsked = given.length === 1 && loose(given[0].says).text === loose(wordToHear(message.text.slice(start, end)) ?? '').text;
    const word = isAsked ? this.offered(given[0].says, message) : null;
    // The agent goes on with what it said, also when it hears another word than the one it named.
    const effect = given.length ? heaviest(given.map((answer) => answer.effect)) : 'unsure';
    const sent = text && sentWords(text.to, text.text);
    return sent ? answer('Done', word ? `${ended(word)} ${sent}` : sent, effect, { sent: true }) : answer('Done', word || PLAIN_ANSWERS.done, effect);
  }

  /** Words of the agent that somebody can answer with. Null when it does not say them itself in this message. */
  private offered(words: string, message: SentMessage): string | null {
    const place = message.sent.find(words).find((span) => isWhole(message.text, span) && !this.isCited(message, span));
    const says = place ? plainWords(message.text.slice(place.start, place.end)) : '';
    return says && says.length <= LONGEST_ANSWER && !isMasked(says) ? says : null;
  }

  /** A line may hold several guesses. A named guess wins over the other words on that line.
   * Even the last part left has a quote of its own, from this reading or the previous one. */
  private partsOfAsk(one: Read, split: boolean): number[] {
    const { message, start, end } = one.place;
    const partOf = (text: string) => message.sent.find(text).find((span) => span.start >= start && span.end <= end && isWhole(message.text, span));
    const part = (split || this.rules.some((rule) => rule.reading)) && one.item.part.trim() && partOf(one.item.part);
    const use = (span: Span) => {
      const words = plainWords(message.text.slice(span.start, span.end));
      if (words) one.place = { ...one.place, ...span, words };
    };
    if (part) use(part);
    const matches = this.rules.flatMap((rule, index) => {
      if (part && !this.holds(one.place, rule)) return [];
      const named = one.item.guesses.includes(index + 1);
      return (named ? this.means(one, rule) : !one.item.guesses.length && this.holds(one.place, rule)) ? [index] : [];
    });
    if (!part && message === this.asked && matches.length === 1) {
      const quote = this.rules[matches[0]].reading?.quote;
      const span = quote && partOf(quote);
      if (span) use(span);
    }
    return matches;
  }

  /** The question can share its lines with a default or an explanation. */
  private asking({ lines, default: [without] }: Pick<PlanAnswer['items'][number], 'lines' | 'default'>): Place | undefined {
    const ask = lines.filter((line) => !without?.lines.includes(line));
    const places = this.own(ask.length ? ask : lines, true);
    return places.find((place) => this.rules.some((rule) => this.holds(place, rule))) ?? places.find(({ words }) => words.includes('?')) ?? places.at(-1);
  }

  /** What the agent says itself in these sentences, in the message that asks or in a later one. `orDoubtful` as below. */
  private own(numbers: readonly number[], orDoubtful = false): Place[] {
    const { messages, asked } = this.question;
    return this.places(numbers, (message) => message.by === 'agent' && !isShown(message.id) && messages.indexOf(message) >= asked, orDoubtful);
  }

  /**
   * What somebody says themselves in these sentences. Those that follow each other are one place. `orDoubtful`: also where nobody
   * can say whether a mail goes on, because an ask below it is lost otherwise.
   */
  private places(numbers: readonly number[], isTheirs: (message: SentMessage) => boolean, orDoubtful = false): Place[] {
    const { sentences } = this.question;
    const parts: Sentence[][] = [];
    let before = 0;
    for (const number of [...new Set(numbers)].sort((a, b) => a - b)) {
      const one = sentences[number - 1];
      if (!one || !isTheirs(one.message) || this.isOthers(one.message, one.span, orDoubtful)) continue;
      if (ONLY_STATE.test(one.message.text.slice(one.span.start, one.span.end))) continue;
      if (number === before + 1 && parts.at(-1)?.[0].message === one.message) parts.at(-1)!.push(one);
      else parts.push([one]);
      before = number;
    }
    return parts.flatMap((part) => {
      const { message, span: { start } } = part[0];
      const { end } = part.at(-1)!.span;
      const text = message.text.slice(start, end);
      const words = short(quoted(message, text.slice(leadOf(text))), 1_000);
      return words ? [{ message, start, end, words, number: numberAt(message.text, start, end) }] : [];
    });
  }

  private parts(message: SentMessage) {
    const known = this.partsOf.get(message);
    if (known) return known;
    const parts = { cited: citedParts(message.text), ...theirParts(message.text) };
    this.partsOf.set(message, parts);
    return parts;
  }

  /** Whether a part of these words is a quotation, code, or what somebody else wrote. */
  private isCited(message: SentMessage, span: Span): boolean {
    const { cited, reported, doubtful } = this.parts(message);
    return [...cited, ...reported, ...doubtful].some((part) => touches(part, span));
  }

  /** Whether a sentence is not its writer's. 'Nora says "all fine", shall I merge?' is, and 'Nora wrote: "Shall we pay?"' is not. */
  private isOthers(message: SentMessage, span: Span, orDoubtful = false): boolean {
    const { cited, reported, doubtful } = this.parts(message);
    return [...cited, ...(orDoubtful ? [] : doubtful)].some((part) => touches(part, span)) ||
      reported.some((part) => touches(part, span) && (span.start >= part.start || !/[\p{L}\p{N}]/u.test(message.text.slice(part.end, span.end))));
  }

  /** The message in which the agent or the person gives this link themselves. Null for one that only a mail or a program gives, or that is not whole. */
  private givenBy(link: string): SentMessage | null {
    if (isMasked(link) || hidesSomething(link)) return null;
    return this.question.messages.find((message) => {
      if (message.by === 'other') return false;
      const { reported, doubtful } = this.parts(message);
      for (let start = message.text.indexOf(link); start >= 0; start = message.text.indexOf(link, start + 1)) {
        const line = message.text.slice(message.text.lastIndexOf('\n', start) + 1, start);
        if (!/^\s*>/.test(line) && ![...reported, ...doubtful].some((part) => touches(part, { start, end: start + link.length }))) return true;
      }
      return false;
    }) ?? null;
  }

  // ---- What the rules found ----

  private holds(place: Place, rule: NeedsOperatorItem): boolean {
    if (place.message !== this.asked) return false;
    const [own, words] = [place.words, plainWords(rule.ask)].map((one) => loose(one).text);
    return this.asked.sent.find(rule.ask).some((span) => touches(span, place)) || own.includes(words) || words.includes(own);
  }

  /** Whether an item that the plan gives for an ask of the rules can be that one: at its words, which the rules shorten, or in a later message that speaks of the same. */
  private means({ item, place }: Read, rule: NeedsOperatorItem): boolean {
    return this.own(item.lines, true).some((one) => this.holds(one, rule) || (one.message === this.asked && holdsMost(one.words, rule.ask))) ||
      (place.message !== this.asked && sharesWord(place.words, rule.ask));
  }

  /** An ask of the rules that waits no more, as the plan says. Nothing when the words that should have settled it do not hold. */
  private gone(rule: number, { is, line }: PlanAnswer['guesses'][number]): GoneAsk[] {
    const { isAccess, isCalledFor } = this.question;
    const binds = isAccess || isBinding(this.rules[rule]);
    // That the agent needs the person is its own word there, and no reading takes that back. What only another reading found is none of it.
    if (is === 'no ask') return binds || (isCalledFor && !this.rules[rule].mark) ? [] : [{ rule, settledBy: null }];
    const settledBy = is === 'settled' && settlingWords(this.question, line, this.question.asked, binds ? this.question.verified?.get(rule) === line ? 'verified' : 'person' : 'either');
    return settledBy ? [{ rule, settledBy }] : [];
  }

  /**
   * What the rules know for sure of an ask is not lost with the reading: what the agent does by itself, and by when it acts. Any other day
   * is the plan's. They give one default to several asks, and once the plan named all of it on some of these it is for no other. Gives the
   * rules whose default stands elsewhere.
   */
  private keepOfRules(read: { one: Read; item: NeedsOperatorItem }[], holders: readonly Read[][], ofAnswered: readonly string[][]): ReadonlySet<NeedsOperatorItem> {
    const named = holders.map((some, index) => [...read.flatMap(({ one, item }) => (some.includes(one) ? [item.reading!.default?.does ?? ''] : [])), ...ofAnswered[index]]);
    const isOwn = this.rules.map((rule, index) => !rule.hasDefault || holdsAll(named[index], plainWords(rule.defaultAction)));
    const elsewhere = new Set(this.rules.filter((rule, index) => {
      // Where the agent wrote it more than once, each of its asks can have one.
      if (isOwn[index] || this.asked.sent.find(rule.defaultAction).length > 1) return false;
      const action = plainWords(rule.defaultAction);
      const all = [...this.rules.entries()];
      const now = all.flatMap(([at, one]) => (one.hasDefault && one.defaultAction === rule.defaultAction ? named[at] : []));
      if (holdsAll(now, action)) return true;
      // Else the last reading counts for those with an answer, which a plan leaves out, so that no other gets it back because of that. Where
      // one that waits has less of it than it had, nobody can say whose the rest is.
      const had = all.filter(([, one]) => (one.reading ? isPieceOf(one.reading.default?.does ?? '', action) : one.hasDefault && one.defaultAction === rule.defaultAction));
      return had.every(([at, { reading }]) => this.question.answered.has(at) || holdsAll(named[at], plainWords(reading?.default?.does ?? action))) &&
        holdsAll([...now, ...had.flatMap(([at, { reading }]) => (named[at].length ? named[at] : [reading?.default?.does ?? action]))], action);
    }));
    /** One ask of the rules can be two items, and only one of them is due then: the one that names the time, or for which the plan read one. */
    const due = this.rules.map(({ deadlineAt, deadlinePkt }, index) => {
      if (!deadlineAt) return [];
      const named = holders[index].filter(({ place }) => deadlinePkt && loose(place.words).text.includes(loose(deadlinePkt).text));
      const timed = read.filter(({ one, item }) => holders[index].includes(one) && item.needed).map(({ one }) => one);
      return named.length ? named : timed.length ? timed : holders[index];
    });
    for (const { one, item } of read) {
      const mine = this.rules.flatMap((rule, index) => (holders[index].includes(one) ? [{ rule, index }] : []));
      const reading = item.reading!;
      const isMissed = reading.default === null;
      const acts = !isMissed && !reading.default!.waits;
      // The agent acts by itself when nobody answers, or wants it by a day that the rules see too, so it is no offer that can wait.
      if (reading.kind === 'offer' && mine.some(({ rule }) => (rule.hasDefault && !elsewhere.has(rule)) || (rule.deadlineAt && item.needed))) Object.assign(reading, { kind: 'ask', priority: 'normal' });
      const acting = mine.filter(({ rule }) => rule.hasDefault);
      // What the agent does at a time is more than waiting, whatever the plan says.
      const isTimed = Boolean(reading.default?.waits) && acting.some(({ rule }) => !elsewhere.has(rule) && extractDeadlineLabel(rule.defaultAction));
      const isBack = isTimed || acting.some(({ rule, index }) => !isOwn[index] && !elsewhere.has(rule));
      if (isBack) {
        const back = acting.filter(({ rule }) => !elsewhere.has(rule));
        const each = back.map(({ rule }) => defaultOfRule(rule)).filter((one): one is OfferedDefault => one !== null);
        if (each.length) {
          Object.assign(item, withDefault(Object.assign(reading, { default: byItself(each.map(({ does }) => does).join(' '), heaviest([...each, reading.default ?? { effect: 'none' as const }].map(({ effect }) => effect)), back.map(({ rule }) => rule.defaultAction)) })));
        }
      }
      // The rules find a time in any words, such as the hour of another step, or the day until which the agent does nothing. It counts
      // where the plan says too that the agent acts by itself, or where the default names nothing but a time. Where the plan has no day, a
      // default that it missed keeps its time, since nothing else would tell the person before the agent acts. One that it takes for
      // waiting does so only when it names the hour.
      const does = reading.default?.does ?? '';
      const isOfAnother = (rule: NeedsOperatorItem) => elsewhere.has(rule) && isTimeOfDefault(rule) && !extractDeadlineLabel(does) && !isPieceOf(does, plainWords(rule.defaultAction));
      const [first] = mine.filter(({ rule, index }) => !isOfAnother(rule) && ((due[index].includes(one) && (acts || isOnlyTime(rule))) ||
        ((isBack || elsewhere.has(rule)) && !item.needed && rule.deadlineAt && rule.hasDefault && (isMissed || HAS_CLOCK.test(rule.defaultAction))))).map(({ rule }) => rule)
        .sort((a, b) => Date.parse(a.deadlineAt!) - Date.parse(b.deadlineAt!));
      if (first) Object.assign(item, untilOfRule(first, item.needed ?? null));
    }
    return elsewhere;
  }

  /** An ask that the plan says nothing about, in the words of the rules. `isElsewhere`: its default is for others, so it has none, and a number of its own beside them. */
  private byRules(given: NeedsOperatorItem, several: boolean, needed: Needed | null, isElsewhere: boolean): NeedsOperatorItem {
    const rule = isElsewhere ? { ...given, defaultAction: '', hasDefault: false, reversible: false, ...(isTimeOfDefault(given) && { deadlinePkt: null, deadlineAt: null }) } : given;
    const ask = plainWords(rule.ask);
    const reading: AskItem = {
      kind: 'ask', number: (isElsewhere && rule.itemNumber) || null, oneOfSeveral: several, about: rule.context ?? '', quote: short(ask, MOST.quote), open: true, answers: [],
      // What only a plan found has the default that it read before.
      default: given.hasDefault ? defaultOfRule(rule) : defaultOfRule(rule) ?? given.reading?.default ?? null, brings: [], missing: null, priority: 'normal',
    };
    return {
      ask: rule.ask, ...(rule.context && { context: rule.context }), ...withDefault(reading), reading,
      ...(rule.deadlineAt ? untilOfRule(rule, needed) : { deadlinePkt: rule.deadlinePkt, deadlineAt: rule.deadlineAt, ...(needed && { needed, ...deadlineOf(needed) }) }),
    };
  }

  // ---- What an item points at ----

  /** When somebody is needed, where the agent or the person says it themselves in a message that counts, by its place among all. */
  private needed({ line, more, ...given }: GivenNeed & { line: number; more: number[] }, counts: (message: SentMessage, at: number) => boolean): Needed | null {
    const { messages } = this.question;
    const isTheirs = (message: SentMessage) => message.by !== 'other' && !isShown(message.id) && counts(message, messages.indexOf(message));
    const [day] = this.places([line], isTheirs);
    if (!day) return null;
    const places = this.places([line, ...more], isTheirs);
    // Whose day it is, is a matter of the words that name it, not of others about the same. The person's can move an ask to a later one, so
    // their own words have to name it.
    const saidBy = day.message.by === 'person' ? 'person' as const : 'agent' as const;
    const needed = neededBy(given, {
      quote: places.map(({ words }) => words).join(' ... '), messageId: day.message.id, saidBy, at: day.message.at,
    }, saidBy === 'person' ? day.words : undefined);
    return needed && { ...needed, quote: short(needed.quote, MOST.quote) };
  }

  /** `hidden`: the thread holds it, but a piece of it was left out before Dusk got it, or it is too long for a card. */
  private brought({ what, lines, link, ...given }: PlanAnswer['items'][number]['brings'][number], isToDo: boolean, asking: Place): Brought | 'hidden' | null {
    const { sentences, links } = this.question;
    const via = Object.keys(APPS).find((app) => APPS[app].test(given.via) && APPS[app].test(this.thread)) ?? null;
    if (what === 'link') {
      const text = links[link - 1];
      const from = text && this.givenBy(text);
      if (!text) return null;
      return from ? { what, to: this.name(given.to), via, text, messageId: sourceMessageId(from.id), writtenAt: from.at } : 'hidden';
    }
    const [from, until] = [Math.min(...lines), Math.max(...lines)];
    const [first, last] = [sentences[from - 1], sentences[until - 1]];
    if (!first || first.message !== last?.message) return null;
    const isWords = what === 'text' || what === 'message';
    // The person sends it in their own name, so it comes from the agent or from them, and from no other agent or program.
    if (isWords && first.message.by === 'other') return null;
    const spans = sentences.slice(from - 1, until).map(({ span }) => span);
    const text = passage(first.message.text, spans, isWords && first.message === asking.message && spans.some((span) => touches(span, asking)), given.to);
    if (!text) return null;
    if (text.length > LONGEST_BROUGHT || (isWords && (isMasked(text) || text.includes('[redacted]')))) return 'hidden';
    const to = this.name(given.to, text);
    // The agent's text for somebody that the person has to send is a message, whatever the plan calls it. One that the agent sends is none.
    const isMessage = isToDo && to !== null && first.message.by === 'agent';
    return { what: !isWords ? what : isMessage ? 'message' : 'text', to, via, text, messageId: sourceMessageId(first.message.id), writtenAt: first.message.at };
  }

  /** A name as the agent or the person has it, also in the text that goes there. It goes out in the person's voice, so it has to be a plain one. */
  private name(given: string, text = ''): string | null {
    const name = plainWords(given);
    const isName = name.length <= MOST.to && name.split(' ').length <= 5 && /^[\p{L}\p{N}\p{M} .'&@+-]+$/u.test(name) && !NOBODY.test(name);
    return isName && [this.ownWords, loose(text).text].some((words) => words.includes(loose(name).text)) ? name : null;
  }

  // ---- The plan's own words ----

  /** On one plain line. A sentence with something that the thread does not hold is left out, and an address that `holder` does not. */
  private said(text: string, most: number, holder = this.thread): string {
    const line = plainWords(text.replace(/\[link \d+\]/g, 'the link').replace(/\[redacted\]/g, 'the key'));
    const sentences = line.split(/(?<=[.!?])\s+(?=[\p{Lu}\p{N}"'\u201c\u2018])/u);
    return short(sentences.filter((sentence) => !hidesSomething(text) && this.isKnown(sentence, holder)).join(' '), most);
  }

  /** Whether the thread holds each figure, each address and each path of this sentence. A link never stands in one. */
  private isKnown(sentence: string, holder: string): boolean {
    const { text } = loose(sentence);
    return !/https?:|www\./i.test(text) && !isMasked(text) &&
      (text.match(FIGURE) ?? []).every((figure) => figureNames(figure).some((name) => this.figures.has(name))) &&
      [ADDRESS, PATH].flatMap((kind) => text.match(kind) ?? []).every((one) => holder.includes(one.replace(/[./]+$/, '')));
  }
}

/** Words of a message as a card shows them. A link that the person gave the agent can open something for whoever has it. */
const quoted = ({ by }: SentMessage, words: string): string => plainWords(by === 'person' ? withoutLinksAndKeys(words) : words);

/** The words on this line, when the person said them after the message at `place`, or the agent where its word is enough. */
export function settlingWords({ sentences, messages }: Pick<AskQuestion, 'sentences' | 'messages'>, line: number, place: number, source: 'person' | 'verified' | 'either' = 'either'): SettlingWords | null {
  const { message, span } = sentences[line - 1] ?? {};
  if (!message || !span || isShown(message.id) || messages.indexOf(message) <= place || !(message.by === 'person' || (message.by === 'agent' && source !== 'person'))) return null;
  const { reported, doubtful } = theirParts(message.text);
  if ([...citedParts(message.text), ...passedOn(message.text), ...reported, ...doubtful].some((part) => touches(part, span))) return null;
  if (!message.sent.whole(span, source !== 'either')) return null;
  const quote = quoted(message, message.text.slice(span.start, span.end));
  const left = quote.replace(/\[(?:link|redacted)\]/g, '');
  // Of an answer that is a link or a code alone nothing is left to show.
  const isBare = left !== quote && !/[\p{L}\p{N}]/u.test(left);
  if (!quote || (isBare && message.by === 'agent')) return null;
  return { messageId: message.id, quote: isBare ? '' : quote, by: message.by, at: message.at };
}

const answer = (label: string, says: string, effect: AnswerEffect, more: Pick<OfferedAnswer, 'sent' | 'recommended'> = {}): OfferedAnswer =>
  ({ label, says, effect, confirm: asksTwice(effect), ...more });

const eachOnce = (answers: OfferedAnswer[]): OfferedAnswer[] =>
  answers.filter((one, index) => answers.findIndex(({ says }) => says.toLowerCase() === one.says.toLowerCase()) === index);

/** The last one weighs most. */
const EFFECTS_BY_WEIGHT: readonly AnswerEffect[] = ['none', 'here', 'unsure', 'outside', 'final'];
const heaviest = (effects: readonly AnswerEffect[]): AnswerEffect => EFFECTS_BY_WEIGHT.findLast((one) => effects.includes(one)) ?? 'none';

/** What the agent does by itself, in its own words. With the effect `none` it only waits. `source`: the same as it wrote it. */
function byItself(does: string, effect: AnswerEffect, source: readonly string[]): OfferedDefault {
  const words = short(does, MOST.does);
  const waits = effect === 'none';
  return {
    does: words, waits, effect, confirm: asksTwice(effect),
    says: waits ? `Your default is fine: ${ended(words)} Leave it so and ask again only when something changes.` : `Go with your default: ${words}`,
    // Nobody can say what was hidden there.
    ...(!source.some(isMasked) && { source: sha256Hex(JSON.stringify(source)).slice(0, 16) }),
  };
}

/** The words with which an agent recommends something. What a vendor recommends is no word of the agent. */
const RECOMMENDS =
  /\b(?:recommend(?!ed by (?!me\b))|suggest(?!ed by (?!me\b))|advi[sc]e|prefer|propos|favou?r|best\b|better\b|(?:would|['\u2019]d) (?:go|take|pick|use|choose)\b|my (?:pick|choice|vote)\b|empfehl|empfohlen(?! von (?!mir\b))|rate zu|vorschlag|schlage\b|w\u00fcrde\b.*\b(?:nehmen|w\u00e4hlen)\b|am besten\b|besser\b)/i;
const SPEAKS_AGAINST = /\b(?:not|never|against|cannot|nor|nicht|nie|niemals|gegen|dagegen|davon ab|kein(?:e[nmrs]?)?)\b|n['\u2019]t\b/i;
/** "I recommend blue, not green" recommends blue. "I do not recommend it" and "I would recommend against it" recommend nothing. */
const recommendsIt = (words: string): boolean => words.split(/[,;.!?]\s/).some((clause) => RECOMMENDS.test(clause) && !SPEAKS_AGAINST.test(clause));

/** What the rules read of it, as an item that was read has it. */
export function defaultOfRule(rule: NeedsOperatorItem): OfferedDefault | null {
  const own = ownDefault(rule);
  const step = rule.hasDefault && !own ? proposedDefaultAction(rule.defaultAction) : '';
  const does = plainWords(step || own?.text || '');
  return does ? byItself(does, step ? (rule.reversible && !isDecisionItemSensitive(rule) ? 'here' : 'unsure') : own?.rests ? 'none' : 'unsure', [rule.defaultAction || rule.defaultNote || '']) : null;
}

/** Whether the time that the rules found for an ask stands in its default alone. */
const isTimeOfDefault = ({ ask, context, defaultAction, hasDefault }: NeedsOperatorItem): boolean =>
  Boolean(hasDefault && extractDeadlineLabel(defaultAction) && !extractDeadlineLabel([ask, context].join('\n')));

/** Whether a text, of one or more pieces of a message, stands in these words. */
const isPieceOf = (text: string, words: string): boolean =>
  text !== '' && text.split(' ... ').every((piece) => loose(words).text.includes(loose(piece.replace(/\.\.\.$/, '')).text));

/** Whether these texts, each of one or more pieces of a message, hold all of these words together. */
function holdsAll(texts: readonly string[], words: string): boolean {
  const read = texts.map((text) => loose(text).text);
  const wanted = loose(words).text;
  const left = read.flatMap((text) => text.split(' ... ')).filter(Boolean).reduce((rest, piece) => rest.replace(piece, ' '), wanted);
  return read.some((text) => text.includes(wanted)) || !/[\p{L}\p{N}]/u.test(left);
}

/** Whether a default names nothing but a time: "Monday at 18:00". */
function isOnlyTime({ hasDefault, defaultAction }: NeedsOperatorItem): boolean {
  const time = extractDeadlineLabel(defaultAction);
  const known = new Set(loose(time ?? '').text.split(' '));
  return Boolean(hasDefault && time) && loose(defaultAction).text.split(/[\s,.]+/).every((word) => known.has(word) || !/\p{L}/u.test(word) || WORDS_OF_TIME.test(word));
}
/** Those that the name of a deadline leaves out. */
const WORDS_OF_TIME = /^(?:at|by|on|until|till|before|from|around|about|the|this|next|morning|afternoon|evening|sharp|latest|o'clock|(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?|\d+(?:st|nd|rd|th))$/;

/** A time of the clock in the words of a deadline. "Friday" has none, though the rules make six in the evening of it. */
const HAS_CLOCK = /\d{1,2}[:.]\d{2}|\d\s*(?:[ap]\.?m\b|uhr\b)|\bnoon\b/i;

/** Until when it is, where the rules found a time in the message, and `needed` is what the plan read. */
function untilOfRule({ deadlinePkt, deadlineAt }: NeedsOperatorItem, needed: Needed | null): Pick<NeedsOperatorItem, 'deadlinePkt' | 'deadlineAt' | 'needed'> {
  const byRule = { deadlinePkt, deadlineAt };
  if (!needed) return byRule;
  // Only the person can move it to a later time than the message says.
  if (needed.saidBy === 'person') return { ...deadlineOf(needed), needed };
  const until = Date.parse(deadlineAt!);
  if (firstMoment(needed) > until) return { ...byRule, needed: null };
  // "You can do it from 14:00 on" does not take back that it is due at 18:00.
  if (needed.is === 'from') return { ...byRule, needed };
  const isThatDay = needed.at === null && HAS_CLOCK.test(deadlinePkt ?? '') && personToday(new Date(until)) === needed.day;
  return isThatDay ? { ...byRule, needed: { ...needed, at: deadlineAt! } } : { ...deadlineOf(needed), needed };
}

/** The default as every item of a card has it. One that only waits is none there. */
function withDefault({ default: agent }: AskItem): Pick<NeedsOperatorItem, 'defaultAction' | 'hasDefault' | 'reversible'> {
  const acts = Boolean(agent && !agent.waits);
  return { defaultAction: acts ? agent!.does : '', hasDefault: acts, reversible: acts && !agent!.confirm };
}

/** "drafts/newsletter.md", "~/plan", "prices.xlsx" */
const NAMES_A_FILE = /(?:^|[\s"'(])(?:~?\/)?(?:[\w.-]+\/)*[\w-]+\.[a-z][a-z0-9]{1,4}(?=$|[\s"'),.:;?!])|(?:^|[\s"'(])~?\/[\w.-]+/;
/** Something with an "@" or a dot inside, such as a mail address, a domain or the name of a file. */
const ADDRESS = /[\p{L}\p{N}._+-]*@[\p{L}\p{N}.-]+|[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]*\p{L}[\p{L}\p{N}_-]*)+/gu;
/** The way to a file or a folder: "~/plan", "/srv/pages", "reports/spring/prices". One slash alone can stand between two words. */
const PATH = /(?<![\p{L}\p{N}./~-])(?:~|\.{1,2})?\/[\p{L}\p{N}._/-]+|(?<![\p{L}\p{N}./~-])[\p{L}\p{N}._-]+(?:\/[\p{L}\p{N}._-]+){2,}/gu;
/** The number of an ask, at the start of its line or behind the sentence before it: "2. Rename the file?", "Question 2: ...". */
const NUMBERED = /(?:^|[.?!:;,]\s+|\(\s*|#|\b(?:question|item|point|decision|ask|no\.?)\s+)[\s>*_-]*\(?(\d{1,2})[.):]\s*[\s*_"'\u201c\u2018`(]*$/i;
const ended = (words: string) => (/[.!?]$/.test(words) ? words : `${words}.`);
/** The line that names how a message ends. It says nothing by itself. */
const ONLY_STATE = /^[\s>*_#-]*(?:NEEDS YOU|DONE|RUNNING|FAILED)[\s*_:.]*$/;
/** What stands before the words of an ask and is none of them: a mark, a number, or the name of a line that ends a message. */
const LEAD = /^(?:[\s>*_#-]+|\(?\d{1,2}[.):][*_]*\s+|(?:needs operator|needs you|default|question|decision)(?:\s*\d{1,2})?\s*:[\s*_]*)+/i;
const leadOf = (text: string) => LEAD.exec(text)?.[0].length ?? 0;
/** The number that a message gives the words from here to there. */
export function numberAt(text: string, start: number, end: number): number | null {
  const line = text.slice(text.lastIndexOf('\n', start - 1) + 1, start + leadOf(text.slice(start, end))).replace(/\s+/g, ' ');
  return Number(NUMBERED.exec(line)?.[1]) || null;
}
/** How a plan speaks of the two who write to each other. Neither is somebody else that a text could go to. */
const NOBODY = /^(?:(?:the|your|an?|ai)\s+)*(?:agent|assistant|person|user|operator|you|me|us|myself|yourself)$/i;

/** A key, a token or a code, as far as an ask is about giving one. "5,000 tokens" and "design tokens" are none. */
const SECRETS = [
  '(?:api|access|secret|private|public|ssh|licen[cs]e|signing|encryption|recovery|deploy|account)[\\s-]*keys?', 'keys? (?:for|to|of)', '(?<![\\d.,]\\s?k?\\s|design\\s)tokens?(?!\\s+colou?rs?\\b)',
  '(?<=(?:paste|send|give|enter|type|share)\\b[^.?!\\n]{0,40})keys?(?=\\s*(?:$|[^\\p{L}\\s]|(?:here|in|into|below|to|for|from|of|again|now|please|once)\\b))', 'secrets?', 'codes?(?=[^.?!\\n]{0,40}\\b(?:text message|sms|your phone|from (?:the|your) (?:\\p{L}+ )?app|sent to you)\\b)',
  '(?<=\\b(?:text message|sms|your phone)\\b[^.?!\\n]{0,40})codes?', 'credentials?', '(?:one[\\s-]?time|verification|security|access|auth(?:entication|orization)?|login|sign-in|sms|2fa|pairing|six[\\s-]digit|6[\\s-]digit)[\\s-]*codes?',
  '2fa|mfa|otp|pin', 'zugangsdaten|anmeldedaten|schlüssel', '(?:einmal|sicherheits|bestätigungs|zugangs|freigabe)-?codes?',
];
/** The same for a sign-in. "The sign-in page" is none. */
const SIGN_INS = [
  '(?:log|sign)[\\s-]?ins?(?!\\s+(?:page|screen|form|button|link|flow|view|text|copy|dialog|box|field|design)s?)', 'log(?:ged)? in|sign(?:ed)? in', 'zugang|anmeldung',
];
const oneOf = (words: readonly string[]) => new RegExp(`(?<!\\p{L})(?:${words.join('|')})(?!\\p{L})`, 'iu');
const SECRET = oneOf(SECRETS);
const ACCESS = oneOf([...SECRETS, ...SIGN_INS]);
/** "Can I have the key?" asks for it, and "Shall I change the key?" does not. */
const TO_GET_IT = /\b(?:i|we) (?:\w+ )?(?:have|get|see|know)\b/i;
/** Whether an ask wants a password, a key or a code from the person. */
export const asksForSecret = (ask: string): boolean => asksForPassword([{ ask }]) || (SECRET.test(ask) && (!ASKS_LEAVE.test(ask) || TO_GET_IT.test(ask)));

/** Whether a line names a password, a key or a code, whatever it says of it. "API_KEY" does too. */
export const namesSecret = (line: string): boolean => asksForPassword([{ ask: line }]) || SECRET.test(line.replaceAll('_', ' '));

// Naming a secret in a report and asking for one in the next sentence are different things.
const GIVE = /(?:^|[:,;(]\s*|\b(?:please|then|and|or|just|now|you|bitte)\s+)(?:send|get me|give|share|paste|enter|type|provide|tell|text|hand|gib|sende|schick|nenn|reply with|respond with|answer with)\b/i;
const NEED = /^(?:needs operator|needs you|waiting on you|from you)\s*[:,-]|\b(?:i|we)(?:['’]ll)? (?:still |also |just |now |will |would )?(?:need|require|lack|(?:am|are) (?:missing|waiting for))\b/i;
const QUESTION = /\b(?:what(?:['’]s)?|which|wie (?:lautet|sind)|was ist|(?:can|could|may) (?:i|we) (?:have|get|see|know)|do you (?:have|know|remember))\b/i;
const ABOUT = /\b(?:not|never|without|don['’]t|no longer|rotate|revoke|reset|delete|change|replace|renew|count|store(?= (?:the|your|my|a) )|remove|rename|expire)\b|\b(?:design|usage|input|output|context|cached|[\d.,]+[km]?) tokens?\b|\btokens? (?:limit|use|budget|cost)s?\b/i;
const DIRECT = /\b(?:key|code)(?=$|[!?.,:]| (?:from|that|which|did|was|opens|unlocks|here|now|please|to|for|of|in|on|do you see)\b)/i;

function requestsAccess(sentence: string): boolean {
  sentence = sentence.replace(/\blogin['’]s\b|\btokens? counts?\b/gi, ' ');
  if (ABOUT.test(sentence)) return false;
  const request = GIVE.exec(sentence) ?? NEED.exec(sentence);
  const question = sentence.includes('?') && QUESTION.exec(sentence);
  if (!request && !question) return false;
  const subject = request ? sentence.slice(request.index + request[0].length).trim() : sentence;
  if (request && /^(?:the |a |an )?(?:report|update|message|reply|email|note)\b/i.test(subject)) return false;
  return asksForPassword([{ ask: subject }]) || SECRET.test(subject) || DIRECT.test(subject) ||
    /\b(?:passkey|recovery phrase|last (?:four|4) digits|login)\b/i.test(subject);
}

/** Only words of the agent in the same sentence or list item count. */
export function asksForAccess(text: string): boolean {
  const cited = new Set(citedParts(text).map(({ start }) => start));
  let at = 0;
  for (const line of text.split('\n')) {
    const skip = cited.has(at) || line.includes('|');
    at += line.length + 1;
    if (skip) continue;
    const own = line.replace(/`[^`\n]*`|"[^"\n]*"|“[^”\n]*”|‘[^’\n]*’|(?:^|\s)'[^'\n]+'/g, ' ')
      .replace(/[*_]/g, '').replace(/^\s*(?:[-+•]|\d+[.)])?\s*/, '').replace(/\s+/g, ' ');
    for (const { start, end } of sentencesOf(own)) {
      if (own.slice(start, end).split(';').some((part) => requestsAccess(part.trim()))) return true;
    }
  }
  return false;
}

export const asksForAccessBefore = (messages: readonly string[]): boolean => messages.some(asksForAccess);

// A card can name what to supply without a request verb. Do not apply this to general conversation.
const NAMED_SECRET = /^(?:(?:the|a|an|your|my|our|its)\s+(?:[\p{L}\d-]+\s+){0,5}|(?:door|shop|till|entry|unlock|bank|office|device)\s+)?(?:codes?|pins?|passcodes?|passwords?|keys?|tokens?|credentials?)(?:\s+(?:for|to|of|from|on|in)\s+[^?!.\n]+)?[.:]?$/iu;
export const asksForSecretItem = ({ ask }: { ask: string }): boolean =>
  asksForAccess(ask) || asksForSecret(ask.replace(/^pin\s+(?=(?:the|this|that|a)\s+[^.?!\n]{1,50}\s+to\b)/i, '')) ||
  NAMED_SECRET.test(ask.trim());

const isBinding = (rule: NeedsOperatorItem): boolean => Boolean(rule.hasDefault || rule.deadlineAt) || isDecisionItemSensitive(rule) ||
  asksForPassword([rule]) || ACCESS.test(rule.ask) || /\b(?:pay|refund)\b/i.test(rule.ask) || OBJECTION.test(rule.ask.toLowerCase()) || rule.reading?.default?.waits === false;

/** A quote by the agent needs a second reading for a binding row. Some rows always need the person. */
export function checkAgentLine(question: AskQuestion, rule: NeedsOperatorItem, number: number) {
  if (!isBinding(rule) || question.isAccess || asksForPassword([rule]) || ACCESS.test(rule.ask) || asksForAccess(rule.ask)) return;
  const acts = OBJECTION.test(rule.ask.toLowerCase()) || rule.reading?.default?.waits === false ||
    (rule.hasDefault && !saysNoDefault(rule.defaultAction) && !ownDefault(rule)?.rests);
  if (acts || settlingWords(question, number, question.asked, 'verified')?.by !== 'agent') return;
  const { message: { text }, span } = question.sentences[number - 1];
  // A line can occur twice. Use its actual position and mask each side before cutting it.
  const line = withoutLinksAndKeys(text.slice(span.start, span.end));
  const before = withoutLinksAndKeys(text.slice(0, span.start)).slice(-300);
  const after = withoutLinksAndKeys(text.slice(span.end)).slice(0, 300);
  return { line, around: before + line + after };
}


/** What an item points at and no reading found, for a look of its own. Null when nothing is missing. */
export function needOf({ ask, reading }: NeedsOperatorItem): Need | null {
  if (!reading?.missing) return null;
  const { kind, quote, missing: { what, to } } = reading;
  return { what, to, isOutbound: what === 'message' || (kind === 'do' && to !== null && (what === 'text' || what === 'question')), ask, quote };
}

/** The same for each item of a card, where each of them knows the others. */
export function needsOf(items: readonly NeedsOperatorItem[]): (Need | null)[] {
  const all = items.map(needOf);
  return all.map((need) => need && { ...need, besides: all.flatMap((one) => (one && one !== need ? [one.quote] : [])) });
}

/**
 * What a card shows already and what a look brought, without the lines that would stand there twice. Lines of the same message are the
 * same ones. They stay where the card says for whom they are, else where more of them stand.
 */
function once(before: readonly Brought[], after: readonly Brought[]): { before: Brought[]; after: Brought[] } {
  const [old, now]: (Brought | null)[][] = [[...before], [...after]];
  for (const [i, one] of before.entries()) for (const [j, other] of after.entries()) {
    const [a, b] = [old[i], now[j]];
    if (!a || !b || one.messageId !== other.messageId || (one.from?.place ?? null) !== (other.from?.place ?? null)) continue;
    if (one.messageId === null && (!one.writtenAt || one.writtenAt !== other.writtenAt)) continue;
    if (a.to && b.to && loose(a.to).text !== loose(b.to).text) continue;
    const isOld = b.what !== 'message' && (a.to && !b.to ? true : b.to && !a.to ? false : !without(b, a));
    if (isOld) now[j] = without(b, a);
    else old[i] = without(a, b);
  }
  const kept = (all: (Brought | null)[]) => all.flatMap((one) => one ?? []);
  return { before: kept(old), after: kept(now) };
}
/** The one without the lines of the other, or null when none is left. What has to stay whole goes only as a whole. */
function without(one: Brought, other: Brought): Brought | null {
  const shown = loose(other.text).text;
  const lines = one.text.split('\n');
  const left = lines.filter((line) => { const words = loose(line).text; return words && !placeOf(shown, words); });
  if (!left.length) return null;
  return one.what !== 'text' || left.length === lines.filter((line) => line.trim()).length ? one : { ...one, text: left.join('\n') };
}

/** An item with what a look for its missing thing brought, in place of that or, where nobody wrote a finished text, beside it. */
export function withLooked(item: NeedsOperatorItem, end: LookEnd): NeedsOperatorItem {
  const reading = item.reading!;
  const missing = reading.missing!;
  if (end.is === 'unclear') return item;
  if (end.is === 'not there') {
    const { searched, unread, incomplete } = end;
    return { ...item, reading: { ...reading, missing: { ...missing, looked: { searched, unread, incomplete } } } };
  }
  const isOutbound = needOf(item)!.isOutbound;
  // Words out of two messages are no text that goes out as one.
  const isNotes = isOutbound && (!end.finished || end.pieces.length > 1);
  const now = end.pieces.map(({ what, text, messageId, at, by, who, from }): Brought => ({
    what: isNotes && what === 'message' ? 'text' : what, to: missing.to, via: null, text, messageId, writtenAt: at, ...(by === 'other' && { who: who ?? 'somebody else' }),
    ...(from && { from: { place: from.place, title: from.title, url: from.url } }), ...(isNotes && { isNotes }),
  }));
  const { before, after } = once(reading.brings, now);
  const brings = [...before.slice(0, Math.max(0, MOST.brings - after.length)), ...after];
  const message = now.find(({ what }) => what === 'message');
  const sent = message && sentWords(message.to, message.text);
  const looked = { ...item, reading: { ...reading, brings, missing: isNotes ? { ...missing, looked: { searched: [], unread: [], incomplete: [] } } : null } };
  if (!sent || reading.kind !== 'do' || reading.answers.length !== 1) return looked;
  // As `whenDone` has it for a text that the reading itself found.
  const [{ says, effect }] = reading.answers;
  const done = answer('Done', says === PLAIN_ANSWERS.done ? sent : `${ended(says)} ${sent}`, effect, { sent: true });
  looked.reading.answers = [done];
  looked.reading.answers = [{ ...done, confirm: asksOnceMore(looked, 0, isDecisionItemSensitive(looked)) }];
  return looked;
}

const askFor = ({ what, to }: { what: keyof typeof BROUGHT_NAMES; to: string | null }): string => {
  if (what === 'link') return 'Give me the whole link.';
  if (what === 'file') return 'Tell me where the file is, with its full path or a link.';
  if (what === 'question') return 'Give me the question with all of its options, word for word.';
  return `Give me the exact text${to ? ` for ${to}` : ''}, ready to copy.`;
};
