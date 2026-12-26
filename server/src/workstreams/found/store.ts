import { randomUUID } from 'node:crypto';
import { ContextStore } from '../../contexts/store.js';
import type { Store } from '../../db.js';
import type { WorkBuildChange, WorkGroup, WorkstreamsFinding } from '../../types.js';
import type { KeptWorkstream } from './kept.js';
import type { LastList } from './last.js';
import type { WhyNot } from './plan.js';

/** A group that Dusk found or the person made, or the name they gave to one of the settings file. */
export interface StoredGroup {
  id: string;
  /** The row only holds the name for a group of the settings file, which may no longer name that group. */
  configured: boolean;
  /** What the sorting calls the group, and the name it found. Null for one that the person made. */
  key: string | null;
  foundName: string | null;
  /** The name the person gave. It wins. */
  givenName: string | null;
  /** What the person wrote about it. */
  context: string | null;
}

export const newGroupId = () => `group_${randomUUID().slice(0, 12)}`;

/** The list as it was last found, so that it is there again right after a start, with the same IDs. */
export interface StoredList {
  version: 1;
  workstreams: KeptWorkstream[];
  /** The groups that something stands in, with how much of it is in none of their workstreams. */
  groups: Record<string, WorkGroup['loose']>;
  /** For a group that left the list, the one that all of its workstreams went to. */
  went: Record<string, string>;
  finding: Pick<WorkstreamsFinding, 'by' | 'plan' | 'reason' | 'note' | 'foundAt'>;
}

/** What the plan said last, so that it holds over a restart and nobody asks again without need. */
export interface StoredPlanning {
  version: 1;
  /** The newest list that a plan made, and what that plan is called. */
  last: LastList | null;
  plan: string | null;
  /** The ID of that plan. It stays when the list is lost. */
  planId: string | null;
  /** Why the last question got no answer. */
  failure: WhyNot | null;
  /** The person wants a question that got neither an answer nor a reason so far. */
  isDue: boolean;
  /** They wait for an answer, also after a reason why there is none, or want to read that reason. */
  isWanted: boolean;
  /** When the last question went out, and how many in a row got no answer. */
  askedAt: number;
  fails: number;
}

/** What Dusk keeps of the found workstreams. Whether a group is hidden is kept with the contexts. */
export class FoundStore {
  private readonly flags: ContextStore;

  constructor(private readonly store: Store) {
    this.flags = new ContextStore(store);
    store.db.exec(`
      CREATE TABLE IF NOT EXISTS work_build_moves (id TEXT PRIMARY KEY, choice TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS work_landed (id TEXT PRIMARY KEY, workstream TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS work_groups (
        id TEXT PRIMARY KEY,
        configured INTEGER NOT NULL DEFAULT 0,
        found_key TEXT,
        found_name TEXT,
        given_name TEXT,
        context TEXT,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS work_list (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        list TEXT NOT NULL,
        saved_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS work_seen (
        source TEXT PRIMARY KEY,
        seen TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS work_plan (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        planning TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS work_version (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        head INTEGER NOT NULL,
        next INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS work_key_versions (
        key TEXT PRIMARY KEY,
        version INTEGER NOT NULL
      )
    `);
    const columns = store.db.prepare('PRAGMA table_info(work_groups)').all() as { name: string }[];
    for (const added of ['context', 'found_key']) {
      if (!columns.some(({ name }) => name === added)) store.db.exec(`ALTER TABLE work_groups ADD COLUMN ${added} TEXT`);
    }
  }

  moves(): Map<string, WorkBuildChange> {
    const rows = this.store.db.prepare('SELECT id, choice FROM work_build_moves ORDER BY id').all() as { id: string; choice: string }[];
    return new Map(rows.map(({ id, choice }) => [id, JSON.parse(choice)]));
  }

  putMove(id: string, choice?: WorkBuildChange): void {
    if (!choice || 'asFound' in choice) this.store.db.prepare('DELETE FROM work_build_moves WHERE id=?').run(id);
    else this.store.db.prepare('INSERT OR REPLACE INTO work_build_moves VALUES (?, ?)').run(id, JSON.stringify(choice));
  }

