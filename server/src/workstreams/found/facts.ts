import { pullBuild } from '@dusk/shared/types';
import { TRACKER_SCOPES, type TrackerScope } from '../../collectors/tracker-ownership.js';
import type { ThreadOrigin } from '../../config.js';
import { listContexts } from '../../contexts/service.js';
import type { MachineWork, WorkProject, WorkPull, WorkRepository, WorkThread } from '../../t3-host/work-list.js';
import type { Tracker, TrackerIssue, TrackerPullRequest, WorkPlaceKind, WorkspaceDefinition } from '../../types.js';
import type { SourceWorkstream } from '../sources.js';
import { Groups } from './groups.js';
import { branchStart, keyWords, nameKey, partsOf, saysTime, slugWords, withoutMoment } from './names.js';
import { atOnce, each, type Slices } from './slices.js';

export const DAY = 86_400_000;
/** So many times names no accident. */
const OFTEN = 3;
/** What is finished and did not move for this long is no work of now. */
export const GONE_MS = 30 * DAY;

/** A row of the board, with the context that the person picked for it. */
export type BoardRow = SourceWorkstream & { contextId: string };

/** All that is known of the person's work at one moment. */
export interface WorkFacts {
  workspaces: WorkspaceDefinition[];
  /** The person wrote those. The ones of a fresh copy say nothing of their work. */
  ownWorkspaces: boolean;
  /** `isUnsure` while GitHub was never asked for the login. The owner of any repository can be the person then. */
  me: { names: readonly string[]; logins: readonly string[]; isUnsure?: boolean };
  machines: readonly MachineWork[];
  board: readonly BoardRow[];
  /** The keys of the tasks that are the person's own in the Inbox. */
  mine: ReadonlySet<string>;
  /** Whether the person started a thread themself. */
  started: (thread: ThreadOrigin) => boolean;
  /** Whether the settings file keeps a title out of Dusk. */
  leftOut: (title: string) => boolean;
  /** The keys of the groups that the person hid. */
  hidden: ReadonlySet<string>;
  now: number;
}

/** A repository, a tracker project or a T3 project without a repository. */
export interface Place {
  id: string;
  kind: WorkPlaceKind;
  /** As its own tool shows it. */
  name: string;
  url: string | null;
  scope: TrackerScope | null;
  /** What it stands under in its tracker: an initiative, a team or a project. */
  over: Set<string>;
  /** The names that the person gave to T3 projects of this repository. */
  given: Set<string>;
  /** The workspaces whose rows it is in, each with the place of that kind of row in `TRACKER_SCOPES`, and the context that the person picked for one of them. */
  workspaces: Map<string, number>;
  picked: string | null;
  /**
   * The group that this choice or the settings file gives it. Of a repository also the group that all the others of
   * its owner are known to be in. A word in its name only hints at a group, and is not in here.
   */
  setting: string | null;
  /** What its tracker puts before the numbers of its tasks, as `NW` in `NW-131`. */
  codes: Set<string>;
  /** Of a repository: what stands before the slash of the branches that moved lately, with those branches. */
  starts: Map<string, { text: string; branches: Set<string> }>;
  /** Of a repository: when a pull request of the person or of one of their threads last moved. */
  pulledAt: number;
  /** Of a repository: the projects whose tasks its threads and pull requests name, open or not, and how often. */
  serves: Map<string, number>;
}

export interface Task {
  id: string;
  tracker: Tracker;
  place: string;
  issue: TrackerIssue;
  /** The words of its title, and the name before the colon of it. */
  words: readonly string[];
  area: string;
  open: boolean;
  mine: boolean;
  pulls: Set<string>;
}

export interface Pull {
  id: string;
  /** The repository's place. */
  place: string;
  shown: TrackerPullRequest;
  linkedTasks?: Set<string>;
  /** It waits on the person, and whether that is for a review. The others are their own. */
  forMe: boolean;
  review: boolean;
  /** The start of its branch, as a key of its repository's `starts`. */
  start: string | null;
  /** When it last moved, as far as one of the threads knows. GitHub's own list has no time, and then it is 0. */
  movedAt: number;
  tasks: Set<string>;
  threads: Set<string>;
}

export interface Thread extends Pick<WorkThread, 'title' | 'group' | 'pinned' | 'settled' | 'running'> {
  ref: string;
  /** The person started it, or writes in it. The others are at work for them. */
  own: boolean;
  /** An agent started it, and the person took it up. Its title is the agent's. */
  handed: boolean;
  place: string | null;
  /** The person's own thread that this one works for. */
  leader: string | null;
  followers: number;
  start: string | null;
  tasks: Set<string>;
  pulls: Set<string>;
  /** How long the person kept coming back to it. */
  spanMs: number;
  /** When the person last wrote in it. It is 0 when T3 does not say that it was them. */
  wroteAt: number;
  madeAt: number;
  movedAt: number;
}

