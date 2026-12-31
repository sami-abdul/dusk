import { setImmediate as yieldTurn } from 'node:timers/promises';
import { isCut } from '@dusk/shared/long-text';
import { namedReply, withoutReplyContext } from '@dusk/shared/reply-context';
import { asksForAccess, asksForSecretItem } from '../asks/reading.js';
import { parseClosingBlock } from '../collectors/t3.js';
import { inOrder } from '../t3-host/conversation.js';
import type { ThreadMessageItem } from '../types.js';
import { THREAD } from './look.js';
import { MOST_HITS, type LookHits, type LookMessage, type LookPlace, type Writer } from './places.js';
import { holdsWord, searchWords, strictly, wordsAround } from './words.js';

/**
 * What stood before a message when it was written. `agents` is all that the agent had written since the person's third message before,
 * the newest first: after a question for a password three replies stay out, as in a reading. Undefined when nobody can say it for sure:
 * there were more than are read, or T3 does not name them.
 */
export interface Before {
  agents: readonly string[] | undefined;
  person: string | null;
}
/** So many replies after a question for a password can hold one. */
export const REPLIES = 3;
/** So many messages of the agent before one of the person are looked at. */
export const MOST_BEFORE = 120;
/** A reply shorter than this can be an access and little else, so it goes nowhere when nobody can say what it answers. */
const SHORT_REPLY = 200;

/** One thread from its first message to its last, wherever T3 keeps it. Each part of it throws when T3 does not answer. */
export interface ThreadSource {
  prepare?: LookPlace['prepare'];
  /**
   * Messages that hold one of the words, the ones with most of the rare words first, and how many hold each. A word inside another one
   * counts too. `cut` are the words that more messages hold than are listed.
   */
  find(words: readonly string[], signal: AbortSignal): Promise<{ ids: string[]; heldBy: Record<string, number>; cut?: readonly string[]; incomplete?: string }>;
  /** Those of these messages that are part of the conversation. */
  read(ids: readonly string[], signal: AbortSignal): Promise<ThreadMessageItem[]>;
  /** What the agent wrote before each of these, and the ID of the person's last real message before it. */
  before(ids: readonly string[], signal: AbortSignal): Promise<Map<string, Before>>;
}

/** So many of what a source found are read at a time, to see which ones hold the words themselves, and so many at most. */
export const MOST_READ = 60;
export const MOST_SOUGHT = 600;
/** "Go ahead" or "yes, do it" is no order that tells what an entry is about. */
export const REAL_ORDER = 15;

export const writerOf = ({ role, createdBy, byProgram, sentByOperator }: ThreadMessageItem): Writer =>
  role === 'assistant' ? 'agent' : role === 'user' && (sentByOperator || (createdBy === 'user' && !byProgram)) ? 'person' : 'other';

/**
 * The conversation as a place to look. What the person or a program wrote after a question for a password, a key or a sign-in goes to
 * no plan, however old it is. When nobody can say for sure what the agent had asked before it, a short one goes nowhere, and a longer one
 * goes without all that looks like an access and without each number of four to eight digits.
 */
