import type { FoundWorkstream, TrackerPullRequest, WorkstreamStep, WorkstreamWait } from '../../types.js';
import { DAY, isMe, type WorkFacts } from './facts.js';
import type { People } from './people.js';
import type { Share } from './shares.js';

/*
 * Says of a workstream how it stands, from its tasks, its reviews and what its agents ask. All of it follows
 * from what the tools say, without a model, so two people who look at the same tools read the same sentence.
 */

/** An ask in the Inbox, with the thread it came from. */
export interface OpenAsk {
  card: string;
  /** The thread, as `<environmentId>:<threadId>`. */
  ref: string;
  text: string;
}

/** Who and when it is, for all of the list. */
export interface Now {
  me: WorkFacts['me'];
  people: People;
  now: number;
  /** The date where the person is, such as `2026-12-24`. */
  today: string;
}

export type Standing = Pick<FoundWorkstream, 'standing' | 'status' | 'next' | 'waitsOn' | 'asks' | 'askCards' | 'counts' | 'movedAt'>;

/** Something moves there while its last change is no older than this. */
const MOVING_MS = 7 * DAY;
/** The states in which a task waits for somebody, whatever a team calls them. */
const HELD_UP = /block|wait|hold|pending|feedback|clarif|question|stuck/iu;
const URGENT = ['urgent', 'high', 'normal', 'medium', 'low'];
const STEP_CHARS = 120;

const NUMBERS = 'no one two three four five six seven eight nine ten eleven twelve'.split(' ');
const spelled = (count: number) => NUMBERS[count] ?? String(count);
const counted = (count: number, one: string, many = `${one}s`) => `${spelled(count)} ${count === 1 ? one : many}`;
const listed = (all: readonly string[]) => (all.length < 3 ? all.join(' and ') : `${all.slice(0, -1).join(', ')} and ${all.at(-1)}`);
/** One sentence of these parts, with a comma before the last. */
const sentence = (parts: readonly string[]) => {
  const text = parts.length > 1 ? `${parts.slice(0, -1).join(', ')}, and ${parts.at(-1)}` : parts[0];
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
};
const isoOf = (at: number) => (at > 0 ? new Date(at).toISOString() : null);
const timeOf = (at: string | null) => (at ? Date.parse(at) || 0 : 0);

/** Those whose review a pull request waits for, by the name that GitHub or the settings file has. */
const reviewersOf = ({ pills }: TrackerPullRequest) =>
  pills.filter(({ kind }) => kind === 'blocked_on_reviewer').flatMap(({ label }) => label.split(' blocked on ').at(-1)!.split(', ')).filter(Boolean);
const has = ({ pills }: TrackerPullRequest, ...kinds: TrackerPullRequest['pills'][number]['kind'][]) => pills.some(({ kind }) => kinds.includes(kind));

/** Everybody that the tasks and the pull requests name. */
export function* namesIn({ tasks, pulls }: Pick<Share, 'tasks' | 'pulls'>): Generator<string> {
  for (const { issue } of tasks) if (issue.assigneeName) yield* issue.assigneeName.split(', ');
  for (const { shown } of pulls) yield* shown.reviewers;
}

/** What waits there and on whom, the person's own first and then what is late. */
export function waitsIn({ tasks, pulls }: Pick<Share, 'tasks' | 'pulls'>, { me, people, today }: Now): WorkstreamWait[] {
  const waits: WorkstreamWait[] = [];
  for (const { shown, review, movedAt } of pulls) {
    const about = { kind: 'review' as const, text: shown.title, ref: `#${shown.number}`, since: isoOf(movedAt), url: shown.url };
    if (review) waits.push({ on: 'you', ...about });
    for (const on of new Set(reviewersOf(shown).filter((name) => !isMe(name, me)).map((name) => people.call(name)))) waits.push({ on, ...about });
  }
  for (const { issue, open, mine } of tasks) {
    // Nobody has it, so it waits on nobody.
    const [who] = issue.assigneeName?.split(', ') ?? [];
    if (!open || (!mine && !who)) continue;
    const about = { on: mine ? 'you' : people.call(who), text: issue.title, ref: issue.issueKey, url: issue.url };
    if (issue.dueDate && (issue.dueDate < today || (mine && issue.dueDate === today))) waits.push({ ...about, kind: issue.dueDate < today ? 'late' : 'due', since: issue.dueDate });
    else if (!mine && HELD_UP.test(issue.stateName)) waits.push({ ...about, kind: 'answer', since: issue.updatedAt });
  }
  const order = ({ on, kind }: WorkstreamWait) => (on === 'you' ? 0 : 10) + ['late', 'review', 'due', 'answer'].indexOf(kind);
  return waits.sort((a, b) => order(a) - order(b) || (a.since ?? '9').localeCompare(b.since ?? '9'));
}