export interface Work {
  threads: Map<string, Thread>;
  places: Map<string, Place>;
  tasks: Map<string, Task>;
  pulls: Map<string, Pull>;
  /** Those that were merged or closed. No rule goes by them: they only follow their repository, branch, thread or task into a workstream that is there. */
  over: Map<string, Pull>;
  /** The tasks that a text names by their keys, in the order of the text, for something in this place. */
  namedIn: (text: string, place: string | null) => readonly Task[];
  /** The groups that the settings file keeps apart from all others. */
  apart: ReadonlySet<string>;
}

/**
 * Whether something in this place can be in a workstream of that group. Nothing crosses the border of a group
 * that is kept apart, when the settings file or the person says whose the place is.
 */
export function mayHold({ places, apart }: Pick<Work, 'places' | 'apart'>, group: string | null | undefined, place: string | null): boolean {
  const setting = places.get(place ?? '')?.setting;
  return !group || !setting || group === setting || !(apart.has(group) || apart.has(setting));
}

const DONE = new Set(['completed', 'cancelled']);
const timeOf = (at: string | null | undefined) => (at ? Date.parse(at) || 0 : 0);
export const pullId = (url: string) => pullBuild(url.trim());
export const newPull = (shown: TrackerPullRequest, place: string): Pull =>
  ({ id: pullId(shown.url), place, shown, forMe: false, review: false, start: null, movedAt: 0, tasks: new Set(), threads: new Set() });
/** A pull request as T3 knows it, in the shape of those that GitHub lists. */
export const shownFrom = ({ number, title, url }: WorkPull, repository: string): TrackerPullRequest =>
  ({ repository, number, title: title ?? `#${number}`, url, reviewers: [], pills: [{ kind: 'open', label: 'PR open' }] });
export const repositoryId = (key: string) => `repository:${key.toLowerCase()}`;
/** The thread that gave this one its task, on this machine or on another one. */
export function overOf(environmentId: string, { from, parentThreadId, lineage }: Pick<WorkThread, 'from' | 'parentThreadId' | 'lineage'>): string | null {
  const parent = parentThreadId ?? lineage?.parentThreadId;
  return from ? `${from.environmentId}:${from.threadId}` : parent ? `${environmentId}:${parent}` : null;
}
/** The place of a T3 project: its repository, or the project itself. */
export const projectPlace = (environmentId: string, { id, repository }: Pick<WorkProject, 'id' | 'repository'>) =>
  (repository ? repositoryId(repository.key) : `t3_project:${environmentId}:${id}`);
const letters = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
/** Whether a text is the person's name or account, however it is written. */
export const isMe = (text: string, { logins, names }: WorkFacts['me']) => [...logins, ...names].some((one) => letters(one) === letters(text));
/** The owner of a repository, unless it is the person's own account. */
export function ownerOf({ name }: Pick<Place, 'name'>, me: WorkFacts['me']): string | null {
  const owner = name.split('/').slice(0, -1).join('/');
  return owner && !isMe(owner, me) ? owner : null;
}
export function trackerTask({ mine, me }: WorkFacts, tracker: Tracker, place: string, issue: TrackerIssue): Task {
  const id = `${tracker}:${issue.id}`;
  return {
    id, tracker, place, issue, words: keyWords(issue.title), area: nameKey(partsOf(issue.title).area ?? ''), open: !DONE.has(issue.stateGroup), pulls: new Set(),
    // Plane names everybody who works on it, with commas between them.
    mine: mine.has(issue.issueKey) || (issue.assigneeName !== null && [issue.assigneeName, ...issue.assigneeName.split(', ')].some((name) => name === 'You' || me.names.includes(name))),
  };
}

const keysIn = (text: string) => text.toUpperCase().match(/(?<![A-Z0-9])[A-Z0-9]+-\d+(?![A-Z0-9])/g) ?? [];

/** The start of a branch, and the key that finds it again. */
interface Start { key: string; text: string; branch: string }
function startOf(branch: string | null): Start | null {
  const text = branchStart(branch);
  return text ? { key: nameKey(slugWords(text).join(' ')), text, branch: branch! } : null;
}

