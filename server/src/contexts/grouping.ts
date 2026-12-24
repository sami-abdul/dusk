import type { WorkspaceRoute } from '../connectors/types.js';
import type { Store } from '../db.js';
import { pushKey } from '../services/push.js';
import type { WorkRepository } from '../t3-host/work-list.js';
import type { InboxCard, RuntimeConfig } from '../types.js';
import type { Filing } from '../workstreams/found/filing.js';

export interface GroupSources {
  /** The list of workstreams as it is now. */
  list: () => Filing;
  /** Which groups the person chose for what comes in from an account. */
  routeOf: (connectorId: string) => WorkspaceRoute;
}

/** The group of a thread or of a T3 project, or of what has only a workspace. */
export type GroupOf = (workspace: string, what?: { machine: string } & ({ id: string } | { project: string; repository: WorkRepository | null })) => string | null;

/** The stored rows that stand in a group, and what each says besides its workspace of where that is. */
const FILED = {
  tracker_items: ['source', 'issue_key'],
  t3_projects: ['id'],
  workstreams: ['thread_id', 'thread_link'],
  comms_items: ['id', 'thread_id', 'thread_link'],
  // After the tasks, because a card that counts due tasks stands where they stand.
  cards: ['fingerprint', 'thread_id', 'thread_link', 'kind', 'metadata_json'],
  preference_rules: [],
} as const satisfies Record<string, readonly string[]>;
type Table = keyof typeof FILED;
const TABLES = Object.keys(FILED) as Table[];
type Says = readonly (string | null)[];

/** The group of each task that a card counts. The other kinds of cards can hold long texts there, so nothing reads those. */
const taskGroupsOf = (row: string) =>
  `CASE ${row}.kind WHEN 'tracker_triage' THEN groups_of_tasks(${row}.metadata_json, ${row}.task_groups_json) END`;

/** The SQL for what a row says. */
const saysOf = (table: Table, row: string) =>
  (FILED[table] as readonly string[]).map((column) => (column === 'metadata_json' ? taskGroupsOf(row) : `${row}.${column}`));

/** Undefined while nobody can say, such as for a machine that is away. Null for what the list has nowhere. */
type Found = string | null | undefined;

/** An ask of the last minute may still alert after it moved, because the list has only now seen its thread. */
const NEWS_MS = 60_000;

/** Where the settings file had each workspace when everything was filed the last time. */
const SETTINGS_KEY = 'groups_filed_by';
type Settings = Readonly<Record<string, string | null>>;

/** Under which key a thread is stored. That of a linked machine begins with the machine. */
const keyOf = ({ machine, id }: { machine: string; id: string }, thisDevice: string) => (machine === thisDevice ? id : `@${machine}/${id}`);

/** A stored thread by its machine and its ID there. */
export function threadAt(key: string, link: string | null, thisDevice: string): [machine: string, id: string] {
  const [, machine, id] = /^@([^/]+)\/(.+)$/s.exec(key) ?? [];
  if (machine) return [machine, id];
  const named = /^t3-thread:\/\/v2\/([^/]+)\//.exec(link ?? '')?.[1];
  // `local` is this computer until T3 has written its ID.
  return [named && named !== 'local' ? named : thisDevice, key];
}

/**
 * Which group everything stands in. The list of workstreams decides. What it has nowhere stands in the context of its
 * workspace, as the settings file files it, for as long as the list has that context.
 *
 * Each stored row keeps its group in `group_id`. A trigger files it as it is written, so no path that writes a row can
 * forget to, and all rows are filed again once for each version of the list. That changes nothing else of a row: not its
 * state, not its version and not its place in a list. While the list cannot say, a row stays where the list had it, and
 * one that only its workspace put somewhere goes on with its workspace.
 */
export class Grouping {
  private list: Filing | null = null;
  private listed: ReadonlySet<string> = new Set();
  /** What the stored rows were last filed by, besides the list. */
  private filedFor: { workspaces: RuntimeConfig['workspaces']; machine: string } | null = null;

  constructor(
    private readonly store: Store,
    private readonly config: Pick<RuntimeConfig, 'workspaces' | 't3EnvironmentId'>,
    /** Null until the list and the accounts are up. */
    private readonly sources: () => GroupSources | null,
    /** The context of a workspace, or null when the settings file has no such workspace. */
    private readonly contextOf: (workspace: string) => string | null,
    /** Which cards may alert, each by the group it is given with. */
    private readonly alertsNow: () => (card: InboxCard) => boolean
  ) {
    store.db.function('groups_of_tasks', (metadata, had) => this.ofTasks(String(metadata), had as string | null));
    for (const table of TABLES) this.fileWhenWritten(table);
  }

