import type { Store } from '../db.js';

export interface VentureFlag {
  hidden: boolean;
  updatedAt: string;
}

/**
 * Which ventures are hidden. A row outlives its venture, so one that leaves workspaces.json and
 * comes back keeps its setting.
 */
export class VentureVisibilityStore {
  constructor(private readonly store: Store) {
    store.db.exec(`
      CREATE TABLE IF NOT EXISTS venture_visibility (
        venture_id TEXT PRIMARY KEY,
        hidden INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      )
    `);
  }

  read(): Map<string, VentureFlag> {
    const rows = this.store.db
      .prepare('SELECT venture_id, hidden, updated_at FROM venture_visibility')
      .all() as { venture_id: string; hidden: number; updated_at: string }[];
    return new Map(
      rows.map((row) => [row.venture_id, { hidden: row.hidden === 1, updatedAt: row.updated_at }])
    );
  }

  /** Saves only the flags that change, so `updated_at` stays the time of the last real change. */
  write(flags: ReadonlyMap<string, boolean>): void {
    this.store.transaction(() => {
      const saved = this.read();
      const now = new Date().toISOString();
      const upsert = this.store.db.prepare(
        `INSERT INTO venture_visibility (venture_id, hidden, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(venture_id) DO UPDATE SET hidden = excluded.hidden, updated_at = excluded.updated_at`
      );
      for (const [ventureId, hidden] of flags) {
        if ((saved.get(ventureId)?.hidden ?? false) !== hidden) upsert.run(ventureId, hidden ? 1 : 0, now);
      }
    });
  }

  /** Open cards and conversations waiting on a reply, by workspace. Host alerts belong to no venture. */
  countActiveItems(): Map<string, number> {
    const counts = new Map(Object.entries(this.store.countActionableCommsByWorkspace()));
    const cards = this.store.db
      .prepare(
        `SELECT workspace, COUNT(*) AS n FROM cards
         WHERE status = 'open' AND COALESCE(source_ref, '') NOT LIKE 'health:%' GROUP BY workspace`
      )
      .all() as { workspace: string; n: number }[];
    for (const { workspace, n } of cards) counts.set(workspace, (counts.get(workspace) ?? 0) + n);
    return counts;
  }
}
