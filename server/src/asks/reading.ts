import {
  BROUGHT_NAMES, LONGEST_BROUGHT, PLAIN_ANSWERS,
  type AskItem, type AskReading, type Brought, type NeedsOperatorItem, type OfferedAnswer, type Priority,
} from '@dusk/shared/types';
import { itemPrefix, sentWords } from '@dusk/shared/decisions';
import { extractDeadlineLabel, parseDeadlineToIso } from '../collectors/deadlines.js';
import { REPORTED } from '../collectors/plain-ask.js';
import { classifyDefaultAction } from '../collectors/t3.js';
import { asksOnceMore, isDecisionItemSensitive } from '../services/decisions.js';
import { proposedDefaultAction } from '../services/decision-policy.js';
import type { AskQuestion, NamedMessage, PlanAnswer } from './question.js';
import { EARLIER_STATES } from './question.js';
import { citedParts, hidesSomething, isWhole, loose, plainWords, short, touches, wholeText, type Span } from './words.js';

/**
 * Turns what a plan pointed at into the items of a card. Every word that a button says or sends is cut out of the thread
 * here. An answer that breaks a rule is thrown away as a whole, with the reason, and the card stays as the rules made it.
 */

/** What became of an ask from before that still stands in the person's list. In doubt it `waits`. */
export interface EarlierItem {
  id: string;
  /** `again`: this message asks it once more, as `item`. `over`: `settledBy` settled it or shows that its moment has passed. */
  state: (typeof EARLIER_STATES)[number];
  /** The place in the items that were read. */
  item: number | null;
  settledBy: { messageId: string; quote: string } | null;
}

export interface ReadAsk extends Pick<AskReading, 'title' | 'needsYou'> {
  items: NeedsOperatorItem[];
  earlier: EarlierItem[];
}
export type Reading = ReadAsk | { wrong: string };

const MOST = { items: 8, answers: 4, brings: 3, title: 90, ask: 200, about: 300, quote: 300, label: 40, does: 600, to: 60 };
const LONGEST_ANSWER = 200;
const PRIORITY: Record<PlanAnswer['items'][number]['urgency'], Priority> = { now: 'urgent', today: 'high', normal: 'normal', low: 'low' };
const APPS: Record<string, RegExp> = {
  WhatsApp: /whats\s?app/i, Slack: /slack/i, Signal: /signal/i, Telegram: /telegram/i, iMessage: /imessage/i, SMS: /\bsms\b|text message/i,
  Email: /e-?mail|gmail|outlook/i, Teams: /\bteams\b/i, Discord: /discord/i, LinkedIn: /linkedin/i, Instagram: /instagram/i,
  Messenger: /messenger/i, Linear: /\blinear\b/i, GitHub: /github/i,
};

/** Thrown inside, for a whole answer that does not hold. */
class Wrong extends Error {}
const wrong = (why: string): never => { throw new Wrong(why); };

/** `rules` are the items that the rules found in the same message. */
export function readAnswer(answer: PlanAnswer, question: AskQuestion, rules: readonly NeedsOperatorItem[] = []): Reading {
  try {
    return new Reader(question, rules).read(answer);
  } catch (error) {
    if (error instanceof Wrong) return { wrong: error.message };
    throw error;
  }
}

interface Pointed extends Span { words: string }

class Reader {
  private readonly asked: NamedMessage;
  private readonly cited: Span[];
  private readonly thread: string;
  private readonly figures: Set<string>;

  constructor(private readonly question: AskQuestion, private readonly rules: readonly NeedsOperatorItem[]) {
    [this.asked] = question.messages;
    this.cited = citedParts(this.asked.text);
    this.thread = question.messages.map(({ sent }) => loose(sent.text).text).join('\n');
    this.figures = new Set(this.thread.match(FIGURE)?.flatMap(figureNames));
  }

