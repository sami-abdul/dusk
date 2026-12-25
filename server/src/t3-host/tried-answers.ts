import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { ApprovalAnswer } from '@dusk/shared/t3-approvals';
import type { CardQuestion, T3Drafts } from '@dusk/shared/t3-asks';

/** What a person chose in the form of a question, or said to an approval. */
export type Chosen = T3Drafts | ApprovalAnswer;
/** An answer that set out. It is noted before it leaves, so that no other one goes out behind it. */
export interface TriedAnswer<C extends Chosen = T3Drafts> {
  /** The words it was for, by the mark on its card. */
  mark: string;
  /** T3 takes a command with this ID once. */
  commandId: string;
  /** What was chosen on the card. Null once T3 is done with the request, as it is not kept for longer than it takes. */
  drafts: C | null;
  /** Whether T3 took it. It still listed the question right after that. */
  taken: boolean;
  /** Names what T3 got. */
  answers: string;
}

/**
 * The last answer to each request, by the thread as a card names it and T3's ID of the request. T3 can ask something
 * else under the same ID, or ask once more. As it then waits again, the answer before did not count.
 */
export class TriedAnswers {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS t3_answers (
      thread_id TEXT NOT NULL,
      request_id TEXT NOT NULL,
      mark TEXT NOT NULL,
      command_id TEXT NOT NULL,
      drafts_json TEXT NOT NULL,
      taken INTEGER NOT NULL DEFAULT 0,
      answers TEXT NOT NULL,
      sent_at TEXT NOT NULL,
      written_at TEXT,
      PRIMARY KEY (thread_id, request_id)
    )`);
    const columns = db.prepare('PRAGMA table_info(t3_answers)').all() as { name: string }[];
    if (!columns.some((c) => c.name === 'written_at')) db.exec('ALTER TABLE t3_answers ADD COLUMN written_at TEXT');
  }

  get<C extends Chosen = T3Drafts>(threadId: string, requestId: string): TriedAnswer<C> | null {
    const row = this.db.prepare('SELECT mark, command_id, drafts_json, taken, answers FROM t3_answers WHERE thread_id = ? AND request_id = ?')
      .get(threadId, requestId) as { mark: string; command_id: string; drafts_json: string; taken: number; answers: string } | undefined;
    return row ? { mark: row.mark, commandId: row.command_id, drafts: JSON.parse(row.drafts_json) as C | null, taken: row.taken === 1, answers: row.answers }
      : null;
  }

  /**
   * Writes an answer down before it sets out, while T3 waits for one. Returns the ID it goes out under, and whether this is
   * its first try. Null when another answer to the same words set out before, which may have arrived. `answers` names what
   * T3 gets.
   */
  note(threadId: string, { requestId, mark }: Pick<CardQuestion, 'requestId' | 'mark'>, drafts: Chosen, answers: string): { commandId: string; isNew: boolean } | null {
    const commandId = randomUUID();
    this.db.prepare(`INSERT INTO t3_answers (thread_id, request_id, mark, command_id, drafts_json, answers, sent_at, written_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)
      ON CONFLICT (thread_id, request_id) DO UPDATE SET mark = excluded.mark, command_id = excluded.command_id, drafts_json = excluded.drafts_json,
        taken = 0, answers = excluded.answers, sent_at = excluded.sent_at, written_at = NULL WHERE t3_answers.mark <> excluded.mark OR t3_answers.drafts_json = 'null'`)
      .run(threadId, requestId, mark, commandId, JSON.stringify(drafts), answers, new Date().toISOString());
    const noted = this.get(threadId, requestId)!;
    return noted.answers === answers ? { commandId: noted.commandId, isNew: noted.commandId === commandId } : null;
  }

  /** T3 took the answer to a request, and still lists that. */
  take(threadId: string, requestId: string): void {
    this.db.prepare('UPDATE t3_answers SET taken = 1 WHERE thread_id = ? AND request_id = ?').run(threadId, requestId);
  }

  /** T3 is done with a request. What a person typed goes, and what tells their answer from another one stays. */
  settle(threadId: string, requestId: string): void {
    this.db.prepare("UPDATE t3_answers SET drafts_json = 'null' WHERE thread_id = ? AND request_id = ?").run(threadId, requestId);
  }

  /** The requests of which it is still kept what a person typed. */
  typed(): { threadId: string; requestId: string }[] {
    return (this.db.prepare("SELECT thread_id, request_id FROM t3_answers WHERE drafts_json <> 'null'").all() as { thread_id: string; request_id: string }[])
      .map((row) => ({ threadId: row.thread_id, requestId: row.request_id }));
  }

  forget(threadId: string, requestId: string): void {
    this.db.prepare('DELETE FROM t3_answers WHERE thread_id = ? AND request_id = ?').run(threadId, requestId);
  }

  /** Forgets those of every thread whose name begins with this, as all threads of a machine do. */
  forgetThreads(prefix: string): void {
    this.db.prepare('DELETE FROM t3_answers WHERE substr(thread_id, 1, length(?)) = ?').run(prefix, prefix);
  }

  /** When an answer to this form was sent from here, or null. */
  sentAt(threadId: string, requestId: string): string | null {
    const row = this.db.prepare('SELECT sent_at FROM t3_answers WHERE thread_id = ? AND request_id = ?')
      .get(threadId, requestId) as { sent_at: string } | undefined;
    return row?.sent_at ?? null;
  }

  /** The forms answered from here on a thread whose `async-answer:<id>` echo time has not been recorded yet. */
  notShown(threadId: string): { requestId: string; settled: boolean }[] {
    return (this.db.prepare('SELECT request_id, drafts_json FROM t3_answers WHERE thread_id = ? AND written_at IS NULL ORDER BY rowid')
      .all(threadId) as { request_id: string; drafts_json: string }[])
      .map((row) => ({ requestId: row.request_id, settled: row.drafts_json === 'null' }));
  }

  /** Notes when T3 wrote the message of a form answer, or '' when the request ended without an echo. */
  noteWritten(threadId: string, requestId: string, writtenAt: string): void {
    this.db.prepare('UPDATE t3_answers SET written_at = ? WHERE thread_id = ? AND request_id = ?').run(writtenAt, threadId, requestId);
  }

  /** The IDs of the answers that the person sent to forms of this thread from here, since this time. */
  forThread(threadId: string, since: string): { id: string; writtenAt: string | null }[] {
    return (this.db.prepare("SELECT request_id, written_at FROM t3_answers WHERE thread_id = ? AND sent_at >= ? AND (written_at IS NULL OR written_at <> '') ORDER BY rowid")
      .all(threadId, since) as { request_id: string; written_at: string | null }[])
      .map(({ request_id, written_at }) => ({ id: `async-answer:${request_id}`, writtenAt: written_at }));
  }

  prune(retentionDays = 30): void {
    const cutoff = new Date(Date.now() - retentionDays * 86_400_000).toISOString();
    // Expire stored form answers after retention, while keeping the echo receipt as long as an open question relies on it.
    this.db.prepare("UPDATE t3_answers SET drafts_json = 'null', answers = '' WHERE sent_at < ?").run(cutoff);
    this.db.prepare(
      `DELETE FROM t3_answers WHERE sent_at < ?
         AND NOT EXISTS (SELECT 1 FROM cards WHERE cards.thread_id = t3_answers.thread_id AND cards.status IN ('open', 'snoozed'))`
    ).run(cutoff);
  }
}
