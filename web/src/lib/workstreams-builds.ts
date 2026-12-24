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
/** Whether there is a pull request to show, open or merged a short while ago, or a thread at work that has none yet. */
export const hasPulls = ({ counts, stages }: Pick<FoundWorkstream, 'counts' | 'stages'>) => counts.pullRequests + openIn(stages) + stages.landed > 0;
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

/** The same in few words, for a line beside its title. Only a build says since when it waits, a tool when it last moved. */
export function briefWaitWords({ kind, since }: WorkstreamWait, build: Pick<WorkBuild, 'holds'> | undefined, nowMs: number): string {
  if (kind === 'late' || kind === 'due') return `${kind === 'late' ? 'Was due' : 'Due'} ${whenWords(since, nowMs)}`.trim();
  const held = build?.holds.find(({ on }) => on === 'you')?.since;
  return `Your ${kind === 'review' ? 'review' : 'answer'}${held ? ` ${sinceWords(held, nowMs)}` : since ? `, moved ${whenWords(since, nowMs)}` : ''}`;
}

/** The same for something that waits and is no build, such as a task. Its tool only says when it last moved. */
export function waitLineWords({ on, kind, since }: WorkstreamWait, nowMs: number): string {
  if (kind === 'late' || kind === 'due') return `${kind === 'late' ? 'Was due' : 'Due'} ${whenWords(since, nowMs)}`.trim();
  const moved = since ? `, last moved ${whenWords(since, nowMs)}` : '';
  return `Waiting on ${kind === 'review' ? (on === 'you' ? 'your review' : `${on}'s review`) : on}${moved}`;
}

const names = (all: readonly string[]) => (all.length < 3 ? all.join(' and ') : `${all[0]} and ${all.length - 1} others`);

/** How it stands and since when, in one line under its title. */
export function buildWords(build: WorkBuild, nowMs: number): string {
  const { stage, holds, agents, movedAt, landedAt } = build;
  const turn = turnOf(build);
  if (turn === 'landed') return `Merged ${whenWords(landedAt, nowMs)}`.trim();
  if (turn === 'you') return holdWords(holds.find(({ on }) => on === 'you')!, nowMs);
  if (stage === 'running') return `At work ${sinceWords(agents.find(({ running }) => running)?.ranAt ?? movedAt, nowMs)}`.trim();
  if (holds[0]) return holdWords(holds[0], nowMs);
  const moved = movedAt && whenWords(movedAt, nowMs);
  if (stage === 'ready') return `Ready to merge${moved ? `, last moved ${moved}` : ''}`;
  return movedAt ? `Nobody on it ${sinceWords(movedAt, nowMs)}` : 'Nobody is on it';
}

/** Who looked at it and when: "Approved by Dana on Monday, tests pass, reviewed by an agent in 3 rounds". Null while nobody did. */
export function seenWords({ checks, reviews, holds, stage }: WorkBuild, nowMs: number): string | null {
  /** Everybody who said it, and the last time that one of them did. */
  const said = (what: WorkReview['said']) => {
    const all = reviews.filter((review) => !review.agent && review.said === what);
    const last = all.map(({ at }) => at).filter((at) => at !== null).sort().at(-1);
    return { who: names([...new Set(all.map(({ by }) => by))]), when: last ? ` ${whenWords(last, nowMs)}` : '' };
  };
  const [approved, asked] = [said('approved'), said('changes')];
  const rounds = reviews.find((review) => review.said === 'rounds')?.rounds;
  const words = [
    asked.who && `${asked.who} asked for changes${asked.when}`,
    approved.who && `approved by ${approved.who}${approved.when}`,
    // Merged ones had their tests, and what fails stands before these words
    stage !== 'landed' && checks && !holds.some(({ kind }) => kind === 'checks') && CHECK_WORDS[checks].toLowerCase(),
    rounds && `reviewed by an agent in ${counted(rounds.count, 'round')}`,
  ].filter(Boolean).join(', ');
  return words ? capital(words) : null;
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
  // The one with something to do comes first
  const turnIn = ({ builds: own }: ModuleLine) => (own.length > 0 ? BUILD_TURNS.indexOf(turnOf(own[0])) : BUILD_TURNS.length);
  lines.sort((one, other) => turnIn(one) - turnIn(other));
  if (unnamed.length > 0) lines.push({ id: 'no-task', name: 'Without a task', url: null, progress: null, stages: countsOf(unnamed), builds: buildsInOrder(unnamed), tasks: [] });
  return lines;
}
