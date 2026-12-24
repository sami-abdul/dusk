import { createHash } from 'node:crypto';
import { localHistoryState } from '../adapters/t3-history.js';
import { asksAbout, draftNames, waitingDrafts, type DraftMessage, type DraftThread, type StoredDraft } from '../collectors/thread-drafts.js';
import { evaluateT3ThreadAsks, matchDispatchedReplies } from '../collectors/t3.js';
import { classifyWorkspace, threadOwner, type ThreadOrigin } from '../config.js';
import type { Store } from '../db.js';
import { readableText } from '../long-texts.js';
import type { CommsItem, InboxCard, RuntimeConfig } from '../types.js';
import { asBegun, isTakenBack, time, type MessageMark, type ThreadEvidence } from './asks.js';
import { scoped } from './linked-cards.js';
import type { ShellThread } from './types.js';

/** A thread older than this is read only while a draft of it waits, as the history reader does. */
const RECENT_MS = 14 * 24 * 3600 * 1000;

/**
 * So many characters of a thread are read at most, its newest: what was said before them counts as far
 * back. Each two questions of a thread are held against each other with all that was said around them, so
 * a long thread of nothing but questions would keep the server busy for many seconds.
 */
export const MAX_CHARS = 400_000;

/** The newest messages whose words fit in `MAX_CHARS`. Of a very long one only a part is read, and all its drafts. */
function newestOf(marks: readonly MessageMark[]): readonly MessageMark[] {
  let left = MAX_CHARS;
  return marks.slice(marks.findLastIndex((m) => (left -= Math.min(m.text?.length ?? 0, m.drafts ? 100_000 : 24_000)) < 0) + 1);
}

/** A machine's thread, as far as its drafts go. */
export interface ThreadWithDrafts {
  row: ThreadOrigin & Pick<ShellThread, 'updatedAt' | 'isAgents'>;
  evidence: Pick<ThreadEvidence, 'marks' | 'undone' | 'humanAt'>;
  /** T3 has sent the messages of this thread since the machine connected. */
  read: boolean;
  /** Runs that wait in T3's queue: the agent has not seen their messages yet. */
  queue: ReadonlySet<string>;
  /** Runs that were taken back, and the messages that started them. */
  takenBack: ReadonlySet<string>;
}

/**
 * Files the drafts in the threads of paired machines as rows in Comms, and puts away those a thread is
 * done with. It is the link's half of what the sync does for the history reader: both read a thread's
 * drafts through `thread-drafts.ts`, and both name the thread as its cards do.
 */
export class LinkedDrafts {
  /** What each thread said when its drafts were last read, by thread key. */
  private readonly seen = new Map<string, string>();
  /**
   * Threads to look at again, though nothing changed there: somebody was just asked about a draft, which
   * keeps its place until they answered, or a draft could not be stored.
   */
  private readonly again = new Set<string>();
  /** What decides how every draft is filed: this computer's T3 ID, who reads its threads, and the contexts. */
  private places = '';
  /** This computer's T3 ID, once its threads go by it. */
  private here = '';

  constructor(private readonly config: RuntimeConfig, private readonly store: Store,
    /** Whether the link brings a machine's drafts now. The history reader brings this computer's while it reads. */
    private readonly keeps: (environmentId: string) => boolean) {}

  /**
   * This computer's threads go by T3's own ID, and so does what was filed of them before that machine
   * turned out to be this computer. It comes before its cards, which find their drafts by the thread.
   */
  nameThreads(): void {
    if (this.here === this.config.t3EnvironmentId) return;
    this.here = this.config.t3EnvironmentId;
    this.store.renameThreads(scoped(this.here, ''));
  }

