import { WORK_BUILD_STAGES } from '@dusk/shared';
import { capital, sinceWords, whenWords } from './comms-words';
import type {
  FoundTask, FoundWorkstream, FoundWorkstreamDetail, WorkAgent, WorkBuild, WorkBuildCounts, WorkHold, WorkProgress, WorkReview, WorkstreamWait,
} from './types';
import { isOpenTask } from './workstreams-list';
import { counted, TOOL_NAMES } from './workstreams-words';

/**
 * What is being built in a workstream: in which order it stands in the panel, and in which words. A build is a pull
 * request with the threads that work on it, or a thread at work that has none yet. The page never says "build", because
 * a stranger thinks of a compiler: each line says what it is by its title and how it stands.
 */

// ---- How far it is ----

/** What a bar says in words, what counts most first: "7 of 12 done", "2 in review", "1 in progress". */
export const progressParts = ({ all, done, review, moving }: WorkProgress) =>
  [`${done} of ${all} done`, review > 0 && `${review} in review`, moving > 0 && `${moving} in progress`].filter((part) => part !== false);
export const progressWords = (progress: WorkProgress) => progressParts(progress).join(', ');

const openIn = ({ landed, ...open }: WorkBuildCounts) => Object.values(open).reduce((sum, n) => sum + n, 0);
const trackerOf = ({ places }: Pick<FoundWorkstream, 'places'>) => places.find(({ kind }) => kind === 'linear' || kind === 'plane')?.kind as 'linear' | 'plane' | undefined;

/**
 * What stands in the place of a bar, and why there is none. A tracker that gave only a part of its tasks would make a
 * wrong bar, and without one nobody counts how much there is to do. Null where nothing at all is open or merged.
 */
export function noBarWords(row: Pick<FoundWorkstream, 'places' | 'counts' | 'stages'>): { short: string; long: string } | null {
  const tracker = trackerOf(row);
  const { tasks } = row.counts;
  if (tracker && tasks > 0) {
    const { [tracker]: tool } = TOOL_NAMES;
    return {
      short: counted(tasks, 'open task'),
      long: `${tasks === 1 ? 'One task is' : `${tasks} tasks are`} open. ${tool} did not give every task, so nobody can say how far it is.`,
    };
  }
  const [open, merged] = [openIn(row.stages), row.stages.landed];
  if (open + merged === 0) return null;
  const short = [open > 0 && `${open} open`, merged > 0 && `${merged} merged`].filter(Boolean).join(', ');
  return { short, long: `${capital(short)}${merged > 0 ? ' in the last 30 days' : ''}. There is no bar, because it has no tasks in Linear or Plane.` };
}

/** What goes on in a module, the stuck ones first: "1 stuck, 2 in review, 1 running". */
export const stageWords = ({ held, review, running, ready }: WorkBuildCounts) =>
  [held > 0 && `${held} stuck`, review > 0 && `${review} in review`, running > 0 && `${running} running`, ready > 0 && `${ready} ready to merge`].filter(Boolean).join(', ');

// ---- Whose turn it is ----

/**
 * What a build waits for, in the order of the panel. `you` and `others`: somebody has to do something. `stuck`: something
 * stops it, and nobody is on it.
 */
export const BUILD_TURNS = ['you', 'stuck', 'others', 'running', 'ready', 'idle', 'landed'] as const;
export type BuildTurn = (typeof BUILD_TURNS)[number];

export function turnOf({ stage, holds }: Pick<WorkBuild, 'stage' | 'holds'>): BuildTurn {
  if (stage === 'landed') return 'landed';
  if (holds.some(({ on }) => on === 'you')) return 'you';
  if (stage === 'running' || stage === 'ready') return stage;
  // A task that is held up in the tracker makes no build "held", and still somebody has to do something
  if (holds[0]?.on) return 'others';
  return stage === 'idle' ? stage : 'stuck';
}

/** What the person has to do comes first, then what is stuck, then what others have to do, and the merged ones last. */
export const buildsInOrder = (builds: readonly WorkBuild[]): WorkBuild[] => [...builds].sort((a, b) => BUILD_TURNS.indexOf(turnOf(a)) - BUILD_TURNS.indexOf(turnOf(b)));

