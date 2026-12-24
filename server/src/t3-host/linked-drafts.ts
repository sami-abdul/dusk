import { createHash } from 'node:crypto';
import { localHistoryState } from '../adapters/t3-history.js';
import { draftNames, waitingDrafts, type DraftMessage, type DraftThread, type StoredDraft } from '../collectors/thread-drafts.js';
import { asCollectedText, evaluateT3ThreadAsks, matchDispatchedReplies } from '../collectors/t3.js';
import { classifyWorkspace } from '../config.js';
import type { Store } from '../db.js';
import type { RuntimeConfig } from '../types.js';
import { time, type MessageMark, type ThreadEvidence } from './asks.js';
import { scoped } from './linked-cards.js';
import type { ShellThread } from './types.js';

/** A thread older than this is read only while a draft of it waits, as the history reader does. */
const RECENT_MS = 14 * 24 * 3600 * 1000;

/** A machine's thread, as far as its drafts go. */
export interface ThreadWithDrafts {
  row: Pick<ShellThread, 'id' | 'title' | 'updatedAt'>;
  evidence: Pick<ThreadEvidence, 'marks'>;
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
  /** Threads with a draft that somebody was just asked about. It keeps its place until they answered. */
  private readonly held = new Set<string>();
  /** What decides how every draft is filed: this computer's T3 ID, who reads its threads, and the contexts. */
  private places = '';

  constructor(private readonly config: RuntimeConfig, private readonly store: Store,
    /** Whether the link brings a machine's drafts now. The history reader brings this computer's while it reads. */
    private readonly keeps: (environmentId: string) => boolean) {}

  /** Files the drafts of a thread that changed. Returns whether it had to look at them. */
  look(environmentId: string, thread: ThreadWithDrafts): boolean {
    if (!thread.read || !this.keeps(environmentId)) return false;
    const { row } = thread;
    const out = (m: MessageMark) => thread.takenBack.has(m.id) || (m.runId !== null && (thread.takenBack.has(m.runId) || thread.queue.has(m.runId)));
    // A person's message can have no words, such as a picture alone.
    const marks = thread.evidence.marks.filter((m) => m.text !== null && !out(m));
    const key = scoped(environmentId, row.id);
    const says = createHash('sha1').update(JSON.stringify([row.title, ...marks.map((m) => m.id + m.updatedAt)])).digest('base64');
    if (this.seen.get(key) === says && !this.held.delete(key)) return false;
    this.seen.set(key, says);

    // By T3's own ID on this computer, and with the machine elsewhere, as its cards name the thread.
    const threadId = environmentId === this.config.t3EnvironmentId ? row.id : key;
    const stored = this.store.threadDrafts(threadId);
    const recent = Date.now() - time(row.updatedAt) < RECENT_MS;
    if (!stored.some((d) => d.state === 'pending_review') && !(recent && marks.some((m) => m.draft))) return false;
    this.file({ threadId, threadLink: `t3-thread://v2/${environmentId}/${row.id}`, workspace: classifyWorkspace(this.config, row.title) },
      row.title, marks, stored);
    if (stored.some((d) => this.store.isDraftHeld(d.id))) this.held.add(key);
    return true;
  }

  /**
   * Looks again at the threads whose drafts were kept for somebody's answer. When this computer got its T3
   * ID, when its threads change hands with the history reader, and when the contexts changed, at every
   * thread. A machine that is turned off takes its drafts along, and one that is turned on brings them
   * back. Returns whether anything may have changed.
   */
  check(machines: Iterable<[string, { enabled: boolean; threads: Iterable<ThreadWithDrafts> }]>): boolean {
    const here = this.config.t3EnvironmentId;
    const places = JSON.stringify([here, this.keeps(here), this.config.workspaces]);
    const all = places !== this.places;
    this.places = places;
    if (all) {
      this.seen.clear();
      this.store.renameThreads(scoped(here, ''));
    }
    let changed = false;
    for (const [environmentId, { enabled, threads }] of machines) {
      changed = (enabled ? this.comeBack(environmentId) : this.leave(environmentId)) || changed;
      if (!enabled || (!all && !this.held.size)) continue;
      for (const thread of threads) {
        if (all || this.held.has(scoped(environmentId, thread.row.id))) changed = this.look(environmentId, thread) || changed;
      }
    }
    return changed;
  }

  /**
   * Nobody can answer a draft of a machine that is not in Connections, or is turned off there, so its
   * waiting drafts leave Comms. Those of this computer stay while the history reader looks after them.
   */
  leave(environmentId: string): boolean {
    for (const key of [...this.seen.keys()]) {
      if (!key.startsWith(scoped(environmentId, ''))) continue;
      this.seen.delete(key);
      this.held.delete(key);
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
    return this.store.bringDraftsBack(environmentId, this.config.t3EnvironmentId) > 0;
  }

  private file(thread: DraftThread, threadTitle: string, marks: readonly MessageMark[], stored: readonly StoredDraft[]) {
    const { threadId } = thread;
    const messages = marks.map((m): DraftMessage => ({
      message_id: m.id, role: m.agent ? 'assistant' : 'user', created_by: m.human ? 'user' : 'agent',
      created_at: m.writtenAt, msg_updated_at: m.updatedAt, text: asCollectedText(m.text!),
    })).sort((a, b) => (time(a.created_at) < time(b.created_at) ? -1 : time(a.created_at) > time(b.created_at) ? 1 : 0));
    const notes = matchDispatchedReplies(messages, this.store.getRecentDispatchedReplies(14, threadId).get(threadId), true);
    const nameDraft = draftNames(threadId, () => stored);
    const said = evaluateT3ThreadAsks({ threadId, threadTitle, messages, dispatches: notes, nameDraft });
    const drafts = waitingDrafts(thread, messages, notes, said, nameDraft);
    this.store.transaction(() => {
      for (const draft of drafts) this.store.upsertCommsItem(draft);
      this.store.retireSupersededThreadDrafts(drafts, new Map(said.latestDoneAt ? [[threadId, said.latestDoneAt]] : []),
        said.finishedDraftIds, threadId);
    });
  }
}