  /** The list, or null while it is not up. When it is another one, everything stored is filed by it first. */
  current(): Filing | null {
    const list = this.sources()?.list();
    const { workspaces, t3EnvironmentId: machine } = this.config;
    const same = this.filedFor?.workspaces === workspaces && this.filedFor.machine === machine && this.list?.version === list?.version;
    if (!list || same) return this.list;
    const before = [this.list, this.listed] as const;
    this.list = list;
    this.listed = new Set(list.groups.map(({ id }) => id));
    try {
      this.store.transaction(() => {
        const [had, has] = [this.store.getMeta(SETTINGS_KEY), JSON.stringify(Object.fromEntries(workspaces.map(({ id }) => [id, this.contextOf(id)])))];
        const settings: Settings = had && had !== has ? JSON.parse(had) : {};
        for (const table of TABLES) this.fileAgain(table, settings);
        if (had !== has) this.store.setMeta(SETTINGS_KEY, has);
      });
      this.filedFor = { workspaces, machine };
    } catch (err) {
      // The rows stay where they stood until the next look.
      [this.list, this.listed] = before;
      console.warn('[groups] what is stored could not be filed again:', (err as Error).message);
    }
    return this.list;
  }

  /** For what is not stored, such as the threads and the projects a machine has at the moment. */
  now(): GroupOf {
    const list = this.current();
    return (workspace, what) => {
      if (!what) return this.settle(null, null, workspace);
      const { machine } = what;
      if ('project' in what) {
        const { project: projectId, repository } = what;
        return this.settle(list?.groupOfPlace({ kind: 't3_project', environmentId: machine, projectId, repository }), null, workspace);
      }
      const filed = list?.groupOf(machine, what.id);
      const stood = filed === undefined ? this.besides(keyOf(what, this.config.t3EnvironmentId)) : null;
      return this.settle(filed && filed.groupId, stood, workspace);
    };
  }

  /** Files what came in from the accounts again, because the person chose other groups for one. */
  rerouted(): void {
    this.filedFor = null;
    this.current();
  }

  /** The groups that are gone, each with the one its work is in now. */
  moved(): Record<string, string> {
    const { went = {} } = this.current() ?? {};
    return Object.fromEntries(Object.keys(went).flatMap((id) => {
      const now = this.byNow(id);
      return now && now !== id ? [[id, now]] : [];
    }));
  }

  /** The group that a group is by now: itself, or the one that its work went to, also over several steps. */
  private byNow(id: string): string | null {
    const passed = new Set<string>();
    for (let at: string | undefined = id; at && !passed.has(at); at = this.list?.went[at]) {
      if (this.listed.has(at)) return at;
      passed.add(at);
    }
    return null;
  }

  /** `stood` is the group that the row has so far. It stays there while nobody can say another. */
  private settle(found: Found, stood: string | null, workspace: string): string | null {
    const context = this.contextOf(workspace);
    if (!this.list) return stood ?? context;
    const stays = found === undefined && stood ? this.byNow(stood) : null;
    return found || stays || (context && this.listed.has(context) ? context : null);
  }

  private groupOf(table: Table, stood: string | null, workspace: string, says: Says, isWritten = false): string | null {
    const { list, config: { t3EnvironmentId } } = this;
    const settle = (found: Found) => this.settle(found, stood, workspace);
    if (!list) return settle(undefined);
    const ofThread = (key: string, link: string | null) => {
      const filed = list.groupOf(...threadAt(key, link, t3EnvironmentId));
      if (filed !== undefined || stood || !isWritten) return settle(filed && filed.groupId);
      return this.settle(undefined, this.besides(key), workspace);
    };
    switch (table) {
      case 'tracker_items':
        return settle(list.groupOfPlace({ kind: 'task', tracker: says[0] as 'linear' | 'plane', key: says[1]! }));
      case 't3_projects':
        return settle(list.groupOfPlace({ kind: 't3_project', environmentId: t3EnvironmentId, projectId: says[0]! }));
      case 'workstreams':
        return ofThread(says[0]!, says[1]);
      case 'comms_items': {
        const [id, thread, link] = says;
        // A reminder stays in the group of what it was written about.
        if (id!.startsWith('reminder:')) return settle(undefined);
        return thread ? ofThread(thread, link) : this.ofAccount(list, id!, settle);
      }
      case 'cards': {
        const [fingerprint, thread, link, _kind, taskGroups] = says;
        if (thread) return ofThread(thread, link);
        if (!taskGroups) return this.ofAccount(list, fingerprint!, settle);
        // One that counts tasks of several groups stands in none. The app shows it under each of those.
        const groups = [...new Set<string | null>(Object.values(JSON.parse(taskGroups)))];
        return groups.length > 1 ? null : settle(groups[0]);
      }
      case 'preference_rules':
        // It was made from a card, and stays in the group that this one stood in.
        return settle(undefined);
    }
  }

  /** The group that the list gave a stored row of this thread, for the time when nobody can say. */
  private besides(thread: string): string | null {
    const rows = this.store.db
      .prepare(
        `SELECT group_id, workspace FROM cards WHERE thread_id = $thread AND group_id IS NOT NULL
         UNION SELECT group_id, workspace FROM workstreams WHERE thread_id = $thread AND group_id IS NOT NULL
         UNION SELECT group_id, workspace FROM comms_items WHERE thread_id = $thread AND direction = 'outbound_draft' AND group_id IS NOT NULL`
      )
      .all({ thread }) as { group_id: string; workspace: string }[];
    return rows.find((row) => row.group_id !== this.contextOf(row.workspace))?.group_id ?? null;
  }

