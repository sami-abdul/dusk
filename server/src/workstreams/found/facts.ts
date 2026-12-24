import type { TrackerGroup, TrackerScope } from '../../collectors/tracker-ownership.js';
import type { ThreadOrigin } from '../../config.js';
import { listContexts } from '../../contexts/service.js';
import type { MachineWork, WorkRepository, WorkThread } from '../../t3-host/work-list.js';
import type {
  Tracker, TrackerIssue, TrackerPullRequest, TrackerWorkstream, WorkPlaceKind, WorkspaceDefinition,
} from '../../types.js';
import { branchStart, keyWords, nameKey, partsOf, saysTime, slugWords, withoutMoment } from './names.js';

export const DAY = 86_400_000;
/** What is finished and did not move for this long is no work of now. */
export const GONE_MS = 30 * DAY;

/** A row of the board. `groups` says where an issue stands in its tracker when a workspace claims it by something wider. */
export interface BoardRow extends Omit<TrackerWorkstream, 'issues' | 'contextLabel'> {
  issues: (TrackerIssue & { groups?: readonly TrackerGroup[] })[];
}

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
const timeOf = (at: string | null | undefined) => (at && Number.isFinite(Date.parse(at)) ? Date.parse(at) : 0);
const pullId = (url: string) => url.trim().toLowerCase().replace(/[/?#]+$/, '');
const startKey = (text: string) => nameKey(slugWords(text).join(' '));
export const repositoryId = (key: string) => `repository:${key.toLowerCase()}`;
/** The keys that a branch or a title names, such as `NW-131` in `feat/nw-131-checkout`. */
const keysIn = (text: string) => text.toUpperCase().match(/(?<![A-Z0-9])[A-Z0-9]+-\d+(?![A-Z0-9])/g) ?? [];

/** Threads that a clock starts. They have one title with another time or date, or the same one again and again. */
function clockMade(threads: readonly { ref: string; where: string; title: string }[]): Set<string> {
  const stems = new Map<string, typeof threads[number][]>();
  for (const thread of threads) {
    const stem = `${thread.where}\n${withoutMoment(thread.title)}`;
    stems.set(stem, [...(stems.get(stem) ?? []), thread]);
  }
  return new Set([...stems.values()].filter((all) => {
    const titles = new Set(all.map(({ title }) => title.trim())).size;
    return titles > 1 ? all.every(({ title }) => saysTime(title)) : all.length > 2;
  }).flatMap((all) => all.map(({ ref }) => ref)));
}

/** Puts what the machines and the tools say into one table each, and ties what names one another. */
export function gather(facts: WorkFacts): Work {
  const work: Work = { threads: new Map(), places: new Map(), tasks: new Map(), pulls: new Map() };
  const { places, tasks, pulls, threads } = work;
  const byKey = new Map<string, Task[]>();
  const place = (id: string, make: () => Pick<Place, 'kind' | 'name'> & Partial<Place>) => {
    const held = places.get(id);
    if (held) return held;
    const made: Place = {
      id, url: null, scope: null, over: new Set(), given: new Set(), workspaces: new Set(), picked: null, codes: new Set(), starts: new Map(), pulledAt: 0, ...make(),
    };
    places.set(id, made);
    return made;
  };
  const repository = ({ key, name, url }: WorkRepository) => {
    const at = place(repositoryId(key), () => ({ kind: 'repository', name, url: url ?? `https://${key}` }));
    at.url ??= url;
    return at;
  };
  const pull = (shown: TrackerPullRequest, at: Place, forMe = false) => {
    const id = pullId(shown.url);
    const held: Pull = pulls.get(id) ?? { id, place: at.id, shown, forMe: false, review: false, start: null, tasks: new Set(), threads: new Set() };
    held.review ||= shown.pills.some(({ kind }) => kind === 'review_by_you');
    held.forMe ||= forMe || held.review;
    // GitHub's own list of what waits on the person holds open ones only, and no time.
    if (forMe && !held.review) at.pulledAt = facts.now;
    pulls.set(id, held);
    return held;
  };
  /** Keeps the start of a branch that somebody worked in lately. */
  const starting = (at: Place | undefined, branch: string | null, movedAt: number) => {
    const text = at?.kind === 'repository' ? branchStart(branch) : null;
    if (!text) return null;
    const key = startKey(text);
    if (movedAt > facts.now - GONE_MS) {
      const start = at!.starts.get(key) ?? { text, branches: new Set() };
      at!.starts.set(key, start);
      start.branches.add(branch!);
    }
    return key;
  };

  const contextOf = new Map(listContexts(facts.workspaces).flatMap(({ id, workspaceIds }) => workspaceIds.map((ws) => [ws, id] as const)));
  for (const row of facts.board) {
    const [scope, ...rest] = row.id.slice(row.workspaceId.length + row.tracker.length + 2).split(':');
    const onHost = (one: TrackerPullRequest) =>
      repository({ key: `${new URL(one.url).host}/${one.repository}`, name: one.repository, url: null });
    for (const one of row.unmatchedPrs) onHost(one).workspaces.add(row.workspaceId) && pull(one, onHost(one), scope === 'repository');
    if (row.tracker === 'github') continue;
    const { tracker } = row;
    for (const { groups = [], ...issue } of row.issues) {
      // A workspace can claim a whole team or an initiative. The project still says what the work is.
      const project = scope === 'linearTeams' || scope === 'linearInitiatives' ? groups.find((group) => group.scope === 'linearProjects') : undefined;
      const [at, id, name] = project ? [project.scope, project.entity.id, project.entity.name] : [scope as TrackerScope, rest.join(':'), row.title];
      const home = place(`${tracker}:${at}:${id}`, () => ({ kind: tracker, name, scope: at }));
      for (const over of [...groups.filter((group) => group.scope !== at).map((group) => group.entity.name), ...(project ? [] : row.parent?.split(', ') ?? [])]) home.over.add(over);
      home.workspaces.add(row.workspaceId);
      if (row.contextId !== (contextOf.get(row.workspaceId) ?? row.workspaceId)) home.picked = row.contextId;
      const known = `${tracker}:${issue.id}`;
      const task: Task = tasks.get(known) ?? {
        id: known, tracker, place: home.id, issue, words: keyWords(issue.title), area: nameKey(partsOf(issue.title).area ?? ''), open: !DONE.has(issue.stateGroup), pulls: new Set(),
        mine: facts.mine.has(issue.issueKey) || (issue.assigneeName !== null && ['You', ...facts.me.names].includes(issue.assigneeName)),
      };
      if (!tasks.has(known)) byKey.set(issue.issueKey.toUpperCase(), [...(byKey.get(issue.issueKey.toUpperCase()) ?? []), task]);
      tasks.set(known, task);
      home.codes.add(issue.issueKey.replace(/-\d+$/, '').toLowerCase());
      for (const one of issue.pullRequests) {
        const held = pull(one, onHost(one));
        held.tasks.add(known);
        task.pulls.add(held.id);
      }
    }
  }

  const all = facts.machines.flatMap(({ environmentId, projects, threads: list }) => {
    const homes = new Map(projects.map((project) => {
      const at = project.repository ? repository(project.repository)
        : place(`t3_project:${environmentId}:${project.id}`, () => ({ kind: 't3_project', name: project.title }));
      if (project.named && project.title) at.given.add(project.title);
      return [project.id, at.id];
    }));
    return list.filter(({ title }) => !facts.leftOut(title))
      .map((thread) => ({ thread, environmentId, ref: `${environmentId}:${thread.id}`, home: homes.get(thread.projectId ?? '') ?? null }));
  });
  const over = new Map(all.flatMap(({ ref, environmentId, thread }) => {
    const parent = thread.parentThreadId ?? thread.lineage?.parentThreadId;
    return thread.from ? [[ref, `${thread.from.environmentId}:${thread.from.threadId}`]] : parent ? [[ref, `${environmentId}:${parent}`]] : [];
  }));
  // Agents get the same task again and again too, but somebody gave it to them.
  const runs = clockMade(all.filter(({ ref }) => !over.has(ref)).map(({ ref, home, environmentId, thread }) => ({ ref, where: home ?? environmentId, title: thread.title })));
  for (const { ref, home, thread } of all) {
    if (runs.has(ref)) continue;
    const [created, said, ran] = [timeOf(thread.createdAt), timeOf(thread.saidAt), timeOf(thread.ranAt)];
    const movedAt = Math.max(created, said, ran);
    const kept: Thread = {
      ref, title: thread.title, group: thread.group, pinned: thread.pinned, settled: thread.settled, running: thread.running, place: home,
      own: facts.started(thread) && (thread.source === null || thread.source === 'web' || thread.source === 'mobile'),
      handed: false, leader: null, followers: 0, start: starting(places.get(home ?? ''), thread.branch, movedAt), tasks: new Set(), pulls: new Set(),
      spanMs: created ? Math.max(0, said - created) : 0, movedAt,
    };
    const named = [thread.title, thread.branch ?? '', ...thread.issues.map(({ key }) => key)];
    for (const one of thread.pulls) {
      const at = repository(one.repository);
      // T3 looks at pull requests now and then. One that it never saw is as old as the work of its thread.
      const pulledAt = timeOf(one.movedAt) || movedAt;
      at.pulledAt = Math.max(at.pulledAt, pulledAt);
      const start = starting(at, one.branch, pulledAt);
      if (!one.open && !pulls.has(pullId(one.url))) continue;
      const held = pull({ repository: at.name, number: one.number, title: one.title ?? `#${one.number}`, url: one.url, reviewers: [], pills: [{ kind: 'open', label: 'PR open' }] }, at);
      held.threads.add(ref);
      held.start ??= start;
      kept.pulls.add(held.id);
      for (const task of keysIn(`${one.title ?? ''}\n${one.branch ?? ''}`).flatMap((key) => byKey.get(key) ?? [])) held.tasks.add(task.id);
      for (const task of held.tasks) {
        kept.tasks.add(task);
        tasks.get(task)?.pulls.add(held.id);
      }
    }
    for (const task of named.flatMap(keysIn).flatMap((key) => byKey.get(key) ?? [])) kept.tasks.add(task.id);
    threads.set(ref, kept);
  }
  const root = new Map(all.map(({ ref, environmentId, thread }) => [ref, `${environmentId}:${thread.rootThreadId}`]));
  /** The person's own thread that one works for. T3 leaves out idle subagents, and those that they started still name the thread at the top. */
  const leaderOf = (ref: string) => {
    let at = over.get(ref);
    for (const seen = new Set<string>(); at && !seen.has(at) && !threads.get(at)?.own; at = over.get(at)) seen.add(at);
    return [at, root.get(ref)].map((one) => threads.get(one ?? '')).find((one) => one?.own && one.ref !== ref);
  };
  // A thread that an agent started is the person's too once they write in it, unless it works for one of theirs.
  const wrote = all.filter(({ ref, thread }) => threads.get(ref)?.own === false && timeOf(thread.saidAt) > facts.now - GONE_MS && !leaderOf(ref));
  for (const { ref } of wrote) Object.assign(threads.get(ref)!, { own: true, handed: true });
  for (const thread of threads.values()) {
    const leader = thread.own ? undefined : leaderOf(thread.ref);
    if (!leader) continue;
    thread.leader = leader.ref;
    leader.followers++;
  }
  return work;
}