/** What a thread's line says once it is read. T3 sends a new line for each change, so an old one never says another thing. */
interface Line {
  created: number;
  said: number;
  moved: number;
  keys: string[];
  /** Its title without a time, a date or a number. */
  stem: string;
  start: Start | null;
  pulls: { id: string; moved: number; keys: string[]; start: Start | null }[];
}
const lines = new WeakMap<WorkThread, Line>();
function lineOf(thread: WorkThread): Line {
  const known = lines.get(thread);
  if (known) return known;
  const [created, said] = [timeOf(thread.createdAt), timeOf(thread.saidAt)];
  const moved = Math.max(created, said, timeOf(thread.ranAt));
  const line: Line = {
    created, said, moved, stem: withoutMoment(thread.title), start: startOf(thread.branch),
    keys: [thread.title, thread.branch ?? '', ...thread.issues.map(({ key }) => key)].flatMap(keysIn),
    // T3 looks at pull requests now and then. One that it never saw is as old as the work of its thread.
    pulls: thread.pulls.map(({ url, movedAt, title, branch }) => ({ id: pullId(url), moved: timeOf(movedAt) || moved, keys: keysIn(`${title ?? ''}\n${branch ?? ''}`), start: startOf(branch) })),
  };
  lines.set(thread, line);
  return line;
}

/** A thread with the machine and the project that it is in. */
interface Placed { ref: string; environmentId: string; home: string | null; thread: WorkThread }

/** Threads that a clock starts. They have one title with another time or date, or the same one again and again. */
function clockMade(threads: readonly Placed[]): Set<string> {
  const stems = Map.groupBy(threads, ({ home, environmentId, thread }) => `${home ?? environmentId}\n${lineOf(thread).stem}`);
  return new Set([...stems.values()].filter((all) => {
    const titles = new Set(all.map(({ thread }) => thread.title.trim())).size;
    return titles > 1 ? all.every(({ thread }) => saysTime(thread.title)) : all.length > 2;
  }).flatMap((all) => all.map(({ ref }) => ref)));
}

/** Puts what the machines and the tools say into one table each, and ties what names one another. */
class Gathering {
  private readonly groups: Groups;
  private readonly work: Work;
  private readonly byKey = new Map<string, Task[]>();

  constructor(private readonly facts: WorkFacts) {
    this.groups = new Groups(facts);
    this.work = {
      threads: new Map(), places: new Map(), tasks: new Map(), pulls: new Map(), over: new Map(), apart: this.groups.apart,
      namedIn: (text, place) => this.tasksOf(keysIn(text), this.work.places.get(place ?? '')),
    };
  }

  *run(): Slices<Work> {
    const contexts = new Map(listContexts(this.facts.workspaces).flatMap(({ id, workspaceIds }) => workspaceIds.map((ws) => [ws, id] as const)));
    yield* each(this.facts.board, (row) => this.readRow(row, contexts.get(row.workspaceId) ?? row.workspaceId), 1);
    const all: Placed[] = [];
    /** The thread over each one that somebody handed its task. */
    const over = new Map<string, string>();
    for (const machine of this.facts.machines) {
      const homes = this.homesOf(machine);
      const { environmentId } = machine;
      yield* each(machine.threads, (thread) => {
        if (this.facts.leftOut(thread.title)) return;
        const ref = `${environmentId}:${thread.id}`;
        lineOf(thread);
        all.push({ thread, environmentId, ref, home: homes.get(thread.projectId ?? '') ?? null });
        const by = overOf(environmentId, thread);
        if (by) over.set(ref, by);
      });
      yield;
    }
    // Agents get the same task again and again too, but somebody gave it to them. Where the person wrote or put a pin, no clock did it.
    const runs = clockMade(all.filter(({ ref, thread }) => !over.has(ref) && !thread.wrote && !thread.pinned));
    const kept = all.filter(({ ref }) => !runs.has(ref));
    yield* each(kept, (one) => this.readThread(one));
    yield* this.follow(kept, over);
    for (const place of this.work.places.values()) place.setting = this.groups.setting(place);
    this.learnOwners();
    return this.work;
  }

  /**
   * Learns whose repositories an owner has when the settings file does not say it: most of them are claimed for a
   * group or begin with its name, or their work names the tasks of that group again and again, and of no other.
   */
  private learnOwners() {
    const repositories = [...this.work.places.values()].filter(({ kind }) => kind === 'repository');
    for (const [owner, places] of Map.groupBy(repositories, (place) => ownerOf(place, this.facts.me))) {
      if (!owner) continue;
      const begins = places.map(({ setting, name }) => setting ?? this.groups.before(slugWords(name.split('/').at(-1)!).map(nameKey))?.key);
      const served = places.flatMap(({ serves }) => [...serves]).flatMap(([id, times]) => Array.from({ length: times }, () => this.work.places.get(id)!.setting));
      const group = begins.find((key) => key && begins.filter((one) => one === key).length * 2 > places.length)
        ?? (served.length >= OFTEN && new Set(served).size === 1 ? served[0] : null);
      for (const place of places) place.setting ??= group;
    }
  }

