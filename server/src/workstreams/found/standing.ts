import { aboutTask, pullBuild } from '@dusk/shared/types';
import type { FoundWorkstream, TrackerPullRequest, WorkstreamStep, WorkstreamWait } from '../../types.js';
import { YOUR_TURN } from '../github.js';
import { DAY, isMe, type Pull, type Task, type WorkFacts } from './facts.js';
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
  /** When it was asked. */
  since: string | null;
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
/** Somebody is on a task in progress while its last change is no older than this. */
const ON_IT_MS = 2 * DAY;
/** The states in which a task waits for somebody, whatever a team calls them. */
const HELD_UP = /block|wait|hold|pending|feedback|clarif|question|stuck/iu;
export const isHeldUp = ({ open, issue }: Pick<Task, 'open' | 'issue'>) => open && HELD_UP.test(issue.stateName);
const URGENT = ['urgent', 'high', 'normal', 'medium', 'low'];
const STEP_CHARS = 120;
const TITLE_CHARS = 60;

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

/** The others whose review a pull request waits for, by the name that GitHub or the settings file has. */
const reviewersOf = ({ pills }: TrackerPullRequest, me: Now['me']) =>
  pills.filter(({ kind }) => kind === 'blocked_on_reviewer').flatMap(({ label }) => label.split(' blocked on ').at(-1)!.split(', ')).filter((name) => name && !isMe(name, me));
const has = ({ pills }: TrackerPullRequest, ...kinds: TrackerPullRequest['pills'][number]['kind'][]) => pills.some(({ kind }) => kinds.includes(kind));

/** Everybody that the tasks and the pull requests name. */
export function* namesIn({ tasks, pulls }: Pick<Share, 'tasks' | 'pulls'>): Generator<string> {
  for (const { issue } of tasks) if (issue.assigneeName) yield* issue.assigneeName.split(', ');
  for (const { shown } of pulls) yield* shown.reviewers;
}

/** What waits there and on whom, the person's own first and then what is late. A task of theirs that others review waits for those, however late it is. */
export function waitsIn(share: Pick<Share, 'tasks' | 'pulls'>, { me, people, today }: Now): WorkstreamWait[] {
  const waits: WorkstreamWait[] = [];
  const waiting = inReview(share, me);
  for (const { shown, review, movedAt } of share.pulls) {
    const about = { kind: 'review' as const, text: shown.title, ref: `#${shown.number}`, since: isoOf(movedAt), url: shown.url, about: pullBuild(shown.url) };
    if (review) waits.push({ on: 'you', ...about });
    for (const on of new Set(reviewersOf(shown, me).map((name) => people.call(name)))) waits.push({ on, ...about });
  }
  for (const task of share.tasks) {
    const { issue, open, mine } = task;
    // Nobody has it, so it waits on nobody.
    const [who] = issue.assigneeName?.split(', ') ?? [];
    if (!open || (mine ? waiting.has(task) : !who)) continue;
    const about = { on: mine ? 'you' : people.call(who), text: issue.title, ref: issue.issueKey, url: issue.url, about: aboutTask(issue) };
    if (issue.dueDate && (issue.dueDate < today || (mine && issue.dueDate === today))) waits.push({ ...about, kind: issue.dueDate < today ? 'late' : 'due', since: issue.dueDate });
    else if (!mine && isHeldUp(task)) waits.push({ ...about, kind: 'answer', since: issue.updatedAt });
  }
  const order = ({ on, kind }: WorkstreamWait) => (on === 'you' ? 0 : 10) + ['late', 'review', 'due', 'answer'].indexOf(kind);
  return waits.sort((a, b) => order(a) - order(b) || (a.since ?? '9').localeCompare(b.since ?? '9'));
}

const isBegun = ({ open, issue }: Task) => open && issue.stateGroup === 'started';
/**
 * The pull requests that wait for nothing but the review of others, and the tasks in progress that wait with all of
 * theirs. One whose checks failed too is for whoever made it, and one can name a task that nobody has begun.
 */
function inReview({ tasks, pulls }: Pick<Share, 'tasks' | 'pulls'>, me: Now['me']): ReadonlySet<Pull | Task> {
  const those = new Map(pulls.filter(({ shown, review }) => !review && reviewersOf(shown, me).length && !has(shown, ...YOUR_TURN)).map((pull) => [pull.id, pull]));
  return new Set([...those.values(), ...tasks.filter((task) => isBegun(task) && task.pulls.size && [...task.pulls].every((id) => those.has(id)))]);
}

/** Whether something there goes on: a pull request that needs more than a review, or a task in progress that somebody moved lately. One that is held up goes on in no case. */
const goesOn = ({ tasks, pulls }: Share, waiting: ReadonlySet<Pull | Task>, now: number) => pulls.some((pull) => !waiting.has(pull))
  || tasks.some((task) => isBegun(task) && !waiting.has(task) && !isHeldUp(task) && timeOf(task.issue.updatedAt) > now - ON_IT_MS);

