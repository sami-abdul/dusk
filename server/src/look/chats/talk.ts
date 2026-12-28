import { asksForAccessBefore } from '../../asks/reading.js';
import { withoutSecrets } from '../../answers/question.js';
import { MOST_HITS, type LookHits, type LookMessage, type LookPlace, type Writer } from '../places.js';
import { holdsWord, NAMES_A_SECRET, searchWords, wordsAround } from '../words.js';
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
  /** What stands before it is not read yet. That can be a question for a password, so it does not go out before then. */
  isLoose?: boolean;
  /** What was written just before it elsewhere in the same place, where that is more than what stands before it. Null when not all of that is read. */
  before?(): string[] | null;
}

/** A piece of a conversation, the oldest line first. */
export interface Talk {
  title: string | null;
  url: string | null;
  lines: Line[];
}

/** `held`: which of the words it holds, also in the name of its conversation. */
export interface Found { key: string; at: string | null; held: readonly string[] }

export interface TalkSource {
  /** `again` is there while the source is still reading: it has more to say then. `incomplete`: what it never reads. */
  find(words: readonly string[], signal: AbortSignal): Promise<{ found: Found[]; more: boolean; again?: { ms: number }; incomplete?: string }>;
  /** Each of these messages with at least `LINES_BEFORE` lines before it, as far as there are any. `at` is its index. One that is gone is left out. */
  read(keys: readonly string[], signal: AbortSignal): Promise<Map<string, { talk: Talk; at: number }>>;
}

/** The lines of a conversation that hold one of these words, or all of them when its name does. */
export function heldIn({ title, lines }: Talk, words: readonly string[]): Found[] {
  const inName = words.filter((word) => title && holdsWord(title, word));
  return lines.flatMap(({ id, at, text, isLoose }) => {
    const held = isLoose ? [] : words.filter((word) => inName.includes(word) || holdsWord(text, word));
    return held.length ? [{ key: id, at, held }] : [];
  });
}

/** A conversation that is read back, with its lines from this one on as they are while nobody knows yet what stands before them. */
export const looseFrom = (lines: readonly Line[], from: number): Line[] => lines.map((line, at) => (at >= from && at < from + LINES_AROUND ? { ...line, isLoose: true } : line));

/** What a source names as not read when it holds more than a look reads. */
export const OLDER = 'the older messages';
/** So many lines before and behind an opened message come along. */
export const LINES_AROUND = 10;
/** So many lines before each one that goes out are looked at for a question for a password. */
export const LINES_BEFORE = 2 * LINES_AROUND;

/**
 * A line as it may go out, or null. What follows a question for a password, a key or a sign-in stays here, whoever wrote it:
 * in a chat each side asks and answers. Where a line before it only speaks of a password, a word that stands alone stays here.
 */
function mayGo(lines: readonly Line[], at: number): Line | null {
  if (lines[at].isLoose) return null;
  const elsewhere = lines[at].before ? lines[at].before() : [];
  if (!elsewhere) return null;
  const before = [...elsewhere, ...lines.slice(Math.max(0, at - LINES_AROUND), at).map(({ text }) => text)];
  if (asksForAccessBefore(before)) return null;
  const { isLoose: _, before: __, ...line } = lines[at];
  const text = withoutSignInLinks(line.text);
  return { ...line, text: before.some((one) => NAMES_A_SECRET.test(one)) ? withoutSecrets(text, true) : text };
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
      return {
        hits: best.toSorted((a, b) => Number(isOwn(b)) - Number(isOwn(a))).flatMap(({ key, held }) => {
          const { talk, at } = read.get(key) ?? {};
          const line = talk && mayGo(talk.lines, at!);
          return line ? [{ key, title: talk.title, by: line.by, who: line.who, at: line.at, around: wordsAround(line.text, held, line.by) }] : [];
        }),
        heldBy: { ...Object.fromEntries(words.map((word) => [word, 0])), ...heldBy }, more: more || tried < all.length || read.size > best.length,
        ...(again && { againMs: again.ms }), ...(incomplete && { incomplete }),
      };
    },
    async open(key, signal): Promise<LookMessage[]> {
      const { talk, at = 0 } = (await source.read([key], signal)).get(key) ?? {};
      if (!talk || !mayGo(talk.lines, at)) return [];
      const [from, to] = shows === 'whole' ? [0, talk.lines.length] : [Math.max(0, at - LINES_AROUND), at + LINES_AROUND + 1];
      const messages = talk.lines.flatMap((_, index): LookMessage[] => {
        const line = index >= from && index < to ? mayGo(talk.lines, index) : null;
        return line ? [{ ...line, title: talk.title, url: talk.url }] : [];
      });
      if (shows === 'around') return messages;
      // A long conversation may not fit into one step, so the mail that was asked for comes first, and then the newest ones.
      const own = messages.findIndex(({ id }) => id === talk.lines[at].id);
      return [messages[own], ...messages.filter((_, index) => index !== own).reverse()];
    },
  };
}