/** One line of the panel: a build, or something that waits and is none, such as a late task. */
export type TurnLine = { build: WorkBuild; wait?: undefined } | { wait: WorkstreamWait; build?: undefined };

/** The lines under each heading. A build stands once, in place of what waits in it. */
export function linesByTurn({ waits, builds }: Pick<FoundWorkstreamDetail, 'waits' | 'builds'>): Record<BuildTurn, TurnLine[]> {
  const lines = Object.fromEntries(BUILD_TURNS.map((turn) => [turn, []])) as unknown as Record<BuildTurn, TurnLine[]>;
  const left = new Map(builds.map((build) => [build.id, build]));
  const known = new Set(left.keys());
  for (const wait of waits) {
    if (!wait.about || !known.has(wait.about)) lines[wait.on === 'you' ? 'you' : 'others'].push({ wait });
    const build = wait.about ? left.get(wait.about) : undefined;
    if (!build) continue;
    left.delete(build.id);
    lines[turnOf(build)].push({ build });
  }
  // An answer to an agent is quicker than a review, so what no wait names stands before the others
  for (const build of [...left.values()].reverse()) lines[turnOf(build)].unshift({ build });
  return lines;
}

// ---- The words of one ----

/** What holds it back, and since when. */
export function holdWords({ kind, on, since }: WorkHold, nowMs: number): string {
  const when = since ? ` ${sinceWords(since, nowMs)}` : '';
  const whose = on === 'you' ? 'your' : `${on}'s`;
  if (kind === 'review') return on ? `Waiting on ${whose} review${when}` : 'Needs a review, and nobody is asked yet';
  if (kind === 'ask') return `Waiting for your answer${when}`;
  if (kind === 'checks') return `Tests failing${when}`;
  if (kind === 'conflict') return `Merge conflict${when}`;
  if (kind === 'changes') return `Changes asked for${when}`;
  return on ? `Waiting on ${on === 'you' ? 'you' : on}${when}` : `Its task is held up${when}`;
}

/** The same for something that waits and is no build, such as a task. Its tool only says when it last moved. */
export function waitLineWords({ on, kind, since }: WorkstreamWait, nowMs: number): string {
  if (kind === 'late' || kind === 'due') return `${kind === 'late' ? 'Was due' : 'Due'} ${whenWords(since, nowMs)}`.trim();
  const moved = since ? `, last moved ${whenWords(since, nowMs)}` : '';
  return `Waiting on ${kind === 'review' ? (on === 'you' ? 'your review' : `${on}'s review`) : on}${moved}`;
}

const names = (all: readonly string[]) => (all.length < 3 ? all.join(' and ') : `${all[0]} and ${all.length - 1} others`);

/** The heading over those whose turn it is. */
export const TURN_TITLES: Record<Exclude<BuildTurn, 'landed'>, string> = {
  you: 'Waits on you', stuck: 'Stuck', others: 'You wait for', running: 'Running now', ready: 'Ready to merge', idle: 'Nobody is on it',
};

/** Where it stands, in one line under its title. `among` is set where no heading above it says whose turn it is. */
export function buildWords(build: WorkBuild, nowMs: number, among = false): string {
  const { stage, holds, agents, reviews, checks, movedAt, landedAt } = build;
  const turn = turnOf(build);
  const approved = [...new Set(reviews.filter(({ said }) => said === 'approved').map(({ by }) => by))];
  if (turn === 'landed') {
    const seen = approved.length > 0 ? `approved by ${names(approved)}` : reviews.some(({ said }) => said === 'rounds') && 'reviewed by an agent';
    return [`Merged ${whenWords(landedAt, nowMs)}`.trim(), seen].filter(Boolean).join(', ');
  }
  if (turn === 'you') return holdWords(holds.find(({ on }) => on === 'you')!, nowMs);
  if (stage === 'running') {
    const at = agents.find(({ running }) => running);
    return `${at?.model ?? 'An agent'} at work${at?.ranAt ? ` ${sinceWords(at.ranAt, nowMs)}` : ''}`;
  }
  if (holds[0]) return holdWords(holds[0], nowMs);
  if (stage === 'ready') {
    return capital([among && 'ready to merge', approved.length > 0 && `approved by ${names(approved)}`, checks === 'passing' && 'tests pass'].filter(Boolean).join(', ')) || 'Nothing stands in its way';
  }
  if (!movedAt) return TURN_TITLES.idle;
  return among ? `Nobody on it ${sinceWords(movedAt, nowMs)}` : `Last moved ${whenWords(movedAt, nowMs)}`;
}

