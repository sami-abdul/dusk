import { asksForAccessBefore } from '../../asks/reading.js';
import { withoutSecrets } from '../../answers/question.js';
import { MOST_HITS, type LookHits, type LookMessage, type LookPlace, type Writer } from '../places.js';
import { HIDDEN, holdsWord, NAMES_A_SECRET, searchWords, withoutCodes, wordsAround } from '../words.js';
import { withoutSignInLinks } from './links.js';

/**
 * What chats, mail and notes have in common: messages in a conversation. A source says which of them hold some words and what
 * stands around one. What of it may go to a plan is decided here, the same for all of them.
 */

export interface Line {
  /** The key of the hit that names it. */
  id: string;
  by: Writer;
  who: string | null;
  at: string | null;
  text: string;
  /** What of it could not be read, in words for the person. */
  incomplete?: string;
  /** The subject of its mail. It is judged together with the text and stays apart from it. */
  subject?: string | null;
  /** Its time where `at` says none, such as that of the mail a quote stands in. */
  within?: string | null;
  /** The threads of a channel that it stands in. What stands before it there counts too, however long ago it was. */
  strands?: readonly string[];
  /** It counts for what stands behind it and never goes out, such as a mail in the trash. */
  isKept?: boolean;
  /** Several people speak in it, each on a line of its own, such as in a call. Then its lines count like the messages of a chat. */
  isSpoken?: boolean;
  /** Its end is missing, so nobody can say what it asked for. */
  isCut?: boolean;
}

/** A time in which something can have been written that is not read: later than `after` and no later than `upTo`, in milliseconds. In one thread or anywhere. */
export interface Gap { after: number; upTo: number; strand?: string }
/** For a conversation of which nobody knows what is missing. */
export const ANYWHERE: Gap = { after: -Infinity, upTo: Infinity };

/** A piece of a conversation, the oldest line first. */
export interface Talk {
  title: string | null;
  url: string | null;
  lines: Line[];
  /** What of it is not read. */
  gaps?: readonly Gap[];
}

/** `held`: which of the words it holds, also in the name of its conversation. */
export interface Found { key: string; at: string | null; held: readonly string[] }

/** A message in its conversation. `mayShow` looks at the account, the chosen chats and the names as they are at that moment. */
export interface Read { talk: Talk; at: number; mayShow(): boolean }

export interface TalkSource {
  /** `again` is there while the source is still reading: it has more to say then. `incomplete`: what it never reads. */
  find(words: readonly string[], signal: AbortSignal): Promise<{ found: Found[]; more: boolean; again?: { ms: number }; incomplete?: string }>;
  /** Each of these messages with at least `LINES_BEFORE` lines before it, as far as there are any. `at` is its index. One that is gone is left out. */
  read(keys: readonly string[], signal: AbortSignal): Promise<Map<string, Read>>;
}

/** What a source names as not read when it holds more than a look reads. */
export const OLDER = 'the older messages';
/** So many lines before and behind an opened message come along. */
export const LINES_AROUND = 10;
/** So many lines before each one that goes out are looked at for a question for a password. */
export const LINES_BEFORE = 2 * LINES_AROUND;

/** The lines of a conversation by their time, all of them and those of each thread. */
interface Order { times: number[]; of: Map<string, number[]>; subjects: Map<string, number> }
const ALL = '';
const orders = new WeakMap<Talk, Order>();

function orderOf(talk: Talk): Order {
  const known = orders.get(talk);
  if (known) return known;
  const own = talk.lines.map(({ at, within }) => Date.parse(at ?? within ?? ''));
  const isTimed = own.some((time) => !Number.isNaN(time));
  const times = own.map((_, index) => index);
  // A line without a time has that of the next one, and the last ones that of the one before them.
  if (isTimed) {
    let next = NaN;
    for (let index = own.length - 1; index >= 0; index -= 1) times[index] = next = Number.isNaN(own[index]) ? next : own[index];
    for (let index = 1; index < own.length; index += 1) if (Number.isNaN(times[index])) times[index] = times[index - 1];
  }
  const of = new Map<string, number[]>([[ALL, []]]);
  const subjects = new Map<string, number>();
  for (const index of times.map((_, at) => at).sort((a, b) => times[a] - times[b])) {
    const { strands = [], subject } = talk.lines[index];
    for (const strand of [ALL, ...strands]) {
      if (!of.has(strand)) of.set(strand, []);
      of.get(strand)!.push(index);
    }
    if (subject && !subjects.has(subject)) subjects.set(subject, times[index]);
  }
  const order = { times, of, subjects };
  orders.set(talk, order);
  return order;
}

