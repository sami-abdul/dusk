import { setTimeout as delay } from 'node:timers/promises';
import { asWholeText } from '@dusk/shared/long-text';
import { shownText } from '../shown-text.js';
import { isScheduledPrompt } from '../collectors/t3.js';
import { readableText } from '../long-texts.js';
import type { ActiveRunInfo, ThreadMessageItem } from '../types.js';
import { HostError, notGiven, textHash, type Projection, type ThreadPart } from './types.js';

/** What T3 gives of one thread. */
export interface ThreadReader {
  /** Changes with the thread or connection. Null when the link cannot vouch for the thread. */
  news?(): { key: string; active: boolean } | null;
  /** The newest messages, the ones of a run that works or waits however old they are, and the runs of the thread. */
  newest(): Promise<Projection>;
  /** The part before the place `cursor` names, or with `null` the newest part. It fails when it takes longer than `ms`. */
  part(cursor: string | null, ms?: number, withShown?: boolean): Promise<ThreadPart>;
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
  /** Check even a quiet thread in case T3 missed an update. */
  keepMs: 30_000,
  /** Space repeated page reads by this many times their duration, measured from the start. */
  spacing: 10,
  /** How long one answer reads on through earlier parts. The next one goes on from there. */
  readBackMs: 15_000,
  /** How long the newest messages wait for the ones before them, which the page can ask for by themselves. */
  newestMs: 8_000,
  /** After long work without a word T3's newest part names no message. What stands before the work is read again this often at most. */
  silentMs: 30_000,
  /** The newest messages do not wait for a part again so soon after one that took too long. */
  slowMs: 30_000,
  /** How far back a conversation is read, in letters of JSON. With what is said after that, twice as much is kept. */
  mostRead: 4_000_000,
};

const now = () => performance.now();
/** Sorts a conversation, the first message first. */
export const inOrder = (a: Place, b: Place) =>
  a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
const size = (lines: ThreadMessageItem[]) => JSON.stringify(lines).length;
/** What was taken back or rolled back in T3 is not part of the conversation. */
const gone = (status: string | null | undefined) => ['rolled_back', 'cancelled', 'canceled', 'deleted'].includes(status ?? '');

/** What T3 marks a message with that it files under the person, though they did not write it. */
type Sender = { createdBy?: string | null; scheduledTaskId?: string | null; senderThreadId?: string | null; linkedSender?: unknown; idleCompaction?: unknown };
const writer = (id: string, { createdBy = null, scheduledTaskId, senderThreadId, linkedSender, idleCompaction }: Sender) => ({
  createdBy, ...(createdBy === 'user' && (scheduledTaskId || senderThreadId || linkedSender || idleCompaction || isScheduledPrompt(id)) ? { byProgram: true as const } : {}),
});

/**
 * What was said in the newest messages of a thread, with no gap in it, and what the person wrote that no run has
 * begun with. T3 names the latter each time, also when it was written long before the newest part.
 */
