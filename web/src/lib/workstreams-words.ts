import { BRAND } from '@dusk/shared/brand';
import { localDayKey } from '@/components/chat/grouping';
import { capital, sinceWords, whenWords } from './comms-words';
import type {
  DismissedWorkstream, FoundTask, FoundWorkstream, ReviewPill, TrackerPullRequest, WorkGroup, WorkPlace, WorkstreamsFinding, WorkstreamSource, WorkstreamStanding,
  WorkstreamWait,
} from './types';
import { isLate, pillsInOrder } from './workstreams-list';

/** The sentences of the Workstreams page. One place, so the row, the panel and the phone agree. */

export const STANDING_WORDS: Record<WorkstreamStanding, string> = {
  needs_you: 'Needs you', moving: 'Moving', waiting: 'Waiting', quiet: 'Quiet',
};
export const TOOL_NAMES: Record<WorkstreamSource, string> = { github: 'GitHub', linear: 'Linear', plane: 'Plane' };
export const PLACE_TOOLS: Record<WorkPlace['kind'], string> = { repository: 'GitHub', linear: 'Linear', plane: 'Plane', t3_project: 'T3' };

/** The three reasons to take one out of the list, and what each of them does. */
export const DISMISS_WORDS: Record<DismissedWorkstream['why'], { label: string; line: string }> = {
  out_of_date: { label: 'Out of date', line: 'It comes back when you write in one of its threads again.' },
  duplicate: { label: 'Duplicate', line: 'Pick the one it belongs to. Everything goes there.' },
  wrong: { label: 'Wrong', line: `${BRAND.name} takes it apart and does not put it together again.` },
};
/** No question is lost with one that is dismissed. */
export const GOES_ON = 'Its threads go on, and their questions still come to Needs you.';

/** Why one is not in the list any more, for the line that brings it back. */
export const dismissedWords = ({ why, of }: Pick<DismissedWorkstream, 'why' | 'of'>, nameOf: (id: string) => string | undefined) => {
  const other = of ? nameOf(of) : undefined;
  return why === 'duplicate' && other ? `Part of “${other}”` : DISMISS_WORDS[why].label;
};

const SMALL = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
/** "three tasks", and "14 tasks" from eleven on. */
const spelled = (n: number, one: string) => `${SMALL[n] ?? n} ${one}${n === 1 ? '' : 's'}`;
/** "3 tasks" */
export const counted = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** "Theo", "Theo and Mira", "Theo and 3 others" */
export const namesInShort = (names: readonly string[]) =>
  names.length < 3 ? names.join(' and ') : `${names[0]} and ${names.length - 1} others`;

export const todayKey = (nowMs: number) => localDayKey(new Date(nowMs).toISOString()) ?? '';

/** Where it stands. The server's words, or else what is open in it. */
export function statusLine({ status, counts, places, movedAt }: FoundWorkstream, nowMs: number): string {
  if (status) return status;
  const open = [counts.tasks && spelled(counts.tasks, 'task'), counts.pullRequests && spelled(counts.pullRequests, 'pull request')].filter(Boolean);
  if (open.length > 0) return `${capital(open.join(' and '))} ${counts.tasks + counts.pullRequests === 1 ? 'is' : 'are'} open.`;
  // Nothing says what is in it, so the only thing known is when somebody worked on it
  if (places.length === 0 && movedAt) return `Last moved ${whenWords(movedAt, nowMs)}.`;
  return 'Nothing is open.';
}

/** "120 tasks and 125 pull requests" */
export const looseLine = ({ tasks, pullRequests }: WorkGroup['loose']) =>
  [tasks && counted(tasks, 'task'), pullRequests && counted(pullRequests, 'pull request')].filter(Boolean).join(' and ');

export interface TaskStateWords {
  text: string;
  tone: 'late' | 'soon' | 'plain';
}

/** Days ahead from which a due day says less than the state of the task. */
const DUE_SOON_DAYS = 7;

