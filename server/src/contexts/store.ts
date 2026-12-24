import type { Store } from '../db.js';

export interface ContextFlag {
  hidden: boolean;
  updatedAt: string;
}

/**
 * Which groups are hidden, and which workstreams were given another context. Rows outlive their
 * group, so one that leaves the list and comes back keeps both.
 */
export class ContextStore {
  constructor(private readonly store: Store) {
    store.db.exec(`
      CREATE TABLE IF NOT EXISTS context_visibility (
        context_id TEXT PRIMARY KEY,
        hidden INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS workstream_context_assignments (
        workstream_key TEXT PRIMARY KEY,
        context_id TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `);
  }

  read(): Map<string, ContextFlag> {
    const rows = this.store.db
      .prepare('SELECT context_id, hidden, updated_at FROM context_visibility')
      .all() as { context_id: string; hidden: number; updated_at: string }[];
    return new Map(
      rows.map((row) => [row.context_id, { hidden: row.hidden === 1, updatedAt: row.updated_at }])
    );
  }

  /** Saves only the flags that change, so `updated_at` stays the time of the last real change. */
  write(flags: ReadonlyMap<string, boolean>): void {
    this.store.transaction(() => {
      const saved = this.read();
      const now = new Date().toISOString();
      const upsert = this.store.db.prepare(
        `INSERT INTO context_visibility (context_id, hidden, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(context_id) DO UPDATE SET hidden = excluded.hidden, updated_at = excluded.updated_at`
      );
      for (const [contextId, hidden] of flags) {
        if ((saved.get(contextId)?.hidden ?? false) !== hidden) upsert.run(contextId, hidden ? 1 : 0, now);
      }
    });
  }

  /** The context ID picked for each workstream that has one. */
  readAssignments(): Map<string, string> {
    const rows = this.store.db
      .prepare('SELECT workstream_key, context_id FROM workstream_context_assignments')
      .all() as { workstream_key: string; context_id: string }[];
    return new Map(rows.map((row) => [row.workstream_key, row.context_id]));
  }

  writeAssignment(workstreamKey: string, contextId: string | null): void {
    if (contextId === null) {
      this.store.db.prepare('DELETE FROM workstream_context_assignments WHERE workstream_key = ?').run(workstreamKey);
      return;
    }
    this.store.db
      .prepare(
        `INSERT INTO workstream_context_assignments (workstream_key, context_id, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(workstream_key) DO UPDATE SET context_id = excluded.context_id, updated_at = excluded.updated_at`
      )
      .run(workstreamKey, contextId, new Date().toISOString());
  }

  /**
   * Open cards and conversations waiting on a reply, by group. Host alerts belong to none. A card that counts due
   * tasks of several groups stands in none of them, and waits in each.
   */
  countActiveItems(): Map<string, number> {
    const rows = this.store.db
      .prepare(
        `SELECT group_id, COUNT(*) AS n FROM (
           SELECT group_id FROM cards WHERE status = 'open' AND COALESCE(source_ref, '') NOT LIKE 'health:%'
           UNION ALL SELECT group_id FROM comms_items WHERE direction = 'inbound' AND state = 'needs_reply'
           UNION ALL SELECT group_id FROM (
             SELECT DISTINCT cards.id, tracker_items.group_id FROM cards, json_each(cards.metadata_json, '$.trackerItemIds') AS due
             JOIN tracker_items ON tracker_items.id = due.value
             WHERE cards.status = 'open' AND cards.kind = 'tracker_triage' AND cards.group_id IS NULL
           )
         ) WHERE group_id IS NOT NULL GROUP BY group_id`
      )
      .all() as { group_id: string; n: number }[];
    return new Map(rows.map(({ group_id, n }) => [group_id, n]));
  }
}
