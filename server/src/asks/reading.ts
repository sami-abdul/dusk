import {
  asksTwice, BROUGHT_NAMES, LONGEST_BROUGHT, PLAIN_ANSWERS,
  type AnswerEffect, type AskItem, type AskItemKind, type AskReading, type Brought, type NeedsOperatorItem, type OfferedAnswer, type OfferedDefault, type Priority,
} from '@dusk/shared/types';
import { itemPrefix, sentWords } from '@dusk/shared/decisions';
import { extractDeadlineLabel, parseDeadlineToIso } from '../collectors/deadlines.js';
import { REPORTED } from '../collectors/plain-ask.js';
import { isDecisionItemSensitive } from '../services/decisions.js';
import type { AskQuestion, PlanAnswer, Sentence, SentMessage } from './question.js';
import { citedParts, hidesSomething, isWhole, loose, plainWords, short, touches, wholeText, type Span } from './words.js';

/**
 * Turns what a plan pointed at into the items of a card. Every word that a button says or sends is cut out of the thread
 * here. What does not hold is left out, and an ask that the rules found and the plan says nothing about stays on the card
 * in the words of the rules.
 */

/** Words of the thread, with the message they stand in. */
export interface Quoted { messageId: string; quote: string }

/** An ask of the rules that waits no more. */
export interface GoneAsk {
  /** Its place among those that the rules found. */
  rule: number;
  /** The later words that settled it. Null when it never was an ask. */
  settledBy: Quoted | null;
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
  gone: GoneAsk[];
  finished: FinishedPiece | null;
}
export type Reading = ReadAsk | { wrong: string };

const MOST = { items: 8, answers: 4, brings: 3, title: 90, ask: 200, about: 300, quote: 300, label: 40, does: 600, to: 60, finished: 120, look: 200 };
const LONGEST_ANSWER = 200;
const PRIORITY: Record<PlanAnswer['items'][number]['urgency'], Priority> = { now: 'urgent', today: 'high', normal: 'normal', low: 'low' };
const APPS: Record<string, RegExp> = {
  WhatsApp: /whats\s?app/i, Slack: /slack/i, Signal: /signal/i, Telegram: /telegram/i, iMessage: /imessage/i, SMS: /\bsms\b|text message/i,
  Email: /e-?mail|gmail|outlook/i, Teams: /\bteams\b/i, Discord: /discord/i, LinkedIn: /linkedin/i, Instagram: /instagram/i,
  Messenger: /messenger/i, Linear: /\blinear\b/i, GitHub: /github/i,
};
/** What the plan writes for an answer that needs no words of the message. */
const PLAIN: Record<string, { label: string; says: string; all?: true }> = {
  yes: { label: 'Yes', says: PLAIN_ANSWERS.yes },
  no: { label: 'No', says: PLAIN_ANSWERS.no },
  'yes to all': { label: 'Yes to all', says: PLAIN_ANSWERS.yesToAll, all: true },
  'no to all': { label: 'No to all', says: PLAIN_ANSWERS.noToAll, all: true },
};

/** Thrown inside, for a whole answer that does not hold. */
class Wrong extends Error {}
const wrong = (why: string): never => { throw new Wrong(why); };

/** `rules` are the items that the rules found in the same message, in the order in which the question gave them as guesses. */
export function readAnswer(answer: PlanAnswer, question: AskQuestion, rules: readonly NeedsOperatorItem[] = []): Reading {
  try {
    return new Reader(question, rules).read(answer);
  } catch (error) {
    if (error instanceof Wrong) return { wrong: error.message };
    throw error;
  }
}

/** An item that belongs on a card. */
type WaitingItem = PlanAnswer['items'][number] & { kind: AskItemKind };
/** Where the agent says something itself, and its words without what leads up to them. */
interface Place extends Span { message: SentMessage; words: string; number: number | null }

class Reader {
  private readonly asked: SentMessage;
  private readonly thread: string;
  private readonly figures: Set<string>;
  private readonly citedIn = new Map<SentMessage, Span[]>();