/** The first place in `all` whose time is not below this one, or is above it. */
function placeOf(all: readonly number[], times: readonly number[], time: number, isAbove = false): number {
  let [from, to] = [0, all.length];
  while (from < to) {
    const middle = (from + to) >> 1;
    if (times[all[middle]] < time || (isAbove && times[all[middle]] === time)) from = middle + 1;
    else to = middle;
  }
  return from;
}

/**
 * What was written before a line: the ten before it in time, also those of its own thread, and each one of the same moment, since nobody
 * can say which of these came first. Null when a part of that is not read. Then the line stays here, whatever its source is.
 */
function linesBefore(talk: Talk, at: number): Line[] | null {
  const { times, of } = orderOf(talk);
  const time = times[at];
  const before = new Set<number>();
  for (const strand of [ALL, ...talk.lines[at].strands ?? []]) {
    const all = of.get(strand)!;
    const place = placeOf(all, times, time);
    const some = all.slice(Math.max(0, place - LINES_AROUND), place);
    const from = some.length < LINES_AROUND ? -Infinity : times[some[0]];
    if (talk.gaps?.some((gap) => (strand === ALL || gap.strand === strand) && gap.after < time && gap.upTo > from)) return null;
    for (const index of [...some, ...all.slice(place, placeOf(all, times, time, true))]) if (index !== at) before.add(index);
  }
  const lines = [...before].map((index) => talk.lines[index]);
  return lines.some(({ isCut }) => isCut) ? null : lines;
}

/** The lines of a conversation that hold one of these words, or all of them when its name does. */
export function heldIn(talk: Talk, words: readonly string[]): Found[] {
  const inName = words.filter((word) => talk.title && holdsWord(talk.title, word));
  return talk.lines.flatMap(({ id, at, within, text, isKept }, index) => {
    const held = isKept ? [] : words.filter((word) => inName.includes(word) || holdsWord(text, word));
    return held.length && linesBefore(talk, index) ? [{ key: id, at: at ?? within ?? null, held }] : [];
  });
}

const REPLY = /^\s*(?:(?:re|fwd?|aw|wg|sv|vs|antw|tr|rif|odp|r)\s*(?:\[\d+\])?\s*:\s*)+/i;
const PASSWORD = /passwor[dt]|passphrase|passcode|kennwort|\b(?:pin|otp)\b/i;
const WANTS = /\?|\b(?:please|send|share|give|tell|need|forgot|bitte|schick|brauche)\b/i;
/** Whether a message asks for a password, a key or a sign-in. A subject can name what the text asks for: "Shop password" and "Can you send it?" */
const asksIn = (subject: string | null, text: string): boolean =>
  asksForAccessBefore([subject ?? '', text]) || Boolean(subject && PASSWORD.test(subject) && WANTS.test(`${subject}\n${text}`));

/** What a transcript puts before the words of a line: a dash, the time and a link to it. */
const STAMP = /^[-*\s]*(?:\[[\d:.\s-]{4,60}\](?:\([^)\n]{0,300}\))?|\d{1,2}:\d\d(?::\d\d)?(?!\d))\s*/;
/**
 * What several people say in one text, by the same rule as a chat: the ten lines after a question for a password stay here, and near one
 * that speaks of a password each word that can be one. A transcript breaks a sentence anywhere, so each line is read with the two before it.
 */
function withoutSaid(text: string): string {
  let [at, asked, named] = [0, -Infinity, -Infinity];
  const last: string[] = [];
  return text.split('\n').map((line) => {
    if (!line.trim()) return line;
    at += 1;
    const own = line.replace(STAMP, '').replaceAll('**', '').trim();
    last.push(own);
    if (last.length > 3) last.shift();
    const isBelow = at - asked <= LINES_AROUND;
    if (asksIn(null, own) || asksIn(null, last.join(' '))) {
      asked = at;
      last.length = 0;
    }
    if (NAMES_A_SECRET.test(own)) named = at;
    return isBelow ? HIDDEN : at - named <= LINES_AROUND ? withoutSecrets(line, true) : line;
  }).join('\n');
}

/**
 * A line as it may go out, or null. What follows a question for a password, a key or a sign-in stays here, whoever wrote it:
 * in a chat each side asks and answers. A subject that asks for one counts for each mail below it, the one that has it too. Where a
 * line before it only speaks of a password, a word that stands alone stays here.
 */