  read({ needsYou, title, items, earlier }: PlanAnswer): ReadAsk {
    if (items.length > MOST.items) wrong('It found more than eight things to do.');
    const pointed = items.map(({ quote }) => this.own(quote) ?? wrong('The words of an ask are none that the agent says itself in this message.'));
    pointed.forEach((span) => {
      if (span.words.split(' ').length < 3 && !span.words.endsWith('?') && !this.isLine(span)) wrong('The words of an ask are too few to find it again.');
    });
    const several = items.length > 1 || this.rules.length > 1;
    const numbers = this.numbersOf(pointed);
    const read = items.map((item, index) => this.item(item, pointed[index], numbers[index], several));
    this.coversTheRules(pointed, numbers, read);
    if (new Set(read.map((item, index) => itemPrefix(item, index, true))).size < read.length) wrong('Two things to do would have the same name.');
    const waits = read.some(({ reading }) => reading!.kind !== 'offer');
    if (needsYou && !read.length) wrong('It says that something waits, and names nothing.');
    return {
      title: this.said(title, MOST.title) || short(read[0]?.ask ?? plainWords(this.asked.text), MOST.title),
      needsYou: waits,
      items: read,
      earlier: earlier.flatMap((one) => this.earlierItem(one, read.length)),
    };
  }

  private item(item: PlanAnswer['items'][number], span: Pointed, number: number | null, several: boolean): NeedsOperatorItem {
    // The agent's own words stand in for a sentence of the plan that does not hold.
    const ask = this.said(item.ask, MOST.ask) || short(span.words, MOST.ask);
    const about = this.said(item.about, MOST.about);
    const brings = item.brings.slice(0, MOST.brings).flatMap((one) => this.brought(one))
      // A text for somebody that the person has to send is a message, whatever the plan calls it, and nothing else is one.
      .map((one) => (['text', 'message'].includes(one.what) ? { ...one, what: one.to && item.kind !== 'offer' ? 'message' as const : 'text' as const } : one));
    if (brings.filter(({ what }) => what === 'message').length > 1) wrong('One thing to do holds texts for two people.');
    const lost = item.missing[0] ?? item.brings.find((one) => !brings.some(({ what }) => what === one.what));
    const missing = lost && !brings.some(({ what }) => what === lost.what) ? { what: lost.what, to: this.name(lost.to), says: '' } : null;
    if (missing) missing.says = askFor(missing);
    const message = brings.find(({ what }) => what === 'message');
    const [said] = item.default;
    const does = said && (this.own(said.quote) ?? wrong('The words of the default are none that the agent says itself in this message.')).words;
    const answers = this.answers(item.answers, several);
    const reading: AskItem = {
      kind: item.kind, number, oneOfSeveral: several, about, quote: span.words, open: item.open || (!answers.length && item.answers.length > 0),
      answers: item.kind === 'do'
        ? [message
          ? { label: 'I sent it', says: sentWords(message.to, message.text), effect: 'none', confirm: false, sent: true }
          : { label: 'Done', says: PLAIN_ANSWERS.done, effect: 'none', confirm: false }]
        : answers,
      default: does ? this.default(does, said, `${ask}\n${span.words}`) : null,
      brings, missing, priority: item.kind === 'offer' ? 'low' : PRIORITY[item.urgency],
    };
    const due = this.due(item.due, span);
    const proposed = reading.default && !reading.default.waits ? reading.default.does : '';
    const read: NeedsOperatorItem = {
      ask, ...(about && { context: about }), ...(number !== null && { itemNumber: number }),
      defaultAction: proposed, hasDefault: Boolean(proposed),
      reversible: Boolean(proposed) && classifyDefaultAction(proposed, `${ask}\n${span.words}`).reversible,
      ...due, reading,
    };
    // Code sets the extra press, by what the plan says and by what the rules know.
    reading.answers.forEach((one, index) => { one.confirm = asksOnceMore(read, index); });
    if (reading.default) reading.default.confirm = asksOnceMore(read, 'default');
    const outside = isDecisionItemSensitive({ ask: `${ask}\n${span.words}`, context: about, defaultAction: proposed });
    return outside ? { ...read, sensitive: true, reversible: false } : read;
  }

