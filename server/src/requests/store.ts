import type { Store } from '../db.js';
import type { NewThread } from '../t3-host/new-thread.js';

/** What a person asked for on a card without a thread, and the thread that T3 made or makes for it. */
export interface KeptRequest {
  cardId: string;
  /** What the browser called the press that began it. */
  press: string;
  /** The person's own words. */
  words: string;
  /** All that the agent gets first. Each further try of the press sends this again, whatever the card shows by then. */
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
}

type Row = Record<'card_id' | 'press' | 'words' | 'text' | 'environment_id' | 'machine' | 'project_id' | 'project' | 'thread_id' |
  'message_id' | 'told_json' | 'asked_at', string> & Record<'plan_json' | 'started_at', string | null> & { worktree: number };

const read = (row: Row): KeptRequest => ({
  cardId: row.card_id, press: row.press, words: row.words, text: row.text, environmentId: row.environment_id, machine: row.machine,
  projectId: row.project_id, project: row.project, plan: row.plan_json ? JSON.parse(row.plan_json) as KeptRequest['plan'] : null,
  worktree: row.worktree === 1, threadId: row.thread_id, messageId: row.message_id, told: JSON.parse(row.told_json) as string[], askedAt: row.asked_at, startedAt: row.started_at,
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
        started_at TEXT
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
      worktree, thread_id, message_id, told_json, asked_at, started_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    one.cardId, one.press, one.words, one.text, one.environmentId, one.machine, one.projectId, one.project, one.plan ? JSON.stringify(one.plan) : null,
    one.worktree ? 1 : 0, one.threadId, one.messageId, JSON.stringify(one.told), one.askedAt, one.startedAt);
  }

  started(cardId: string, at: string): void {
    this.write('UPDATE card_requests SET started_at = COALESCE(started_at, ?) WHERE card_id = ?', at, cardId);
  }

  tell(cardId: string, told: readonly string[]): void {
    this.write('UPDATE card_requests SET told_json = ? WHERE card_id = ?', JSON.stringify(told), cardId);
  }

  move(cardId: string, to: string): void {
    this.write('UPDATE OR REPLACE card_requests SET card_id = ? WHERE card_id = ?', to, cardId);
  }

  drop(cardId: string): void {
    this.write('DELETE FROM card_requests WHERE card_id = ?', cardId);
  }

  private write(sql: string, ...values: (string | number | null)[]): void {
    this.held = null;
    this.store.db.prepare(sql).run(...values);
  }
}