  /** Files the drafts of a thread that changed. Returns whether it had to look at them. */
  look(environmentId: string, thread: ThreadWithDrafts): boolean {
    const { row, evidence } = thread;
    // An agent's thread is here only while T3 itself waits for a person in it. What the agent writes there is for another one.
    if (!thread.read || row.isAgents || !this.keeps(environmentId)) return false;
    // A person's message can have no words, such as a picture alone.
    const counts = (m: MessageMark) => m.text !== null && !isTakenBack(thread, m) && !thread.queue.has(m.runId ?? '');
    const marks = evidence.marks.filter(counts);
    const key = scoped(environmentId, row.id);
    const says = createHash('sha1').update(JSON.stringify([row.title, ...marks.map((m) => m.id + m.updatedAt)])).digest('base64');
    if (this.seen.get(key) === says && !this.again.has(key)) return false;
    this.again.delete(key);

    // By T3's own ID on this computer, and with the machine elsewhere, as its cards name the thread.
    const threadId = environmentId === this.config.t3EnvironmentId ? row.id : key;
    const stored = this.store.threadDrafts(threadId);
    const waiting = stored.filter((d) => d.state === 'pending_review');
    const recent = Date.now() - time(row.updatedAt) < RECENT_MS;
    const newest = newestOf(this.forThePerson(thread));
    // One on which a rule fails can say anything of the drafts, so they stay as they are until all can be read.
    const looks = !newest.some((m) => m.unread && counts(m)) && (waiting.length > 0 || (recent && marks.some((m) => m.draft)));
    if (looks) {
      // The others are read now, or gone: a message that was taken back, or that is still known and holds no draft any more.
      const known = new Map(evidence.marks.map((m) => [m.id, m]));
      const unread = waiting.filter(({ sourceMessageId: id, createdAt }) => {
        const own = id && known.get(id);
        // While the agent writes on in one, nobody knows what it holds.
        if (!own || own.streaming) return id && !isTakenBack(thread, own || { id, runId: null, writtenAt: createdAt });
        return own.draft && counts(own) && !newest.includes(own);
      });
      try {
        this.file({ threadId, threadLink: `t3-thread://v2/${environmentId}/${row.id}`, workspace: classifyWorkspace(this.config, row.title) },
          thread, newest.filter(counts), stored, waiting, new Set(unread));
      } catch (error) {
        this.again.add(key);
        console.warn('[comms] the drafts of a paired machine\'s thread could not be stored:', (error as Error).message);
        return false;
      }
    }
    this.seen.set(key, says);
    if (waiting.some((d) => this.store.isDraftHeld(d.id))) this.again.add(key);
    return looks;
  }

  /**
   * The messages that count for the person, as in the history reader. In a thread that somebody else opened they are those from
   * the person's first word there on, and what the agent was still writing then.
   */
  private forThePerson({ row, evidence: { marks, humanAt } }: ThreadWithDrafts): readonly MessageMark[] {
    if (threadOwner(this.config, { ...row, latestUserAuthoredMessageAt: null }) === 'person') return marks;
    const since = Math.min(humanAt, ...marks.map((m) => (m.human ? m.at : Infinity)));
    return marks.filter((m) => m.at >= since);
  }

  /**
   * Looks once more at the threads in `again`. When this computer got its T3 ID, when its threads change
   * hands with the history reader, and when the contexts changed, at every thread. A machine that is
   * turned off takes its drafts along, and one that is turned on brings them back. Returns whether
   * anything may have changed.
   */
  check(machines: Iterable<[string, { enabled: boolean; threads: Iterable<ThreadWithDrafts> }]>): boolean {
    const here = this.config.t3EnvironmentId;
    const places = JSON.stringify([here, this.keeps(here), this.config.workspaces]);
    const all = places !== this.places;
    this.places = places;
    if (all) this.seen.clear();
    let changed = false;
    for (const [environmentId, { enabled, threads }] of machines) {
      changed = (enabled ? this.comeBack(environmentId) : this.keeps(environmentId) && this.leave(environmentId)) || changed;
      if (!enabled || (!all && !this.again.size)) continue;
      for (const thread of threads) {
        if (all || this.again.has(scoped(environmentId, thread.row.id))) changed = this.look(environmentId, thread) || changed;
      }
    }
    return changed;
  }

  /**
   * Nobody can answer a draft of a machine that is not in Connections, or is turned off there, so its
   * waiting drafts leave Comms. Those of this computer stay while the history reader looks after them.
   */
  leave(environmentId: string): boolean {
    for (const key of [...this.seen.keys(), ...this.again]) {
      if (!key.startsWith(scoped(environmentId, ''))) continue;
      this.seen.delete(key);
      this.again.delete(key);
    }
    // `local` is no machine: it stands for this computer until T3 has written its ID.
    if (environmentId === 'local') return false;
    if (environmentId === this.config.t3EnvironmentId && localHistoryState(this.config) !== 'unreadable') return false;
    return this.store.takeDraftsAway(environmentId) > 0;
  }