/** The state of a task, or its due day when that has passed or comes soon. */
export function taskState(task: Pick<FoundTask, 'dueDate' | 'stateGroup' | 'stateName'>, nowMs: number): TaskStateWords {
  const today = todayKey(nowMs);
  if (isLate(task, today)) return { text: `Late ${sinceWords(task.dueDate, nowMs)}`, tone: 'late' };
  const open = task.stateGroup !== 'completed' && task.stateGroup !== 'cancelled';
  if (open && task.dueDate && task.dueDate <= todayKey(nowMs + (DUE_SOON_DAYS - 1) * 86_400_000)) {
    return { text: `Due ${whenWords(task.dueDate, nowMs)}`, tone: task.dueDate === today ? 'soon' : 'plain' };
  }
  return { text: task.stateName, tone: 'plain' };
}

const PILL_WORDS: Record<Exclude<ReviewPill['kind'], 'blocked_on_reviewer'>, string> = {
  review_by_you: 'Review by you', review_required: 'Needs a review', changes_requested: 'Changes asked for', checks_failing: 'Checks fail',
  conflicts: 'Merge conflict', ready_to_merge: 'Ready to merge', approved: 'Approved', draft: 'Draft', open: 'Open',
};
/** The names in "PR open · Code review blocked on Theo Marchetti, Mira Olsen" */
export const reviewersIn = ({ label }: ReviewPill) =>
  label.replace(/^PR open · /, '').replace(/^(Code review blocked on|Waits on|Blocked on)\s+/i, '').split(/,\s*/).filter(Boolean);
export const pillWords = (pill: ReviewPill) =>
  pill.kind === 'blocked_on_reviewer' ? `Waits on ${namesInShort(reviewersIn(pill))}` : PILL_WORDS[pill.kind] ?? pill.label;

// ---- A pull request, and what waits ----

type Waits = readonly WorkstreamWait[];
const reviewOf = (url: string, waits: Waits) => waits.filter((wait) => wait.kind === 'review' && wait.url === url);
/** Everybody else whose review it waits for, called as they are in the rest of the page and not as GitHub has them. */
export function reviewersOf({ url, pills }: TrackerPullRequest, waits: Waits): string[] {
  const named = reviewOf(url, waits).filter(({ on }) => on !== 'you').map(({ on }) => on);
  return named.length > 0 ? named : pills.filter(({ kind }) => kind === 'blocked_on_reviewer').flatMap(reviewersIn);
}
const PULL_WORDS: Record<Exclude<ReviewPill['kind'], 'blocked_on_reviewer'>, string> = {
  review_by_you: 'waiting on your review', review_required: 'needs a review', changes_requested: 'changes asked for', checks_failing: 'tests failing',
  conflicts: 'merge conflict', ready_to_merge: 'ready to merge', approved: 'approved', draft: 'draft', open: 'open',
};
/** How a pull request stands, what the person has to do first: "Waiting on your review, tests failing, last moved on Monday". */
export function pullWords(pull: TrackerPullRequest, waits: Waits, nowMs: number): string {
  const people = reviewersOf(pull, waits);
  const by = people.length === 1 ? `${people[0]}'s review` : `reviews by ${namesInShort(people)}`;
  const since = reviewOf(pull.url, waits)[0]?.since;
  return capital([
    ...pillsInOrder(pull.pills).map(({ kind }) => (kind === 'blocked_on_reviewer' ? `waiting on ${by}` : PULL_WORDS[kind])),
    since && `last moved ${whenWords(since, nowMs)}`,
  ].filter(Boolean).join(', ')) || 'Open';
}

/** How something stands that waits, under its title. Its tool only says when it last moved. */
export function waitLineWords({ on, kind, since }: WorkstreamWait, nowMs: number): string {
  if (kind === 'late' || kind === 'due') return `${kind === 'late' ? 'Was due' : 'Due'} ${whenWords(since, nowMs)}`.trim();
  const whose = on === 'you' ? 'you' : on;
  return `Waiting on ${kind === 'review' ? (on === 'you' ? 'your review' : `${on}'s review`) : whose}${since ? `, last moved ${whenWords(since, nowMs)}` : ''}`;
}
/** The same in few words beside its title, for what waits on the person. */
export const briefWaitWords = (wait: WorkstreamWait, nowMs: number): string =>
  wait.kind === 'late' || wait.kind === 'due' ? waitLineWords(wait, nowMs) : `Your ${wait.kind === 'review' ? 'review' : 'answer'}${wait.since ? `, moved ${whenWords(wait.since, nowMs)}` : ''}`;