  private answers(given: PlanAnswer['items'][number]['answers'], several: boolean): OfferedAnswer[] {
    const offered = given.filter(({ kind }) => kind === 'words').map(({ words }) => this.own(words)?.words);
    // Some of the choices would look like all of them.
    const isWholeOffer = offered.every((says) => says && says.length <= LONGEST_ANSWER);
    const answers = given.flatMap(({ kind, words, effect }): OfferedAnswer[] => {
      if (kind === 'yes') return [{ label: 'Yes', says: PLAIN_ANSWERS.yes, effect, confirm: false }];
      if (kind === 'no') return [{ label: 'No', says: PLAIN_ANSWERS.no, effect, confirm: false }];
      // One word for several items would answer only the one it stands on.
      if (kind === 'yes_all') return several ? [] : [{ label: 'Yes to all', says: PLAIN_ANSWERS.yesToAll, effect, confirm: false }];
      if (kind === 'no_all') return several ? [] : [{ label: 'No to all', says: PLAIN_ANSWERS.noToAll, effect, confirm: false }];
      if (!isWholeOffer) return [];
      const { words: says } = this.own(words)!;
      return [{ label: short(says, MOST.label), says, effect, confirm: false }];
    });
    const once = answers.filter((one, index) => answers.findIndex(({ says }) => says.toLowerCase() === one.says.toLowerCase()) === index);
    return once.slice(0, MOST.answers);
  }

  private default(does: string, { waits: saysWaits, effect }: PlanAnswer['items'][number]['default'][number], asked: string): AskItem['default'] {
    // Both have to see that it only waits: "I wait until 18:00 and then send it" acts.
    const waits = saysWaits && !proposedDefaultAction(does) && !ACTS_THEN.test(does);
    const words = short(does, MOST.does);
    return {
      does: words, waits, confirm: false, effect: waits ? 'none' : saysWaits ? 'unsure' : effect,
      says: waits
        ? `Your default is fine: ${ended(words)} Leave it so and ask again only when something changes.`
        : `Go with your default: ${words}`,
    };
  }

  /** Where the plan pointed, in the agent's own words of the message that is read. Null when they are none of those. */
  private own(words: string): Pointed | null {
    const place = this.asked.sent.find(words).find((span) => isWhole(this.asked.text, span) && !this.cited.some((part) => touches(part, span)));
    if (!place) return null;
    const { start, end } = place;
    const text = this.asked.text.slice(start, end);
    const lead = LEAD.exec(text)?.[0].length ?? 0;
    const plain = short(plainWords(text.slice(lead)), 1_000);
    return plain ? { start: start + lead, end, words: plain } : null;
  }

