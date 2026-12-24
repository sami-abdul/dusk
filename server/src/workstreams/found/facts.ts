import type { TrackerScope } from '../../collectors/tracker-ownership.js';
import type { ThreadOrigin } from '../../config.js';
import { listContexts } from '../../contexts/service.js';
import type { MachineWork, WorkRepository, WorkThread } from '../../t3-host/work-list.js';
import type { Tracker, TrackerIssue, TrackerPullRequest, WorkPlaceKind, WorkspaceDefinition } from '../../types.js';
import type { SourceWorkstream } from '../sources.js';
import { branchStart, keyWords, nameKey, partsOf, saysTime, slugWords, withoutMoment } from './names.js';
import { atOnce, each, type Slices } from './slices.js';

export const DAY = 86_400_000;
/** What is finished and did not move for this long is no work of now. */
export const GONE_MS = 30 * DAY;

/** A row of the board, with the context that the person picked for it. */
export type BoardRow = SourceWorkstream & { contextId: string };

/** All that is known of the person's work at one moment. */
export interface WorkFacts {
  workspaces: WorkspaceDefinition[];
  /** The person wrote those. The ones of a fresh copy say nothing of their work. */
  ownWorkspaces: boolean;
  me: { names: readonly string[]; logins: readonly string[] };
  machines: readonly MachineWork[];
  board: readonly BoardRow[];
  /** The keys of the tasks that are the person's own in the Inbox. */
  mine: ReadonlySet<string>;
  /** Whether the person started a thread themself. */
  started: (thread: ThreadOrigin) => boolean;
  /** Whether the settings file keeps a title out of Dusk. */
  leftOut: (title: string) => boolean;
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
  /** The workspaces whose rows it is in, and the context that the person picked for one of them. */
  workspaces: Set<string>;
  picked: string | null;
  /** What its tracker puts before the numbers of its tasks, as `NW` in `NW-131`. */
  codes: Set<string>;
  /** Of a repository: what stands before the slash of the branches that moved lately, with those branches. */
  starts: Map<string, { text: string; branches: Set<string> }>;
  /** Of a repository: when a pull request of the person or of one of their threads last moved. */
  pulledAt: number;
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
  /** It waits on the person, and whether that is for a review. The others are their own. */
  forMe: boolean;
  review: boolean;
  /** The start of its branch, as a key of its repository's `starts`. */
  start: string | null;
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
  movedAt: number;
}

export interface Work {
  threads: Map<string, Thread>;
  places: Map<string, Place>;
  tasks: Map<string, Task>;
  pulls: Map<string, Pull>;
}

