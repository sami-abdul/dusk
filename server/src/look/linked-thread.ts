import { asWholeText } from '@dusk/shared/long-text';
import { inOrder, partLines, type ThreadReader } from '../t3-host/conversation.js';
import { UnknownMethod, type ThreadFind } from '../t3-host/types.js';
import { withoutLongRuns } from '../long-texts.js';
import type { ThreadMessageItem } from '../types.js';
import { PlaceUnread } from './places.js';
import { agentsBefore, knownBefore, MOST_BEFORE, MOST_READ, readThread, REAL_ORDER, thirdBefore, writerOf, type Before, type ThreadSource } from './thread.js';

/** What a linked T3 can be asked about one thread. */
export interface LinkedThread extends ThreadReader {
  /** The places of some words, counted from the oldest on. Fails with `UnknownMethod` on a T3 that has no such search. */
  find(query: string, at: { index: number } | { start: { entryId: string; occurrence: number } }): Promise<ThreadFind>;
  /** One message whole, null when T3 gives none with this ID, and 'gone' when it was taken back. */
  said(messageId: string): Promise<ThreadMessageItem | 'gone' | null>;
  /** Fails when the thread is none for this inbox now. Without it the newest messages say so. */
  allowed?(): Promise<unknown>;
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
/** One look at a thread that has to be read back lasts so long. Then others have their turn, and it goes on from there. */
const READ_BACK_MS = 20_000;

/**
 * A thread on another computer. T3 looks through all of it with its own search. One that has none is read back part by part to the
 * first message, and the messages stay only as long as this source does.
 */
export function linkedThread(thread: LinkedThread): ThreadSource {
  const known = new Map<string, Promise<ThreadMessageItem | null>>();
  /** The messages that T3 named in a search. */
  const named = new Set<string>();
  const said = (id: string) => {
    const line = known.get(id) ?? thread.said(id).then((one) => {
      if (!one && named.has(id)) throw new PlaceUnread('T3 did not give one of the messages.');
      return one && one !== 'gone' ? thread.marked([{ ...one, text: textOf(one) }])[0] : null;
    });
    known.set(id, line);
    line.catch(() => known.delete(id));
    return line;
  };
  /** One search of T3. What it names and does not give, and a search that it did not end, is not read. */
  const find: LinkedThread['find'] = async (word, at) => {
    const answer = await thread.find(word, at);
    if (answer.complete === false) throw new PlaceUnread('T3 did not search all of the conversation.');
    // A step of the agent has such a name, and is no message.
    for (const { entryId } of answer.navigation) if (!isStep(entryId)) named.add(entryId);
    return answer;
  };

  /** Which entries hold a word. `heldBy` counts places, or entries once all are known. */
  const entriesOf = async (word: string, room: { left: number }, signal: AbortSignal) => {
    const found = new Map<number, { id: string; count: number }>();
    let total = 0;
    const ask = async (index: number) => {
      signal.throwIfAborted();
      room.left -= 1;
      const { totalMatches, navigation } = await find(word, { index });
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
    const ids = [...new Set([...found].sort(([a], [b]) => b - a).map(([, { id }]) => id))].filter((id) => !isStep(id));
    const isWhole = next(0) >= total;
    return { word, ids, count: isWhole ? ids.length : total, isWhole };
  };

  const searched: ThreadSource = {
    async find(words, signal) {
      const room = { left: MOST.finds };
      const held = [];
      for (const word of words) held.push(await entriesOf(word, room.left > 0 ? room : { left: 1 }, signal));
      const worth = new Map<string, number>();
      for (const { ids, count } of held) for (const id of ids) worth.set(id, (worth.get(id) ?? 0) + 1 / count);
      return { ids: [...worth.keys()].sort((a, b) => worth.get(b)! - worth.get(a)!), heldBy: Object.fromEntries(held.map(({ word, count }) => [word, count])),
        cut: held.filter(({ isWhole }) => !isWhole).map(({ word }) => word) };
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
      const { match, navigation } = await find(letter, { start: { entryId: id, occurrence: 0 } });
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
   * ones before it, and their times say how they follow each other. A text without one of them could follow a question that only
   * that one finds, such as "Which PIN?" with its "i", so nobody can say what it answers.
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
    const isWhole = reached.length === IN_EACH_QUESTION.length && reached.every(Boolean);
    return {
      agents: knownBefore(agentsBefore(lines), isWhole),
      person: lines.findLast(isOrder)?.id ?? null,
    };
  };

  let source = searched;
  let isReadBack = false;
  const back: { lines: ThreadMessageItem[]; cursor: string | null | undefined } = { lines: [], cursor: undefined };
  /** Reads the thread to its first message, some of it with each call. */
  const readBack = async (signal: AbortSignal) => {
    const until = performance.now() + READ_BACK_MS;
    while (back.cursor !== null) {
      signal.throwIfAborted();
      if (performance.now() > until) throw new PlaceUnread('The conversation is still being read.', 1_000);
      const part = await thread.part(back.cursor ?? null);
      const ids = new Set(back.lines.map(({ id }) => id));
      const lines = partLines(part).filter(({ id }) => !ids.has(id));
      // A place that leads to itself would go on forever.
      if (part.cursor !== null && part.cursor === back.cursor) throw new PlaceUnread('T3 did not give the earlier messages.');
      back.lines.unshift(...lines.map((line) => ({ ...line, text: textOf(line) })));
      back.cursor = part.cursor;
    }
    source = readThread(thread.marked(back.lines.sort(inOrder)));
  };
  const from = async <T>(signal: AbortSignal, read: (one: ThreadSource) => Promise<T>): Promise<T> => {
    // The person can leave a thread out at any time, so nothing is read before this, also of what is known here.
    await (thread.allowed ?? thread.newest)();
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

const isStep = (entryId: string) => entryId.startsWith('turn-item:');
/** A message whole, also a very long one. A search can be for words in its middle. */
const textOf = ({ text }: ThreadMessageItem) => withoutLongRuns(asWholeText(text));
const isOrder = (line: ThreadMessageItem) => writerOf(line) === 'person' && line.text.trim().length > REAL_ORDER;

async function inTurns<T, R>(all: readonly T[], read: (one: T) => Promise<R>, signal: AbortSignal): Promise<R[]> {
  const results: R[] = [];
  for (let at = 0; at < all.length; at += MOST.atOnce) {
    signal.throwIfAborted();
    results.push(...await Promise.all(all.slice(at, at + MOST.atOnce).map(read)));
  }
  return results;
}