  constructor(private readonly question: AskQuestion, private readonly rules: readonly NeedsOperatorItem[]) {
    this.asked = question.messages[question.asked];
    this.thread = question.messages.map(({ sent }) => loose(sent.text).text).join('\n');
    this.figures = new Set(this.thread.match(FIGURE)?.flatMap(figureNames));
  }

  read({ guesses, items, title, finished }: PlanAnswer): ReadAsk {
    if (items.filter(({ kind }) => kind !== 'aside').length > MOST.items) wrong('It found more than eight things to do.');
    const pointed = items.flatMap(({ kind, ...item }) => {
      const place = kind !== 'aside' && this.asking(item);
      return place ? [{ item: { ...item, kind }, place }] : [];
    });
    onlyOnce(pointed.map(({ place }) => place));
    const holders = this.rules.map((rule, index) => pointed.filter(({ item, place }) => item.guesses.includes(index + 1) || this.holds(place, rule)));
    const gone = this.rules.flatMap((_, index) => {
      const said = holders[index].length ? undefined : guesses.find(({ guess }) => guess === index + 1);
      return said ? this.gone(index, said) : [];
    });
    const left = this.rules.filter((_, index) => !holders[index].length && !gone.some(({ rule }) => rule === index));
    const several = pointed.length + left.length > 1 || this.rules.length > 1;
    const made = new Map(pointed.map((one) => [one, this.item(one.item, one.place, several)]));
    this.rules.forEach((rule, index) => this.keepOfRule(rule, holders[index].map((one) => ({ place: one.place, item: made.get(one)! }))));
    const read = [
      ...pointed.map((one) => ({ item: made.get(one)!, at: this.order(one.place) })),
      ...left.map((rule) => ({ item: this.byRules(rule, several), at: this.order({ message: this.asked, start: this.asked.sent.find(rule.ask)[0]?.start ?? Infinity }) })),
    ].sort((a, b) => a.at[0] - b.at[0] || a.at[1] - b.at[1]).map(({ item }) => item);
    // Two asks in one sentence have the same words, so a number tells them apart.
    const names = read.map((item, index) => itemPrefix(item, index, true));
    names.forEach((name, index) => {
      if (names.filter((one) => one === name).length > 1) read[index].reading!.nth = names.slice(0, index + 1).filter((one) => one === name).length;
    });
    return {
      title: this.said(title, MOST.title) || short(read[0]?.ask ?? plainWords(this.asked.text), MOST.title),
      needsYou: read.some(({ reading }) => reading!.kind !== 'offer'),
      items: read, gone, finished: this.finished(finished[0]),
    };
  }

  private finished(piece: PlanAnswer['finished'][number] | undefined): FinishedPiece | null {
    if (!piece) return null;
    const [place] = this.own([piece.line]);
    const what = place && this.said(piece.what, MOST.finished);
    if (!what) return null;
    return {
      what, look: this.said(piece.look, MOST.look) || null, url: this.question.links[piece.link - 1] ?? null, messageId: place.message.id, at: place.message.at,
    };
  }

  private order({ message, start }: Pick<Place, 'message' | 'start'>): [message: number, letter: number] {
    return [this.question.messages.indexOf(message), start];
  }

  private item(item: WaitingItem, place: Place, several: boolean): NeedsOperatorItem {
    // The agent's own words stand in for a sentence of the plan that does not hold.
    const ask = this.said(item.ask, MOST.ask) || short(place.words, MOST.ask);
    const about = this.said(item.about, MOST.about);
    const found = item.brings.slice(0, MOST.brings).map((one) => ({ one, brought: this.brought(one, item.kind === 'offer') }));
    const brings = found.flatMap(({ brought }) => brought ?? []);
    if (brings.filter(({ what }) => what === 'message').length > 1) wrong('One thing to do holds texts for two people.');
    const lost = found.find(({ one: { what }, brought }) => !brought && !brings.some((other) => BROUGHT_NAMES[other.what] === BROUGHT_NAMES[what]) &&
      !(what === 'file' && NAMES_A_FILE.test(loose(place.message.text).text)))?.one;
    const missing = lost ? { what: lost.what, to: this.name(lost.to), says: '' } : null;
    if (missing) missing.says = askFor(missing);
    const message = brings.find(({ what }) => what === 'message');
    const [without] = item.default;
    const does = without && this.own(without.lines).map(({ words }) => words).join(' ... ');
    const answers = item.kind === 'do' ? [message
      ? answer('I sent it', sentWords(message.to, message.text), 'none', { sent: true })
      : answer('Done', PLAIN_ANSWERS.done, 'none')]
      : this.answers(item.answers, place.message, several);
    const reading: AskItem = {
      kind: item.kind, number: place.number, oneOfSeveral: several, about, quote: short(place.words, MOST.quote), open: !answers.length,
      answers, default: does ? byItself(does, without.effect) : null, brings, missing, priority: item.kind === 'offer' ? 'low' : PRIORITY[item.urgency],
    };
    return { ask, ...(about && { context: about }), ...withDefault(reading), ...this.due(item.due, place), reading };
  }