  /** Only membership lives here. The pull cache owns the facts and forgets them with their source. */
  landed(): Map<string, string> {
    const rows = this.store.db.prepare('SELECT id, workstream FROM work_landed').all() as { id: string; workstream: string }[];
    return new Map(rows.map(({ id, workstream }) => [id, workstream]));
  }

  remember(id: string, row: string): void {
    this.store.db.prepare('INSERT OR IGNORE INTO work_landed (id, workstream) VALUES (?, ?)').run(id, row);
  }

  /** Current version token of one touched workstream, group, or item key. */
  versionOf(key: string): number {
    const row = this.store.db.prepare('SELECT version FROM work_key_versions WHERE key = ?').get(key) as { version: number } | undefined;
    return row?.version ?? 0;
  }

  /** Allocates one fresh never-reused version token and stamps every touched key with it. */
  bumpKeys(keys: readonly string[]): Record<string, { before: number; after: number }> {
    const unique = [...new Set(keys)];
    if (!unique.length) return {};
    const row = this.store.db.prepare('SELECT next FROM work_version WHERE id = 1').get() as { next: number } | undefined;
    const next = (row?.next ?? 0) + 1;
    this.store.db.prepare('INSERT INTO work_version (id, head, next) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET head = excluded.head, next = excluded.next').run(next, next);
    const read = this.store.db.prepare('SELECT version FROM work_key_versions WHERE key = ?');
    const write = this.store.db.prepare('INSERT INTO work_key_versions (key, version) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET version = excluded.version');
    const stamp: Record<string, { before: number; after: number }> = {};
    for (const key of unique) {
      const before = (read.get(key) as { version: number } | undefined)?.version ?? 0;
      write.run(key, next);
      stamp[key] = { before, after: next };
    }
    return stamp;
  }

  /** Restores touched keys to their pre-change versions during Undo without recycling `work_version.next`. */
  restoreKeys(stamp: Readonly<Record<string, { before: number; after: number }>>): void {
    const write = this.store.db.prepare('INSERT INTO work_key_versions (key, version) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET version = excluded.version');
    const del = this.store.db.prepare('DELETE FROM work_key_versions WHERE key = ?');
    for (const [key, { before }] of Object.entries(stamp)) {
      if (before === 0) del.run(key);
      else write.run(key, before);
    }
  }

  /** Adjusts container child-activity counters (`ws:<id>:refs` / `group:<id>:refs`), clamped at 0. */
  adjustRefs(keys: readonly string[], delta: 1 | -1): void {
    if (!keys.length) return;
    const read = this.store.db.prepare('SELECT version FROM work_key_versions WHERE key = ?');
    const write = this.store.db.prepare('INSERT INTO work_key_versions (key, version) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET version = excluded.version');
    const del = this.store.db.prepare('DELETE FROM work_key_versions WHERE key = ?');
    for (const key of keys) {
      const current = (read.get(key) as { version: number } | undefined)?.version ?? 0;
      const next = Math.max(0, current + delta);
      if (next === 0) del.run(key);
      else write.run(key, next);
    }
  }

  /** Null before anything was found, and for a list that a later version of Dusk wrote. */
  list(): StoredList | null {
    const row = this.store.db.prepare('SELECT list FROM work_list WHERE id = 1').get() as { list: string } | undefined;
    try {
      const list = JSON.parse(row?.list ?? 'null') as StoredList | null;
      return list?.version === 1 && Array.isArray(list.workstreams) ? list : null;
    } catch {
      return null;
    }
  }

  keepList(list: StoredList): void {
    this.store.db
      .prepare(
        `INSERT INTO work_list (id, list, saved_at) VALUES (1, ?, ?)
         ON CONFLICT(id) DO UPDATE SET list = excluded.list, saved_at = excluded.saved_at`
      )
      .run(JSON.stringify(list), new Date().toISOString());
  }