/** What moving a place does to the others that hold it, said before the press. */
export const SHARED_PLACE = 'Other workstreams use it too. Once you move it, it belongs to one alone.';

/** Which part of a project belongs here, so that a workstream never claims all of it. */
export function partWords({ part, shared, kind }: WorkPlace): string | null {
  if (part?.by === 'start') return `Tasks that start with “${part.text}:”`;
  if (part?.by === 'name') return `Tasks that say “${part.text}”`;
  if (part) return 'Some of its tasks';
  if (!shared) return null;
  return kind === 'repository' || kind === 't3_project' ? 'Other workstreams use it too' : 'Shared with other workstreams';
}

/** One thing that waits, as the panel says it. */
export function waitWords({ on, kind, text, ref, since }: WorkstreamWait, nowMs: number): { title: string; meta: string; late: boolean } {
  const title = on === 'you'
    ? (kind === 'review' ? `Review: ${text}` : text)
    : `${on}${kind === 'review' ? ' reviews' : ''}: ${text}`;
  const day = kind === 'late' ? 'was due ' : 'due ';
  const when = !since ? '' : kind === 'late' || kind === 'due' ? `${day}${whenWords(since, nowMs)}` : `last moved ${whenWords(since, nowMs)}`;
  return { title, meta: capital([ref, when].filter(Boolean).join(' · ')), late: kind === 'late' };
}

/** What a look does just now, in a word or two and in a whole sentence. Null while none is running. */
export function lookingWords({ state, plan }: Pick<WorkstreamsFinding, 'state' | 'plan'>): { short: string; long: string } | null {
  if (state === 'reading') return { short: 'Looking again', long: 'Looking through your threads, repositories and projects.' };
  if (state === 'asking') return { short: 'Sorting', long: `${plan ?? 'Your plan'} is sorting your work. Go on, the list changes when it is done.` };
  return null;
}

/** "Last moved 12 minutes ago", under where a workstream stands. */
export const movedWords = (movedAt: string | null, nowMs: number) => (movedAt ? `Last moved ${whenWords(movedAt, nowMs)}` : '');

/**
 * Two letters for a face. A first name alone gives its first two, so that Theo and Tom differ, and when two
 * people beside each other would still look the same, the second letter is one that tells them apart.
 */
export function faceLetters(name: string, beside: readonly string[] = []): string {
  const words = name.replace(/[^\p{L}\p{N}\s]/gu, ' ').trim().split(/\s+/).filter(Boolean).map((word) => Array.from(word));
  if (words.length === 0) return '?';
  const [first] = words;
  if (words.length > 1) return (first[0] + words.at(-1)![0]).toUpperCase();
  const pair = (letters: readonly string[]) => letters[0].toUpperCase() + (letters[1] ?? '').toLowerCase();
  const alike = beside.filter((other) => other !== name && faceLetters(other) === pair(first)).map((other) => other.toLowerCase());
  if (alike.length === 0) return pair(first);
  const second = first[1]?.toLowerCase();
  let tells = first.findIndex((letter, at) => at > 1 && alike.every((other) => Array.from(other)[at] !== letter.toLowerCase()));
  // Dan ends before Dana does and keeps "Da", so the last letter of Dana would give both the same face
  if (first[tells]?.toLowerCase() === second && alike.some((other) => Array.from(other).length <= tells)) {
    tells = first.findIndex((letter, at) => at > 1 && letter.toLowerCase() !== second);
  }
  return tells < 0 ? pair(first) : pair([first[0], first[tells]]);
}
