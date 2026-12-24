import type { Store } from '../db.js';
import type { StartedThread } from '../t3-host/aggregator.js';
import type { NewThread } from '../t3-host/new-thread.js';

/** What a person asked for on a card without a thread, and the thread that T3 made or makes for it. */
export interface KeptRequest {
  cardId: string;
  /** What the browser called the press that began it. */
  press: string;
  /** The person's own words. */
  words: string;
  /** All that the agent gets first. Each further try of the press sends this again, whatever the card shows by then. Empty once T3 has it. */
  text: string;
  environmentId: string;
  machine: string;
  projectId: string;
  project: string;
  plan: NewThread['plan'] | null;
  /** T3 is set to give a new thread there a worktree of its own, and the work can need one. */
  worktree: boolean;
  /** What T3 calls the thread and its first message. Both are made from the press, so they are known before T3 has them. */
  threadId: string;
  messageId: string;
  /** The tasks that the agent has heard of. */
  told: readonly string[];
  askedAt: string;
  /** When T3 said that it made the thread. Null while nobody knows. */
  startedAt: string | null;
  /** How its last run stood when its machine listed it last. Null while no list had it. */
  run: StartedThread['run'] | null;
  runId: string | null;
}

/** The thread of a request. It stays the same when the request goes to another card. */
type Thread = Pick<KeptRequest, 'environmentId' | 'threadId'>;

type Row = Record<'card_id' | 'press' | 'words' | 'text' | 'environment_id' | 'machine' | 'project_id' | 'project' | 'thread_id' |
  'message_id' | 'told_json' | 'asked_at', string> & Record<'plan_json' | 'started_at' | 'run' | 'run_id', string | null> & { worktree: number };

const read = (row: Row): KeptRequest => ({
  cardId: row.card_id, press: row.press, words: row.words, text: row.text, environmentId: row.environment_id, machine: row.machine,
  projectId: row.project_id, project: row.project, plan: row.plan_json ? JSON.parse(row.plan_json) as KeptRequest['plan'] : null,
  worktree: row.worktree === 1, threadId: row.thread_id, messageId: row.message_id, told: JSON.parse(row.told_json) as string[], askedAt: row.asked_at,
  startedAt: row.started_at, run: row.run as KeptRequest['run'], runId: row.run_id,
});

/** Keeps the request of each card that has one, until its card goes. */
export class RequestStore {
  /** They are read for each state that a page gets, and change seldom. */
  private held: Map<string, KeptRequest> | null = null;

  constructor(private readonly store: Store) {
    store.db.exec(`
      CREATE TABLE IF NOT EXISTS card_requests (
        card_id TEXT PRIMARY KEY,
        press TEXT NOT NULL,
        words TEXT NOT NULL,
        text TEXT NOT NULL,
        environment_id TEXT NOT NULL,
        machine TEXT NOT NULL,
        project_id TEXT NOT NULL,
        project TEXT NOT NULL,
        plan_json TEXT,
        worktree INTEGER NOT NULL,
        thread_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        told_json TEXT NOT NULL,
        asked_at TEXT NOT NULL,
        started_at TEXT,
        run TEXT,
        run_id TEXT
      )
    `);
    store.db.exec('DELETE FROM card_requests WHERE card_id NOT IN (SELECT id FROM cards)');
  }

  all(): ReadonlyMap<string, KeptRequest> {
    this.held ??= new Map((this.store.db.prepare('SELECT * FROM card_requests').all() as Row[]).map((row) => [row.card_id, read(row)]));
    return this.held;
  }

  of(cardId: string): KeptRequest | null {
    return this.all().get(cardId) ?? null;
  }

  /** What a press began. The card of the next day can have it by now. */
  pressed(press: string, words: string): KeptRequest | null {
    return [...this.all().values()].find((one) => one.press === press && one.words === words) ?? null;
  }

  /** Keeps a request before T3 can have it, in place of an earlier one of the card. */
  keep(one: KeptRequest): void {
    this.write(`INSERT OR REPLACE INTO card_requests (card_id, press, words, text, environment_id, machine, project_id, project, plan_json,
      worktree, thread_id, message_id, told_json, asked_at, started_at, run, run_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    one.cardId, one.press, one.words, one.text, one.environmentId, one.machine, one.projectId, one.project, one.plan ? JSON.stringify(one.plan) : null,
    one.worktree ? 1 : 0, one.threadId, one.messageId, JSON.stringify(one.told), one.askedAt, one.startedAt, one.run, one.runId);
  }

  /** T3 has the thread, so its first message goes out no more. */
  started(of: Thread, at = new Date().toISOString()): void {
    this.change(of, `started_at = COALESCE(started_at, ?), text = ''`, at);
  }

  stands(of: Thread, { run, runId }: Pick<StartedThread, 'run' | 'runId'>): void {
    this.change(of, 'run = ?, run_id = ?', run, runId);
  }

  tell(of: Thread, told: readonly string[]): void {
    this.change(of, 'told_json = ?', JSON.stringify(told));
  }

  move(of: Thread, cardId: string): void {
    this.change(of, 'card_id = ?', cardId);
  }

  drop({ environmentId, threadId }: Thread): void {
    this.write('DELETE FROM card_requests WHERE environment_id = ? AND thread_id = ?', environmentId, threadId);
  }

  private change({ environmentId, threadId }: Thread, set: string, ...values: (string | null)[]): void {
    this.write(`UPDATE OR REPLACE card_requests SET ${set} WHERE environment_id = ? AND thread_id = ?`, ...values, environmentId, threadId);
  }

  private write(sql: string, ...values: (string | number | null)[]): void {
    this.held = null;
    this.store.db.prepare(sql).run(...values);
  }
}