  /**
   * The group of each task that a card counts, as JSON. One that is done has left the store. It keeps the group it `had`,
   * also when that one is gone, because it can be a hidden one. A task that was never seen here is left out.
   */
  private ofTasks(metadata: string, had: string | null): string {
    const before: Record<string, string | null> = JSON.parse(had ?? '{}');
    const tasks = this.store.db
      .prepare(
        `SELECT due.value AS id, task.id IS NOT NULL AS is_stored, task.group_id FROM json_each(?, '$.trackerItemIds') AS due
         LEFT JOIN tracker_items AS task ON task.id = due.value`
      )
      .all(metadata) as { id: string; is_stored: number; group_id: string | null }[];
    return JSON.stringify(Object.fromEntries(tasks.flatMap(({ id, is_stored, group_id }) => {
      if (is_stored) return [[id, group_id]];
      const stood = before[id];
      return stood === undefined ? [] : [[id, stood && (this.byNow(stood) ?? stood)]];
    })));
  }

  /**
   * What came in from an account stands where the person sends it: of several groups they chose, in the one it belongs
   * to, or else in the first. A pull request belongs to the group of its repository.
   */
  private ofAccount(list: Filing, name: string, settle: (found: Found) => string | null): string | null {
    const [, connector, item] = /^linked:([^:]+):(.*)$/s.exec(name) ?? [];
    if (!connector) return settle(null);
    const repository = connector === 'github' ? /^[^/]+\/[^/]+(?=\/)/.exec(item)?.[0].toLowerCase() : undefined;
    const group = settle(repository ? list.groupOfPlace({ kind: 'repository', key: `github.com/${repository}` }) : null);
    const { mode, workspaceIds } = this.sources()!.routeOf(connector);
    const chosen = mode === 'selected' ? workspaceIds.flatMap((id) => this.byNow(this.contextOf(id) ?? id) ?? []) : [];
    return chosen.length === 0 || (group && chosen.includes(group)) ? group : chosen[0];
  }

  private fileWhenWritten(table: Table): void {
    const { db } = this.store;
    const name = `group_of_${table}`;
    db.function(name, { varargs: true }, (stood, workspace, ...says) =>
      this.groupOf(table, stood as string | null, String(workspace), says as Says, true));
    const of = (row: string) => [`${row}.workspace`, ...saysOf(table, row)].join(', ');
    const more = table === 'cards' ? `, task_groups_json = ${taskGroupsOf('NEW')}` : '';
    const file = (stood: string) => `BEGIN UPDATE ${table} SET group_id = ${name}(${stood}, ${of('NEW')})${more} WHERE id = NEW.id; END;`;
    db.exec(`
      CREATE TEMP TRIGGER ${table}_filed AFTER INSERT ON main.${table} ${file('NEW.group_id')}
      CREATE TEMP TRIGGER ${table}_filed_anew AFTER UPDATE OF ${['workspace', ...FILED[table]].join(', ')} ON main.${table}
        WHEN (${of('OLD')}) IS NOT (${of('NEW')}) ${file('CASE WHEN OLD.workspace = NEW.workspace THEN NEW.group_id END')}
    `);
  }

  /** `settings` is where the settings file had the workspaces before, when that is not where it has them now. */
  private fileAgain(table: Table, settings: Settings): void {
    const { db } = this.store;
    if (table === 'cards') {
      const groups = taskGroupsOf(table);
      db.exec(`UPDATE cards SET task_groups_json = ${groups} WHERE kind = 'tracker_triage' AND task_groups_json IS NOT ${groups}`);
    }
    const says = saysOf(table, table).map((sql, index) => `, ${sql} AS says_${index}`).join('');
    const waits = table === 'cards' ? "status IN ('open', 'snoozed')" : '0';
    const rows = db.prepare(`SELECT id, group_id, workspace, ${waits} AS waits${says} FROM ${table}`).all() as Record<string, string | null>[];
    const write = db.prepare(`UPDATE ${table} SET group_id = ? WHERE id = ?`);
    const mayAlert = this.alertsNow();
    for (const { id, group_id: stood, workspace, waits: isWaiting, ...rest } of rows) {
      const isBySettings = settings[workspace!] === stood;
      const group = this.groupOf(table, isBySettings ? null : stood, workspace!, Object.values(rest));
      if (group === stood) continue;
      if (isWaiting) this.keepQuiet(id!, stood ?? this.contextOf(workspace!), mayAlert);
      write.run(group, id);
    }
  }

  /** A waiting card that could not alert where it stood does not begin to in another group: what it asks is no news. */
  private keepQuiet(id: string, stood: string | null, mayAlert: (card: InboxCard) => boolean): void {
    const card = this.store.getCardById(id)!;
    if (Date.now() - Date.parse(card.askCreatedAt) < NEWS_MS) return;
    if (!mayAlert({ ...card, groupId: stood })) this.store.markPushSent(pushKey(card), id);
  }
}
