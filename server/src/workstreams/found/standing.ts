import { plainWords } from '@dusk/shared/markdown';
import { aboutTask, pullBuild } from '@dusk/shared/types';
import { calendarDayOf, resolveWhenPoint } from '@dusk/shared/when-needed';
import { cutText } from '../../long-texts.js';
import type { FoundWorkstream, TrackerPullRequest, WorkstreamNeed, WorkstreamStep, WorkstreamWait } from '../../types.js';
import type { PullAsked } from '../../pulls/types.js';
import { teamName, YOUR_TURN } from '../github.js';
import { DAY, isMe, type Pull, type Task, type WorkFacts } from './facts.js';
import type { ThreadNeed } from './needs.js';
import type { People } from './people.js';
import type { Share } from './shares.js';

/*
 * Says of a workstream how it stands, from its tasks, its reviews and what its agents ask. All of it follows
 * from what the tools say, without a model, so two people who look at the same tools read the same sentence.
 */

/** An ask in the Inbox, with the thread it came from and when it needs the person. */
export interface OpenAsk extends ThreadNeed {
  since?: string;
  card: string;
}

/** Who and when it is, for all of the list. */
export interface Now {
  requested?: (id: string) => readonly PullAsked[] | null | undefined;
  me: WorkFacts['me'];
  people: People;
  now: number;
  /** The date where the person is, such as `2026-12-24`. */
  today: string;
  /** The zone that they live in. Without one, it is that of this computer. */
  zone?: string;
  /** Until when they put off a due task, by the ID of the task. */
  putOff: ReadonlyMap<string, number>;
}

export type Standing = Pick<FoundWorkstream, 'standing' | 'apart' | 'nextNeeded' | 'thenNeeded' | 'status' | 'next' | 'waitsOn' | 'asks' | 'askCards' | 'counts' | 'movedAt'>;

/** Something moves there while its last change is no older than this. */
const MOVING_MS = 7 * DAY;
/** Somebody is on a task in progress while its last change is no older than this. */
const ON_IT_MS = 2 * DAY;
/** The states in which a task waits for somebody, whatever a team calls them. */
const HELD_UP = /block|wait|hold|pending|feedback|clarif|question|stuck/iu;
export const isHeldUp = ({ open, issue }: Pick<Task, 'open' | 'issue'>) => open && HELD_UP.test(issue.stateName);
const URGENT = ['urgent', 'high', 'normal', 'medium', 'low'];
const STEP_CHARS = 120;
export const TITLE_CHARS = 60;

const NUMBERS = 'no one two three four five six seven eight nine ten eleven twelve'.split(' ');
const spelled = (count: number) => NUMBERS[count] ?? String(count);
const counted = (count: number, one: string, many = `${one}s`) => `${spelled(count)} ${count === 1 ? one : many}`;
const listed = (all: readonly string[]) => (all.length < 3 ? all.join(' and ') : `${all.slice(0, -1).join(', ')} and ${all.at(-1)}`);
/** One sentence of these parts, with a comma before the last. */
const sentence = (parts: readonly string[]) => {
  const text = parts.length > 1 ? `${parts.slice(0, -1).join(', ')}, and ${parts.at(-1)}` : parts[0];
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
};
export const isoOf = (at: number) => (at > 0 ? new Date(at).toISOString() : null);
const timeOf = (at: string | null) => (at ? Date.parse(at) || 0 : 0);

/** The others whose review a pull request waits for, by the name that GitHub or the settings file has. */
export const reviewersOf = ({ pills }: TrackerPullRequest, me: Now['me']) =>
  pills.filter(({ kind }) => kind === 'blocked_on_reviewer').flatMap(({ label }) => label.split(' blocked on ').at(-1)!.split(', ')).filter((name) => name && !isMe(name, me));
const has = ({ pills }: TrackerPullRequest, ...kinds: TrackerPullRequest['pills'][number]['kind'][]) => pills.some(({ kind }) => kinds.includes(kind));

/** Everybody that the tasks and the pull requests name. */
export function* namesIn({ tasks, pulls }: Pick<Share, 'tasks' | 'pulls'>): Generator<string> {
  for (const { issue } of tasks) if (issue.assigneeName) yield* issue.assigneeName.split(', ');
  for (const { shown } of pulls) yield* shown.reviewers;
}

/** Whether something needs the person by today. */
export const isForToday = (need: WorkstreamNeed | null, { now, zone }: Pick<Now, 'now' | 'zone'>): boolean => resolveWhenPoint(need, now, zone).countsToday;

/** How many times to come a row or a group names behind its first. By the next look some of them can have passed. */
const TIMES_AHEAD = 5;
const momentOf = ({ now, day, at, is }: WorkstreamNeed) => [now, day, at, is].join();

/**
 * What a row or a group says of these, which have in front what needs the person first: that one, and the next few after it
 * that are not overdue. Of what is for the same time the first is enough, but for a question: one that the person put off has
 * a line of its own in the panel. A day that is over here can still be today where the page lives, so the last one counts
 * too. An hour that has passed has passed everywhere.
 */