/** What the others still have to do: "Theo still has one review to do", or "one task of Omar's is late". */
function othersIn(waits: readonly WorkstreamWait[]): string[] {
  const of = (kind: WorkstreamWait['kind']) => waits.filter((wait) => wait.on !== 'you' && wait.kind === kind);
  const people = (kind: WorkstreamWait['kind']) => [...new Set(of(kind).map(({ on }) => on))];
  const [reviewers, holders, late] = [people('review'), people('answer'), people('late')];
  const reviews = new Set(of('review').map(({ url }) => url)).size;
  return [
    ...(reviewers.length === 1 ? [`${reviewers[0]} still has ${counted(reviews, 'review')} to do`] : reviewers.length ? [`${listed(reviewers.slice(0, 3))} still have reviews to do`] : []),
    ...(holders.length ? [`${counted(of('answer').length, 'task is', 'tasks are')} held up with ${listed(holders.slice(0, 3))}`] : []),
    ...(late.length === 1 ? [`${counted(of('late').length, 'task', 'tasks')} of ${late[0]}'s ${of('late').length === 1 ? 'is' : 'are'} late`]
      : late.length ? [`${counted(of('late').length, 'task')} of others are late`] : []),
  ];
}

function waitingFor(asks: number, reviews: number): string {
  const waiting = [...(asks ? [counted(asks, 'question')] : []), ...(reviews ? [counted(reviews, 'review')] : [])];
  return `${listed(waiting)} ${asks + reviews === 1 ? 'waits' : 'wait'} for you`;
}
const waitingLine = (asks: number) => sentence([waitingFor(asks, 0)]);

function statusOf({ tasks, pulls }: Share, waits: readonly WorkstreamWait[], asks: number, running: number): string | null {
  const own = (kind: WorkstreamWait['kind']) => waits.filter((wait) => wait.on === 'you' && wait.kind === kind).length;
  const [reviews, late, due] = [own('review'), own('late'), own('due')];
  const yours = [
    ...(asks + reviews ? [waitingFor(asks, reviews)] : []),
    ...(late ? [`${counted(late, 'task is', 'tasks are')} late`] : []), ...(due ? [`${counted(due, 'task is', 'tasks are')} due today`] : []),
  ];
  if (yours.length) return sentence(yours);
  const others = [...(running ? [running === 1 ? 'an agent is at work' : `${counted(running, 'agent')} are at work`] : []), ...othersIn(waits)];
  if (others.length) return sentence(others.slice(0, 2));
  const open = tasks.filter((task) => task.open).length;
  const parts = [...(open ? [counted(open, 'task')] : []), ...(pulls.length ? [counted(pulls.length, 'pull request')] : [])];
  return parts.length ? sentence([`${listed(parts)} ${open + pulls.length === 1 ? 'is' : 'are'} open`]) : null;
}

const cut = (text: string) => {
  const [line] = text.trim().split('\n');
  return line.length > STEP_CHARS ? `${line.slice(0, STEP_CHARS).replace(/\s+\S*$/u, '')}…` : line;
};

const stepOf = ({ text }: OpenAsk): WorkstreamStep => ({ text: `Answer: ${cut(text)}`, url: null });