  private isLine({ start, end }: Span): boolean {
    const { text } = this.asked;
    return !/[\p{L}\p{N}]/u.test(text.slice(text.lastIndexOf('\n', start - 1) + 1, start).replace(/\d{1,2}[.)]/, '')) &&
      !/[\p{L}\p{N}]/u.test(text.slice(end).split('\n', 1)[0]);
  }

  /** The number that stands right before each quote. One that two of them share names neither. */
  private numbersOf(pointed: readonly Pointed[]): (number | null)[] {
    const numbers = pointed.map(({ start }) => {
      const { text } = this.asked;
      const found = NUMBERED.exec(text.slice(text.lastIndexOf('\n', start - 1) + 1, start))?.[1];
      return found ? Number(found) : null;
    });
    return numbers.map((one, index) => (one !== null && numbers.indexOf(one) === index && numbers.lastIndexOf(one) === index ? one : null));
  }

  /** Each ask that the rules found has to be held by one that was read, else a "Yes" could answer more than the card shows. */
  private coversTheRules(pointed: readonly Pointed[], numbers: readonly (number | null)[], read: NeedsOperatorItem[]) {
    for (const rule of this.rules) {
      const places = this.asked.sent.find(rule.ask);
      const words = loose(plainWords(rule.ask)).text;
      const holds = pointed.flatMap((span, index) => {
        const own = loose(span.words).text;
        const same = (rule.itemNumber !== undefined && this.rules.length > 1 && numbers[index] === rule.itemNumber) ||
          places.some((place) => touches(place, span)) || own.includes(words) || words.includes(own);
        return same ? [index] : [];
      });
      if (!holds.length) wrong('It leaves out something that the rules found.');
      // The agent acts by itself when nobody answers, so it is no offer that can wait.
      for (const { reading } of rule.hasDefault ? holds.map((index) => read[index]) : []) {
        if (reading!.kind === 'offer') Object.assign(reading!, { kind: 'ask', priority: 'normal' });
      }
      // A time that the rules read is not lost with the reading.
      if (!rule.deadlineAt || holds.some((index) => read[index].deadlineAt)) continue;
      const near = holds.filter((index) => rule.deadlinePkt && loose(pointed[index].words).text.includes(loose(rule.deadlinePkt).text));
      for (const index of near.length ? near : holds) Object.assign(read[index], { deadlinePkt: rule.deadlinePkt, deadlineAt: rule.deadlineAt });
    }
  }

  private due(words: string, { start }: Span): Pick<NeedsOperatorItem, 'deadlinePkt' | 'deadlineAt'> {
    const none = { deadlinePkt: null, deadlineAt: null };
    if (!words.trim()) return none;
    const found = this.asked.sent.find(words).filter((span) => !this.cited.some((part) => touches(part, span)))
      .sort((a, b) => Math.abs(a.start - start) - Math.abs(b.start - start))[0];
    if (!found) return none;
    const said = plainWords(this.asked.text.slice(found.start, found.end));
    return { deadlinePkt: extractDeadlineLabel(said), deadlineAt: parseDeadlineToIso(said, this.asked.at ?? undefined) };
  }

  private brought(one: PlanAnswer['items'][number]['brings'][number]): Brought[] {
    const to = this.name(one.to);
    const via = Object.keys(APPS).find((app) => APPS[app].test(one.via) && APPS[app].test(this.thread)) ?? null;
    if (one.what === 'link') {
      const text = this.question.links[one.link - 1];
      const holds = text && this.question.messages.find((message) => message.text.includes(text));
      return holds ? [{ what: 'link', to, via, text, messageId: holds.id, writtenAt: holds.at }] : [];
    }
    const { lines } = this.question;
    const [first, last] = [lines[one.first - 1], lines[(one.last || one.first) - 1]];
    if (!first || first.message !== last?.message || last.span.start < first.span.start) return [];
    const text = passage(first.message.text, lines.slice(one.first - 1, one.last || one.first).map(({ span }) => span));
    if (text === null) return [];
    if (text.length > LONGEST_BROUGHT) wrong('A text that it points at is too long for a card.');
    return text ? [{ what: one.what, to, via, text, messageId: first.message.id, writtenAt: first.message.at }] : [];
  }

  /** A name as the thread has it. It goes out in the person's voice, so it is left out when it is no plain name of the thread. */
  private name(given: string): string | null {
    const name = plainWords(given);
    const isName = name.length <= MOST.to && /^[\p{L}\p{N}\p{M} .'&@+-]+$/u.test(name) && !NOBODY.test(name);
    return isName && this.thread.includes(loose(name).text) ? name : null;
  }

  /** The plan's own words on one plain line. A sentence with something that the thread does not hold is left out. */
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

  private earlierItem({ id, state, item, message: name, quote }: PlanAnswer['earlier'][number], items: number): EarlierItem[] {
    const before = this.question.open.get(id);
    if (!before) return [];
    const waits: EarlierItem = { id: before.id, state: 'waits', item: null, settledBy: null };
    if (state === 'again') return [item >= 1 && item <= items ? { ...waits, state, item: item - 1 } : waits];
    if (state !== 'over') return [waits];
    const message = this.question.messages.find((one) => one.name === name);
    const [place] = message?.sent.find(quote) ?? [];
    const words = message && place ? plainWords(message.text.slice(place.start, place.end)) : '';
    const later = message && message.id !== before.messageId && Date.parse(message.at ?? '') > Date.parse(before.at ?? '');
    const enough = words.split(' ').length >= 3 || (message?.by === 'person' && words.length > 1);
    if (!later || !enough || citedParts(message.text).some((part) => touches(part, place))) return [waits];
    return [{ ...waits, state, settledBy: { messageId: message.id, quote: short(words, MOST.quote) } }];
  }
}