  /** Null before a plan was asked, and for what a later version of Dusk wrote. */
  planning(): StoredPlanning | null {
    const row = this.store.db.prepare('SELECT planning FROM work_plan WHERE id = 1').get() as { planning: string } | undefined;
    try {
      const planning = JSON.parse(row?.planning ?? 'null') as StoredPlanning | null;
      return planning?.version === 1 ? planning : null;
    } catch {
      return null;
    }
  }

  keepPlanning(planning: StoredPlanning): void {
    this.store.db
      .prepare('INSERT INTO work_plan (id, planning) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET planning = excluded.planning')
      .run(JSON.stringify(planning));
  }

  /** What each machine and the tools last said, by its source. One that cannot be read is as if it was never there. */
  seen(): Map<string, unknown[]> {
    const rows = this.store.db.prepare('SELECT source, seen FROM work_seen').all() as { source: string; seen: string }[];
    return new Map(rows.flatMap(({ source, seen }) => {
      try {
        const list = JSON.parse(seen) as unknown;
        return Array.isArray(list) ? [[source, list] as const] : [];
      } catch {
        return [];
      }
    }));
  }

  keepSeen(source: string, seen: string): void {
    this.store.db.prepare('INSERT INTO work_seen (source, seen) VALUES (?, ?) ON CONFLICT(source) DO UPDATE SET seen = excluded.seen').run(source, seen);
  }

  /** Forgets all but these. */
  forgetSeen(there: readonly string[]): void {
    this.store.db.prepare('DELETE FROM work_seen WHERE source NOT IN (SELECT value FROM json_each(?))').run(JSON.stringify(there));
  }

  groups(): StoredGroup[] {
    const rows = this.store.db
      .prepare('SELECT id, configured, found_key, found_name, given_name, context FROM work_groups ORDER BY rowid')
      .all() as { id: string; configured: number; found_key: string | null; found_name: string | null; given_name: string | null; context: string | null }[];
    return rows.map((row) => ({
      id: row.id, configured: row.configured === 1, key: row.found_key, foundName: row.found_name, givenName: row.given_name, context: row.context,
    }));
  }

  /** Keeps groups that a look found, with what the sorting calls them now. */
  keepGroups(groups: readonly { id: string; key: string; name: string }[]): void {
    const keep = this.store.db.prepare(
      `INSERT INTO work_groups (id, found_key, found_name, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET found_key = excluded.found_key, found_name = excluded.found_name`
    );
    this.store.transaction(() => {
      for (const { id, key, name } of groups) keep.run(id, key, name, new Date().toISOString());
    });
  }

  /** Adds a group that the person made. */
  makeGroup(name: string): string {
    const id = newGroupId();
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

  /** Puts back one group without touching any other, or removes a user-made group when `before` is null. */
  restoreGroup(id: string, before: { givenName: string | null; context: string | null } | null): void {
    const row = this.groups().find((group) => group.id === id);
    if (!row) return;
    if (before === null && row.key === null && !row.configured) {
      this.store.db.prepare('DELETE FROM work_groups WHERE id = ?').run(id);
      return;
    }
    this.store.db.prepare('UPDATE work_groups SET given_name = ?, context = ? WHERE id = ?')
      .run(before?.givenName ?? null, before?.context ?? null, id);
  }

  /** Puts back what the person had said of the groups, and forgets the ones that they made since. `hidden` has only the groups to hide or show again. */
  putBack(groups: readonly StoredGroup[], hidden: ReadonlyMap<string, boolean>): void {
    const before = new Map(groups.map((group) => [group.id, group]));
    const say = this.store.db.prepare('UPDATE work_groups SET given_name = ?, context = ?, found_key = ?, found_name = ? WHERE id = ?');
    const forget = this.store.db.prepare('DELETE FROM work_groups WHERE id = ?');
    this.store.transaction(() => {
      for (const { id, key, foundName, configured } of this.groups()) {
        const was = before.get(id);
        // One of the settings file has a found one in it by its name, which goes back too. What a look learned of the others stays.
        const found = configured ? was : { key, foundName };
        if (was || key !== null || configured) say.run(was?.givenName ?? null, was?.context ?? null, found?.key ?? null, found?.foundName ?? null, id);
        else forget.run(id);
      }
      this.flags.write(hidden);
    });
  }
}