  private answers(given: PlanAnswer['items'][number]['answers'], message: SentMessage, several: boolean): OfferedAnswer[] {
    const offered = given.map(({ says, effect }) => ({ plain: PLAIN[says.trim().toLowerCase().replace(/[.!]$/, '')], words: this.offered(says, message), effect }));
    // Some of the choices would look like all of them.
    const isWhole = offered.every(({ plain, words }) => plain || words);
    const answers = offered.flatMap(({ plain, words, effect }) => {
      // One word for several items would answer only the one it stands on.
      if (plain) return plain.all && several ? [] : [answer(plain.label, plain.says, effect)];
      return isWhole ? [answer(short(words!, MOST.label), words!, effect)] : [];
    });
    return answers.filter((one, index) => answers.findIndex(({ says }) => says.toLowerCase() === one.says.toLowerCase()) === index).slice(0, MOST.answers);
  }

  /** Words of the agent that somebody can answer with. Null when it does not say them itself in this message. */
  private offered(words: string, message: SentMessage): string | null {
    const place = message.sent.find(words).find((span) => isWhole(message.text, span) && !this.isCited(message, span));
    const says = place ? plainWords(message.text.slice(place.start, place.end)) : '';
    return says && says.length <= LONGEST_ANSWER ? says : null;
  }

  /** Where an item asks. A plan often names the sentences around it too, such as the default or one that explains it. */
  private asking({ lines, default: [without] }: Pick<PlanAnswer['items'][number], 'lines' | 'default'>): Place | undefined {
    const ask = lines.filter((line) => !without?.lines.includes(line));
    const places = this.own(ask.length ? ask : lines);
    return places.find((place) => this.rules.some((rule) => this.holds(place, rule))) ?? places.find(({ words }) => words.includes('?')) ?? places.at(-1);
  }

  /** What the agent says itself in these sentences, in the message that asks or in a later one. Those that follow each other are one place. */
  private own(numbers: readonly number[]): Place[] {
    const { sentences, messages, asked } = this.question;
    const parts: Sentence[][] = [];
    let before = 0;
    for (const number of [...new Set(numbers)].sort((a, b) => a - b)) {
      const one = sentences[number - 1];
      if (!one || one.message.by !== 'agent' || messages.indexOf(one.message) < asked || this.isCited(one.message, one.span)) continue;
      if (ONLY_STATE.test(one.message.text.slice(one.span.start, one.span.end))) continue;
      if (number === before + 1 && parts.at(-1)?.[0].message === one.message) parts.at(-1)!.push(one);
      else parts.push([one]);
      before = number;
    }
    return parts.flatMap((part) => {
      const { message, span: { start } } = part[0];
      const { end } = part.at(-1)!.span;
      const text = message.text.slice(start, end);
      const lead = LEAD.exec(text)?.[0].length ?? 0;
      const words = short(plainWords(text.slice(lead)), 1_000);
      const line = message.text.slice(message.text.lastIndexOf('\n', start - 1) + 1, start + lead);
      return words ? [{ message, start, end, words, number: Number(NUMBERED.exec(line)?.[1]) || null }] : [];
    });
  }

