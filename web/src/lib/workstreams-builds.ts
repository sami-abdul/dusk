import { capital, sinceWords, whenWords } from './comms-words';
import type { FoundWorkstream, FoundWorkstreamDetail, WorkAgent, WorkBuild, WorkHold, WorkProgress, WorkReview } from './types';
import { openIn } from './workstreams-list';
import { counted, namesInShort, TOOL_NAMES } from './workstreams-words';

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

/**
 * What stands in the place of a bar, and why there is none. Where only a part of the tasks is known, a bar would be
 * wrong, and without a tracker nobody counts how much there is to do. Null where nothing at all is open or merged.
 */
export function noBarWords(row: Pick<FoundWorkstream, 'places' | 'counts' | 'stages'>): { short: string; long: string } | null {
  const { tasks } = row.counts;
  if (tasks > 0) {
    const tools = row.places.flatMap(({ kind }) => (kind === 'linear' || kind === 'plane' ? TOOL_NAMES[kind] : []));
    const why = new Set(tools).size === 1 ? `${tools[0]} did not give every task` : 'Not every task of it is known';
    return { short: counted(tasks, 'open task'), long: `${tasks === 1 ? 'One task is' : `${tasks} tasks are`} open. ${why}, so nobody can say how far it is.` };
  }
  const [open, merged] = [openIn(row.stages), row.stages.landed];
  if (open + merged === 0) return null;
  const short = [open > 0 && `${open} open`, merged > 0 && `${merged} merged`].filter(Boolean).join(', ');
  return { short, long: `${capital(short)}${merged > 0 ? ' in the last 30 days' : ''}. There is no bar, because it has no tasks in Linear or Plane.` };
}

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

/** What each repository is called in one list. Two can have a #12 both, and two owners can each have one of the same name. Nothing where there is only one. */
export function repositoryNames(builds: readonly Pick<WorkBuild, 'pull'>[]): ReadonlyMap<string, string> {
  const all = [...new Set(builds.flatMap(({ pull }) => pull?.repository ?? []))];
  const short = (repository: string) => repository.split('/').at(-1)!;
  return new Map(all.length < 2 ? [] : all.map((one) => [one, all.some((other) => other !== one && short(other) === short(one)) ? one : short(one)]));
}

// ---- The words of one ----

/** Everybody who said it, and when the last of them did. */
function saidBy(reviews: readonly WorkReview[], what: WorkReview['said']) {
  const all = reviews.filter(({ agent, said }) => !agent && said === what);
  return { who: namesInShort([...new Set(all.map(({ by }) => by))]), at: all.map(({ at }) => at).filter((at) => at !== null).sort().at(-1) ?? null };
}

/** All that holds it back, what the person has to do first: "Tests failing since Monday", "waiting on Dana's review". */
function holdWords({ holds, reviews }: Pick<WorkBuild, 'holds' | 'reviews'>, nowMs: number): string[] {
  const since = (at: string | null) => (at ? ` ${sinceWords(at, nowMs)}` : '');
  /** Several who are asked for a review wait for one line, since the first of them was asked. */
  const others = holds.filter(({ kind, on }) => kind === 'review' && on !== null && on !== 'you');
  const words = ({ kind, on, since: at }: WorkHold): string => {
    if (kind === 'review') {
      if (on === null) return 'needs a review, and nobody is asked yet';
      if (on === 'you') return `waiting on your review${since(at)}`;
      const first = others.map(({ since: one }) => one).filter((one) => one !== null).sort()[0] ?? null;
      return `waiting on ${others.length === 1 ? `${on}'s review` : `reviews by ${namesInShort([...new Set(others.map((one) => one.on!))])}`}${since(first)}`;
    }
    if (kind === 'ask') return `waiting for your answer${since(at)}`;
    if (kind === 'checks') return `tests failing${since(at)}`;
    if (kind === 'conflict') return `merge conflict${since(at)}`;
    if (kind === 'changes') {
      const by = saidBy(reviews, 'changes');
      return by.who ? `${by.who} asked for changes${by.at ? ` ${whenWords(by.at, nowMs)}` : ''}` : `changes asked for${since(at)}`;
    }
    return on ? `waiting on ${on}${since(at)}` : `its task is held up${since(at)}`;
  };
  const mine = holds.filter(({ on }) => on === 'you');
  return [...mine, ...holds.filter((one) => !mine.includes(one) && (one === others[0] || !others.includes(one)))].map(words);
}

/** Since when one that waits for the person does, where a build says so. A tool only knows when it last moved. */
export const heldSince = (builds: readonly WorkBuild[], url: string | null): string | null =>
  (url && builds.find(({ pull }) => pull?.url === url)?.holds.find(({ on }) => on === 'you')?.since) || null;