function newestLines({ messages, runs }: Projection): { said: ThreadMessageItem[]; waiting: ThreadMessageItem[] } {
  const runsById = new Map<string, Projection['runs'][number]>();
  const runsByUserMsgId = new Map<string, Projection['runs'][number]>();
  for (const r of runs) {
    if (!runsById.has(r.id)) runsById.set(r.id, r);
    if (r.userMessageId && !runsByUserMsgId.has(r.userMessageId)) runsByUserMsgId.set(r.userMessageId, r);
  }
  const lines = messages.flatMap((message) => {
    const { id, role, runId } = message;
    const text = message.text.trim();
    // A message that was sent into a run that worked belongs to that run, also when it had waited for one of its own.
    const own = role === 'user' ? runsByUserMsgId.get(id) : undefined;
    const run = (runId ? runsById.get(runId) : undefined) ?? own;
    if (!text || run?.status === 'rolled_back' || (role === 'user' && gone(run?.status) && !run?.startedAt)) return [];
    const written = message.createdAt ?? message.updatedAt;
    // The end of the one it had waited for is when it was sent; if the working run took it first, fall back to that run.
    // An unstarted failed or interrupted run did not hand the message to an agent at its end time.
    const ownBegun = own
      ? own.startedAt ?? (own.status === 'failed' || own.status === 'interrupted' ? written : own.completedAt)
      : null;
    const begun = role === 'user' && (own || run)
      ? ownBegun ?? (run && run !== own && run.status !== 'queued' ? run.startedAt ?? run.completedAt ?? written : null)
      : written;
    return [{
      waits: !begun,
      added: message.delegatedCompletion !== undefined || message.workflowScript !== undefined,
      line: {
        // A message that waited for its turn stands where the agent began with it, as in T3.
        id, runId, role, ...writer(id, message), text, ...(begun && begun > written ? { createdAt: begun, writtenAt: written } : { createdAt: written }),
        ...(role === 'assistant' ? { finishedAt: message.updatedAt } : {}),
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
export function partLines({ entries }: ThreadPart): ThreadMessageItem[] {
  return entries.flatMap((entry) => {
    const { type, status, messageId, runId, text, startedAt, completedAt, updatedAt } = entry;
    const person = type === 'user_message';
    if ((!person && type !== 'assistant_message') || !messageId || !text?.trim() || gone(status)) return [];
    const at = startedAt ?? completedAt;
    return [{
      id: messageId, runId, role: person ? 'user' as const : 'assistant' as const,
      ...(person ? writer(messageId, entry) : { createdBy: entry.createdBy ?? 'agent' }),
      text: text.trim(), createdAt: at ?? updatedAt, ...(person ? {} : { finishedAt: completedAt ?? updatedAt }), ...(person ? { deliveryState: at ? 'sent' as const : 'queued' as const } : {}),
    }];
  });
}

/** One extra part per reading or ending check. It never changes the conversation cache. */
export async function readingSteps(reader: ThreadReader, messages: ThreadMessageItem[]) {
  const part = await reader.part(null, 5_000, true).catch(() => null);
  const lines = part ? partLines(part).sort(inOrder) : [];
  const steps = part?.entries.flatMap((entry) => shownText(entry) ?? []) ?? [];
  const firstAgent = [...lines.filter((line) => line.role === 'assistant'), ...steps].sort(inOrder)[0];
  // Some notices have no entry. The time of the first agent words tells us which replies the part covers.
  const unknownSteps = new Set<string>();
  for (const line of messages) {
    if (line.role !== 'user') continue;
    const at = line.writtenAt ?? line.createdAt;
    if (!part || (part.cursor !== null && (!firstAgent || at < firstAgent.createdAt))) unknownSteps.add(line.id);
  }
  // A question before the page can still protect a reply on it until the person has answered three times.
  const first = messages[0]?.writtenAt ?? messages[0]?.createdAt;
  const since = lines.filter((line) => line.createdAt < first && line.role === 'user' && line.createdBy === 'user' &&
    !line.byProgram && line.deliveryState !== 'queued').at(-3)?.createdAt ?? '';
  const shown = steps.filter((line) => line.createdAt >= since);
  const earlier = new Map<string, string[]>();
  const reply = messages.find((line) => line.role === 'user');
  if (reply) earlier.set(reply.id, lines.filter((line) => line.role === 'assistant' && line.createdAt >= since &&
    line.createdAt < first).map((line) => line.text));
  return { shown, unknownSteps, earlier };
}

/** Keep the order of the messages, including any queued replies placed before the ask. */
export function withSteps(messages: ThreadMessageItem[], shown: ThreadMessageItem[], keepTrailing = true) {
  const steps = [...shown].sort(inOrder);
  let next = 0;
  const context = messages.flatMap((message) => {
    const start = next;
    while (next < steps.length && steps[next].createdAt <= (message.writtenAt ?? message.createdAt)) next++;
    return [...steps.slice(start, next), message];
  });
  if (keepTrailing) context.push(...steps.slice(next));
  return context;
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
  /** The message that T3's parts begin with on the way back to that place. */
  private first?: ThreadPart['entries'][number];
  /** The messages the agent was still writing when they were read. */
  private unfinished = new Set<string>();
  /** Verified written times from T3's newest projection, by message ID. Older parts carry only run start/update times. */
  private knownWritten = new Map<string, string>();
  private activeRun: ActiveRunInfo | null = null;
  /** When the last read of the newest messages began. */
  private readAt = -Infinity;
  private readMs = 0;
  private lastReceipt?: string;
  private accepted = 0;
  /** The news before the last projection, and before the last one that established the end of the conversation. */
  private readNews?: string;
  private linesNews?: string;
  private walkMs = 0;
  private failedWalk?: { until: number; error: unknown };
  /** When the last read began that showed the messages in `lines` to be the newest ones. */
  private newestAt = -Infinity;
  /** When T3 last let the newest messages wait in vain. */
  private slowAt = -Infinity;
  /** The answers are put together one after the other, so none changes what another one stands on. */
  private turn: Promise<unknown> = Promise.resolve();

  constructor(private readonly reader: ThreadReader) {}

  /** A page can see the receipt before T3 takes the reply, even during a read. */
  replyAccepted() { this.accepted++; }

  /** The newest messages, or the ones before a place. It is fewer than `limit` only at the beginning of the thread, or with `more`. */
  page(limit: number, before?: Place, receipt?: string, retry = false): Promise<ConversationPage> {
    return this.next(async (asked) => {
      // Further back only the parts tell more. T3 lists a long run in full each time, however little is asked for.
      if (!before || !this.lines.length) await this.readNewest(asked, { receipt: receipt && `${receipt}/${this.accepted}`, retry });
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
      const walk = !before && this.cursor === undefined && !this.lines.length;
      const began = now();
      if (walk && this.failedWalk && began < this.failedWalk.until) throw this.failedWalk.error;
      if (walk) this.failedWalk = undefined;
      try {
        await this.readBack(asked, () => there().length >= limit, () => !before && there().length > 0);
      } catch (error) {
        // The newest messages show without the ones before them, which the page can ask for again.
        // A timed-out walk can continue from its cursor. A lost cursor would repeat the whole walk.
        if (walk && this.cursor === undefined && !this.lines.length && this.readNews) {
          this.failedWalk = { until: began + Math.max(CONVERSATION_BOUNDS.silentMs, CONVERSATION_BOUNDS.spacing * (now() - began)), error };
        }
        if (before || !there().length) throw error;
        more = true;
      } finally {
        if (walk) this.walkMs = now() - began;
      }
      return {
        messages: there().slice(-limit).map((line) => {
          // As on its card: the page finds a question that names no message by these words.
          const text = readableText(line.text);
          return { ...line, text, truncated: text !== line.text };
        }),
        activeRun: this.activeRun,
        ...(more && { more }),
      };
    });
  }

  /**
   * The newest non-queued messages in written order, for judging. Excludes queued notes so a burst of
   * waiting notes cannot push an unfinished assistant line out of the window, and names user messages
   * that came only from older parts whose true written time T3 did not give.
   */
  async forReading(limit: number, askId?: string) {
    const page = await this.next(async (asked) => {
      await this.readNewest(asked);
      const writtenPlace = (line: ThreadMessageItem): Place => ({ createdAt: line.writtenAt ?? line.createdAt, id: line.id });
      const there = () => this.lines
        .filter((line) => line.deliveryState !== 'queued' && !this.waiting.some(({ id }) => id === line.id))
        .sort((a, b) => inOrder(writtenPlace(a), writtenPlace(b)));
      let more = false;
      try {
        await this.readBack(asked, () => there().length >= limit && (!askId || this.lines.some((one) => one.id === askId)),
          () => there().length > 0);
      } catch (error) {
        if (!there().length) throw error;
        more = true;
      }
      const known = there();
      const at = askId ? known.findIndex((one) => one.id === askId) : -1;
      const chosen = known.slice(at < 0 ? -limit : Math.max(0, Math.min(at, known.length - limit)));
      const unknownWritten = new Set(
        chosen.filter((line) => line.role === 'user' && !this.knownWritten.has(line.id)).map((line) => line.id)
      );
      return {
        messages: chosen.map((line) => {
          const text = readableText(line.text);
          return { ...line, text, truncated: text !== line.text };
        }),
        activeRun: this.activeRun,
        unknownWritten,
        ...(more && { more }),
      };
    });
    // A slow read of steps must never hold up the open conversation.
    return { ...page, ...await readingSteps(this.reader, page.messages) };
  }

  /** One message with its whole text as T3 has it now, or null when the thread has none with this ID. */
  message(id: string): Promise<ThreadMessageItem | null> {
    return this.next(async (asked) => {
      const line = () => [...this.lines, ...this.waiting].find((l) => l.id === id);
      await this.readNewest(asked);
      await this.readBack(asked, () => Boolean(line()));
      const found = line();
      if (!found) return null;
      const text = asWholeText(found.text);
      return { ...found, text, truncated: text !== found.text, textHash: textHash(found.text) };
    });
  }

  /** Already-cached whole text of a message in memory (never talks to T3). */
  cachedMessage(id: string): { role: ThreadMessageItem['role']; text: string } | null {
    const found = [...this.lines, ...this.waiting].find((l) => l.id === id);
    return found ? { role: found.role, text: asWholeText(found.text) } : null;
  }

  /**
   * Whole text for a set of message IDs in one bounded conversation read.
   * Uses `now()` (`performance.now()`) as a single monotonic clock, bounds each part fetch by the
   * remaining budget, and returns whatever was already found if the deadline expires.
   */
  messagesByIds(
    ids: readonly string[],
    budgetMs: number,
    forReading = false
  ): Promise<{ texts: Map<string, { role: ThreadMessageItem['role']; text: string }>; timedOut: boolean }> {
    const wanted = new Set(ids);
    // The reading has just refreshed the projection. A queued note is not a reply to the agent.
    if (forReading) for (const line of this.waiting) wanted.delete(line.id);
    if (wanted.size === 0) return Promise.resolve({ texts: new Map(), timedOut: false });
    const deadline = now() + Math.max(1, budgetMs);
    return this.next(async (asked) => {
      const collect = () => {
        const found = new Map<string, { role: ThreadMessageItem['role']; text: string }>();
        for (const l of forReading ? this.lines : [...this.lines, ...this.waiting]) {
          if (forReading && (l.deliveryState === 'queued' || this.waiting.some((one) => one.id === l.id))) continue;
          if (wanted.has(l.id)) found.set(l.id, { role: l.role, text: asWholeText(l.text) });
        }
        return found;
      };
      if (collect().size >= wanted.size) return { texts: collect(), timedOut: false };
      if (now() >= deadline) return { texts: collect(), timedOut: true };
      let timedOut = false;
      try {
        if (!forReading) await this.readNewest(asked);
        if (collect().size < wanted.size) {
          if (now() >= deadline) {
            timedOut = true;
          } else {
            await this.readBack(asked, () => collect().size >= wanted.size || now() >= deadline, () => false, deadline);
            if (collect().size < wanted.size && now() >= deadline) timedOut = true;
          }
        }
      } catch {
        timedOut = true;
      }
      return { texts: collect(), timedOut };
    });
  }

  private next<T>(answer: (asked: number) => Promise<T>): Promise<T> {
    const asked = now();
    const mine = this.turn.then(() => answer(asked));
    this.turn = mine.catch(() => undefined);
    return mine;
  }

  /** Reads the newest messages, unless a read that began after `asked` has them already. */
  private async readNewest(asked: number, page?: { receipt?: string; retry: boolean }) {
    const { everyMs, keepMs, silentMs, spacing } = CONVERSATION_BOUNDS;
    const news = page && keepMs > 0 ? this.reader.news?.() : null;
    const key = news ? `${news.key}/${page?.receipt ?? ''}` : undefined;
    const sent = page?.receipt && page.receipt !== this.lastReceipt;
    // A new connection, thread news or an explicit Retry supersedes a failed walk.
    const restart = this.failedWalk && (page?.retry || key !== this.readNews);
    const age = now() - this.readAt;
    const again = Math.max(silentMs, page ? spacing * this.walkMs : 0);
    if (news && !sent && !restart) {
      // A change during a read still counts. An empty window may have left a walk due before the next check.
      if (key === this.readNews && age < keepMs && (key === this.linesNews || now() - this.newestAt < again)) return;
      // An idle page may never poll again. In particular, do not miss the end of a run.
      if (news.active && this.activeRun && age < Math.min(keepMs, Math.max(everyMs, spacing * this.readMs))) return;
    } else if (!news && !sent) {
      if (this.readAt > asked) return;
      if (age < everyMs) await delay(everyMs - age);
    }
    const began = now();
    const newest = await this.reader.newest();
    this.readMs = now() - began;
    for (const m of newest.messages) this.knownWritten.set(m.id, m.createdAt ?? m.updatedAt);
    const { said, waiting } = newestLines(newest);
    if (said.length || restart || ((!key || key !== this.linesNews) && began - this.newestAt >= again)) {
      const named = new Set(said.map((line) => line.id));
      const meets = this.lines.findIndex((line) => named.has(line.id));
      const before = this.lines.slice(0, Math.max(meets, 0));
      // When none of them is known, there may be more in between. One before them that the agent was still writing has
      // an end nobody read. Then it starts over from the newest, and so it does when more is known than is kept.
      const startsOver = meets < 0 || before.some((line) => this.unfinished.has(line.id))
        || size(before) > 2 * CONVERSATION_BOUNDS.mostRead;
      if (startsOver) this.cursor = undefined;
      // What is known to come after the first of them and is not among them was taken out in T3.
      this.lines = [...(startsOver ? [] : before), ...said].sort(inOrder);
      this.unfinished = new Set(newest.messages.filter((message) => message.streaming).map((message) => message.id));
      this.newestAt = began;
      this.linesNews = key;
      this.walkMs = 0;
      this.failedWalk = undefined;
    }
    this.waiting = waiting;
    this.activeRun = workingRun(newest, this.activeRun);
    this.readAt = began;
    this.readNews = key;
    if (page) this.lastReceipt = page.receipt;
  }

  /**
   * Reads the parts before, one after the other, until there is enough or nothing is before them. With `newest`
   * there is something to show without them, so it does not wait long.
   */
  private async readBack(asked: number, enough: () => boolean, newest = () => false, deadline?: number) {
    const { mostRead, newestMs, readBackMs, slowMs } = CONVERSATION_BOUNDS;
    const began = now();
    while (!enough() && this.cursor !== null) {
      const short = newest();
      const bound = began + (short ? newestMs : readBackMs);
      const limitAt = deadline !== undefined ? Math.min(bound, deadline) : bound;
      const left = limitAt - now();
      if (left <= 0 || (short && now() - this.slowAt < slowMs)) {
        throw new HostError('T3 is still looking for the earlier messages. Try again.', 503);
      }
      if (size(this.lines) > mostRead) {
        throw new HostError('This conversation is too long to show from its beginning. Open the thread in T3.', 413);
      }
      let part: ThreadPart;
      try {
        part = await this.reader.part(this.cursor ?? null, short || deadline !== undefined ? left : undefined);
      } catch (error) {
        // T3 may no longer know the place, such as after a rollback. The next try looks for it from the end.
        if (deadline === undefined || now() < deadline) this.cursor = undefined;
        if (short && now() - began > newestMs / 2) this.slowAt = now();
        throw error;
      }
      const lines = partLines(part).map((line) => {
        if (line.role !== 'user') return line;
        const written = this.knownWritten.get(line.id);
        return written && written < line.createdAt ? { ...line, writtenAt: written } : line;
      });
      const named = new Set(lines.map((line) => line.id));
      // The part at the end stands next to what is known when they share a message. After long work it names none,
      // and then stands next to what T3 has just given as the newest.
      const meets = this.cursor !== undefined || this.lines.some((line) => named.has(line.id))
        || (!lines.length && this.newestAt >= asked);
      const known = meets ? this.lines : [];
      const ids = new Set(known.map((line) => line.id));
      this.lines = [...lines.filter((line) => !ids.has(line.id)), ...known].sort(inOrder);

      // Each part begins before the last one, in T3's own order. One that does not, or names the same place, leads nowhere.
      const first = part.entries.find(({ messageId }) => messageId);
      const last = this.cursor === undefined ? undefined : this.first;
      const older = !first || !last || (first.messageId !== last.messageId
        && (first.threadId !== last.threadId || first.ordinal <= last.ordinal));
      const lost = part.cursor !== null && (part.cursor === this.cursor || !older);
      [this.first, this.cursor] = [first ?? last, part.cursor];
      if (lost) throw notGiven();
    }
  }
}
