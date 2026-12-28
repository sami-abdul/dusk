import { createHash } from 'node:crypto';
import { listContexts } from '../../contexts/service.js';
import type { WorkRepository } from '../../t3-host/work-list.js';
import type { WorkGroup } from '../../types.js';
import { mayHold, projectPlace, repositoryId, type Place, type WorkFacts } from './facts.js';
import type { FoundList, Listed } from './look.js';
import { namedInSettings } from './named.js';
import { keyWords } from './names.js';
import type { WorkSource } from './source.js';

/*
 * The found list as whatever is not on its page needs it: cards, conversations and the menu ask here which group a
 * thread, a repository or a task is in, so that each of them stands under the same group as its workstream.
 */

/** Where the list of workstreams has a thread. */
export interface FiledThread {
  /** The ID of a group in `GET /api/workstreams`. */
  groupId: string;
  /** Null when only its repository or project is in that group. */
  workstreamId: string | null;
}

/** Something that has no thread: a repository such as `github.com/northwind/web`, a task such as `NW-131`, or a T3 project. */
export type FiledPlace =
  | { kind: 'place'; id: string }
  | { kind: 'repository'; key: string }
  /** `project` is what its tracker calls the project that it is in, for one that came after the last look. */
  | { kind: 'task'; tracker: 'linear' | 'plane'; key: string; project?: string | null }
  /** `repository` is the one it is in now, as its machine says, for a project that was not looked at since the start. */
  | { kind: 't3_project'; environmentId: string; projectId: string; repository?: WorkRepository | null };

/** It never changes: a new list, or a group that the person changed, brings a new one. */
export interface Filing {
  /** Larger with every change after which an answer can be another one. It counts from the start of the server. */
  readonly version: number;
  /** The groups of the page, in its order. Hidden ones too. */
  readonly groups: readonly Pick<WorkGroup, 'id' | 'name' | 'hidden'>[];
  /** For a group that left the list, the one that all of its workstreams went to. */
  readonly went: Readonly<Record<string, string>>;
  /**
   * The group of a thread, by its machine and its ID there. Null when the list has it nowhere, so that the patterns of the
   * settings file decide. Undefined while nobody can say: its machine sent no threads since the start, or it came after the last
   * look and its project is in no one group.
   */
  groupOf(environmentId: string, threadId: string): FiledThread | null | undefined;
  groupOfPlace(place: FiledPlace): string | null | undefined;
  /** Present on a Workstreams list. A group can hold a whole project or just one of its tasks. */
  hasTracker?(group: string, tracker: 'linear' | 'plane'): boolean;
}

/** Null when these are of several groups, and undefined when there are none. */
function onlyOne(groups: Iterable<string>): string | null | undefined {
  const all = new Set(groups);
  return all.size > 1 ? null : [...all][0];
}

type Maybe<T> = T | null | undefined;

/** The words of a name or a title, also the number at its end, which `keyWords` leaves out. "Acme 2" is not "Acme". */
function wordsOf(text: string): readonly string[] {
  const words = keyWords(text);
  const number = /(?<![\p{L}\p{N}])\d(?=[^\p{L}\p{N}]*$)/u.exec(text)?.[0];
  return number && words.at(-1) !== number ? [...words, number] : words;
}

/** What each group is called, in words, with the longest name first. `key` is what the look calls it, and one of the settings file is its own. */
type Names = readonly { id: string; key: string; words: readonly string[] }[];

/** The names on the page, and those that titles and the settings file have for the same groups, since the person can have changed them. */
function namesOf(groups: Filing['groups'], list: FoundList | null): Names {
  if (!list) return [];
  const there = new Set(groups.map(({ id }) => id));
  const keys = new Map(Array.from(list.ids, ([key, id]) => [id, key]));
  const labels = listContexts(list.facts.workspaces).map(({ id, label }) => ({ id, name: label }));
  return [...groups, ...list.groups, ...labels].filter(({ id }) => there.has(id))
    .map(({ id, name }) => ({ id, key: labels.some((one) => one.id === id) ? id : keys.get(id) ?? id, words: wordsOf(name) }))
    .filter(({ words }) => words.length > 0).sort((a, b) => b.words.length - a.words.length);
}

/** What one list says of every thread, place and task that it knows. */
class Filed {
  readonly threads = new Map<string, FiledThread | null>();
  readonly places = new Map<string, string | null>();
  readonly tasks = new Map<string, string | null>();
  /** The threads that the look knew of, and the place of each project. */
  readonly seen = new Set<string>();
  readonly projects = new Map<string, string>();
  readonly rest: FiledThread | null;
  private readonly list: FoundList | null;
  private readonly groupsAt: ReadonlyMap<string, readonly { id: string; group: string }[]>;