/** What a workstream that stands still waits for: "Theo's review of “Gift cards”", or "Theo's two reviews and Omar's late task “Holidays”". */
function heldUpBy(waits: readonly WorkstreamWait[]): string {
  return listed(([['review', 'review of', 'reviews'], ['late', 'late task', 'late tasks'], ['answer', 'blocked task', 'blocked tasks']] as const).flatMap(([kind, one, many]) => {
    const those = waits.filter((wait) => wait.kind === kind);
    const [things, people] = [new Set(those.map(({ about }) => about)).size, [...new Set(those.map(({ on }) => on))]];
    return things ? [`${listed(people)}'s ${things === 1 ? `${one} “${cut(those[0].text, TITLE_CHARS)}”` : `${spelled(things)} ${many}`}`] : [];
  }));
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

function statusOf({ tasks, pullRequests }: FoundWorkstream['counts'], waits: readonly WorkstreamWait[], asks: number, running: number): string | null {
  const own = (kind: WorkstreamWait['kind']) => waits.filter((wait) => wait.on === 'you' && wait.kind === kind).length;
  const [reviews, late, due] = [own('review'), own('late'), own('due')];
  const waiting = [...(asks ? [counted(asks, 'question')] : []), ...(reviews ? [counted(reviews, 'review')] : [])];
  const yours = [
    ...(waiting.length ? [`${listed(waiting)} ${asks + reviews === 1 ? 'waits' : 'wait'} for you`] : []),
    ...(late ? [`${counted(late, 'task is', 'tasks are')} late`] : []), ...(due ? [`${counted(due, 'task is', 'tasks are')} due today`] : []),
  ];
  if (yours.length) return sentence(yours);
  const others = [...(running ? [running === 1 ? 'an agent is at work' : `${counted(running, 'agent')} are at work`] : []), ...othersIn(waits)];
  if (others.length) return sentence(others.slice(0, 2));
  const parts = [...(tasks ? [counted(tasks, 'task')] : []), ...(pullRequests ? [counted(pullRequests, 'pull request')] : [])];
  return parts.length ? sentence([`${listed(parts)} ${tasks + pullRequests === 1 ? 'is' : 'are'} open`]) : null;
}

/** What a line of Markdown says: a link by its label, and none of the marks around the words. In code, as in `*.log`, nothing is a mark. */
function wordsOf(line: string): string {
  const code: string[] = [];
  return line.replace(/`([^`]+)`/gu, (_all, its: string) => `\0${code.push(its) - 1}\0`)
    .replace(/\[([^[\]]+)\]\((?:[^)\s\]]|\](?!\())+\)/gu, '$1')
    .replace(/^(?:#+|[-*>])\s+|\*\*|`/gu, '')
    .replace(/(?<![\p{L}\p{N}*])\*(\S(?:[^*]*\S)?)\*(?![\p{L}\p{N}*])/gu, '$1')
    .replace(/\0(\d+)\0/gu, (_all, at: string) => code[Number(at)] ?? '');
}
/** What a tool wrote, as one line without marks, and not too long. */
export const cut = (text: string, most = STEP_CHARS) => {
  const line = wordsOf(text.trim().split('\n')[0]);
  return line.length > most ? `${line.slice(0, most).replace(/\s+\S*$/u, '')}…` : line;
};

/** What the person does next there: what waits for them first, then what they have begun. A task of theirs that others review is no step. */
function nextOf({ tasks, pulls }: Share, waits: readonly WorkstreamWait[], [ask]: readonly OpenAsk[], waiting: ReadonlySet<Pull | Task>): WorkstreamStep | null {
  if (ask) return { text: `Answer: ${cut(ask.text)}`, url: null };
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
  const [task] = tasks.filter((one) => one.open && one.mine && one.issue.stateGroup !== 'backlog' && !waiting.has(one)).sort((a, b) =>
    Number(b.issue.stateGroup === 'started') - Number(a.issue.stateGroup === 'started') || rank(a.issue.priority) - rank(b.issue.priority)
      || (a.issue.dueDate ?? '9').localeCompare(b.issue.dueDate ?? '9') || timeOf(b.issue.updatedAt) - timeOf(a.issue.updatedAt));
  return task ? { text: cut(task.issue.title), url: task.issue.url } : null;
}

/** All that can be said of what is in a workstream. `asks` has the most urgent first, and `running` says how many of its threads are at work now. */
export function standingOf(share: Share, asks: readonly OpenAsk[], at: Now, running = share.threads.filter((thread) => thread.running).length): Standing {
  const { threads, tasks, pulls } = share;
  const [waits, waiting] = [waitsIn(share, at), inReview(share, at.me)];
  const next = nextOf(share, waits, asks, waiting);
  // Whoever has a task that others review holds nothing up. The reviewer does.
  const holders = waitsIn({ tasks: tasks.filter((task) => !waiting.has(task)), pulls }, at).filter(({ on }) => on !== 'you');
  // One thing that waits for somebody is not enough: nothing else there may go on, with the person or without them. What waits for them is their next step.
  const isHalted = holders.length > 0 && !running && !next && !goesOn(share, waiting, at.now);
  const isAll = tasks.every((task) => !isBegun(task) || waiting.has(task) || holders.some(({ about }) => about === aboutTask(task.issue)));
  const moved = [...threads.map(({ movedAt }) => movedAt), ...pulls.map(({ movedAt }) => movedAt), ...tasks.map(({ issue }) => timeOf(issue.updatedAt))].reduce((a, b) => Math.max(a, b), 0);
  const counts = {
    // The person's own. What agents do for them is in the pull requests and in what they ask.
    threads: threads.filter((thread) => thread.own && !thread.settled).length, tasks: tasks.filter((task) => task.open).length, pullRequests: pulls.length,
  };
  return {
    standing: asks.length || waits.some(({ on }) => on === 'you') ? 'needs_you' : isHalted ? 'waiting' : running || moved > at.now - MOVING_MS ? 'moving' : 'quiet',
    status: isHalted ? sentence([`${isAll ? 'everything' : 'it'} waits for ${heldUpBy(holders)}`]) : statusOf(counts, waits, asks.length, running) ?? (counts.threads ? null : 'Nothing is open.'),
    next, waitsOn: isHalted ? [...new Set(holders.map(({ on }) => on))] : [],
    asks: asks.length, askCards: asks.map(({ card }) => card), counts, movedAt: isoOf(moved),
  };
}