  private isCited(message: SentMessage, span: Span): boolean {
    if (!this.citedIn.has(message)) this.citedIn.set(message, citedParts(message.text));
    return this.citedIn.get(message)!.some((part) => touches(part, span));
  }

  // ---- What the rules found ----

  private holds(place: Place, rule: NeedsOperatorItem): boolean {
    if (place.message !== this.asked) return false;
    const [own, words] = [place.words, plainWords(rule.ask)].map((one) => loose(one).text);
    return this.asked.sent.find(rule.ask).some((span) => touches(span, place)) || own.includes(words) || words.includes(own);
  }

  /** An ask of the rules that waits no more, as the plan says. Nothing when the words that should have settled it do not hold. */
  private gone(rule: number, { is, line }: PlanAnswer['guesses'][number]): GoneAsk[] {
    // One where the agent acts by itself when nobody answers has to be seen.
    if (is === 'no ask') return this.rules[rule].hasDefault ? [] : [{ rule, settledBy: null }];
    const settledBy = is === 'settled' && settlingWords(this.question, line, this.question.asked);
    return settledBy ? [{ rule, settledBy }] : [];
  }

  /** What the rules know for sure of an ask is not lost with the reading. */
  private keepOfRule(rule: NeedsOperatorItem, holders: { place: Place; item: NeedsOperatorItem }[]) {
    for (const { item: { reading } } of rule.hasDefault ? holders : []) {
      // The agent acts by itself when nobody answers, so it is no offer that can wait.
      if (reading!.kind === 'offer') Object.assign(reading!, { kind: 'ask', priority: 'normal' });
    }
    if (!rule.deadlineAt || holders.some(({ item }) => item.deadlineAt)) return;
    const near = holders.filter(({ place }) => rule.deadlinePkt && loose(place.words).text.includes(loose(rule.deadlinePkt).text));
    for (const { item } of near.length ? near : holders) Object.assign(item, { deadlinePkt: rule.deadlinePkt, deadlineAt: rule.deadlineAt });
  }

  /** An ask that the plan says nothing about, in the words of the rules. */
  private byRules(rule: NeedsOperatorItem, several: boolean): NeedsOperatorItem {
    const ask = plainWords(rule.ask);
    const does = rule.hasDefault ? rule.defaultAction : rule.defaultNote ?? '';
    const effect = !rule.hasDefault ? 'none' : rule.reversible && !isDecisionItemSensitive(rule) ? 'here' : 'unsure';
    const reading: AskItem = {
      kind: 'ask', number: null, oneOfSeveral: several, about: rule.context ?? '', quote: short(ask, MOST.quote), open: true, answers: [],
      default: does ? byItself(does, effect) : null, brings: [], missing: null, priority: 'normal',
    };
    return {
      ask: rule.ask, ...(rule.context && { context: rule.context }), ...withDefault(reading), deadlinePkt: rule.deadlinePkt, deadlineAt: rule.deadlineAt, reading,
    };
  }

  // ---- What an item points at ----

  private due(words: string, { message, start }: Place): Pick<NeedsOperatorItem, 'deadlinePkt' | 'deadlineAt'> {
    const found = !words.trim() ? undefined : message.sent.find(words).filter((span) => !this.isCited(message, span))
      .sort((a, b) => Math.abs(a.start - start) - Math.abs(b.start - start))[0];
    if (!found) return { deadlinePkt: null, deadlineAt: null };
    const said = plainWords(message.text.slice(found.start, found.end));
    return { deadlinePkt: extractDeadlineLabel(said), deadlineAt: parseDeadlineToIso(said, message.at ?? undefined) };
  }

