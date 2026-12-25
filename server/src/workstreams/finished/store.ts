import { createHash } from 'node:crypto';
import type { DatabaseSync, StatementSync } from 'node:sqlite';
import type { FinishedWork } from '../../types.js';

/** A piece of work that an agent finished, as Dusk keeps it: with the message that says so, and what became of it. */
export interface StoredPiece extends Pick<FinishedWork, 'id' | 'thread' | 'machine' | 'what' | 'look' | 'url' | 'at' | 'by'> {
  environmentId: string;
  /** What T3 calls the conversation on that machine. */
  threadId: string;
  messageId: string;
  /** When the person said that it looks good. */
  seenAt: string | null;
  /** When it ended in another way: the person wrote there, the agent asked something, or finished something newer. */
  endedAt: string | null;
  /** Whether all that the message says is kept with it. */
  hasReport: boolean;
}

/** So long is one kept that is over. */
const KEPT_DAYS = 90;

/** One message finishes one piece, whoever says that it is finished. */
export const pieceId = (environmentId: string, threadId: string, messageId: string): string =>
  `done_${createHash('sha256').update(JSON.stringify([environmentId, threadId, messageId])).digest('hex').slice(0, 24)}`;

type Row = Record<string, string | null> & { has_report: number };
const toPiece = (row: Row): StoredPiece => ({
  id: row.id!, environmentId: row.environment_id!, threadId: row.thread_id!, messageId: row.message_id!, thread: row.thread!, machine: row.machine!,
  what: row.what!, look: row.look, url: row.url, at: row.at!, by: row.by as StoredPiece['by'], seenAt: row.seen_at, endedAt: row.ended_at, hasReport: row.has_report === 1,
});
/** A report can be long, so it is read by itself, and stands behind what each look reads of a row. */
const PIECES = `SELECT id, environment_id, thread_id, message_id, thread, machine, what, look, url, at, by, seen_at, ended_at, report IS NOT NULL AS has_report
  FROM work_finished`;

/** What the person did with finished work, over a restart too. T3 knows nothing of it. */
export class FinishedStore {
  /** Each look asks it for every thread whose agent is done. */
  private readonly byId: StatementSync;

  constructor(private readonly db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS work_finished (
        id TEXT PRIMARY KEY,
        environment_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        thread TEXT NOT NULL,
        machine TEXT NOT NULL,
        what TEXT NOT NULL,
        look TEXT,
        url TEXT,
        at TEXT NOT NULL,
        by TEXT NOT NULL,
        seen_at TEXT,
        ended_at TEXT,
        -- The newer piece that took its place.
        ended_by TEXT,
        report TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_work_finished_thread ON work_finished(environment_id, thread_id, at);
    `);
    db.prepare('DELETE FROM work_finished WHERE at < ?').run(new Date(Date.now() - KEPT_DAYS * 86_400_000).toISOString());
    this.byId = db.prepare(`${PIECES} WHERE id = ?`);
  }

  get(id: string): StoredPiece | null {
    const row = this.byId.get(id) as Row | undefined;
    return row ? toPiece(row) : null;
  }

  /** Those that wait for the person's look, the newest first. */
  standing(): StoredPiece[] {
    return (this.db.prepare(`${PIECES} WHERE seen_at IS NULL AND ended_at IS NULL ORDER BY at DESC, id`).all() as Row[]).map(toPiece);
  }

  /** All that was finished in these conversations, each as `<environmentId>:<threadId>`, the newest first. */
  of(refs: readonly string[]): StoredPiece[] {
    return (this.db.prepare(`${PIECES} WHERE environment_id || ':' || thread_id IN (SELECT value FROM json_each(?)) AND what != '' ORDER BY at DESC, id`)
      .all(JSON.stringify(refs)) as Row[]).map(toPiece);
  }

  /** Files a piece, or words it anew. What became of it stays. Only the newest one of its conversation goes on standing. */
  file(piece: Omit<StoredPiece, 'id' | 'seenAt' | 'endedAt' | 'hasReport'>, report: string | null, now: string): void {
    const { environmentId, threadId, messageId, thread, machine, what, look, url, at, by } = piece;
    this.db.prepare(`INSERT INTO work_finished (id, environment_id, thread_id, message_id, thread, machine, what, look, url, at, by, report)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET thread = excluded.thread, machine = excluded.machine, what = excluded.what, look = excluded.look, url = excluded.url,
        by = excluded.by, report = coalesce(excluded.report, report)`)
      .run(pieceId(environmentId, threadId, messageId), environmentId, threadId, messageId, thread, machine, what, look, url, at, by, report);
    const { id: newest } = this.db.prepare('SELECT id FROM work_finished WHERE environment_id = ? AND thread_id = ? ORDER BY at DESC, id LIMIT 1')
      .get(environmentId, threadId) as { id: string };
    this.db.prepare('UPDATE work_finished SET ended_at = ?, ended_by = ? WHERE environment_id = ? AND thread_id = ? AND ended_at IS NULL AND id != ?')
      .run(now, newest, environmentId, threadId, newest);
  }

  /** All that the agent wrote in the message of a piece. Null while nobody read it. */
  report(id: string): string | null {
    return (this.db.prepare('SELECT report FROM work_finished WHERE id = ?').get(id) as { report: string | null } | undefined)?.report ?? null;
  }

  keepReport(id: string, report: string): void {
    this.db.prepare('UPDATE work_finished SET report = ? WHERE id = ?').run(report, id);
  }

  end(id: string, now: string): void {
    this.db.prepare('UPDATE work_finished SET ended_at = ? WHERE id = ? AND ended_at IS NULL').run(now, id);
  }

  /** The plan says that this was nothing finished, so it took the place of nothing either. */
  drop(id: string): void {
    this.db.prepare('DELETE FROM work_finished WHERE id = ?').run(id);
    this.db.prepare('UPDATE work_finished SET ended_at = NULL, ended_by = NULL WHERE ended_by = ?').run(id);
  }

  /** Those that the person said look good. */
  seen(): string[] {
    return (this.db.prepare('SELECT id FROM work_finished WHERE seen_at IS NOT NULL ORDER BY id').all() as { id: string }[]).map(({ id }) => id);
  }

  /** The person says that a piece looks good, or with null takes that back. One without words by now is found anew. */
  see(id: string, at: string | null): void {
    this.db.prepare('UPDATE work_finished SET seen_at = ? WHERE id = ?').run(at, id);
    if (!at) this.db.prepare("DELETE FROM work_finished WHERE id = ? AND what = ''").run(id);
  }

  /** A machine that is disconnected takes its words with it. What the person looked at stays looked at, in case it comes back. */
  forget(environmentId: string): void {
    this.db.prepare('DELETE FROM work_finished WHERE environment_id = ? AND seen_at IS NULL').run(environmentId);
    this.db.prepare(`UPDATE work_finished SET thread = '', machine = '', what = '', look = NULL, url = NULL, report = NULL WHERE environment_id = ?`).run(environmentId);
  }
}