export const CHECK_WORDS: Record<NonNullable<WorkBuild['checks']>, string> = { passing: 'Tests pass', failing: 'Tests fail', running: 'Tests are running' };

/** What a reviewer said: "Theo approved it", "Reviewed by an agent, 3 rounds, 11 of 12 repaired". */
export function reviewWords({ by, agent, said, rounds }: WorkReview): string {
  if (said === 'rounds' && rounds) {
    const { count, found, fixed } = rounds;
    return `Reviewed by an agent in ${counted(count, 'round')}, ${found === 0 ? 'nothing found' : found > fixed ? `${fixed} of ${found} findings repaired` : found === 1 ? 'its one finding repaired' : `all ${found} findings repaired`}`;
  }
  const who = agent ? 'An agent' : by;
  return said === 'approved' ? `${who} approved it` : said === 'changes' ? `${who} asked for changes` : `${who} commented on it`;
}

/** Which model on which machine: "Opus 5.6 on Studio Mac, at work since 18:05". */
export const agentWords = ({ model, machine, running, ranAt }: WorkAgent, nowMs: number) =>
  [`${model ? `${model} on ` : ''}${machine}`, running ? `at work ${sinceWords(ranAt, nowMs)}`.trim() : ranAt && `last at work ${whenWords(ranAt, nowMs)}`].filter(Boolean).join(', ');

// ---- Modules ----

export interface ModuleLine {
  id: string;
  name: string;
  /** Its page in the tracker. */
  url: string | null;
  progress: WorkProgress | null;
  stages: WorkBuildCounts;
  builds: WorkBuild[];
  /** Its open tasks that nobody has begun, so that the numbers of the bar can be found under it. */
  tasks: FoundTask[];
}

const countsOf = (builds: readonly WorkBuild[]): WorkBuildCounts =>
  Object.fromEntries(WORK_BUILD_STAGES.map((stage) => [stage, builds.filter((build) => build.stage === stage).length])) as WorkBuildCounts;

/** The modules with what is in each. What is in none of them stands at the end, apart from what has no task at all. */
export function modulesOf({ modules, builds, tasks, progress }: Pick<FoundWorkstreamDetail, 'modules' | 'builds' | 'tasks' | 'progress'>): ModuleLine[] {
  if (modules.length === 0) return [];
  const begun = new Set(builds.map(({ taskId }) => taskId));
  const waiting = tasks.filter((task) => isOpenTask(task) && !begun.has(task.id));
  const known = new Set<string | null>(modules.map(({ id }) => id));
  const lines: ModuleLine[] = modules.map(({ id, name, url, progress: far, stages }) => ({
    id, name, url, progress: far, stages, builds: buildsInOrder(builds.filter(({ module }) => module === id)), tasks: waiting.filter(({ module }) => module === id),
  }));
  const loose = builds.filter(({ module }) => !known.has(module));
  const [named, unnamed] = [loose.filter(({ taskId }) => taskId !== null), loose.filter(({ taskId }) => taskId === null)];
  const others = waiting.filter(({ module }) => !known.has(module));
  const rest = progress && modules.reduce<WorkProgress>((left, { progress: far }) => ({
    all: left.all - (far?.all ?? 0), done: left.done - (far?.done ?? 0), review: left.review - (far?.review ?? 0), moving: left.moving - (far?.moving ?? 0),
  }), progress);
  if (named.length + others.length > 0 || (rest && rest.all > 0)) {
    lines.push({ id: 'other-tasks', name: 'Other tasks', url: null, progress: rest, stages: countsOf(named), builds: buildsInOrder(named), tasks: others });
  }
  if (unnamed.length > 0) lines.push({ id: 'no-task', name: 'Without a task', url: null, progress: null, stages: countsOf(unnamed), builds: buildsInOrder(unnamed), tasks: [] });
  return lines;
}