export function threadPlace(source: ThreadSource): LookPlace {
  /** The messages as they were written. What the line above a reply says beside its question is none of the person's words. */
  const read = async (ids: readonly string[], signal: AbortSignal): Promise<ThreadMessageItem[]> =>
    (await source.read(ids, signal)).map((line) => (line.role === 'user' ? { ...line, text: withoutReplyContext(line.text) } : line));
  /** The messages that may go out, each with its writer. */
  const readable = async (ids: readonly string[], signal: AbortSignal): Promise<ThreadMessageItem[]> => {
    const lines = (await read([...new Set(ids)], signal)).filter(({ role, text, deliveryState }) => role !== 'system' && text.trim() && deliveryState !== 'queued');
    const replies = lines.filter(({ role }) => role === 'user').map(({ id }) => id);
    if (!replies.length) return lines;
    const before = await source.before(replies, signal);
    return lines.flatMap((line) => {
      if (line.role !== 'user') return [line];
      const asked = before.get(line.id)?.agents;
      if (asked) return asksBefore(asked) ? [] : [line];
      return (namedReply(line.text)?.words ?? line.text).trim().length < SHORT_REPLY ? [] : [{ ...line, text: strictly(line.text) }];
    });
  };
  const asMessage = (line: ThreadMessageItem): LookMessage => ({ id: line.id, by: writerOf(line), who: null, at: line.writtenAt ?? line.createdAt, text: line.text, title: null, url: null, ...(isCut(line.text) && { incomplete: 'the middle of a very long message' }) });
  return {
    prepare: source.prepare, id: THREAD, name: 'This conversation', holds: 'all messages of the person and the agent, back to the first one',
    async search(find, signal): Promise<LookHits> {
      const words = searchWords(find);
      if (!words.length) return { hits: [], heldBy: null, more: false };
      const { ids, heldBy, cut = [], incomplete } = await source.find(words, signal);
      const lines: { line: ThreadMessageItem; held: string[] }[] = [];
      let done = 0;
      // T3 finds WEB-63 in WEB-630 too, so it goes on until each word itself was seen.
      const unseen = () => words.filter((word) => heldBy[word] && !lines.some(({ held }) => held.includes(word)));
      while (done < Math.min(ids.length, MOST_SOUGHT) && (!done || unseen().length)) {
        lines.push(...(await read(ids.slice(done, done + MOST_READ), signal)).map((line) => ({ line, held: words.filter((word) => holdsWord(line.text, word)) })));
        done += MOST_READ;
      }
      const isWhole = ids.length <= done;
      const isUnsure = unseen().some((word) => !isWhole || cut.includes(word) || lines.some(({ line }) => isCut(line.text)));
      // Once each entry was read, the count is the one of the word itself.
      const counts = Object.fromEntries(words.map((word) => {
        const real = lines.filter(({ held }) => held.includes(word)).length;
        return [word, isWhole && !cut.includes(word) ? real : Math.max(real, heldBy[word] ?? 0)];
      }));
      const worth = (held: string[]) => held.reduce((sum, word) => sum + 1 / Math.log2(2 + counts[word]), 0);
      const best = lines.filter(({ held }) => held.length).sort((a, b) => worth(b.held) - worth(a.held) || inOrder(b.line, a.line)).slice(0, MOST_HITS);
      const allowed = new Map((await readable(best.map(({ line }) => line.id), signal)).map((line) => [line.id, line]));
      return {
        hits: best.flatMap(({ line: { id }, held }) => {
          const line = allowed.get(id);
          if (!line) return [];
          const { by, who, at, title } = asMessage(line);
          return [{ key: id, by, who, at, title, around: wordsAround(line.text, held, by) }];
        }),
        heldBy: counts, more: Math.max(...Object.values(counts)) > best.length, ...((incomplete || isUnsure) && { incomplete: incomplete ?? 'all messages with words like these' }),
      };
    },
    async open(key, signal) {
      const order = (await source.before([key], signal)).get(key)?.person;
      const lines = await readable(order ? [order, key] : [key], signal);
      return lines.some(({ id }) => id === key) ? lines.sort(inOrder).map(asMessage) : [];
    },
  };
}

/** A thread whose messages are all here, in the order in which T3 has them. */
export function readThread(lines: readonly ThreadMessageItem[], missingStart = false): ThreadSource {
  const places = new Map(lines.map(({ id }, place) => [id, place]));
  return {
    async find(words, signal) {
      const held: { id: string; words: string[] }[] = [];
      const heldBy = Object.fromEntries(words.map((word) => [word, 0]));
      let until = performance.now() + 5;
      for (const line of lines) {
        if (performance.now() >= until) {
          await yieldTurn();
          signal.throwIfAborted();
          until = performance.now() + 5;
        }
        const text = line.text.toLowerCase();
        const found = words.filter((word) => text.includes(word));
        if (found.length) held.push({ id: line.id, words: found });
        for (const word of found) heldBy[word]++;
      }
      const worth = (one: { words: string[] }) => one.words.reduce((sum, word) => sum + 1 / heldBy[word], 0);
      return { ...(missingStart && { incomplete: 'the older messages' }), ids: held.reverse().sort((a, b) => worth(b) - worth(a)).map(({ id }) => id), heldBy };
    },
    async read(ids) {
      return ids.flatMap((id) => lines[places.get(id) ?? -1] ?? []);
    },
    async before(ids) {
      return new Map(ids.flatMap((id): [string, Before][] => {
        const place = places.get(id);
        if (place === undefined) return [];
        const agents: string[] = [];
        let replies = 0, person: string | null = null;
        for (let i = place - 1; i >= 0 && (replies < REPLIES || !person); i--) {
          const line = lines[i];
          if (writerOf(line) === 'person') {
            replies++;
            if (!person && line.text.trim().length > REAL_ORDER) person = line.id;
          } else if (line.role === 'assistant' && replies < REPLIES && agents.length <= MOST_BEFORE) agents.push(line.text);
        }
        return [[id, { agents: knownBefore(agents, !missingStart || replies >= REPLIES), person }]];
      }));
    },
  };
}

/** Whether one of these messages asks for an access, in its sentences or in an item of its closing lines, as a card has them. */
const asksBefore = (messages: readonly string[]): boolean => messages.some((text) => {
  if (asksForAccess(text)) return true;
  const at = text.search(/^[*_ \t]*needs operator\b/im);
  const closing = parseClosingBlock(text) ?? (at < 0 ? null : parseClosingBlock(`NEEDS YOU\n${text.slice(at)}`));
  return Boolean(closing?.items.some(asksForSecretItem));
});

/** The newest of these, or undefined when not all can be looked at. A question for an access among the ones that were read is known all the same. */
export function knownBefore(agents: readonly string[], isAll = true): readonly string[] | undefined {
  const newest = agents.slice(0, MOST_BEFORE);
  return (isAll && agents.length <= MOST_BEFORE) || asksBefore(newest) ? newest : undefined;
}
