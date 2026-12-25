import type { Store } from '../db.js';
import type { InboxCard } from '../types.js';
import { askQuestion, QUESTION_VERSION } from './question.js';
import type { AskReaderDeps } from './reader.js';
import { readAnswer } from './reading.js';

/** A thread of the person's own whose agent has stopped, and in which they wrote nothing after its newest message. */
export interface EndedThread {
  /** The thread as a card names it. */
  threadId: string;
  /** That message, and when the agent had finished it. */
  messageId: string;
  at: string;
}
type Place = Pick<InboxCard, 'workspace' | 'groupId'>;

export interface ThreadReaderDeps extends Pick<AskReaderDeps, 'canRead' | 'mayRead' | 'read' | 'conversation'> {
  store: Pick<Store, 'asksRead' | 'listCards'>;
  /** All of them, in any order. */
  threads: () => EndedThread[];
  /** Where a thread stands in Dusk. Nothing once it has left the list. */
  placeOf: (threadId: string) => Place | null;
  /** A plan has said something new. */
  changed: () => void;
  /** Tests make these short. */
  lookMs?: number;
  quietMs?: number;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
/** Nobody waits for this one, so many changes make one look. */
const LOOK_MS = 5_000;
/** An agent that has just stopped often goes on at once, and would have been read for nothing. */
const QUIET_MS = 30_000;
/** What ended before that is no news any more. */
const NEWS_MS = 14 * 24 * HOUR_MS;
/** How many are read in an hour. Open asks share what a plan may be asked, and somebody waits for those. */
const MOST_IN_HOUR = { all: 20, one: 6 };
/** After how many minutes a thread that could not be read is tried again: after the first time, the second one, and so on. */
const AGAIN_AFTER = [5, 30, 60];

/**
 * Has the picked plan read the threads that no card stands for, once their agent has stopped: what it finished for the person,
 * and when it needs them next. A thread with an open card is read with that card. One goes at a time, the newest first.
 */
export class ThreadReader {
  private readonly stop = new AbortController();
  private timer: NodeJS.Timeout | undefined;
  private wakesAt = Infinity;
  private isReading = false;
  /** Which threads were read in the last hour, the oldest first. */
  private asked: { threadId: string; at: number }[] = [];
  private readonly again = new Map<string, { messageId: string; at: number; times: number }>();

  constructor(private readonly deps: ThreadReaderDeps) {}

  close(): void {
    this.stop.abort();
    clearTimeout(this.timer);
  }

  /** Something may have been written somewhere. */
  noticed(): void {
    this.wake(Date.now() + (this.deps.lookMs ?? LOOK_MS));
  }

  private wake(at: number): void {
    if (this.stop.signal.aborted || at >= this.wakesAt) return;
    clearTimeout(this.timer);
    this.wakesAt = at;
    this.timer = setTimeout(() => {
      this.wakesAt = Infinity;
      this.look();
    }, Math.max(0, at - Date.now())).unref();
  }

  private look(): void {
    if (this.stop.signal.aborted || this.isReading || !this.deps.canRead()) return;
    const thread = this.next();
    if (!thread) return;
    this.isReading = true;
    void this.read(thread).catch((err: unknown) => {
      console.warn('[asks] A thread could not be read:', err);
      return false;
    }).then((isRead) => {
      this.isReading = false;
      const { threadId, messageId } = thread;
      const before = this.again.get(threadId);
      const times = before?.messageId === messageId ? before.times : 0;
      if (isRead) this.again.delete(threadId);
      else this.again.set(threadId, { messageId, at: Date.now() + MINUTE_MS * AGAIN_AFTER[Math.min(times, AGAIN_AFTER.length - 1)], times: times + 1 });
      this.noticed();
    });
  }

  /** The newest thread that a plan can read now. When there is none yet, the next look is at the right time. */
  private next(): EndedThread | null {
    const now = Date.now();
    this.asked = this.asked.filter(({ at }) => now - at < HOUR_MS);
    if (this.asked.length >= MOST_IN_HOUR.all) {
      this.wake(this.asked[0].at + HOUR_MS);
      return null;
    }
    let newest: EndedThread | null = null;
    for (const thread of this.unread()) {
      const { threadId, messageId, at } = thread;
      const again = this.again.get(threadId);
      const own = this.asked.filter((one) => one.threadId === threadId);
      const from = Math.max(Date.parse(at) + (this.deps.quietMs ?? QUIET_MS), again?.messageId === messageId ? again.at : 0, own.length >= MOST_IN_HOUR.one ? own[0].at + HOUR_MS : 0);
      if (from > now) this.wake(from);
      else if (!newest || Date.parse(at) > Date.parse(newest.at)) newest = thread;
    }
    return newest;
  }

  /** The threads that said something new, that no card stands for and that a plan may read. */
  private unread(): EndedThread[] {
    const { store, mayRead, threads, placeOf } = this.deps;
    const since = Date.now() - NEWS_MS;
    const found = threads().filter(({ threadId, messageId, at }) => Date.parse(at) > since && store.asksRead.readTo(threadId) !== messageId);
    // Mostly there are none, and then nobody has to look at all the cards.
    if (!found.length) return found;
    const cards = new Set([...store.listCards('open'), ...store.listCards('snoozed')].map(({ threadId }) => threadId));
    const isAllowed = mayRead();
    return found.filter(({ threadId }) => {
      const place = cards.has(threadId) ? null : placeOf(threadId);
      return place !== null && isAllowed(place);
    });
  }

  /** Returns whether it was read. What a plan answers and nobody can use counts too, because another try would end the same way. */
  private async read({ threadId, messageId }: EndedThread): Promise<boolean> {
    const { store, conversation, read, placeOf, changed } = this.deps;
    const isWanted = () => this.unread().some((one) => one.threadId === threadId && one.messageId === messageId);
    const readAt = new Date().toISOString();
    const { messages, isRunning } = await conversation(threadId, messageId);
    // The agent can have written on, and T3 has not said so yet.
    const isNewest = messages.findLast(({ by }) => by === 'agent')?.id === messageId;
    const question = isNewest && !isRunning ? askQuestion(messages, messageId, []) : null;
    const place = placeOf(threadId);
    if (!question || !place || !isWanted()) return false;
    this.asked.push({ threadId, at: Date.now() });
    const answer = await read(question, { ...place, groupId: place.groupId ?? null, key: `thread\n${threadId}`, signal: this.stop.signal, stillWanted: isWanted });
    if (this.stop.signal.aborted || ('none' in answer && answer.none !== 'unusable') || !isWanted()) return false;
    const reading = 'data' in answer ? readAnswer(answer.data, question, []) : null;
    store.asksRead.put(
      { threadId, askMessageId: '', asks: `thread ${QUESTION_VERSION}`, upTo: messageId, activity: null, readAt, by: 'data' in answer ? answer.by : '' },
      // Nobody uses the rest of it without a card.
      reading && 'items' in reading ? { ...reading, title: '', items: [], askedIn: [], ofRules: [], gone: [] } : null
    );
    changed();
    return true;
  }
}
