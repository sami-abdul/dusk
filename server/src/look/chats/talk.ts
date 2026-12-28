import { setImmediate as nextTurn } from 'node:timers/promises';
import { asksForAccessBefore } from '../../asks/reading.js';
import { withoutSecrets } from '../../answers/question.js';
import { MOST_HITS, type LookHits, type LookMessage, type LookPlace, type Writer } from '../places.js';
import { HIDDEN, holdsWord, isOnlyCode, NAMES_A_SECRET, searchWords, withoutCodes, wordsAround } from '../words.js';
import { withoutSignInLinks } from './links.js';

/**
 * What chats, mail and notes have in common: messages in a conversation. A source says which of them hold some words and what
 * stands around one. What of it may go to a plan is decided here, the same for all of them.
 */

/** What a line brings beside its own words, such as a quote. It counts like what stands before the line, and does not go out from here. */
export interface Brought {
  text: string;
  subject?: string | null;
  /** By the one who wrote the line, so it counts only for what stands behind that. */
  isOwn?: boolean;
  /** A part of it is missing. */
  isCut?: boolean;
}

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
  /** The same in milliseconds, where the source knows it better than `at` can say. */
  moment?: number;
  /** All that a mail quotes or passes on, also what stands elsewhere. */
  brings?: readonly Brought[];
  /** The threads of a channel that it stands in. What stands before it there counts too, however long ago it was. */
  strands?: readonly string[];
  /** It counts for what stands behind it and never goes out, such as a mail in the trash. */
  isKept?: boolean;
  /** Several people speak in it, each on a line of its own, such as in a call. Then its lines count like the messages of a chat. */
  isSpoken?: boolean;
  /** Its end is missing, so nobody can say what it asked for. */
  isCut?: boolean;
}

/** A time in which something can have been written that is not read: later than `after` and no later than `upTo`, in milliseconds, as exact as the lines. In one thread or anywhere. */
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
/** So many lines before an opened message are enough to judge those before it too. One more shows that the last of them shares its moment with none that is missing. */
export const LINES_BEFORE = 2 * LINES_AROUND + 1;

/** Returns a wait that gives everything else its turn whenever this has gone on for a moment. */
export function turns(ms = 20): () => Promise<void> {
  let since = performance.now();
  return async () => {
    if (performance.now() - since < ms) return;
    await nextTurn();
    since = performance.now();
  };
}

/** The lines of a conversation by their time, all of them and those of each thread. `undated`: without a time among others that have one. */
interface Order { times: number[]; of: Map<string, number[]>; undated: number[]; subjects: Map<string, number>; title?: string | null }
const ALL = '';
const orders = new WeakMap<Talk, Order>();

function orderOf(talk: Talk): Order {
  const known = orders.get(talk);
  if (known) return known;
  const own = talk.lines.map(({ at, within, moment }) => moment ?? Date.parse(at ?? within ?? ''));
  const isTimed = own.some((time) => !Number.isNaN(time));
  const times = isTimed ? own : own.map((_, index) => index);
  const undated = times.flatMap((time, index) => (Number.isNaN(time) ? [index] : []));
  const of = new Map<string, number[]>([[ALL, []]]);
  const subjects = new Map<string, number>();
  for (const index of undated) if (talk.lines[index].subject) subjects.set(talk.lines[index].subject!, -Infinity);
  for (const index of times.flatMap((time, at) => (Number.isNaN(time) ? [] : [at])).sort((a, b) => times[a] - times[b])) {
    const { strands = [], subject } = talk.lines[index];
    for (const strand of [ALL, ...strands]) {
      if (!of.has(strand)) of.set(strand, []);
      of.get(strand)!.push(index);
    }
    if (subject && !subjects.has(subject)) subjects.set(subject, times[index]);
  }
  const order = { times, of, undated, subjects };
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
 * can say which of these came first, nor where one without a time stands. Each comes with what it brings, and so does the line itself.
 * Null when a part of that is not read, or the line has no time among others that have one. Then it stays here, whatever its source is.
 */
function textsBefore(talk: Talk, at: number): Brought[] | null {
  const { times, of, undated } = orderOf(talk);
  const time = times[at];
  if (Number.isNaN(time)) return null;
  const line = talk.lines[at];
  const before = new Set(undated);
  for (const strand of [ALL, ...line.strands ?? []]) {
    const all = of.get(strand)!;
    const place = placeOf(all, times, time);
    const from = place < LINES_AROUND ? -Infinity : times[all[place - LINES_AROUND]];
    if (talk.gaps?.some((gap) => (strand === ALL || gap.strand === strand) && gap.after < time && gap.upTo >= from)) return null;
    // Of several that share the moment of the tenth, nobody can say which one that is.
    for (const index of all.slice(from === -Infinity ? 0 : placeOf(all, times, from), placeOf(all, times, time, true))) if (index !== at) before.add(index);
  }
  const texts = new Set<Brought>(line.brings?.filter(({ isOwn }) => !isOwn));
  for (const index of before) for (const one of [talk.lines[index], ...talk.lines[index].brings ?? []]) texts.add(one);
  // A quote is no answer to itself.
  const all = [...texts].filter((one) => one.text !== line.text || !line.brings?.includes(one));
  return all.some(({ isCut }) => isCut) ? null : all;
}

/** The lines of a conversation that hold one of these words, or all of them when its name does. */
export function heldIn(talk: Talk, words: readonly string[]): Found[] {
  const inName = words.filter((word) => talk.title && holdsWord(talk.title, word));
  return talk.lines.flatMap(({ id, at, within, text, isKept }, index) => {
    const held = isKept ? [] : words.filter((word) => inName.includes(word) || holdsWord(text, word));
    return held.length && textsBefore(talk, index) ? [{ key: id, at: at ?? within ?? null, held }] : [];
  });
}

/** Whether a line holds one of these words and stays here because something before it is not read. */
export const isHeldBack = (talk: Talk, words: readonly string[]): boolean =>
  talk.lines.some(({ text, isKept }, index) => !isKept && words.some((word) => holdsWord(text, word)) && !textsBefore(talk, index));

/** What a mail program puts before the subject of an answer or of a mail that it passes on, also behind a tag such as "[EXT]". */
export const REPLY = /^\s*(?:(?:\[[^\]\n]*\]\s*)*(?:re|ref|fwd?|aw|wg|sv|vs|antw|antwort|antwoord|tr|rif|odp|r|回复|答复)\s*(?:\[\d+\])?\s*[:：]\s*)+/i;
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