  /** `list` is null until the first look after a start. Then only the rows that were kept say something. */
  constructor(
    { rows, list, dismissed }: Pick<ToFile, 'rows' | 'list' | 'dismissed'>, private readonly names: Names, before: ReadonlyMap<string, FiledThread | null>,
  ) {
    this.list = list;
    this.rest = list?.rest ? { groupId: list.rest, workstreamId: null } : null;
    this.groupsAt = Map.groupBy(rows.flatMap(({ one }) => one.places.map(({ id }) => ({ id, group: one.group }))), ({ id }) => id);
    for (const { one, share } of rows) {
      for (const ref of new Set([...one.threads, ...share?.threads.map((thread) => thread.ref) ?? []])) {
        // One that works on two workstreams stays with the one that it was filed under.
        if (!this.threads.has(ref) || before.get(ref)?.workstreamId === one.id) this.threads.set(ref, { groupId: one.group, workstreamId: one.id });
      }
    }
    // What the person put into a group stays there, also when they dismissed it, and whatever a title says.
    for (const [ref, groupId] of dismissed) if (!this.threads.has(ref)) this.threads.set(ref, { groupId, workstreamId: null });
    for (const place of new Set([...this.groupsAt.keys(), ...list?.work.places.keys() ?? []])) {
      const group = this.placeOf(place);
      if (group !== undefined) this.places.set(place, group);
    }
    if (list) this.fileTheRest(list, rows);
  }

  /**
   * The group whose whole name a title begins with, as "Acme: Services HQ" does with "Acme: Services". That one is not of
   * "Acme", since the longest name wins. No title takes a thread over the border of a group that the settings file keeps apart.
   */
  named(title: string, place: string | null): string | undefined {
    const words = wordsOf(title);
    const group = this.names.find((one) => one.words.every((word, i) => word === words[i]));
    return group && mayHold(this.list!.work, group.key, place) ? group.id : undefined;
  }

  /** The group that a whole tracker project stands in, by its name there, or null when that is not exactly one. Plane says of each module which project it is in. */
  ofProject(tracker: 'linear' | 'plane', name: string): string | null {
    const matches = (place: Place) => tracker === 'linear'
      ? place.scope === 'linearProjects' && place.name === name
      : (place.scope === 'planeProjects' && place.name === name) || (place.scope === 'planeModules' && place.over.has(name));
    const here = [...this.list?.work.places.values() ?? []].filter((place) => place.kind === tracker && matches(place));
    const groups = new Set(here.map(({ id }) => this.places.get(id) ?? null));
    return groups.size === 1 ? [...groups][0] : null;
  }

  private fileTheRest({ facts, work, heads }: FoundList, rows: readonly Listed[]) {
    for (const { environmentId, projects, threads } of facts.machines) {
      for (const project of projects) this.projects.set(`${environmentId}:${project.id}`, projectPlace(environmentId, project));
      for (const { id } of threads) this.seen.add(`${environmentId}:${id}`);
    }
    const isIn = (ref: string | null) => {
      const filed = this.threads.get(ref ?? '');
      return filed && filed !== this.rest ? filed : undefined;
    };
    const inGroup = (groupId: Maybe<string>) => (groupId ? { groupId, workstreamId: null } : undefined);
    // The threads that others work for first, since those go by them.
    for (const { ref, leader, place, title } of [...work.threads.values()].sort((a, b) => Number(a.leader !== null) - Number(b.leader !== null))) {
      const filed = isIn(ref) ?? isIn(leader) ?? inGroup(this.named(title, place)) ?? inGroup(heads.get(ref) ?? heads.get(leader ?? '')) ?? inGroup(this.places.get(place ?? '')) ?? this.rest;
      if (!this.threads.has(ref)) this.threads.set(ref, filed);
    }
    const holding = Map.groupBy(rows.flatMap(({ one, share }) => share?.tasks.map(({ id }) => ({ id, group: one.group })) ?? []), ({ id }) => id);
    for (const { id, tracker, issue, place } of work.tasks.values()) {
      const held = onlyOne(holding.get(id)?.map((one) => one.group) ?? []);
      const group = held === undefined ? this.places.get(place) ?? null : held;
      const key = `${tracker}:${issue.issueKey.toUpperCase()}`;
      // Two accounts of a tracker can each have an `APP-12`.
      this.tasks.set(key, this.tasks.has(key) && this.tasks.get(key) !== group ? null : group);
    }
  }

  /** What the settings file or the person says of the place itself, then the workstreams there, and then what only hints at a group. */
  private placeOf(id: string): Maybe<string> {
    const place = this.list?.work.places.get(id);
    const here = onlyOne(this.groupsAt.get(id)?.map(({ group }) => group) ?? []);
    if (!this.list || !place) return here;
    const { ids, homes, rest, facts } = this.list;
    const [scope, entity] = [place.scope, { id: id.split(':').slice(2).join(':'), name: place.name }];
    const named = place.picked ?? (place.kind === 'repository' ? contextNaming(facts, { repository: place.name }) : scope && contextNaming(facts, { scope, entity }));
    if (named) return named;
    if (here !== undefined) return here;
    const home = homes.get(id);
    return ids.get(place.setting ?? '') ?? (home === rest ? null : home) ?? null;
  }
}