  private brought({ what, lines, link, ...given }: PlanAnswer['items'][number]['brings'][number], isOffer: boolean): Brought | null {
    const { sentences, links, messages } = this.question;
    const to = this.name(given.to);
    const via = Object.keys(APPS).find((app) => APPS[app].test(given.via) && APPS[app].test(this.thread)) ?? null;
    if (what === 'link') {
      const text = links[link - 1];
      const holds = text && messages.find((message) => message.text.includes(text));
      return holds ? { what, to, via, text, messageId: holds.id, writtenAt: holds.at } : null;
    }
    const [from, until] = [Math.min(...lines), Math.max(...lines)];
    const [first, last] = [sentences[from - 1], sentences[until - 1]];
    if (!first || first.message !== last?.message) return null;
    const text = passage(first.message.text, sentences.slice(from - 1, until).map(({ span }) => span));
    if (!text) return null;
    if (text.length > LONGEST_BROUGHT) wrong('A text that it points at is too long for a card.');
    // A text for somebody that the person has to send is a message, whatever the plan calls it, and nothing else is one.
    const isWords = what === 'text' || what === 'message';
    return { what: !isWords ? what : to && !isOffer ? 'message' : 'text', to, via, text, messageId: first.message.id, writtenAt: first.message.at };
  }