  private place(id: string, make: () => Pick<Place, 'kind' | 'name'> & Partial<Place>): Place {
    const held = this.work.places.get(id);
    if (held) return held;
    const made: Place = {
      id, url: null, scope: null, over: new Set(), given: new Set(), workspaces: new Map(), picked: null, setting: null, codes: new Set(), starts: new Map(), pulledAt: 0,
      serves: new Map(), ...make(),
    };
    this.work.places.set(id, made);
    return made;
  }

  private repository({ key, name, url }: WorkRepository): Place {
    const at = this.place(repositoryId(key), () => ({ kind: 'repository', name, url: url ?? `https://${key}` }));
    at.url ??= url;
    return at;
  }

  private pull(shown: TrackerPullRequest, at: Place, forMe = false): Pull {
    const id = pullId(shown.url);
    const held = this.work.pulls.get(id) ?? newPull(shown, at.id);
    held.review ||= shown.pills.some(({ kind }) => kind === 'review_by_you');
    held.forMe ||= forMe || held.review;
    // GitHub's own list of what waits on the person holds open ones only, and no time.
    if (forMe && !held.review) at.pulledAt = this.facts.now;
    this.work.pulls.set(id, held);
    return held;
  }

  private readRow(row: BoardRow, context: string) {
    const [scope, ...rest] = row.id.slice(row.workspaceId.length + row.tracker.length + 2).split(':');
    const onHost = (one: TrackerPullRequest) => this.repository({ key: `${new URL(one.url).host}/${one.repository}`, name: one.repository, url: null });
    for (const one of row.unmatchedPrs) {
      const at = onHost(one);
      at.workspaces.set(row.workspaceId, 0);
      this.pull(one, at, scope === 'repository');
    }
    if (row.tracker === 'github') return;
    const { tracker } = row;
    const rank = TRACKER_SCOPES[tracker].indexOf(scope as TrackerScope);
    for (const { within, ...issue } of row.issues) {
      const [at, id, name] = within ? [within.scope, within.entity.id, within.entity.name] : [scope as TrackerScope, rest.join(':'), row.title];
      const home = this.place(`${tracker}:${at}:${id}`, () => ({ kind: tracker, name, scope: at }));
      for (const over of (within ? within.parent : row.parent)?.split(', ') ?? []) home.over.add(over);
      home.workspaces.set(row.workspaceId, Math.min(rank, home.workspaces.get(row.workspaceId) ?? rank));
      home.codes.add(issue.issueKey.replace(/-\d+$/, '').toLowerCase());
      if (row.contextId !== context) home.picked = row.contextId;
      const task = this.task(tracker, home, issue);
      for (const one of issue.pullRequests) {
        const at = onHost(one);
        const held = this.pull(one, at);
        (held.linkedTasks ??= new Set()).add(task.id);
        held.tasks.add(task.id);
        task.pulls.add(held.id);
        this.serve(at, [task]);
      }
    }
  }

  private task(tracker: Tracker, home: Place, issue: TrackerIssue): Task {
    const id = `${tracker}:${issue.id}`;
    const known = this.work.tasks.get(id);
    if (known) return known;
    const task = trackerTask(this.facts, tracker, home.id, issue);
    this.work.tasks.set(id, task);
    const key = issue.issueKey.toUpperCase();
    this.byKey.set(key, [...(this.byKey.get(key) ?? []), task]);
    return task;
  }

  /** The place of each project of a machine: its repository, or the project itself. */
  private homesOf({ environmentId, projects }: MachineWork): Map<string, string> {
    return new Map(projects.map((project) => {
      const at = project.repository ? this.repository(project.repository)
        : this.place(projectPlace(environmentId, project), () => ({ kind: 't3_project', name: project.title }));
      if (project.named && project.title) at.given.add(project.title);
      return [project.id, at.id];
    }));
  }