const FIGURE = /\d+(?:[.,:/-]\d+)*/g;
/** "1,250.00" can be written as "1,250", but "12,500" is another amount. */
const figureNames = (figure: string): string[] => [...new Set([figure, figure.replace(/[.,]00$/, '')])];
/** Something with an "@" or a dot inside, such as a mail address, a domain or the name of a file. */
const ADDRESS = /[\p{L}\p{N}._+-]*@[\p{L}\p{N}.-]+|[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]*\p{L}[\p{L}\p{N}_-]*)+/gu;
const ACTS_THEN = /\b(?:then|and\s+(?:then\s+)?(?:i|we)|otherwise|after\s+that)\b/i;
/** The number of an ask, at the start of its line or behind the sentence before it: "2. Rename the file?", "Question 2: ...". */
const NUMBERED = /(?:^|[.?!:;,]\s+|\(\s*|#|\b(?:question|item|point|decision|ask|no\.?)\s+)[\s>*_-]*\(?(\d{1,2})[.):]\s*[\s*_"'\u201c\u2018`(]*$/i;
const ended = (words: string) => (/[.!?]$/.test(words) ? words : `${words}.`);
/** What stands before the words of an ask and is none of them: a mark, a number, or the name of a line that ends a message. */
const LEAD = /^(?:[\s>*_#-]+|\(?\d{1,2}[.)]\s+|(?:needs operator|needs you|default|question|decision)(?:\s*\d{1,2})?\s*:[\s*_]*)+/i;
/** How a plan speaks of the two who write to each other. Neither is somebody else that a text could go to. */
const NOBODY = /^(?:(?:the|your|an?|ai)\s+)*(?:agent|assistant|person|user|operator|you|me|us|myself|yourself)$/i;

/** "Harbor Foods answered:", "The mail says:". The words below are not the agent's. */
const SAID_BY_OTHERS = /^(?!i )[^:]{1,60}\b(?:answered|answers|said|says|replied|sent (?:me|us|you|back))\b[^:,]{0,30}: $/;

/** The text on these lines of a message, without the words that hand it over. Null for what somebody else wrote. */
function passage(text: string, lines: readonly Span[]): string | null {
  const cited = citedParts(text);
  const isCited = (line: Span) => cited.some((part) => touches(part, line));
  // A quotation or a block of code among other lines is the text, and the others speak of it.
  const inside = lines.filter(isCited);
  const [first, last] = inside.length && inside.length < lines.length ? [inside[0], inside.at(-1)!] : [lines[0], lines.at(-1)!];
  const before = `${plainWords(text.slice(0, first.start).trimEnd().split('\n').at(-1)!).toLowerCase()} `;
  if (REPORTED.test(before) || SAID_BY_OTHERS.test(before)) return null;
  const whole = wholeText(text.slice(first.start, last.end));
  // 'Send Nora: "Hi Nora, ..."'
  return /^[^\n"\u201c\u201e\u00ab]{0,200}:\s*["\u201c\u201e\u00ab]([^"\u201c-\u201f\u00ab\u00bb]{12,})["\u201c\u201d\u00bb][.)]?$/.exec(whole)?.[1].trim() ?? whole;
}

const askFor = ({ what, to }: { what: keyof typeof BROUGHT_NAMES; to: string | null }): string => {
  if (what === 'link') return 'Give me the whole link.';
  if (what === 'file') return 'Tell me where the file is, with its full path or a link.';
  if (what === 'question') return 'Give me the question with all of its options, word for word.';
  return `Give me the exact text${to ? ` for ${to}` : ''}, ready to copy.`;
};
