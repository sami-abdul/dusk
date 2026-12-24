import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { T3Drafts } from '@dusk/shared/t3-asks';

/** An answer that set out. It is kept until T3 says what became of it, so that no other one goes out behind it. */
export interface TriedAnswer {
  /** T3 takes a command with this ID once. */
  commandId: string;
  /** What was chosen on the card. */
  drafts: T3Drafts;
  /** Names what T3 got. */
  answers: string;
}

/** The answers on their way, by the thread as a card names it and T3's ID of the request. */
export class TriedAnswers {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS t3_answers (
      thread_id TEXT NOT NULL,
      request_id TEXT NOT NULL,
      command_id TEXT NOT NULL,
      drafts_json TEXT NOT NULL,
      answers TEXT NOT NULL,
      sent_at TEXT NOT NULL,
      PRIMARY KEY (thread_id, request_id)
    )`);
  }

  get(threadId: string, requestId: string): TriedAnswer | null {
    const row = this.db.prepare('SELECT command_id, drafts_json, answers FROM t3_answers WHERE thread_id = ? AND request_id = ?')
      .get(threadId, requestId) as { command_id: string; drafts_json: string; answers: string } | undefined;
    return row ? { commandId: row.command_id, drafts: JSON.parse(row.drafts_json) as T3Drafts, answers: row.answers } : null;
  }

  /**
   * Writes an answer down before it sets out. Returns the ID it goes out under, and whether this is its first try. Null when
   * another answer set out before, which may have arrived. `answers` names what T3 gets.
   */
  note(threadId: string, requestId: string, drafts: T3Drafts, answers: string): { commandId: string; isNew: boolean } | null {
    const commandId = randomUUID();
    this.db.prepare(`INSERT INTO t3_answers (thread_id, request_id, command_id, drafts_json, answers, sent_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT DO NOTHING`).run(threadId, requestId, commandId, JSON.stringify(drafts), answers, new Date().toISOString());
    const noted = this.get(threadId, requestId)!;
    return noted.answers === answers ? { commandId: noted.commandId, isNew: noted.commandId === commandId } : null;
  }

  forget(threadId: string, requestId: string): void {
    this.db.prepare('DELETE FROM t3_answers WHERE thread_id = ? AND request_id = ?').run(threadId, requestId);
  }

  /** Forgets those of every thread whose name begins with this, as all threads of a machine do. */
  forgetThreads(prefix: string): void {
    this.db.prepare('DELETE FROM t3_answers WHERE substr(thread_id, 1, length(?)) = ?').run(prefix, prefix);
  }

  prune(retentionDays = 30): void {
    this.db.prepare('DELETE FROM t3_answers WHERE sent_at < ?').run(new Date(Date.now() - retentionDays * 86_400_000).toISOString());
  }
}
