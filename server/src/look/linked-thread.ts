import { inOrder, partLines, type ThreadReader } from '../t3-host/conversation.js';
import { UnknownMethod, type ThreadFind } from '../t3-host/types.js';
import { asksForAccessBefore } from '../asks/reading.js';
import { readableText } from '../long-texts.js';
import type { ThreadMessageItem } from '../types.js';
import { PlaceUnread } from './places.js';
import { agentsBefore, MOST_BEFORE, MOST_READ, readThread, REAL_ORDER, thirdBefore, writerOf, type Before, type ThreadSource } from './thread.js';

/** What a linked T3 can be asked about one thread. */
export interface LinkedThread extends ThreadReader {
  /** The places of some words, counted from the oldest on. Fails with `UnknownMethod` on a T3 that has no such search. */
  find(query: string, at: { index: number } | { start: { entryId: string; occurrence: number } }): Promise<ThreadFind>;
  /** One message whole, or null when the thread has none with this ID. */
  said(messageId: string): Promise<ThreadMessageItem | null>;
  /** Marks what the person sent from here. */
  marked(lines: ThreadMessageItem[]): ThreadMessageItem[];
}

const MOST = {
  /** So many searches of T3 for all words of one search here. Each of them brings about nine more entries. */
  finds: 40,
  /** A word with more places than this is followed only at both ends of the thread. */
  whole: 120, ends: 6,
  atOnce: 6,
  /** Entries before a message that are read to see what the agent had asked, and so many searches for them with each letter. */
  near: MOST_BEFORE, steps: 20,
};
/** Each word for a password, a key, a PIN or a code has one of these letters, so a question for one is found with one of them. */
const IN_EACH_QUESTION = [...'eiao'];
/**
 * A text shorter than this that lacks "e" or two of the others can be a password itself, and "Send the key" would not be found from it.
 * One with three of them finds each question but one like "Which PIN?", so it goes without what looks like a secret.
 */
const SHORT = 80;
/** One look at a thread that has to be read back lasts so long. Then others have their turn, and it goes on from there. */
const READ_BACK_MS = 20_000;

/**
 * A thread on another computer. T3 looks through all of it with its own search. One that has none is read back part by part to the
 * first message, and the messages stay only as long as this source does.
 */