/** How it stands and since when, under its title: whose turn it is first, then all else that holds it back. */
export function buildWords(build: WorkBuild, nowMs: number): string {
  const { stage, agents, movedAt, landedAt } = build;
  if (stage === 'landed') return `Merged ${whenWords(landedAt, nowMs)}`.trim();
  const held = holdWords(build, nowMs);
  const itself = stage === 'running' ? `at work ${sinceWords(agents.find(({ running }) => running)?.ranAt ?? movedAt, nowMs)}`.trim() : stage === 'ready' ? 'ready to merge' : null;
  const words = turnOf(build) === 'you' ? [held[0], itself, ...held.slice(1)] : [itself, ...held];
  if (held.length === 0 && stage === 'ready' && movedAt) words.push(`last moved ${whenWords(movedAt, nowMs)}`);
  return capital(words.filter(Boolean).join(', ')) || (movedAt ? `Nobody on it ${sinceWords(movedAt, nowMs)}` : 'Nobody is on it');
}

const CHECK_WORDS: Record<NonNullable<WorkBuild['checks']>, string> = { passing: 'tests pass', failing: 'tests fail', running: 'tests are running' };

/** Who looked at it and when: "Approved by Dana on Monday, tests pass, reviewed by an agent in 3 rounds". Null while nobody did. */
export function seenWords({ checks, reviews, holds, stage, approved: accepted }: WorkBuild, nowMs: number): string | null {
  const holdsIt = (kind: WorkHold['kind']) => holds.some((one) => one.kind === kind);
  const when = (at: string | null) => (at ? ` ${whenWords(at, nowMs)}` : '');
  const [approved, asked] = [saidBy(reviews, 'approved'), saidBy(reviews, 'changes')];
  const comments = saidBy(reviews, 'commented');
  const rounds = reviews.find(({ said }) => said === 'rounds')?.rounds;
  const words = [
    // Merged ones had their tests and their changes, and what holds it back stands before these words
    stage !== 'landed' && asked.who && !holdsIt('changes') && `${asked.who} asked for changes${when(asked.at)}`,
    comments.who && `${comments.who} commented${when(comments.at)}`,
    accepted && !approved.who && 'approved',
    approved.who && `approved by ${approved.who}${when(approved.at)}`,
    stage !== 'landed' && checks && !holdsIt('checks') && CHECK_WORDS[checks],
    rounds && `reviewed by an agent in ${counted(rounds.count, 'round')}`,
  ].filter(Boolean).join(', ');
  return words ? capital(words) : null;
}

/** Which model on which machine. */
export const modelWords = ({ model, machine }: WorkAgent) => `${model ? `${model} on ` : ''}${machine}`;
/** The same, and since when: "Opus 5.6 on Studio Mac, at work since 18:05". */
export const agentWords = (agent: WorkAgent, nowMs: number) =>
  [modelWords(agent), agent.running ? `at work ${sinceWords(agent.ranAt, nowMs)}`.trim() : agent.ranAt && `last at work ${whenWords(agent.ranAt, nowMs)}`].filter(Boolean).join(', ');

// ---- Modules ----

export interface ModuleLine {
  id: string;
  name: string;
  progress: WorkProgress | null;
  builds: WorkBuild[];
}

/** The modules with what is built in each, and what is in none of them, the one with something to do first. What names no task at all stands at the end. */
export function modulesOf({ modules, builds, progress, places }: Pick<FoundWorkstreamDetail, 'modules' | 'builds' | 'progress' | 'places'>): ModuleLine[] {
  if (!modules.length && !(builds.some(({ taskId }) => !taskId) && places?.some(({ kind }) => kind === 'linear' || kind === 'plane'))) return [];
  const known = new Set<string | null>(modules.map(({ id }) => id));
  const loose = buildsInOrder(builds.filter(({ module }) => !known.has(module)));
  /** What is left of the bar of the whole, so that the bars of the parts add up to it. */
  const rest = progress && modules.reduce<WorkProgress>((left, { progress: far }) => ({
    all: left.all - (far?.all ?? 0), done: left.done - (far?.done ?? 0), review: left.review - (far?.review ?? 0), moving: left.moving - (far?.moving ?? 0),
  }), progress);
  const lines: ModuleLine[] = [
    ...modules.map(({ id, name, progress: far }) => ({ id, name, progress: far, builds: buildsInOrder(builds.filter(({ module }) => module === id)) })),
    { id: 'other-tasks', name: 'Other tasks', progress: rest, builds: loose.filter(({ taskId }) => taskId !== null) },
  ].filter(({ builds: own }) => own.length > 0);
  lines.sort((one, other) => BUILD_TURNS.indexOf(turnOf(one.builds[0])) - BUILD_TURNS.indexOf(turnOf(other.builds[0])));
  const unnamed = loose.filter(({ taskId }) => taskId === null);
  return unnamed.length > 0 ? [...lines, { id: 'no-task', name: 'No task named', progress: null, builds: unnamed }] : lines;
}