function mayGo(talk: Talk, at: number): LookMessage | null {
  const { id, by, who, at: when, text, incomplete, subject = null, isKept, isSpoken } = talk.lines[at];
  const before = isKept ? null : linesBefore(talk, at);
  if (!before) return null;
  const { times, subjects } = orderOf(talk);
  const above = [...subjects].flatMap(([one, from]) => (from <= times[at] ? [one.replace(REPLY, '')] : []));
  if (asksForAccessBefore(above) || before.some((line) => asksIn(line.subject?.replace(REPLY, '') ?? null, line.text))) return null;
  const isNearSecret = [...above, ...before.map((line) => line.text)].some((one) => NAMES_A_SECRET.test(one));
  const clean = withoutCodes(withoutSignInLinks(isSpoken ? withoutSaid(text) : text), subject);
  return {
    id, by, who, at: when, ...(incomplete && { incomplete }), text: isNearSecret ? withoutSecrets(clean, true) : clean,
    title: talk.title && withoutCodes(talk.title, text), url: talk.url,
  };
}

/** Entries that hold more of the rare words first, and of two alike the newer one. */
export function bestOf(found: readonly Found[]): { best: Found[]; heldBy: Record<string, number> } {
  const heldBy: Record<string, number> = {};
  for (const { held } of found) for (const word of held) heldBy[word] = (heldBy[word] ?? 0) + 1;
  const worth = ({ held }: Found) => held.reduce((sum, word) => sum + 1 / Math.log2(2 + heldBy[word]), 0);
  const best = found.map((one) => ({ one, worth: worth(one) }))
    .sort((a, b) => b.worth - a.worth || (Date.parse(b.one.at ?? '') || 0) - (Date.parse(a.one.at ?? '') || 0)).map(({ one }) => one);
  return { best, heldBy };
}

/** `shows`: what comes along with an opened message, the lines next to it or all of its conversation. */
export function talkPlace(place: Pick<LookPlace, 'id' | 'name' | 'holds'>, source: TalkSource, shows: 'around' | 'whole'): LookPlace {
  return {
    ...place,
    async search(find, signal): Promise<LookHits> {
      const words = searchWords(find);
      if (!words.length) return { hits: [], heldBy: null, more: false };
      const { found, more, again, incomplete } = await source.find(words, signal);
      let tried = 0;
      const { best: all } = bestOf(found);
      const best: Found[] = [];
      const read: Awaited<ReturnType<TalkSource['read']>> = new Map();
      // A service can also find what may not appear on this card. The next best ones take its place.
      for (let from = 0; from < Math.min(all.length, 3 * MOST_HITS) && best.length < MOST_HITS; from += MOST_HITS) {
        const some = all.slice(from, from + MOST_HITS);
        for (const [key, one] of await source.read(some.map(({ key }) => key), signal)) read.set(key, one);
        best.push(...some.filter(({ key }) => read.has(key)));
        tried = from + some.length;
      }
      best.splice(MOST_HITS);
      const { heldBy } = bestOf(all.filter(({ key }, index) => index >= tried || read.has(key)));
      // A service can find a mail by what it quotes. The mail that holds the words itself comes before it.
      const isOwn = ({ key, held }: Found) => held.some((word) => holdsWord(read.get(key)?.talk.lines[read.get(key)!.at].text ?? '', word));
      // Something can have changed while the source was read, so nothing is waited for from here on.
      const shown = best.filter(({ key }) => read.get(key)!.mayShow());
      const isUnread = shown.some(({ key }) => !linesBefore(read.get(key)!.talk, read.get(key)!.at));
      return {
        hits: shown.toSorted((a, b) => Number(isOwn(b)) - Number(isOwn(a))).flatMap(({ key, held }) => {
          const { talk, at } = read.get(key)!;
          const line = mayGo(talk, at);
          return line ? [{ key, title: line.title, by: line.by, who: line.who, at: line.at, around: wordsAround(line.text, held, line.by) }] : [];
        }),
        heldBy: { ...Object.fromEntries(words.map((word) => [word, 0])), ...heldBy }, more: more || tried < all.length || read.size > best.length,
        ...(again && { againMs: again.ms }), ...((incomplete || (isUnread && !again)) && { incomplete: incomplete ?? OLDER }),
      };
    },
    async open(key, signal): Promise<LookMessage[]> {
      const { talk, at = 0, mayShow } = (await source.read([key], signal)).get(key) ?? {};
      if (!talk || !mayShow!()) return [];
      const [from, to] = shows === 'whole' ? [0, talk.lines.length] : [Math.max(0, at - LINES_AROUND), at + LINES_AROUND + 1];
      const messages = talk.lines.flatMap((_, index) => (index >= from && index < to ? mayGo(talk, index) ?? [] : []));
      const own = messages.findIndex(({ id }) => id === talk.lines[at].id);
      if (own < 0 || shows === 'around') return own < 0 ? [] : messages;
      if (talk.gaps?.length) messages[0].incomplete ??= 'older messages of this conversation';
      // A long conversation may not fit into one step, so the mail that was asked for comes first, and then the newest ones.
      return [messages[own], ...messages.filter((_, index) => index !== own).reverse()];
    },
  };
}
