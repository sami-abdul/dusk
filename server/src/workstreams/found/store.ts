import { randomUUID } from 'node:crypto';
import { ContextStore } from '../../contexts/store.js';
import type { Store } from '../../db.js';

/** A group that Dusk found or the person made, or the name they gave to one of the settings file. */
export interface StoredGroup {
  id: string;
  /** The row only holds the name for a group of the settings file, which may no longer name that group. */
  configured: boolean;
  /** The name Dusk found. Null for a group that the person made. */
  foundName: string | null;
  /** The name the person gave. It wins. */
  givenName: string | null;
  /** What the person wrote about it. */
  context: string | null;
}

/** What Dusk keeps of the found workstreams. Whether a group is hidden is kept with the contexts. */
export class FoundStore {
  private readonly flags: ContextStore;

  constructor(private readonly store: Store) {
    this.flags = new ContextStore(store);
    store.db.exec(`
      CREATE TABLE IF NOT EXISTS work_groups (
        id TEXT PRIMARY KEY,
        configured INTEGER NOT NULL DEFAULT 0,
        found_name TEXT,
        given_name TEXT,
        context TEXT,
        created_at TEXT NOT NULL
      )
    `);
    const columns = store.db.prepare('PRAGMA table_info(work_groups)').all() as { name: string }[];
    if (!columns.some(({ name }) => name === 'context')) store.db.exec('ALTER TABLE work_groups ADD COLUMN context TEXT');
  }

  groups(): StoredGroup[] {
    const rows = this.store.db
      .prepare('SELECT id, configured, found_name, given_name, context FROM work_groups ORDER BY created_at, id')
      .all() as { id: string; configured: number; found_name: string | null; given_name: string | null; context: string | null }[];
    return rows.map((row) => ({
      id: row.id, configured: row.configured === 1, foundName: row.found_name, givenName: row.given_name, context: row.context,
    }));
  }

  /** Adds a group that the person made. */
  makeGroup(name: string): string {
    const id = `group_${randomUUID().slice(0, 12)}`;
    this.nameGroup(id, name, false);
    return id;
  }

  /** `configured` when the settings file names the group. */
  nameGroup(id: string, name: string, configured: boolean): void {
    this.store.db
      .prepare(
        `INSERT INTO work_groups (id, configured, given_name, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET given_name = excluded.given_name`
      )
      .run(id, configured ? 1 : 0, name, new Date().toISOString());
  }

  /** `configured` as for the name. */
  describeGroup(id: string, context: string | null, configured: boolean): void {
    this.store.db
      .prepare(
        `INSERT INTO work_groups (id, configured, context, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET context = excluded.context`
      )
      .run(id, configured ? 1 : 0, context, new Date().toISOString());
  }

  hiddenGroups(): Set<string> {
    return new Set([...this.flags.read()].filter(([, flag]) => flag.hidden).map(([id]) => id));
  }

  hideGroup(id: string, hidden: boolean): void {
    this.flags.write(new Map([[id, hidden]]));
  }
}