  /**
   * They come back as they were, before anything new is read: a thread can be old by then, or no longer
   * hold the message, and a question about two drafts stays open as long as one of them waits. Those of
   * this computer the sync brings back as well, once the history reader reads.
   */
  comeBack(environmentId: string): boolean {
    return this.store.bringDraftsBack(environmentId) > 0;
  }

  private file(thread: DraftThread, { row, takenBack }: ThreadWithDrafts, marks: readonly MessageMark[], stored: readonly StoredDraft[],
    waiting: readonly CommsItem[], unread: ReadonlySet<CommsItem>) {
    const { threadId } = thread;
    const begun = asBegun(marks);
    const messages = begun.map((m): DraftMessage => ({
      message_id: m.id, role: m.agent ? 'assistant' : 'user', created_by: m.human ? 'user' : 'agent',
      created_at: m.writtenAt, msg_updated_at: m.updatedAt, text: readableText(m.text!), drafts: m.drafts, run_id: m.runId,
    }));
    const sent = this.store.getRecentDispatchedReplies(14, threadId).get(threadId)?.filter((one) => !takenBack.has(one.messageId ?? ''));
    const notes = matchDispatchedReplies(messages, sent, true);
    const reading = {
      doneRuleFrom: this.store.doneRuleFrom(),
      cardMarks: this.store.cardMarks(this.store.listClosedT3Asks(threadId)).get(threadId),
      nameDrafts: draftNames(threadId, () => stored),
    };
    const cardsOf = (messageId: string | null | undefined): readonly InboxCard[] => {
      const card = messageId ? this.store.getWaitingCard(threadId, messageId) : null;
      return card ? [card] : [];
    };
    const isAsked = (messageId: string | null) => cardsOf(messageId).length > 0;
    const said = evaluateT3ThreadAsks({ threadId, threadTitle: row.title, messages, dispatches: notes, ...reading,
      storedCards: [...new Set([...unread].map((d) => d.sourceMessageId))].flatMap(cardsOf) });
    // The evaluator knows the questions in closing lines, and not those in plain words.
    const inPlainWords = begun.flatMap(({ id, plain }, msgIdx) => (plain ? { messageId: id, msgIdx, ask: plain.ask } : []));
    // To the link a question is open until a later one or a person's message, and its card says so.
    const unresolvedAsks = [...said.unresolvedAsks, ...inPlainWords].filter((ask) => isAsked(ask.messageId));
    const drafts = waitingDrafts(thread, messages, notes, { ...said, unresolvedAsks }, reading,
      { waiting: () => waiting, isGone: (draft) => !unread.has(draft), isAsked });
    this.store.transaction(() => {
      for (const draft of drafts) this.store.upsertCommsItem(draft);
      this.store.retireSupersededThreadDrafts(drafts, new Map(said.latestDoneAt ? [[threadId, said.latestDoneAt]] : []),
        said.finishedDraftIds, threadId);
      // One about a draft ends with it, unless a person opened its card again.
      const endsWithDrafts = ({ messageId, ask }: (typeof inPlainWords)[number]) => {
        const its = waiting.filter((draft) => draft.sourceMessageId === messageId);
        return its.length > 0 && asksAbout(its)(ask) && its.every(({ id }) => this.store.getCommsById(id)?.state !== 'pending_review');
      };
      const ended = [...said.resolvedAsks.filter((ask) => ask.endedWithDraft), ...inPlainWords.filter(endsWithDrafts)]
        .flatMap((ask) => cardsOf(ask.messageId)).filter((card) => !card.reopenedAt && !this.store.holdsDraftOf(card));
      for (const card of ended) this.store.updateCardStatus(card.id, 'done', { resolutionNote: 'superseded_in_t3' });
      if (ended.length) this.store.reconcileWorkstreamsFromOpenCards();
    });
  }
}