/** The name of a conversation. One that is nothing but a number can be a code, and each mail with it as its subject can say so. */
function titleOf(talk: Talk, text: string): string | null {
  const order = orderOf(talk);
  if (order.title === undefined) {
    const own = talk.title?.replace(REPLY, '').trim() ?? '';
    const texts = isOnlyCode(own) ? talk.lines.flatMap(({ subject, text, brings = [] }) => (subject?.replace(REPLY, '').trim() === own ? [text, ...brings.map((one) => one.text)] : [])) : [];
    order.title = talk.title && texts.reduce((title, text) => withoutCodes(title, text), talk.title);
  }
  return order.title && withoutCodes(order.title, text);
}

/**
 * A line as it may go out, or null. What follows a question for a password, a key or a sign-in stays here, whoever wrote it:
 * in a chat each side asks and answers. A subject that asks for one counts for each mail below it, the one that has it too. Where a
 * line before it only speaks of a password, a word that stands alone stays here.
 */
function mayGo(talk: Talk, at: number): LookMessage | null {
  const { id, by, who, at: when, text, incomplete, subject = null, isKept, isSpoken } = talk.lines[at];
  const before = isKept ? null : textsBefore(talk, at);
  if (!before) return null;
  const { times, subjects } = orderOf(talk);
  const above = [...subjects].flatMap(([one, from]) => (from <= times[at] ? [one.replace(REPLY, '')] : []));
  if (asksForAccessBefore(above) || before.some((line) => asksIn(line.subject?.replace(REPLY, '') ?? null, line.text))) return null;
  const isNearSecret = [...above, ...before.flatMap((line) => [line.subject ?? '', line.text])].some((one) => NAMES_A_SECRET.test(one));
  const clean = withoutCodes(withoutSignInLinks(isSpoken ? withoutSaid(text) : text), subject);
  return {
    id, by, who, at: when, ...(incomplete && { incomplete }), text: isNearSecret ? withoutSecrets(clean, true) : clean,
    title: titleOf(talk, text), url: talk.url,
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
  /** What this place has given away, with the question whether it still would. */
  const given = new Map<string, () => boolean>();
  return {
    ...place,
    mayShow(key) {
      // A source that cannot say it, such as one whose account was disconnected, shows nothing.
      try { return given.get(key)?.() ?? true; } catch { return false; }
    },
    async search(find, signal): Promise<LookHits> {
      const words = searchWords(find);
      if (!words.length) return { hits: [], heldBy: null, more: false };
      const { found, more, again, incomplete } = await source.find(words, signal);
      const turn = turns();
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
      const ready: { key: string; isUnread: boolean; hit: LookHits['hits'][number] | null }[] = [];
      for (const { key, held } of best.toSorted((a, b) => Number(isOwn(b)) - Number(isOwn(a)))) {
        const { talk, at } = read.get(key)!;
        await turn();
        const line = mayGo(talk, at);
        await turn();
        const hit = line && { key, title: line.title, by: line.by, who: line.who, at: line.at, around: wordsAround(line.text, held, line.by) };
        ready.push({ key, hit, isUnread: !line && !textsBefore(talk, at) });
      }
      // Something can have changed meanwhile, so nothing is waited for from here on.
      const shown = ready.filter(({ key }) => read.get(key)!.mayShow());
      const isUnread = shown.some((one) => one.isUnread);
      for (const { key, hit } of shown) if (hit) given.set(key, read.get(key)!.mayShow);
      return {
        hits: shown.flatMap(({ hit }) => hit ?? []),
        heldBy: { ...Object.fromEntries(words.map((word) => [word, 0])), ...heldBy }, more: more || tried < all.length || read.size > best.length,
        ...(again && { againMs: again.ms }), ...((incomplete || (isUnread && !again)) && { incomplete: incomplete ?? OLDER }),
      };
    },
    async open(key, signal): Promise<LookMessage[]> {
      const { talk, at = 0, mayShow } = (await source.read([key], signal)).get(key) ?? {};
      if (!talk || !mayShow!()) return [];
      const [from, to] = shows === 'whole' ? [0, talk.lines.length] : [Math.max(0, at - LINES_AROUND), at + LINES_AROUND + 1];
      const turn = turns();
      const messages: LookMessage[] = [];
      for (let index = from; index < Math.min(to, talk.lines.length); index += 1) {
        const message = mayGo(talk, index);
        if (message) messages.push(message);
        await turn();
      }
      if (!mayShow!()) return [];
      given.set(key, mayShow!);
      const own = messages.findIndex(({ id }) => id === talk.lines[at].id);
      if (own < 0 || shows === 'around') return own < 0 ? [] : messages;
      if (talk.gaps?.length) messages[0].incomplete ??= 'older messages of this conversation';
      // A long conversation may not fit into one step, so the mail that was asked for comes first, and then the newest ones.
      return [messages[own], ...messages.filter((_, index) => index !== own).reverse()];
    },
  };
}
