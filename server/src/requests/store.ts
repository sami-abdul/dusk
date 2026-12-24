import type { Store } from '../db.js';
import type { StartedThread } from '../t3-host/aggregator.js';
import type { NewThread } from '../t3-host/new-thread.js';

/** What a person asked for on a card without a thread, and the thread that T3 made or makes for it. */
export interface KeptRequest {
  /** The cards that belong to its agent: the one with the words, and each that got tasks of it since. */
  cardIds: readonly string[];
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
  /** When T3 said that it has the words. A thread on its list says nothing of them, because T3 can make one and fail on its first message. */
  startedAt: string | null;
  /** Its last run that a list of its machine had, how that stood, and since when the app knows. Null while no list had one. */
  run: StartedThread['run'] | null;
  runId: string | null;
  runAt: string | null;
}

/** The thread of a request, which names it. */
type Thread = Pick<KeptRequest, 'environmentId' | 'threadId'>;

type Row = Record<'environment_id' | 'thread_id' | 'cards_json' | 'press' | 'words' | 'text' | 'machine' | 'project_id' | 'project' | 'message_id' |
  'told_json' | 'asked_at', string> & Record<'plan_json' | 'started_at' | 'run' | 'run_id' | 'run_at', string | null> & { worktree: number };

const read = (row: Row): KeptRequest => ({
  cardIds: JSON.parse(row.cards_json) as string[], press: row.press, words: row.words, text: row.text, environmentId: row.environment_id,
  machine: row.machine, projectId: row.project_id, project: row.project, plan: row.plan_json ? JSON.parse(row.plan_json) as KeptRequest['plan'] : null,
  worktree: row.worktree === 1, threadId: row.thread_id, messageId: row.message_id, told: JSON.parse(row.told_json) as string[], askedAt: row.asked_at,
  startedAt: row.started_at, run: row.run as KeptRequest['run'], runId: row.run_id, runAt: row.run_at,
});

/** Keeps each request until the last of its cards goes. A later one on the same card takes nothing from it, so a late try of its press finds it. */
export class RequestStore {
  /** They are read for each state that a page gets, and change seldom. */
  private held: readonly KeptRequest[] | null = null;

  constructor(private readonly store: Store) {
    store.db.exec(`
      CREATE TABLE IF NOT EXISTS agent_requests (
        environment_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        cards_json TEXT NOT NULL,
        press TEXT NOT NULL,
        words TEXT NOT NULL,
        text TEXT NOT NULL,
        machine TEXT NOT NULL,
        project_id TEXT NOT NULL,
        project TEXT NOT NULL,
        plan_json TEXT,
        worktree INTEGER NOT NULL,
        message_id TEXT NOT NULL,
        told_json TEXT NOT NULL,
        asked_at TEXT NOT NULL,
        started_at TEXT,
        run TEXT,
        run_id TEXT,
        run_at TEXT,
        PRIMARY KEY (environment_id, thread_id)
      )
    `);
    store.db.exec('DELETE FROM agent_requests WHERE NOT EXISTS (SELECT 1 FROM json_each(cards_json) AS its JOIN cards ON cards.id = its.value)');
  }

  /** All of them, the newest first. */
  all(): readonly KeptRequest[] {
    this.held ??= (this.store.db.prepare('SELECT * FROM agent_requests ORDER BY asked_at DESC, rowid DESC').all() as Row[]).map(read);
    return this.held;
  }

  /** What a press began. */
  pressed(press: string, words: string): KeptRequest | null {
    return this.all().find((one) => one.press === press && one.words === words) ?? null;
  }

  /** Keeps a request before T3 can have it. */
  keep(one: KeptRequest): void {
    this.write(`INSERT OR REPLACE INTO agent_requests (environment_id, thread_id, cards_json, press, words, text, machine, project_id, project, plan_json,
      worktree, message_id, told_json, asked_at, started_at, run, run_id, run_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    one.environmentId, one.threadId, JSON.stringify(one.cardIds), one.press, one.words, one.text, one.machine, one.projectId, one.project,
    one.plan ? JSON.stringify(one.plan) : null, one.worktree ? 1 : 0, one.messageId, JSON.stringify(one.told), one.askedAt, one.startedAt,
    one.run, one.runId, one.runAt);
  }

  /** T3 has the words, so they go out no more. */
  started(of: Thread): void {
    this.change(of, `started_at = COALESCE(started_at, ?), text = ''`, new Date().toISOString());
  }

  stands(of: Thread, { run, runId }: Pick<StartedThread, 'run' | 'runId'>): void {
    this.change(of, 'run = ?, run_id = ?, run_at = ?', run, runId, new Date().toISOString());
  }

  tell(of: Thread, told: readonly string[]): void {
    this.change(of, 'told_json = ?', JSON.stringify(told));
  }

  /** Another card belongs to the agent too. */
  join(of: Thread, cardId: string): void {
    this.change(of, `cards_json = json_insert(cards_json, '$[#]', ?)`, cardId);
  }

  drop({ environmentId, threadId }: Thread): void {
    this.write('DELETE FROM agent_requests WHERE environment_id = ? AND thread_id = ?', environmentId, threadId);
  }

  private change({ environmentId, threadId }: Thread, set: string, ...values: (string | null)[]): void {
    this.write(`UPDATE agent_requests SET ${set} WHERE environment_id = ? AND thread_id = ?`, ...values, environmentId, threadId);
  }

  private write(sql: string, ...values: (string | number | null)[]): void {
    this.held = null;
    this.store.db.prepare(sql).run(...values);
  }
}
