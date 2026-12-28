// Shared by the composer preview and dispatch. Keep this module free of server dependencies.
import { askedWords, quotedAsk } from './decisions.js';
import type { AskReading, NeedsOperatorItem } from './types.js';
import { calendarDayOf, formatClock, formatMonthHeading } from './when-needed.js';

type ReplyAsk = {
  summary: string; title: string; buriedTurns: number; askCreatedAt: string; metadata?: Record<string, unknown>;
  /** What the question is about, and when the message that asked was written, as `askAnswered` finds them. */
  about?: string | null; askedAt?: string | null;
  /** How an answer names it in its own words, see `itemPrefix`. */
  known?: string;
};

/** The longest question that a reply quotes whole. */
const MAX_REPLY_CONTEXT_CHARS = 300;
/** The same in versions before this one. Threads are full of their quotes. */
export const MAX_OLD_CONTEXT_CHARS = 100;
const MAX_ABOUT_CHARS = 240;
/** The most that a note about a draft quotes of it. */
const MAX_DRAFT_QUOTE_CHARS = 100;
/** No line that this module writes is longer, also when each letter of it takes two places, as an emoji does. */
export const MAX_REPLY_LINE_CHARS = 1_200;
/** T3 takes no message longer than this. */
const MAX_MESSAGE_CHARS = 120_000;

// ---- The line above a reply ----

/** A reply, taken apart: what its first line says, and the words below it. */
export interface NamedReply {
  /** The question in the agent's words, also of a line from an earlier version, which has nothing else. */
  question: string;
  /** For the agent alone. Neither says anything that the person said. */
  about: string | null;
  from: string | null;
  words: string;
}

const LINE_ABOVE = /^(?:(?:min|max)\s+lane\s+)?\[Re:(?:\s*\n)?([^\n\]]+)\](?:\r?\n)+/i;
/** Without a time there is nothing beside the question: one of an earlier version can itself hold " | About: ". */
const PARTS = /^(.*?)(?:(?: \| About: ([^|]*))? \| From your message of ([^|]*)\.)?$/;

/** What stands in the line above a reply. Null for a message without one. */
export function namedReply(message: string): NamedReply | null {
  const line = LINE_ABOVE.exec(message);
  if (!line) return null;
  const [, question, about = null, from = null] = PARTS.exec(line[1].trim()) ?? [];
  return { question: question ?? line[1].trim(), about, from, words: message.slice(line[0].length) };
}

/** The message with nothing but the question in the line above it. Two tries of one reply are the same in this form, whatever a plan read in between. */
export function withoutReplyContext(message: string): string {
  const named = namedReply(message);
  return !named || (named.about === null && named.from === null) ? message
    : message.replace(LINE_ABOVE, (line) => line.replace(/\[Re:[^\n\]]+\]/i, () => `[Re: ${named.question}]`));
}

const lineOf = ({ question, about, from }: Omit<NamedReply, 'words'>): string =>
  `[Re: ${[question, from && about && `About: ${about}`, from && `From your message of ${from}.`].filter(Boolean).join(' | ')}]`;

/** Such as "28 December, 15:37 PKT", and nothing else. */
const MOMENT = /^\d{1,2} (?:January|February|March|April|May|June|July|August|September|October|November|December), \d\d:\d\d(?: [A-Z]{2,5}(?:[+-]\d{1,2}(?::\d\d)?)?)?$/;
/** What the line of a page says, when it is one as this module writes it. Null for anything else, also with a line break of any kind in it. */
function readLine(line: string): Omit<NamedReply, 'words'> | null {
  const named = line.length <= MAX_REPLY_LINE_CHARS && !/[\p{Cc}\u2028\u2029]/u.test(line) ? namedReply(`${line}\n`) : null;
  const isOne = named?.words === '' && named.question !== '' && !named.question.includes('|') && MOMENT.test(named.from ?? '') && lineOf(named) === line;
  return isOne ? named : null;
}