  /** A name as the thread has it. It goes out in the person's voice, so it is left out when it is no plain name of the thread. */
  private name(given: string): string | null {
    const name = plainWords(given);
    const isName = name.length <= MOST.to && /^[\p{L}\p{N}\p{M} .'&@+-]+$/u.test(name) && !NOBODY.test(name);
    return isName && this.thread.includes(loose(name).text) ? name : null;
  }

  // ---- The plan's own words ----

  /** On one plain line. A sentence with something that the thread does not hold is left out. */
  private said(text: string, most: number): string {
    const line = plainWords(text.replace(/\[link \d+\]/g, 'the link').replace(/\[redacted\]/g, 'the key'));
    const sentences = line.split(/(?<=[.!?])\s+(?=[\p{Lu}\p{N}"'\u201c\u2018])/u);
    return short(sentences.filter((sentence) => !hidesSomething(text) && this.isKnown(sentence)).join(' '), most);
  }

  /** Whether the thread holds each figure and each address of this sentence. A link never stands in one. */
  private isKnown(sentence: string): boolean {
    const { text } = loose(sentence);
    return !/https?:|www\./i.test(text) &&
      (text.match(FIGURE) ?? []).every((figure) => figureNames(figure).some((name) => this.figures.has(name))) &&
      (text.match(ADDRESS) ?? []).every((address) => this.thread.includes(address));
  }
}

/** The words on this line, when the person or the agent said them after the message at `place`. */
export function settlingWords({ sentences, messages }: Pick<AskQuestion, 'sentences' | 'messages'>, line: number, place: number): Quoted | null {
  const { message, span } = sentences[line - 1] ?? {};
  if (!message || !span || message.by === 'other' || messages.indexOf(message) <= place) return null;
  if (citedParts(message.text).some((part) => touches(part, span))) return null;
  const quote = short(plainWords(message.text.slice(span.start, span.end)), MOST.quote);
  return quote ? { messageId: message.id, quote } : null;
}

/** A number that two places share names neither. */
function onlyOnce(places: Place[]) {
  const numbers = places.map(({ number }) => number);
  places.forEach((place) => {
    if (numbers.filter((one) => one === place.number).length > 1) place.number = null;
  });
}

const answer = (label: string, says: string, effect: AnswerEffect, more: Pick<OfferedAnswer, 'sent'> = {}): OfferedAnswer =>
  ({ label, says, effect, confirm: asksTwice(effect), ...more });

/** What the agent does by itself, in its own words. With the effect `none` it only waits. */
function byItself(does: string, effect: AnswerEffect): OfferedDefault {
  const words = short(does, MOST.does);
  const waits = effect === 'none';
  return {
    does: words, waits, effect, confirm: asksTwice(effect),
    says: waits ? `Your default is fine: ${ended(words)} Leave it so and ask again only when something changes.` : `Go with your default: ${words}`,
  };
}

/** The default as every item of a card has it. One that only waits is none there. */
function withDefault({ default: agent }: AskItem): Pick<NeedsOperatorItem, 'defaultAction' | 'hasDefault' | 'reversible'> {
  const acts = Boolean(agent && !agent.waits);
  return { defaultAction: acts ? agent!.does : '', hasDefault: acts, reversible: acts && !agent!.confirm };
}

const FIGURE = /\d+(?:[.,:/-]\d+)*/g;
/** "1,250.00" can be written as "1,250", but "12,500" is another amount. */
const figureNames = (figure: string): string[] => [...new Set([figure, figure.replace(/[.,]00$/, '')])];
/** "drafts/newsletter.md", "~/plan", "prices.xlsx" */
const NAMES_A_FILE = /(?:^|[\s"'(])(?:~?\/)?(?:[\w.-]+\/)*[\w-]+\.[a-z][a-z0-9]{1,4}(?=$|[\s"'),.:;?!])|(?:^|[\s"'(])~?\/[\w.-]+/;
/** Something with an "@" or a dot inside, such as a mail address, a domain or the name of a file. */
const ADDRESS = /[\p{L}\p{N}._+-]*@[\p{L}\p{N}.-]+|[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]*\p{L}[\p{L}\p{N}_-]*)+/gu;
/** The number of an ask, at the start of its line or behind the sentence before it: "2. Rename the file?", "Question 2: ...". */
const NUMBERED = /(?:^|[.?!:;,]\s+|\(\s*|#|\b(?:question|item|point|decision|ask|no\.?)\s+)[\s>*_-]*\(?(\d{1,2})[.):]\s*[\s*_"'\u201c\u2018`(]*$/i;
const ended = (words: string) => (/[.!?]$/.test(words) ? words : `${words}.`);
/** The line that names how a message ends. It says nothing by itself. */
const ONLY_STATE = /^[\s>*_#-]*(?:NEEDS YOU|DONE|RUNNING|FAILED)[\s*_:.]*$/;
/** What stands before the words of an ask and is none of them: a mark, a number, or the name of a line that ends a message. */
const LEAD = /^(?:[\s>*_#-]+|\(?\d{1,2}[.):][*_]*\s+|(?:needs operator|needs you|default|question|decision)(?:\s*\d{1,2})?\s*:[\s*_]*)+/i;
/** How a plan speaks of the two who write to each other. Neither is somebody else that a text could go to. */
const NOBODY = /^(?:(?:the|your|an?|ai)\s+)*(?:agent|assistant|person|user|operator|you|me|us|myself|yourself)$/i;

/** "Harbor Foods answered:", "The mail says:". The words below are not the agent's. */
const SAID_BY_OTHERS = /^(?!i )[^:]{1,60}\b(?:answered|answers|said|says|replied|sent (?:me|us|you|back))\b[^:,]{0,30}: $/;
const isReported = (words: string): boolean => REPORTED.test(words) || SAID_BY_OTHERS.test(words);
/** 'Send Nora: "Hi Nora, ..."' */
const HANDED_OVER = /^([^\n"\u201c\u201e\u00ab]{0,200}:)\s*["\u201c\u201e\u00ab]([^"\u201c-\u201f\u00ab\u00bb]{12,})["\u201c\u201d\u00bb][.)]?$/;

/** The text in these sentences of a message, without the words that hand it over. Null for what somebody else wrote. */
function passage(text: string, sentences: readonly Span[]): string | null {
  const cited = citedParts(text);
  const isCited = (one: Span) => cited.some((part) => touches(part, one));
  // A quotation or a block of code among other sentences is the text, and the others speak of it.
  const inside = sentences.filter(isCited);
  const [first, last] = inside.length && inside.length < sentences.length ? [inside[0], inside.at(-1)!] : [sentences[0], sentences.at(-1)!];
  if (isReported(`${plainWords(text.slice(0, first.start).trimEnd().split('\n').at(-1)!).toLowerCase()} `)) return null;
  const whole = wholeText(text.slice(first.start, last.end));
  const [, lead, words] = HANDED_OVER.exec(whole) ?? [];
  if (!lead) return whole;
  return isReported(`${plainWords(lead).toLowerCase()} `) ? null : words.trim();
}

const askFor = ({ what, to }: { what: keyof typeof BROUGHT_NAMES; to: string | null }): string => {
  if (what === 'link') return 'Give me the whole link.';
  if (what === 'file') return 'Tell me where the file is, with its full path or a link.';
  if (what === 'question') return 'Give me the question with all of its options, word for word.';
  return `Give me the exact text${to ? ` for ${to}` : ''}, ready to copy.`;
};