export function linkedThread(thread: LinkedThread): ThreadSource {
  const known = new Map<string, Promise<ThreadMessageItem | null>>();
  const said = (id: string) => {
    const line = known.get(id) ?? thread.said(id).then((one) => one && thread.marked([{ ...one, text: readableText(one.text) }])[0]);
    known.set(id, line);
    line.catch(() => known.delete(id));
    return line;
  };
  let isAllowed: Promise<unknown> | undefined;
  /** T3 says of a thread that it is one for this inbox only with its newest messages. */
  const allowed = () => {
    isAllowed ??= thread.newest();
    isAllowed.catch(() => { isAllowed = undefined; });
    return isAllowed;
  };

  /** Which entries hold a word. `heldBy` counts places, or entries once all are known. */
  const entriesOf = async (word: string, room: { left: number }, signal: AbortSignal) => {
    const found = new Map<number, { id: string; count: number }>();
    let total = 0;
    const ask = async (index: number) => {
      signal.throwIfAborted();
      room.left -= 1;
      const { totalMatches, navigation } = await thread.find(word, { index });
      total = totalMatches;
      const before = found.size;
      for (const { entryId, startIndex, count } of navigation) found.set(startIndex, { id: entryId, count });
      return found.size > before;
    };
    const next = (index: number) => {
      let at = index;
      for (let one = found.get(at); one; one = found.get(at)) at += Math.max(one.count, 1);
      return at;
    };
    await ask(0);
    if (total > MOST.whole) for (let end = 0; end < MOST.ends && room.left > 0; end += 1) {
      // From the last one back.
      let at = total;
      for (const start of [...found.keys()].sort((a, b) => b - a)) if (start + found.get(start)!.count >= at) at = start;
      if (at <= 0 || !(await ask(at - 1))) break;
    }
    else for (let at = next(0); at < total && room.left > 0; at = next(at)) if (!(await ask(at))) break;
    const ids = [...new Set([...found].sort(([a], [b]) => b - a).map(([, { id }]) => id))];
    return { word, ids, count: next(0) >= total ? ids.length : total };
  };

  const searched: ThreadSource = {
    async find(words, signal) {
      await allowed();
      const room = { left: MOST.finds };
      const held = [];
      for (const word of words) held.push(await entriesOf(word, room.left > 0 ? room : { left: 1 }, signal));
      const worth = new Map<string, number>();
      for (const { ids, count } of held) for (const id of ids) worth.set(id, (worth.get(id) ?? 0) + 1 / count);
      return { ids: [...worth.keys()].sort((a, b) => worth.get(b)! - worth.get(a)!), heldBy: Object.fromEntries(held.map(({ word, count }) => [word, count])) };
    },
    async read(ids, signal) {
      return (await inTurns(ids.slice(0, 2 * MOST_READ), (id) => said(id), signal)).flatMap((line) => line ?? []);
    },
    async before(ids, signal) {
      return new Map<string, Before>((await inTurns(ids, async (id): Promise<[string, Before] | null> => {
        const line = await said(id);
        return line ? [id, await near(line)] : null;
      }, signal)).flatMap((one) => (one ? [one] : [])));
    },
  };

  /** With a letter, the entry that stands before another one of those that hold it. Null before the first of them. */
  const held = new Map<string, string | null>();
  /** Up to eight entries before this one that hold the letter, the newest first, and whether they go back to the first of them. */
  const earlierWith = async (letter: string, id: string): Promise<{ ids: string[]; isFirst: boolean } | null> => {
    const nameOf = (entry: string) => `${letter}${entry}`;
    if (!held.has(nameOf(id))) {
      const { match, navigation } = await thread.find(letter, { start: { entryId: id, occurrence: 0 } });
      const own = navigation.find(({ entryId }) => entryId === id);
      if (match?.entryId !== id || !own) return null;
      // T3 goes round at both ends of a thread, so only what follows without a gap stands right before it.
      for (let one: typeof own | undefined = own; one;) {
        const { entryId, startIndex }: typeof own = one;
        one = navigation.find(({ startIndex: start, count }) => start + count === startIndex);
        if (one || startIndex === 0) held.set(nameOf(entryId), one?.entryId ?? null);
      }
    }
    const ids: string[] = [];
    let before = held.get(nameOf(id));
    for (; before && ids.length < 8; before = held.get(nameOf(before))) ids.push(before);
    return ids.length || before === null ? { ids, isFirst: before === null } : null;
  };

  /**
   * T3 names the neighbours of an entry only among those that hold the same words. Letters that nearly every message has bring the
   * ones before it, and their times say how they follow each other. "4711" shares none with "Which PIN?", so it goes to nobody.
   */
  const near = async ({ id, text }: ThreadMessageItem): Promise<Before> => {
    const low = text.toLowerCase();
    const earlier = new Map<string, ThreadMessageItem>();
    const sorted = () => [...earlier.values()].sort(inOrder);
    /** With each letter, whether the entries that hold it were read back to the person's third message before, or to the first of them. */
    const reached: boolean[] = [];
    for (const [place, letter] of IN_EACH_QUESTION.filter((one) => low.includes(one)).entries()) {
      let from = id;
      let isDone = false;
      // Their last order can stand further back. One letter is enough for that.
      const hasOrder = () => place > 0 || [...earlier.values()].some(isOrder);
      for (let step = 0, read = 0; step < MOST.steps && read < MOST.near && !(isDone && hasOrder()); step += 1) {
        const nearest = await earlierWith(letter, from);
        if (!nearest) break;
        for (const entryId of nearest.ids) {
          read += 1;
          const line = await said(entryId);
          if (!line) continue;
          earlier.set(entryId, line);
          const lines = sorted();
          const third = lines[thirdBefore(lines)];
          // What another letter brought does not say what stands between, so each letter goes back that far by itself.
          isDone ||= Boolean(third) && inOrder(line, third) <= 0;
          if (isDone && hasOrder()) break;
        }
        if (nearest.isFirst) {
          isDone = true;
          break;
        }
        from = nearest.ids.at(-1) ?? from;
      }
      reached.push(isDone);
    }
    const lines = sorted();
    const agents = agentsBefore(lines);
    const isWhole = reached.length === IN_EACH_QUESTION.length;
    return {
      agents: reached.every(Boolean) && agents.length <= MOST_BEFORE && (isWhole || asksForAccessBefore(agents)) ? agents : undefined,
      person: lines.findLast(isOrder)?.id ?? null, ...((!low.includes('e') || reached.length < 3) && text.length < SHORT && { canBeAccess: true }),
    };
  };

  let source = searched;
  let isReadBack = false;
  const back: { lines: ThreadMessageItem[]; cursor: string | null | undefined } = { lines: [], cursor: undefined };
  /** Reads the thread to its first message, some of it with each call. */
  const readBack = async (signal: AbortSignal) => {
    await allowed();
    const until = performance.now() + READ_BACK_MS;
    while (back.cursor !== null) {
      signal.throwIfAborted();
      if (performance.now() > until) throw new PlaceUnread('The conversation is still being read.', 1_000);
      const part = await thread.part(back.cursor ?? null);
      const ids = new Set(back.lines.map(({ id }) => id));
      const lines = partLines(part).filter(({ id }) => !ids.has(id));
      // A place that leads to itself would go on forever.
      if (part.cursor !== null && part.cursor === back.cursor) throw new PlaceUnread('T3 did not give the earlier messages.');
      back.lines.unshift(...lines.map((line) => ({ ...line, text: readableText(line.text) })));
      back.cursor = part.cursor;
    }
    source = readThread(thread.marked(back.lines.sort(inOrder)));
  };
  const from = async <T>(signal: AbortSignal, read: (one: ThreadSource) => Promise<T>): Promise<T> => {
    if (!isReadBack) {
      try {
        return await read(source);
      } catch (error) {
        if (!(error instanceof UnknownMethod)) throw error;
        isReadBack = true;
      }
    }
    if (source === searched) await readBack(signal);
    return read(source);
  };
  return {
    find: (words, signal) => from(signal, (one) => one.find(words, signal)),
    read: (ids, signal) => from(signal, (one) => one.read(ids, signal)),
    before: (ids, signal) => from(signal, (one) => one.before(ids, signal)),
  };
}

const isOrder = (line: ThreadMessageItem) => writerOf(line) === 'person' && line.text.trim().length > REAL_ORDER;

async function inTurns<T, R>(all: readonly T[], read: (one: T) => Promise<R>, signal: AbortSignal): Promise<R[]> {
  const results: R[] = [];
  for (let at = 0; at < all.length; at += MOST.atOnce) {
    signal.throwIfAborted();
    results.push(...await Promise.all(all.slice(at, at + MOST.atOnce).map(read)));
  }
  return results;
}
