import { setTimeout as delay } from 'node:timers/promises';
import { asCollectedText } from '../collectors/t3.js';
import type { ActiveRunInfo, ThreadMessageItem } from '../types.js';
import { HostError, type Projection, type ThreadPart } from './types.js';

/** What T3 gives of one thread. */
export interface ThreadReader {
  /** The newest messages, the ones of a run that works or waits however old they are, and the runs of the thread. */
  newest(): Promise<Projection>;
  /** The part before the place `cursor` names, or with `null` the newest part. It fails when it takes longer than `ms`. */
  part(cursor: string | null, ms?: number): Promise<ThreadPart>;
}
/** A place in a conversation: the message it stands at. */
export type Place = Pick<ThreadMessageItem, 'createdAt' | 'id'>;
export interface ConversationPage {
  messages: ThreadMessageItem[];
  activeRun: ActiveRunInfo | null;
  /** T3 did not give what was said before these, so nobody knows yet whether there is more. */
  more?: boolean;
}

export const CONVERSATION_BOUNDS = {
  /** The newest messages are read this often at most, however many pages and events ask for them. */
  everyMs: 1_000,
  /** How long one answer reads on through earlier parts. The next one goes on from there. */
  readBackMs: 15_000,
  /** How long the newest messages wait for the ones before them, which the page can ask for by themselves. */
  newestMs: 8_000,
  /** After long work without a word T3's newest part names no message. What stands before the work is read again this often at most. */
  silentMs: 30_000,
  /** The newest messages do not wait for a part again so soon after one that took too long. */
  slowMs: 30_000,
};
/** The longest text one message brings, as the history reader has it. */
const WHOLE_TEXT = 500_000;

const now = () => performance.now();
const inOrder = (a: Place, b: Place) =>
  a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
/** What was taken back or rolled back in T3 is not part of the conversation. */
const gone = (status: string | null | undefined) => ['rolled_back', 'cancelled', 'canceled', 'deleted'].includes(status ?? '');

/**
 * What was said in the newest messages of a thread, with no gap in it, and what the person wrote that no run has
 * begun with. T3 names the latter each time, also when it was written long before the newest part.
 */
function newestLines({ messages, runs }: Projection): { said: ThreadMessageItem[]; waiting: ThreadMessageItem[] } {
  const lines = messages.flatMap((message) => {
    const { id, role, runId } = message;
    const text = message.text.trim();
    // A message that was sent into a run that worked belongs to that run, also when it had waited for one of its own.
    const run = runs.find((r) => (runId ? r.id === runId : r.userMessageId === id));
    if (!text || run?.status === 'rolled_back' || (role === 'user' && gone(run?.status) && !run?.startedAt)) return [];
    const written = message.createdAt ?? message.updatedAt;
    const begun = role === 'user' && run ? run.startedAt ?? run.completedAt : written;
    return [{
      waits: !begun,
      added: message.delegatedCompletion !== undefined || message.workflowScript !== undefined,
      line: {
        // A message that waited for its turn stands where the agent began with it, as in T3.
        id, runId, role, createdBy: message.createdBy ?? null, text, createdAt: begun && begun > written ? begun : written,
        ...(role === 'user' ? { deliveryState: run?.status === 'queued' ? 'queued' as const : 'sent' as const } : {}),
      } satisfies ThreadMessageItem,
    }];
  }).sort((a, b) => inOrder(a.line, b.line));
  const said = lines.filter(({ waits }) => !waits);
  // T3 adds a few messages from anywhere before. They come again with the part they stand in.
  const from = said.findIndex(({ added }) => !added);
  return {
    said: from === -1 ? [] : said.slice(from).map(({ line }) => line),
    waiting: lines.filter(({ waits }) => waits).map(({ line }) => line),
  };
}

/** What was said in one part of a thread. */
function partLines({ entries }: ThreadPart): ThreadMessageItem[] {
  return entries.flatMap(({ type, status, messageId, runId, createdBy, text, startedAt, completedAt, updatedAt }) => {
    const person = type === 'user_message';
    if ((!person && type !== 'assistant_message') || !messageId || !text?.trim() || gone(status)) return [];
    const at = startedAt ?? completedAt;
    return [{
      id: messageId, runId, role: person ? 'user' as const : 'assistant' as const, createdBy: createdBy ?? (person ? null : 'agent'),
      text: text.trim(), createdAt: at ?? updatedAt, ...(person ? { deliveryState: at ? 'sent' as const : 'queued' as const } : {}),
    }];
  });
}

/** The run that works now. While it waits for an answer of the person, none does. */
function workingRun({ runs, runtimeRequests }: Projection, before: ActiveRunInfo | null): ActiveRunInfo | null {
  if (runtimeRequests.some((request) => request.status === 'pending')) return null;
  const run = runs.findLast(({ status }) => ['running', 'waiting', 'starting', 'preparing'].includes(status));
  return run ? {
    runId: run.id, status: run.status === 'running' || run.status === 'waiting' ? 'running' : 'starting',
    // T3 gives no time until the agent has begun. Its clock runs from when the run was first seen.
    startedAt: run.startedAt ?? (before?.runId === run.id ? before.startedAt : new Date().toISOString()),
    provider: run.providerInstanceId ?? null,
  } : null;
}

/**
 * The conversation of one thread, read over a paired link. T3 gives the newest messages in one read and what
 * was said before them part by part, so the parts that were read are kept for the next look.
 */