/** The group whose entry in the settings file names this very repository or project. */
function contextNaming({ workspaces }: Pick<WorkFacts, 'workspaces'>, one: Parameters<typeof namedInSettings>[1]): string | undefined {
  const workspace = namedInSettings(workspaces, one);
  return workspace && listContexts(workspaces).find(({ workspaceIds }) => workspaceIds.includes(workspace.id))?.id;
}

export interface ToFile {
  rows: readonly Listed[];
  list: FoundList | null;
  /** The group of each thread in one that the person dismissed. */
  dismissed: ReadonlyMap<string, string>;
  groups: Filing['groups'];
  went: Filing['went'];
}

/** Hands out the filing of the newest list, and says when an answer of it can be another one. */
export class Filer {
  private of: Pick<ToFile, 'rows' | 'list' | 'dismissed'> & { called: string } = { rows: [], list: null, dismissed: new Map(), called: '' };
  private filed = new Filed(this.of, [], new Map());
  private said = '';
  private current!: Filing;

  constructor(private readonly facts: () => Pick<WorkFacts, 'workspaces'>, private readonly threadNow: WorkSource['threadNow']) {
    this.renew({ groups: [], went: {} });
  }

  get filing(): Filing {
    return this.current;
  }

  /** Whether an answer can be another one now. */
  file({ rows, list, dismissed, groups, went }: ToFile): boolean {
    const names = namesOf(groups, list);
    const called = JSON.stringify(names);
    if (rows !== this.of.rows || list !== this.of.list || called !== this.of.called) {
      this.of = { rows, list, dismissed, called };
      this.filed = new Filed(this.of, names, this.filed.threads);
    }
    const { threads, places, tasks, rest, seen, projects } = this.filed;
    const shown = groups.map(({ id, name, hidden }) => ({ id, name, hidden }));
    const away = list && [[...list.away.machines], [...list.away.tools]];
    const said = createHash('sha1').update(JSON.stringify([shown, went, rest, away, [...threads], [...places], [...tasks], [...seen], [...projects]])).digest('hex');
    if (said === this.said) return false;
    this.said = said;
    this.renew({ groups: shown, went });
    return true;
  }

  private renew({ groups, went }: Pick<Filing, 'groups' | 'went'>) {
    const { filed, facts, threadNow, of: { list } } = this;
    const { threads, places, tasks, seen, projects, rest } = filed;
    // "Personal" of a fresh copy can be the group of all the rest and still have left the list, and then nobody finds anything there.
    const there = new Set(groups.map(({ id }) => id));
    const trackers = { linear: new Set<string>(), plane: new Set<string>() };
    for (const entries of [tasks, places]) for (const [key, group] of entries) {
      if (!group || !there.has(group)) continue;
      if (key.startsWith('linear:')) trackers.linear.add(group);
      if (key.startsWith('plane:')) trackers.plane.add(group);
    }
    const inList = (one: FiledThread | null) => (one && there.has(one.groupId) ? one : null);
    /** Of what the list does not know: nobody can say as long as one of those that could know it sent nothing. */
    const notKnown = (isAway: (list: FoundList) => boolean) => (!list || isAway(list) ? undefined : null);
    const groupAt = (place: FiledPlace): Maybe<string> => {
      if (place.kind === 'place') return places.get(place.id);
      if (place.kind === 'task') {
        const { tracker, key, project } = place;
        const id = `${tracker}:${key.toUpperCase()}`;
        const group = project && !tasks.has(id) ? filed.ofProject(tracker, project) : tasks.get(id);
        return group ?? notKnown(({ away }) => away.tools.has(tracker));
      }
      if (place.kind === 't3_project') {
        const { environmentId, projectId: id, repository = null } = place;
        return places.get(projects.get(`${environmentId}:${id}`) ?? projectPlace(environmentId, { id, repository }));
      }
      const id = repositoryId(place.key);
      if (places.has(id)) return places.get(id);
      return contextNaming(facts(), { repository: place.key.split('/').slice(1).join('/') }) ?? notKnown(({ away }) => away.machines.size > 0 || away.tools.has('github'));
    };
    this.current = {
      version: (this.current?.version ?? 0) + 1, groups, went,
      groupOf(environmentId, threadId) {
        const ref = `${environmentId}:${threadId}`;
        const known = threads.get(ref);
        if (known !== undefined) return inList(known);
        const now = threadNow(environmentId, threadId);
        const groupId = now && (filed.named(now.title, now.place) ?? places.get(now.place ?? ''));
        return groupId && there.has(groupId) ? { groupId, workstreamId: null } : seen.has(ref) ? inList(rest) : undefined;
      },
      hasTracker: (group, tracker) => trackers[tracker].has(group),
      groupOfPlace(place) {
        const group = groupAt(place);
        return group && !there.has(group) ? null : group;
      },
    };
  }
}
