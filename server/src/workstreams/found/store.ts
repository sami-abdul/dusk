import { randomUUID } from 'node:crypto';
import { ContextStore } from '../../contexts/store.js';
import type { Store } from '../../db.js';

/** A group that Dusk found or the person made, or the name they gave to one of the settings file. */
export interface StoredGroup {
  id: string;
  /** The name Dusk found. Null for a group that the person made. */
  foundName: string | null;
  /** The name the person gave. It wins. */
  givenName: string | null;
}

/** What Dusk keeps of the found workstreams. Whether a group is hidden is kept with the contexts. */
export class FoundStore {
  private readonly flags: ContextStore;

  constructor(private readonly store: Store) {
    this.flags = new ContextStore(store);
    store.db.exec(`
      CREATE TABLE IF NOT EXISTS work_groups (
        id TEXT PRIMARY KEY,
        found_name TEXT,
        given_name TEXT,
        created_at TEXT NOT NULL
      )
    `);
  }

  groups(): StoredGroup[] {
    const rows = this.store.db
      .prepare('SELECT id, found_name, given_name FROM work_groups ORDER BY created_at, id')
      .all() as { id: string; found_name: string | null; given_name: string | null }[];
    return rows.map((row) => ({ id: row.id, foundName: row.found_name, givenName: row.given_name }));
  }

  /** Adds a group that the person made. */
  makeGroup(name: string): string {
    const id = `group_${randomUUID().slice(0, 12)}`;
    this.nameGroup(id, name);
    return id;
  }

  nameGroup(id: string, name: string): void {
    this.store.db
      .prepare(
        `INSERT INTO work_groups (id, given_name, created_at) VALUES (?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET given_name = excluded.given_name`
      )
      .run(id, name, new Date().toISOString());
  }

  hiddenGroups(): Set<string> {
    return new Set([...this.flags.read()].filter(([, flag]) => flag.hidden).map(([id]) => id));
  }

  hideGroup(id: string, hidden: boolean): void {
    this.flags.write(new Map([[id, hidden]]));
  }
}