  private readThread({ ref, home, thread }: Placed) {
    const { created, said, moved, keys, start, pulls } = lineOf(thread);
    const at = this.work.places.get(home ?? '');
    const kept: Thread = {
      ref, title: thread.title, group: thread.group, pinned: thread.pinned, settled: thread.settled, running: thread.running, place: home,
      own: this.facts.started(thread) && (thread.source === null || thread.source === 'web' || thread.source === 'mobile'),
      handed: false, leader: null, followers: 0, start: at?.kind === 'repository' ? this.keepStart(at, start, moved) : null, tasks: new Set(), pulls: new Set(),
      spanMs: created ? Math.max(0, said - created) : 0, wroteAt: thread.wrote ? said : 0, madeAt: created, movedAt: moved,
    };
    for (const [i, one] of thread.pulls.entries()) {
      const { id, moved: pullMoved, start } = pulls[i];
      const isOver = !one.open && !this.work.pulls.has(id);
      const home = repositoryId(one.repository.key);
      const place = isOver ? this.work.places.get(home) : this.repository(one.repository);
      const named = this.tasksOf(pulls[i].keys, place);
      const shown = shownFrom(one, one.repository.name);
      const held = isOver ? this.work.over.get(id) ?? newPull(shown, home) : this.pull(shown, place!);
      if (!isOver && place) {
        place.pulledAt = Math.max(place.pulledAt, pullMoved);
        this.serve(place, named);
        held.start ??= this.keepStart(place, start, pullMoved);
      } else {
        held.start ??= start?.key ?? null;
        // A hidden group still owns its finished tasks after its last repository goes quiet.
        if (place && this.facts.hidden.size) this.serve(place, named.filter(({ open }) => !open));
      }
      held.threads.add(ref);
      held.movedAt = Math.max(held.movedAt, pullMoved);
      for (const task of named) held.tasks.add(task.id);
      if (isOver) {
        this.work.over.set(id, held);
        continue;
      }
      kept.pulls.add(held.id);
      for (const task of held.tasks) {
        kept.tasks.add(task);
        this.work.tasks.get(task)?.pulls.add(held.id);
      }
    }
    const named = this.tasksOf(keys, at);
    for (const task of named) kept.tasks.add(task.id);
    if (at?.kind === 'repository') this.serve(at, named);
    this.work.threads.set(ref, kept);
  }

  private serve(at: Place, tasks: readonly Task[]) {
    for (const { place } of tasks) at.serves.set(place, (at.serves.get(place) ?? 0) + 1);
  }

  /**
   * The tasks that these keys name in a repository. Two trackers can each have an `APP-12`. Then it is the one of the
   * repository's group, and none when the settings file does not say whose the repository is.
   */
  private tasksOf(keys: readonly string[], at: Place | undefined): Task[] {
    return keys.flatMap((key) => {
      const all = this.byKey.get(key) ?? [];
      if (all.length < 2) return all;
      const group = at ? this.groups.setting(at) : null;
      return group ? all.filter(({ place }) => this.groups.setting(this.work.places.get(place)!) === group) : [];
    });
  }

  /** Keeps the start of a branch that somebody worked in lately. Trackers put the person's name there, and that says nothing of the work. */
  private keepStart(at: Place, start: Start | null, moved: number): string | null {
    if (!start || isMe(start.text, this.facts.me)) return null;
    if (moved > this.facts.now - GONE_MS) {
      const held = at.starts.get(start.key) ?? { text: start.text, branches: new Set() };
      at.starts.set(start.key, held);
      held.branches.add(start.branch);
    }
    return start.key;
  }

  /** Finds the person's own thread that each other one works for. */
  private *follow(all: readonly Placed[], over: ReadonlyMap<string, string>): Slices<void> {
    const { threads } = this.work;
    const leaderOf = ({ ref, environmentId, thread }: Placed) => {
      let at = over.get(ref);
      for (const seen = new Set<string>(); at && !seen.has(at) && !threads.get(at)?.own; at = over.get(at)) seen.add(at);
      // T3 leaves out idle subagents. Those that they started still name the thread at the top.
      return [at, `${environmentId}:${thread.rootThreadId}`].map((one) => threads.get(one ?? '')).find((one) => one?.own && one.ref !== ref);
    };
    // A thread that an agent started is the person's too once they write in it, unless it works for one of theirs. One that
    // is closed leads nothing any more, so where they went on after it, as in a fork, is their own.
    const wrote = all.filter((one) => !threads.get(one.ref)!.own && lineOf(one.thread).said > this.facts.now - GONE_MS && leaderOf(one)?.settled !== false);
    for (const { ref } of wrote) Object.assign(threads.get(ref)!, { own: true, handed: true });
    yield* each(all, (one) => {
      const thread = threads.get(one.ref)!;
      const leader = thread.own ? undefined : leaderOf(one);
      if (!leader) return;
      thread.leader = leader.ref;
      leader.followers++;
    }, 200);
  }
}

export const gathering = (facts: WorkFacts): Slices<Work> => new Gathering(facts).run();
export const gather = (facts: WorkFacts): Work => atOnce(gathering(facts));