export function nextOf(needs: readonly WorkstreamNeed[], { now, zone }: Pick<Now, 'now' | 'zone'>): Pick<FoundWorkstream, 'nextNeeded' | 'thenNeeded'> {
  const [nextNeeded = null, ...rest] = needs;
  const yesterday = calendarDayOf(now, zone).ordinal - 1;
  const isOver = (need: WorkstreamNeed) => {
    const { heading, item } = resolveWhenPoint(need, now, zone);
    return heading.standing === 'overdue' && (need.at !== null || (item?.day.ordinal ?? 0) < yesterday);
  };
  const said = new Set(nextNeeded ? [momentOf(nextNeeded)] : []);
  const times = rest.filter((need) => !said.has(momentOf(need)) && !isOver(need) && said.add(momentOf(need))).slice(0, TIMES_AHEAD);
  return { nextNeeded, thenNeeded: rest.filter((need) => times.includes(need) || (need.card !== null && need.day !== null && !isOver(need))) };
}

/**
 * What waits there and on whom, the person's own first and then what is late. A task of theirs that others review waits for
 * those, however late it is, and one that they put off waits for nobody until its time comes.
 */
export function waitsIn(share: Pick<Share, 'tasks' | 'pulls'>, { me, people, today, now, putOff, requested }: Now): WorkstreamWait[] {
  const waits: WorkstreamWait[] = [];
  const waiting = inReview(share, me);
  for (const { id, shown, review } of share.pulls) {
    const about = { kind: 'review' as const, text: shown.title, ref: `#${shown.number}`, since: null, url: shown.url, about: pullBuild(shown.url) };
    const requests = requested?.(id);
    if (requests) {
      for (const { kind, name, login, since } of requests) {
        const on = kind === 'team' ? teamName(name) : [login, name].some((one) => one && isMe(one, me)) ? 'you' : people.call(name ?? login ?? 'a team');
        waits.push({ ...about, on, since });
      }
      continue;
    }
    if (review) waits.push({ on: 'you', ...about });
    for (const on of new Set(reviewersOf(shown, me).map((name) => people.call(name)))) waits.push({ on, ...about });
  }
  for (const task of share.tasks) {
    const { issue, open, mine } = task;
    // Nobody has it, so it waits on nobody.
    const [who] = issue.assigneeName?.split(', ') ?? [];
    if (!open || (mine ? waiting.has(task) || (putOff.get(task.id) ?? 0) > now : !who)) continue;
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
export function inReview({ tasks, pulls }: Pick<Share, 'tasks' | 'pulls'>, me: Now['me']): ReadonlySet<Pull | Task> {
  const those = new Map(pulls.filter(({ shown, review }) => !review && reviewersOf(shown, me).length && !has(shown, ...YOUR_TURN)).map((pull) => [pull.id, pull]));
  return new Set([...those.values(), ...tasks.filter((task) => isBegun(task) && task.pulls.size && [...task.pulls].every((id) => those.has(id)))]);
}

/** Whether something there goes on: a pull request that needs more than a review, or a task in progress that somebody moved lately. One that is held up goes on in no case. */
const goesOn = ({ tasks, pulls }: Share, waiting: ReadonlySet<Pull | Task>, now: number) => pulls.some((pull) => !waiting.has(pull))
  || tasks.some((task) => isBegun(task) && !waiting.has(task) && !HELD_UP.test(task.issue.stateName) && timeOf(task.issue.updatedAt) > now - ON_IT_MS);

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

/** What waits for the person by today, with these questions: "One question and one review wait for you, and one task is late". */
function yoursIn(waits: readonly WorkstreamWait[], asks: number): string[] {
  const own = (kind: WorkstreamWait['kind']) => waits.filter((wait) => wait.on === 'you' && wait.kind === kind).length;
  const [reviews, late, due] = [own('review'), own('late'), own('due')];
  const waiting = [...(asks ? [counted(asks, 'question')] : []), ...(reviews ? [counted(reviews, 'review')] : [])];
  return [
    ...(waiting.length ? [`${listed(waiting)} ${asks + reviews === 1 ? 'waits' : 'wait'} for you`] : []),
    ...(late ? [`${counted(late, 'task is', 'tasks are')} late`] : []), ...(due ? [`${counted(due, 'task is', 'tasks are')} due today`] : []),
  ];
}

function statusOf({ tasks, pullRequests }: FoundWorkstream['counts'], waits: readonly WorkstreamWait[], running: number): string | null {
  const others = [...(running ? [running === 1 ? 'an agent is at work' : `${counted(running, 'agent')} are at work`] : []), ...othersIn(waits)];
  if (others.length) return sentence(others.slice(0, 2));
  const parts = [...(tasks ? [counted(tasks, 'task')] : []), ...(pullRequests ? [counted(pullRequests, 'pull request')] : [])];
  return parts.length ? sentence([`${listed(parts)} ${tasks + pullRequests === 1 ? 'is' : 'are'} open`]) : null;
}

/** What a line of Markdown says: a link by its label, and none of the marks around the words. */
export const wordsOf = (line: string): string => {
  const words = plainWords(cutText(line, 2_000));
  return /^[*_`~\s]+$/u.test(words) ? '' : words;
};
export const cut = (text: string, most = STEP_CHARS) => {
  const line = wordsOf(text.trim().split('\n')[0]);
  return line.length > most ? `${line.slice(0, most).replace(/\s+\S*$/u, '')}…` : line;
};

const rank = (one: string) => (URGENT.includes(one) ? URGENT.indexOf(one) : URGENT.length);
/** The more urgent of two tasks first. */
export const byUrgency = (a: Task, b: Task) => rank(a.issue.priority) - rank(b.issue.priority);

/** What the person can go on with there, whatever waits for them: their pull requests, then what they have begun. A task of theirs that others review is no step. */
function stepOf({ tasks, pulls }: Share, waiting: ReadonlySet<Pull | Task>): WorkstreamStep | null {
  const step = (verb: string, ...kinds: Parameters<typeof has>[1][]) => {
    const own = pulls.find(({ forMe, review, shown }) => forMe && !review && has(shown, ...kinds));
    return own && { text: `${verb}: ${cut(own.shown.title)}`, url: own.shown.url };
  };
  const pull = step('Merge', 'ready_to_merge', 'approved') ?? step('Change what the review asks for', 'changes_requested') ?? step('Look at the failed checks', 'checks_failing')
    ?? step('Solve the merge conflict', 'conflicts');
  if (pull) return pull;
  const [task] = tasks.filter((one) => one.open && one.mine && one.issue.stateGroup !== 'backlog' && !waiting.has(one)).sort((a, b) =>
    Number(b.issue.stateGroup === 'started') - Number(a.issue.stateGroup === 'started') || byUrgency(a, b)
      || (a.issue.dueDate ?? '9').localeCompare(b.issue.dueDate ?? '9') || timeOf(b.issue.updatedAt) - timeOf(a.issue.updatedAt));
  return task ? { text: cut(task.issue.title), url: task.issue.url } : null;
}

/** All that can be said of what is in a workstream. `asks` and `needs` have in front what needs the person first. */
export function standingOf(share: Share, asks: readonly OpenAsk[], needs: readonly WorkstreamNeed[], at: Now, running = share.threads.filter((thread) => thread.running).length): Standing {
  const { threads, tasks, pulls } = share;
  const [waits, waiting] = [waitsIn(share, at), inReview(share, at.me)];
  const { nextNeeded, thenNeeded } = nextOf(needs, at);
  const isNeeded = isForToday(nextNeeded, at);
  const step = stepOf(share, waiting);
  // Whoever has a task that others review holds nothing up. The reviewer does.
  const holders = waitsIn({ tasks: tasks.filter((task) => !waiting.has(task)), pulls }, at).filter(({ on }) => on !== 'you');
  // One thing that waits for somebody is not enough: nothing else there may go on, with the person or without them.
  const isHalted = holders.length > 0 && !running && !step && !goesOn(share, waiting, at.now);
  const isAll = !needs.length && tasks.every((task) => !isBegun(task) || waiting.has(task) || holders.some(({ about }) => about === aboutTask(task.issue)));
  const moved = [...threads.map(({ movedAt }) => movedAt), ...pulls.map(({ movedAt }) => movedAt), ...tasks.map(({ issue }) => timeOf(issue.updatedAt))].reduce((a, b) => Math.max(a, b), 0);
  const counts = {
    // The person's own. What agents do for them is in the pull requests and in what they ask.
    threads: threads.filter((thread) => thread.own && !thread.settled).length, tasks: tasks.filter((task) => task.open).length, pullRequests: pulls.length,
  };
  const hasOpen = counts.tasks > 0 || counts.pullRequests > 0;
  const apart = isHalted ? 'waiting' : running || (hasOpen && moved > at.now - MOVING_MS) ? 'moving' : 'quiet';
  const yours = isNeeded ? yoursIn(waits, asks.filter(({ need }) => isForToday(need, at)).length) : [];
  const rest = isHalted ? sentence([`${isAll ? 'everything' : 'it'} waits for ${heldUpBy(holders)}`]) : statusOf(counts, waits, running);
  return {
    standing: isNeeded ? 'needs_you' : apart, apart, nextNeeded, thenNeeded,
    status: yours.length ? sentence(yours) : rest ?? (counts.threads || needs.length ? null : 'Nothing is open.'),
    next: nextNeeded && isNeeded ? { text: `${nextNeeded.card ? 'Answer: ' : ''}${nextNeeded.what}`, url: nextNeeded.url } : step,
    waitsOn: isHalted && !isNeeded ? [...new Set(holders.map(({ on }) => on))] : [],
    asks: asks.length, askCards: asks.map(({ card }) => card), counts, movedAt: isoOf(moved),
  };
}