export class Conversation {
  /** Every message from the first one on that was read, in the order of time, with no gap between them. */
  private lines: ThreadMessageItem[] = [];
  /** What the person wrote that no run has begun with. There may be a gap after one of them, so they are not among `lines`. */
  private waiting: ThreadMessageItem[] = [];
  /** The place of the part before them. `null`: nothing is before them. `undefined`: T3 was not asked yet. */
  private cursor?: string | null;
  private activeRun: ActiveRunInfo | null = null;
  /** When the last read of the newest messages began. */
  private readAt = -Infinity;
  /** When the last read began that showed the messages in `lines` to be the newest ones. */
  private newestAt = -Infinity;
  /** When T3 last let the newest messages wait in vain. */
  private slowAt = -Infinity;
  /** The answers are put together one after the other, so none changes what another one stands on. */
  private turn: Promise<unknown> = Promise.resolve();

  constructor(private readonly reader: ThreadReader) {}

  /** The newest messages, or the ones before a place. It is fewer than `limit` only at the beginning of the thread, or with `more`. */
  page(limit: number, before?: Place): Promise<ConversationPage> {
    return this.next(async (asked) => {
      // Further back only the parts tell more. T3 lists a long run in full each time, however little is asked for.
      if (!before || !this.lines.length) await this.readNewest(asked);
      const there = () => {
        const [first] = this.lines;
        const known = [
          // T3's parts have a message a moment before its run says that it began.
          ...this.lines.filter((line) => !this.waiting.some(({ id }) => id === line.id)),
          // One that waits shows where it was written, once the conversation is known back to there.
          ...this.waiting.filter((line) => this.cursor === null || (first && inOrder(first, line) < 0)),
        ].sort(inOrder);
        // The message the page stands at is left out by its ID too: its time can differ by a moment between T3's two answers.
        return before ? known.filter((line) => line.id !== before.id && inOrder(line, before) < 0) : known;
      };
      let more = false;
      try {
        await this.readBack(asked, () => there().length >= limit, () => !before && there().length > 0);
      } catch (error) {
        // The newest messages show without the ones before them, which the page can ask for again.
        if (before || !there().length) throw error;
        more = true;
      }
      return {
        messages: there().slice(-limit).map((line) => {
          const text = asCollectedText(line.text);
          return { ...line, text, truncated: text !== line.text };
        }),
        activeRun: this.activeRun,
        ...(more && { more }),
      };
    });
  }

  /** One message with its whole text, or null when the thread has none with this ID. */
  message(id: string): Promise<ThreadMessageItem | null> {
    return this.next(async (asked) => {
      const line = () => [...this.lines, ...this.waiting].find((l) => l.id === id);
      if (!line()) await this.readNewest(asked);
      await this.readBack(asked, () => Boolean(line()));
      const found = line();
      return found ? { ...found, text: found.text.slice(0, WHOLE_TEXT), truncated: found.text.length > WHOLE_TEXT } : null;
    });
  }

  private next<T>(answer: (asked: number) => Promise<T>): Promise<T> {
    const asked = now();
    const mine = this.turn.then(() => answer(asked));
    this.turn = mine.catch(() => undefined);
    return mine;
  }

  /** Reads the newest messages, unless a read that began after `asked` has them already. */
  private async readNewest(asked: number) {
    if (this.readAt > asked) return;
    const wait = this.readAt + CONVERSATION_BOUNDS.everyMs - now();
    if (wait > 0) await delay(wait);
    const began = now();
    const newest = await this.reader.newest();
    const { said, waiting } = newestLines(newest);
    if (said.length || began - this.newestAt >= CONVERSATION_BOUNDS.silentMs) {
      const named = new Set(said.map((line) => line.id));
      const meets = this.lines.findIndex((line) => named.has(line.id));
      // When none of them is known, there may be more in between, so it starts over from the end.
      if (meets < 0) this.cursor = undefined;
      // What is known to come after the first of them and is not among them was taken out in T3.
      this.lines = [...this.lines.slice(0, Math.max(meets, 0)), ...said].sort(inOrder);
      this.newestAt = began;
    }
    this.waiting = waiting;
    this.activeRun = workingRun(newest, this.activeRun);
    this.readAt = began;
  }

  /**
   * Reads the parts before, one after the other, until there is enough or nothing is before them. With `newest`
   * there is something to show without them, so it does not wait long.
   */
  private async readBack(asked: number, enough: () => boolean, newest = () => false) {
    const { newestMs, readBackMs, slowMs } = CONVERSATION_BOUNDS;
    const began = now();
    while (!enough() && this.cursor !== null) {
      const short = newest();
      const left = began + (short ? newestMs : readBackMs) - now();
      if (left <= 0 || (short && now() - this.slowAt < slowMs)) {
        throw new HostError('T3 is still looking for the earlier messages. Try again.', 503);
      }
      try {
        const part = await this.reader.part(this.cursor ?? null, short ? left : undefined);
        const lines = partLines(part);
        const named = new Set(lines.map((line) => line.id));
        // The part at the end stands next to what is known when they share a message. After long work it names none,
        // and then stands next to what T3 has just given as the newest.
        const meets = this.cursor !== undefined || this.lines.some((line) => named.has(line.id))
          || (!lines.length && this.newestAt >= asked);
        const known = meets ? this.lines : [];
        const ids = new Set(known.map((line) => line.id));
        this.lines = [...lines.filter((line) => !ids.has(line.id)), ...known].sort(inOrder);
        this.cursor = part.cursor;
      } catch (error) {
        // T3 may no longer know the place, such as after a rollback. The next try looks for it from the end.
        this.cursor = undefined;
        if (short && now() - began > newestMs / 2) this.slowAt = now();
        throw error;
      }
    }
  }
}