const DONE = new Set(['completed', 'cancelled']);
const timeOf = (at: string | null | undefined) => (at ? Date.parse(at) || 0 : 0);
const pullId = (url: string) => url.trim().toLowerCase().replace(/[/?#]+$/, '');
export const repositoryId = (key: string) => `repository:${key.toLowerCase()}`;
/** The keys that a branch or a title names, such as `NW-131` in `feat/nw-131-checkout`. */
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
  private readonly work: Work = { threads: new Map(), places: new Map(), tasks: new Map(), pulls: new Map() };
  private readonly byKey = new Map<string, Task[]>();

  constructor(private readonly facts: WorkFacts) {}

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
        const parent = thread.parentThreadId ?? thread.lineage?.parentThreadId;
        if (thread.from) over.set(ref, `${thread.from.environmentId}:${thread.from.threadId}`);
        else if (parent) over.set(ref, `${environmentId}:${parent}`);
      });
      yield;
    }
    // Agents get the same task again and again too, but somebody gave it to them.
    const runs = clockMade(all.filter(({ ref }) => !over.has(ref)));
    const kept = all.filter(({ ref }) => !runs.has(ref));
    yield* each(kept, (one) => this.readThread(one));
    yield* this.follow(kept, over);
    return this.work;
  }

  private place(id: string, make: () => Pick<Place, 'kind' | 'name'> & Partial<Place>): Place {
    const held = this.work.places.get(id);
    if (held) return held;
    const made: Place = {
      id, url: null, scope: null, over: new Set(), given: new Set(), workspaces: new Set(), picked: null, codes: new Set(), starts: new Map(), pulledAt: 0, ...make(),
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
    const held: Pull = this.work.pulls.get(id) ?? { id, place: at.id, shown, forMe: false, review: false, start: null, tasks: new Set(), threads: new Set() };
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
      at.workspaces.add(row.workspaceId);
      this.pull(one, at, scope === 'repository');
    }
    if (row.tracker === 'github') return;
    const { tracker } = row;
    for (const { within, ...issue } of row.issues) {
      const [at, id, name] = within ? [within.scope, within.entity.id, within.entity.name] : [scope as TrackerScope, rest.join(':'), row.title];
      const home = this.place(`${tracker}:${at}:${id}`, () => ({ kind: tracker, name, scope: at }));
      for (const over of (within ? within.parent : row.parent)?.split(', ') ?? []) home.over.add(over);
      home.workspaces.add(row.workspaceId);
      home.codes.add(issue.issueKey.replace(/-\d+$/, '').toLowerCase());
      if (row.contextId !== context) home.picked = row.contextId;
      const task = this.task(tracker, home, issue);
      for (const one of issue.pullRequests) {
        const held = this.pull(one, onHost(one));
        held.tasks.add(task.id);
        task.pulls.add(held.id);
      }
    }
  }

  private task(tracker: Tracker, home: Place, issue: TrackerIssue): Task {
    const id = `${tracker}:${issue.id}`;
    const known = this.work.tasks.get(id);
    if (known) return known;
    const { mine, me } = this.facts;
    const task: Task = {
      id, tracker, place: home.id, issue, words: keyWords(issue.title), area: nameKey(partsOf(issue.title).area ?? ''), open: !DONE.has(issue.stateGroup), pulls: new Set(),
      mine: mine.has(issue.issueKey) || (issue.assigneeName !== null && ['You', ...me.names].includes(issue.assigneeName)),
    };
    this.work.tasks.set(id, task);
    const key = issue.issueKey.toUpperCase();
    this.byKey.set(key, [...(this.byKey.get(key) ?? []), task]);
    return task;
  }

  /** The place of each project of a machine: its repository, or the project itself. */
  private homesOf({ environmentId, projects }: MachineWork): Map<string, string> {
    return new Map(projects.map((project) => {
      const at = project.repository ? this.repository(project.repository)
        : this.place(`t3_project:${environmentId}:${project.id}`, () => ({ kind: 't3_project', name: project.title }));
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
      spanMs: created ? Math.max(0, said - created) : 0, movedAt: moved,
    };
    for (const [i, one] of thread.pulls.entries()) {
      const place = this.repository(one.repository);
      place.pulledAt = Math.max(place.pulledAt, pulls[i].moved);
      const begins = this.keepStart(place, pulls[i].start, pulls[i].moved);
      if (!one.open && !this.work.pulls.has(pulls[i].id)) continue;
      const held = this.pull({ repository: place.name, number: one.number, title: one.title ?? `#${one.number}`, url: one.url, reviewers: [], pills: [{ kind: 'open', label: 'PR open' }] }, place);
      held.threads.add(ref);
      held.start ??= begins;
      kept.pulls.add(held.id);
      for (const task of this.tasksOf(pulls[i].keys)) held.tasks.add(task.id);
      for (const task of held.tasks) {
        kept.tasks.add(task);
        this.work.tasks.get(task)?.pulls.add(held.id);
      }
    }
    for (const task of this.tasksOf(keys)) kept.tasks.add(task.id);
    this.work.threads.set(ref, kept);
  }

  private tasksOf(keys: readonly string[]): Task[] {
    return keys.flatMap((key) => this.byKey.get(key) ?? []);
  }

  /** Keeps the start of a branch that somebody worked in lately. */
  private keepStart(at: Place, start: Start | null, moved: number): string | null {
    if (!start) return null;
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
    // A thread that an agent started is the person's too once they write in it, unless it works for one of theirs.
    const wrote = all.filter((one) => !threads.get(one.ref)!.own && lineOf(one.thread).said > this.facts.now - GONE_MS && !leaderOf(one));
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