const zones = new Map<string, Intl.DateTimeFormat>();
/** What people call a zone. Without a name of its own it is told by its distance from Greenwich. */
function zoneName(ms: number, timeZone = ''): string {
  let format = zones.get(timeZone);
  if (!format) zones.set(timeZone, format = new Intl.DateTimeFormat('en-GB', { timeZone: timeZone || undefined, timeZoneName: 'short' }));
  return format.resolvedOptions().timeZone === 'Asia/Karachi' ? 'PKT' : format.formatToParts(ms).find(({ type }) => type === 'timeZoneName')?.value ?? '';
}

/** Such as "28 December, 15:37 PKT". */
function momentAsked(at: string | null | undefined, timeZone?: string): string | null {
  const ms = Date.parse(at ?? '');
  if (!Number.isFinite(ms)) return null;
  const day = calendarDayOf(ms, timeZone);
  return `${day.day} ${formatMonthHeading(day, day)}, ${formatClock(ms, timeZone)} ${zoneName(ms, timeZone)}`.trim();
}

// ---- What a question is about ----

/** Words that tell no question from another. */
const SAY_NOTHING = new Set((
  'a an the this that these those it its i you he she we they me him her us them my your his our their and or but if then else so as than of to in on at by for from with ' +
  'without about into over is are was were be been being am do does did done have has had will would can could should shall may might must not no yes ok okay please just ' +
  'now here there what which who when where why how any all both some one say tell reply answer write confirm approve approved approval override word go going ahead start begin ' +
  'continue proceed need needs want let know give get take make send ready next first agent operator default question before after once again also still only ' +
  'der die das den dem ein eine einen und oder ich du sie wir ihr es ist sind war soll sollen kann darf bitte ja nein nicht mit ohne von zu zum zur im am auf für sag sage los jetzt'
).split(' '));
export const tellingWords = (text: string): string[] =>
  (text.toLowerCase().replace(/[\u2019']s\b/g, '').match(/[\p{L}\p{N}]+/gu) ?? []).filter((word) => (word.length > 1 || /\p{N}/u.test(word)) && !SAY_NOTHING.has(word));
/** "parcel" and "parcels" are one word, "port" and "portfolio" are two. */
const ENDING = /^(?:e?s|e?d|ings?|e?rs?|e?n|ly|ations?)$/;
const isSameWord = (a: string, b: string) => {
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  return long === short || (short.length >= 4 && long.startsWith(short) && ENDING.test(long.slice(short.length)));
};
/** How many telling words a text has that the question does not. */
export const newWords = (question: string, text: string): number => {
  const said = tellingWords(question);
  return new Set(tellingWords(text).filter((word) => !said.some((other) => isSameWord(word, other)))).size;
};
/** Whether a text says something that the question does not. */
const addsTo = (question: string, text: string): boolean => newWords(question, text) > 0;
/** Whether a text speaks of all that the question names. */
export const holdsAllOf = (question: string, text: string): boolean => {
  const words = tellingWords(text);
  return tellingWords(question).every((one) => words.some((word) => isSameWord(one, word)));
};
/** Such as "Say go and I start on it", which can be about anything. */
export const saysLittle = (question: string): boolean => new Set(tellingWords(question)).size <= 2;

/** An address in a text, without the punctuation of the sentence around it. */
const ADDRESS = /\bhttps?:\/\/[^\s)]*[^\s).,;:!?'">]/g;
/** An address that has no path is told by its host, and never by a name or a password before that. */
const hostOf = (url: string): string => url.replace(/^https?:\/\/(?:[^/?#]*@)?([^/?#]*).*$/, '$1');
/** Words of a message as the line has them. */
export const inLine = (text: string): string =>
  unbarred(expandReplyContextLinks(text.replace(/\[masked:[a-z-]+\]/g, '\u2026').replace(/\*\*|`/g, ''))).replace(ADDRESS, (url) => extractSafeUrlRef(url) || hostOf(url));

/** So much of a text as the line has room for, to the end of a sentence, or of a word where that would leave too little. */
export function beginningOf(text: string, most = MAX_ABOUT_CHARS): string {
  const chars = Array.from(text);
  if (chars.length <= most) return text;
  const start = chars.slice(0, most).join('');
  const sentence = /^[^]*[.!?](?=\s)/.exec(`${start}${chars[most].trim() ? '' : ' '}`)?.[0] ?? '';
  return sentence.length >= most / 3 ? sentence : `${chars.slice(0, most - 3).join('').replace(/\s+\S*$/, '').replace(/[\s,;:]+$/, '')}...`;
}

type AnsweredCard = Omit<ReplyAsk, 'about' | 'askedAt' | 'known'> & { paragraph?: string; items: NeedsOperatorItem[]; askReading?: AskReading };

/**
 * What an answer to these questions of a card quotes, as the person has the card in front of them: the ask, or the first of the
 * questions, with what that is about and when the agent asked it.
 */
export function askAnswered<Card extends AnsweredCard>(card: Card, indices: readonly number[] = []): Card & Pick<ReplyAsk, 'about' | 'askedAt' | 'known'> {
  const { items } = card;
  const places = [...new Set(indices)].filter((index) => items[index]).sort((a, b) => a - b);
  const first = items[places[0]] as NeedsOperatorItem | undefined;
  const only = places.length === 1 ? first : !first && items.length === 1 ? items[0] : undefined;
  const summary = first ? quotedAsk(first) : card.summary;
  const question = inLine(summary.trim() || card.title);
  const read = only ? (only.reading ? [only.ask, only.reading.about] : []) : [items.length ? card.askReading?.title ?? '' : ''];
  const seen = read.map((text) => inLine(text)).filter((text) => addsTo(question, text)).join(' ');
  const isRead = Boolean(card.askReading || (only ?? first)?.reading);
  const about = seen || (isRead ? null : (first ?? card).paragraph);
  const before = (only ?? first)?.askedBefore;
  // One card stands for all reports of an agent, and shows the newest.
  const reportedAt = card.metadata?.reportedAt;
  return {
    ...card, summary, known: first && askedWords(first), about: about && beginningOf(about),
    askedAt: before ? before.at : typeof reportedAt === 'string' ? reportedAt : card.askCreatedAt,
  };
}

// ---- The question in that line ----

const GENERIC_URL_TAIL_RE =
  /^(?:\d+|preview|staging|stage|prod|production|dev|deploy|deployment|index|home|view|edit|new|latest|status|details|overview|settings|review|diff|files|checks|runs|jobs|build|builds|release|releases|commit|commits|tree|blob|raw|app|web|site|doc|docs|page|item|ticket|file|spec|plan|report|issue|issues|pull|pulls|api|v\d+)$/i;

function extractSafeUrlRef(url: string, extraDepth = 0): string {
  const pathOnly = url
    .replace(/[?#][^]*$/, '')
    .replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]+/i, '')
    .replace(/^\/+|(?<!\/)\/+$/g, '');
  if (!pathOnly) return '';
  const segs = pathOnly
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean);
  if (segs.length === 0) return '';
  const last = segs[segs.length - 1];
  const prev = segs.length >= 2 ? segs[segs.length - 2] : '';
  const prev2 = segs.length >= 3 ? segs[segs.length - 3] : '';
  if (extraDepth === 0) {
    if (prev2 && /^(?:pull|pulls|issues?|merge_requests)$/i.test(prev) && /^\d+$/.test(last)) {
      return `${prev2}#${last}`;
    }
    if (prev && GENERIC_URL_TAIL_RE.test(last)) {
      return `${prev}/${last}`;
    }
    return last;
  }
  const count = Math.min(segs.length, 2 + extraDepth);
  return segs.slice(-count).join('/');
}

/** An address ends where the next link would begin, so no part of a text is read for two links. */
const MARKDOWN_LINK = /\[([^[\]]+)\]\(((?:[^)\s\]]|\](?!\())+)\)/g;

export function expandReplyContextLinks(raw: string, extraDepth = 0): string {
  return raw
    .replace(MARKDOWN_LINK, (_m, label: string, url: string) => {
      const cleanLabel = label.trim();
      const ref = extractSafeUrlRef(url, extraDepth).replace(/[\[\]]/g, '').trim();
      if (!ref || cleanLabel.toLowerCase().includes(ref.toLowerCase())) return cleanLabel;
      return `${cleanLabel} (${ref})`;
    })
    .replace(/[\[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}
/** A bar parts what the line says, so none of the agent's stands in it. Earlier versions kept those. */
const unbarred = (text: string): string => text.replaceAll('|', '/').replaceAll('\u0085', ' ');

function condenseReplySummary(expanded: string, most = MAX_REPLY_CONTEXT_CHARS): string {
  const chars = Array.from(expanded);
  if (chars.length <= most) return expanded;

  // When distinct trailing words sit past the limit, keep both the leading context and the
  // distinguishing tail inside the cap using a middle ellipsis. Fall back to a
  // simple prefix when the tail is one unbroken token with no word boundary.
  const tailWindow = chars.slice(-48).join('');
  if (/\s/.test(tailWindow.trim())) {
    const headRaw = chars.slice(0, Math.floor(most * 0.47)).join('').trimEnd();
    const headCut = headRaw.lastIndexOf(' ');
    const head = headCut >= 20 ? headRaw.slice(0, headCut).trimEnd() : headRaw;
    const tailBudget = most - Array.from(head).length - 5; // " ... "
    const tailSlice = chars.slice(-Math.max(20, tailBudget)).join('').trimStart();
    const firstSpace = tailSlice.indexOf(' ');
    const tail =
      firstSpace > 0 && tailSlice.length - firstSpace - 1 >= 16
        ? tailSlice.slice(firstSpace + 1).trimStart()
        : tailSlice;
    const combined = `${head} ... ${tail}`.trim();
    if (Array.from(combined).length <= most) return combined;
  }

  return chars.slice(0, most).join('').trimEnd();
}

function buildDiffCenteredSummary(expanded: string, diffStart: number, most: number): string {
  const chars = Array.from(expanded);
  if (chars.length <= most) return expanded;

  // Back up to include a short readable phrase around the first differing token.
  let windowStart = Math.max(0, diffStart - 12);
  if (windowStart > 0) {
    const preSpace = expanded.lastIndexOf(' ', windowStart);
    if (preSpace >= 0 && diffStart - preSpace <= 24) {
      windowStart = preSpace + 1;
    }
  }

  if (windowStart <= 28) {
    return chars.slice(0, most).join('').trimEnd();
  }

  const headRaw = chars.slice(0, 26).join('').trimEnd();
  const headCut = headRaw.lastIndexOf(' ');
  const head = headCut >= 12 ? headRaw.slice(0, headCut).trimEnd() : headRaw;
  const prefix = `${head} ... `;
  const remainingBudget = most - Array.from(prefix).length;
  if (remainingBudget < 20) {
    return chars.slice(0, most).join('').trimEnd();
  }

  const rest = chars.slice(windowStart).join('');
  if (Array.from(rest).length <= remainingBudget) {
    return `${prefix}${rest}`.trim();
  }

  const midBudget = remainingBudget - 4; // " ..."
  const midRaw = Array.from(rest).slice(0, Math.max(12, midBudget)).join('').trimEnd();
  const midCut = midRaw.lastIndexOf(' ');
  const diffOffsetInMid = Math.max(0, diffStart - windowStart);
  const mid = midCut > diffOffsetInMid + 4 ? midRaw.slice(0, midCut).trimEnd() : midRaw;
  return `${prefix}${mid} ...`.trim();
}

export function formatReplyContextSummary(raw: string, siblingSummaries?: readonly string[], most = MAX_REPLY_CONTEXT_CHARS): string {
  let expanded = expandReplyContextLinks(raw, 0);
  if (siblingSummaries && siblingSummaries.length > 0) {
    // If deeper safe URL path segments are needed to distinguish sibling links (never query/hash),
    // try 1..2 additional path segments before condensing.
    for (let depth = 1; depth <= 2; depth++) {
      const hasRawDiffSameExpanded = siblingSummaries.some(
        (sibRaw) => Boolean(sibRaw) && sibRaw !== raw && expandReplyContextLinks(sibRaw, depth - 1) === expanded
      );
      if (!hasRawDiffSameExpanded) break;
      const deeper = expandReplyContextLinks(raw, depth);
      if (deeper !== expanded) expanded = deeper;
    }
  }
  const defaultConcise = condenseReplySummary(expanded, most);
  if (
    !siblingSummaries ||
    siblingSummaries.length === 0 ||
    Array.from(expanded).length <= most
  ) {
    return defaultConcise;
  }

  const collidingSiblings: string[] = [];
  for (const sibRaw of siblingSummaries) {
    if (!sibRaw) continue;
    const sibExpanded = expandReplyContextLinks(sibRaw);
    if (!sibExpanded || sibExpanded === expanded) continue;
    if (condenseReplySummary(sibExpanded, most) === defaultConcise) {
      collidingSiblings.push(sibExpanded);
    }
  }
  if (collidingSiblings.length === 0) return defaultConcise;

  const selfChars = Array.from(expanded);
  let earliestDiff = selfChars.length;
  for (const sib of collidingSiblings) {
    const sibChars = Array.from(sib);
    const limit = Math.min(selfChars.length, sibChars.length);
    let idx = 0;
    while (idx < limit && selfChars[idx] === sibChars[idx]) idx++;
    if (idx < earliestDiff) earliestDiff = idx;
  }
  if (earliestDiff >= selfChars.length) return defaultConcise;

  const focused = buildDiffCenteredSummary(expanded, earliestDiff, most);
  if (
    Array.from(focused).length <= most &&
    collidingSiblings.every((sib) => buildDiffCenteredSummary(sib, earliestDiff, most) !== focused)
  ) {
    return focused;
  }
  return defaultConcise;
}

/** How many parts more of a link than the last ones a quote can have. */
const LINK_DEPTHS = [0, 1, 2];
/**
 * Whether the quote above an answer is this ask, word for word. Of a long one the quote leaves out the middle or the end, and of a link
 * it can have more than the last part.
 */
export function isQuoteOf(quote: string, raw: string): boolean {
  const said = unbarred(quote.trim());
  const parts = said.split(/ \.\.\.(?: |$)/);
  return (raw.includes('](') ? LINK_DEPTHS : [0]).some((depth) => {
    const whole = unbarred(expandReplyContextLinks(raw, depth));
    if (whole === said) return said !== '';
    if (Array.from(whole).length <= MAX_OLD_CONTEXT_CHARS) return false;
    if (parts.length === 1) return Array.from(said).length >= MAX_OLD_CONTEXT_CHARS - 1 && whole.startsWith(said);
    let from = 0;
    return parts.every((part, i) => {
      const at = part && i === parts.length - 1 ? whole.length - part.length : whole.indexOf(part, from);
      const isThere = (i === 0 ? at === 0 : at >= from) && whole.startsWith(part, at);
      from = at + part.length;
      return isThere;
    });
  });
}

export function needsReplyContext(card: ReplyAsk, otherOpen: boolean, latestAssistantAt?: string): boolean {
  // An agent that went on or was done is somewhere else by now, and its card can leave out what is dealt with.
  const state = card.metadata?.closingState;
  return otherOpen || card.buriedTurns > 0 || state === 'RUNNING' || state === 'DONE' ||
    Date.parse(latestAssistantAt ?? '') > Date.parse(card.askCreatedAt);
}

const askedIn = (card: ReplyAsk): string => card.summary.trim() || card.title.trim();
const askSummary = (card: ReplyAsk, siblingSummaries?: readonly string[]) =>
  unbarred(formatReplyContextSummary(askedIn(card), siblingSummaries));

/**
 * How this version or an earlier one may have quoted a question, letter by letter. How much of a link stood there hung on what else was
 * open then.
 */
export function quotesOf(raw: string, siblingSummaries?: readonly string[]): string[] {
  const old = [formatReplyContextSummary(raw, siblingSummaries, MAX_OLD_CONTEXT_CHARS), ...LINK_DEPTHS.map((depth) => condenseReplySummary(expandReplyContextLinks(raw, depth), MAX_OLD_CONTEXT_CHARS))];
  const now = [formatReplyContextSummary(raw, siblingSummaries), ...LINK_DEPTHS.map((depth) => condenseReplySummary(expandReplyContextLinks(raw, depth)))].map(unbarred);
  return [...new Set([...old, ...now])].filter(Boolean);
}

/** Whether the words themselves say which ask they answer, by a quote of it or in passing. A quote of another ask does not. */
export function namesItsAsk(card: ReplyAsk, message: string, siblingSummaries?: readonly string[]): boolean {
  const body = unbarred(withoutReplyContext(message)).replace(/\s+/g, ' ').trim().toLowerCase();
  const old = formatReplyContextSummary(askedIn(card), siblingSummaries, MAX_OLD_CONTEXT_CHARS);
  return [askSummary(card, siblingSummaries), old, expandReplyContextLinks(card.known ?? '')].map((one) => unbarred(one).toLowerCase()).some((concise) =>
    concise !== '' && body.includes(concise) && (concise.length >= 12 || /^(?:>|["“']|(?:(?:min|max) lane )?\[re: )/.test(body)));
}

/** Whether a message begins with a line of its own that names what it is for. */
const NAMES_ITSELF = /^(?:(?:min|max) lane\s+)?(?:Confirmed sent\.|(?:\[Re: [^\n]+\]))(?:\s|$)/i;

/**
 * A reply with the line above it that says which question it answers, when it needs one. `card` comes from `askAnswered`. `shown` is the
 * line that the page had above these words when the person sent them. It goes out as it is when it quotes this question, as it is asked
 * now or as `before` has it, and says nothing about it that neither of them does. Without one the times are in `timeZone`.
 */
export function withReplyContext(
  card: ReplyAsk,
  message: string,
  needed: boolean,
  siblingSummaries?: readonly string[],
  { shown, before = [], timeZone }: { shown?: string | null; before?: readonly ReplyAsk[]; timeZone?: string | null } = {}
): string {
  if (!message.trim() || NAMES_ITSELF.test(message)) return message;
  const above = (...lines: string[]) => {
    const line = lines.find((one) => one.length + 2 + message.length <= MAX_MESSAGE_CHARS);
    return line === undefined ? message : `${line}\n\n${message}`;
  };
  const alone = (question: string) => lineOf({ question, about: null, from: null });
  const line = shown ? readLine(shown) : null;
  if (line && [card, ...before].some((one) => isQuoteOf(line.question, askedIn(one)))) {
    const isKnown = line.about === null || [card, ...before].some((one) => one.about === line.about);
    return above(lineOf(isKnown ? line : { ...line, about: card.about ?? null }), alone(line.question));
  }
  const question = askSummary(card, siblingSummaries);
  if (!needed || !question || namesItsAsk(card, message, siblingSummaries)) return message;
  return above(lineOf({ question, about: card.about ?? null, from: momentAsked(card.askedAt, timeZone ?? undefined) }), alone(question));
}

/** The line that `withReplyContext` put above these words. A line that the person typed is a part of the words. */
export const lineAbove = (reply: string, words: string): string | undefined =>
  (reply !== words && reply.endsWith(`\n\n${words}`) ? reply.slice(0, -words.length - 2) : undefined);

/**
 * What T3 gets when the operator confirms a draft or asks for a change. It quotes the draft, so an
 * agent with two drafts for one person knows which one is meant. `others` are the thread's other
 * drafts for that person and channel: when one starts the same, the quote takes the part that differs.
 * The first words and the final period are how the collector tells a note from an answer.
 */
export function draftNote(
  draft: { contact: string; channel: string; body: string },
  opts: { change?: string; newer?: boolean; others?: readonly string[] } = {}
): string {
  const flat = (text: string) => text.replace(/\s+/g, ' ').trim();
  const quote = formatReplyContextSummary(draft.body, opts.others, MAX_DRAFT_QUOTE_CHARS).replace(/"/g, "'");
  const which = `This is about your ${flat(draft.channel)} draft that reads "${quote}"${opts.newer ? ', not the newest one' : ''}.`;
  return opts.change === undefined
    ? `Sent message to ${flat(draft.contact)}. ${which}`
    : `Revise the draft for ${flat(draft.contact)}: ${opts.change}\n\n${which}`;
}