/** What the person does next there: what waits for them first, then what they have begun. */
function nextOf({ tasks, pulls }: Share, waits: readonly WorkstreamWait[], [ask]: readonly OpenAsk[]): WorkstreamStep | null {
  if (ask) return stepOf(ask);
  const wait = waits.find(({ on }) => on === 'you');
  if (wait) return { text: wait.kind === 'review' ? `Review: ${cut(wait.text)}` : cut(wait.text), url: wait.url };
  const step = (verb: string, ...kinds: Parameters<typeof has>[1][]) => {
    const own = pulls.find(({ forMe, review, shown }) => forMe && !review && has(shown, ...kinds));
    return own && { text: `${verb}: ${cut(own.shown.title)}`, url: own.shown.url };
  };
  const pull = step('Merge', 'ready_to_merge', 'approved') ?? step('Change what the review asks for', 'changes_requested') ?? step('Look at the failed checks', 'checks_failing')
    ?? step('Solve the merge conflict', 'conflicts');
  if (pull) return pull;
  const rank = (one: string) => (URGENT.includes(one) ? URGENT.indexOf(one) : URGENT.length);
  const [task] = tasks.filter(({ open, mine, issue }) => open && mine && issue.stateGroup !== 'backlog').sort((a, b) =>
    Number(b.issue.stateGroup === 'started') - Number(a.issue.stateGroup === 'started') || rank(a.issue.priority) - rank(b.issue.priority)
      || (a.issue.dueDate ?? '9').localeCompare(b.issue.dueDate ?? '9') || timeOf(b.issue.updatedAt) - timeOf(a.issue.updatedAt));
  return task ? { text: cut(task.issue.title), url: task.issue.url } : null;
}

const isMoving = (moved: number, now: number) => moved > now - MOVING_MS;

/** The same of one whose machine or tool sent nothing since the start: as it was last seen, with what is asked now. */
export function standingBefore(shown: FoundWorkstream, asks: readonly OpenAsk[], { now }: Now): Standing {
  const { standing, status, next, waitsOn, counts, movedAt } = shown;
  const same = { waitsOn, counts, movedAt, asks: asks.length, askCards: asks.map(({ card }) => card) };
  if (!asks.length && !shown.asks) return { ...same, standing, status, next };
  // Its last line spoke of asks that may be answered by now.
  return { ...same, standing: asks.length ? 'needs_you' : isMoving(timeOf(movedAt), now) ? 'moving' : 'quiet', status: asks.length ? waitingLine(asks.length) : null, next: asks.length ? stepOf(asks[0]) : null };
}

/**
 * All that can be said of what is in a workstream. `asks` has the most urgent first. `before` is how it was last seen when
 * some of it is on a machine that sent nothing yet, so that its threads there are not taken for closed.
 */
export function standingOf(share: Share, asks: readonly OpenAsk[], at: Now, before: Pick<FoundWorkstream, 'movedAt' | 'counts'> | null = null): Standing {
  const { threads, tasks, pulls } = share;
  const waits = waitsIn(share, at);
  const waitsOn = [...new Set(waits.filter(({ on }) => on !== 'you').map(({ on }) => on))];
  const running = threads.filter((thread) => thread.running).length;
  const moved = [...threads.map(({ movedAt }) => movedAt), ...pulls.map(({ movedAt }) => movedAt), ...tasks.map(({ issue }) => timeOf(issue.updatedAt)), timeOf(before?.movedAt ?? null)].reduce((a, b) => Math.max(a, b), 0);
  const open = tasks.filter((task) => task.open).length;
  // The person's own. What agents do for them is in the pull requests and in what they ask.
  const own = Math.max(threads.filter((thread) => thread.own && !thread.settled).length, before?.counts.threads ?? 0);
  return {
    standing: asks.length || waits.some(({ on }) => on === 'you') ? 'needs_you' : running ? 'moving' : waits.length ? 'waiting' : isMoving(moved, at.now) ? 'moving' : 'quiet',
    status: statusOf(share, waits, asks.length, running) ?? (own ? null : 'Nothing is open.'),
    next: nextOf(share, waits, asks), waitsOn, asks: asks.length, askCards: asks.map(({ card }) => card),
    counts: { threads: own, tasks: open, pullRequests: pulls.length },
    movedAt: isoOf(moved),
  };
}
