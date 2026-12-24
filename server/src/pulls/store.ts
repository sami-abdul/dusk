import type { Store } from '../db.js';
import type { Told } from './known-pull.js';
import type { PullSight } from './types.js';

/** What is kept of a pull request over a restart. */
export interface KeptPull {
  id: string;
  /** What the T3 of each machine saw, by the ID of the machine. */
  t3: Record<string, PullSight>;
  /** What GitHub said, to whom, and the login of that one. */
  told: (Told & { by: string; viewer: string | null }) | null;
}

/** So many are kept, those that said something new last. */
const MOST = 4_000;

/** The pull requests that somebody asked for. GitHub is asked once about each that is over, so what it said stays. */
export class PullStore {
  constructor(private readonly store: Pick<Store, 'db' | 'transaction'>) {
    store.db.exec('CREATE TABLE IF NOT EXISTS known_pulls (id TEXT PRIMARY KEY, version INTEGER NOT NULL, known TEXT NOT NULL, kept_at TEXT NOT NULL)');
  }

  /** All that this version can read. */
  all(): KeptPull[] {
    this.store.db.prepare('DELETE FROM known_pulls WHERE id NOT IN (SELECT id FROM known_pulls ORDER BY kept_at DESC, id LIMIT ?)').run(MOST);
    return (this.store.db.prepare('SELECT id, known FROM known_pulls WHERE version = 1').all() as { id: string; known: string }[]).flatMap(({ id, known }) => {
      try {
        return [{ ...(JSON.parse(known) as Omit<KeptPull, 'id'>), id }];
      } catch {
        return [];
      }
    });
  }

  /** One of which nothing is left goes. */
  keep(pulls: readonly KeptPull[]): void {
    if (!pulls.length) return;
    const now = new Date().toISOString();
    this.store.transaction(() => {
      const put = this.store.db.prepare('INSERT OR REPLACE INTO known_pulls (id, version, known, kept_at) VALUES (?, 1, ?, ?)');
      const drop = this.store.db.prepare('DELETE FROM known_pulls WHERE id = ?');
      for (const { id, ...known } of pulls) {
        if (known.told || Object.keys(known.t3).length) put.run(id, JSON.stringify(known), now);
        else drop.run(id);
      }
    });
  }
}
