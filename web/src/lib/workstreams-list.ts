import { WORKSTREAM_STANDINGS } from '@dusk/shared';
import type {
  FinishedWork, FoundPullRequest, FoundTask, FoundWorkstream, FoundWorkstreamDetail, ReviewPill, TrackerPullRequest, WorkGroup, WorkPlace,
  WorkstreamsAnswer, WorkstreamStanding, WorkstreamWait,
} from './types';

/** Which workstreams the page shows, and in which order. No screen, no words. */

export const WORK_TABS = ['all', 'needs_you', 'done', 'moving', 'waiting'] as const;
export type WorkTab = (typeof WORK_TABS)[number];

/** What a search found inside a workstream, when what the row shows does not hold the words. */
export interface WorkFound {
  kind: 'task' | 'pull_request' | 'place' | 'context' | 'finished';
  ref: string | null;
  text: string;
}

export interface WorkHit {
  row: FoundWorkstream;
  found: WorkFound | null;
}

/** One part of the list: the pinned ones, or a group. */
export interface WorkSection {
  /** The group's ID, or `pinned`. */
  id: string;
  name: string;
  pinned: boolean;
  /** How many stand in it, the quiet ones too. */
  count: number;
  rows: WorkHit[];
  /** Those that one line stands for until it is pressed. */
  quiet: WorkHit[];
  /** What belongs to the group and to none of its workstreams. In a search, how much of that has the words. */
  loose: WorkGroup['loose'] | null;
  /** The newest of those that a search found, and the words that it found them by. */
  looseFound: { first: WorkFound; words: string } | null;
  /** The words of a search, where the person wrote them about the group. */
  found: string | null;
}

export const PINNED = 'pinned';

/** What an agent finished there, once that is what the workstream stands for. */
export const doneIn = ({ standing, finished }: Pick<FoundWorkstream, 'standing' | 'finished'>): FinishedWork | null => (standing === 'done' ? finished[0] ?? null : null);

const rank = (standing: WorkstreamStanding) => WORKSTREAM_STANDINGS.indexOf(standing);
/** The one that needs the person first. The server's order stands among equals. */
const byStanding = (a: WorkHit, b: WorkHit) => rank(a.row.standing) - rank(b.row.standing);

/** Where everything stood when the list was last put in order. */
export interface WorkOrder {
  /** The place of each group. */
  groups: Map<string, number>;
  /** The place of each row, how it stood when it got that place, and whether it was among the quiet ones. */
  rows: Map<string, { at: number; standing: WorkstreamStanding; folded: boolean }>;
}

export function orderOf(sections: readonly WorkSection[]): WorkOrder {
  const rows = sections.flatMap(({ rows: shown, quiet }) => [...shown.map(({ row }) => ({ row, folded: false })), ...quiet.map(({ row }) => ({ row, folded: true }))]);
  return {
    groups: new Map(sections.map(({ id }, at) => [id, at])),
    rows: new Map(rows.map(({ row: { id, standing }, folded }, at) => [id, { at, standing, folded }])),
  };
}
/**
 * Gives a place to what came into the list since, right where it stands: what is new, and a row that came out from behind
 * the line of the quiet ones. Without one it would go somewhere else as soon as the person has answered it.
 */
export function takeIn(order: WorkOrder, sections: readonly WorkSection[]): void {
  let nextGroup = Math.max(-1, ...order.groups.values()) + 1;
  let nextRow = Math.max(-1, ...[...order.rows.values()].map(({ at }) => at)) + 1;
  for (const { id, rows, quiet } of sections) {
    if (!order.groups.has(id)) order.groups.set(id, nextGroup++);
    for (const { row } of [...rows, ...quiet]) {
      const place = order.rows.get(row.id);
      if (place && !(place.folded && row.standing !== 'quiet')) continue;
      order.rows.set(row.id, { at: nextRow++, standing: row.standing, folded: quiet.some((hit) => hit.row.id === row.id) });
    }
  }
}
/** What had no place stands after everything that had one. */
const LAST = Number.MAX_SAFE_INTEGER;

export interface ShownWork {
  groups: WorkGroup[];
  rows: FoundWorkstream[];
}

/** The groups that are not hidden and their workstreams, of one group or of all. */
export function shownWork({ groups: all, workstreams }: Pick<WorkstreamsAnswer, 'groups' | 'workstreams'>, groupId: string | null = null): ShownWork {
  const groups = all.filter((group) => !group.hidden && (groupId === null || group.id === groupId));
  const ids = new Set(groups.map(({ id }) => id));
  return { groups, rows: workstreams.filter((row) => ids.has(row.groupId)) };
}

const inTab = (row: FoundWorkstream, tab: WorkTab) => tab === 'all' || row.standing === tab;

export const countWork = (rows: readonly FoundWorkstream[]): Record<WorkTab, number> =>
  Object.fromEntries(WORK_TABS.map((tab) => [tab, rows.filter((row) => inTab(row, tab)).length])) as Record<WorkTab, number>;

/** Letters without their accents, so "cafe" finds "Cafés". */
const plain = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
export const searchWords = (query: string): string[] => plain(query).split(/\s+/).filter(Boolean);
/** "harbor" and "studio" of "Harbor-Studio". */
const wordsIn = (text: string) => plain(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
/** Whether a word is the start of one in this name. */
const begins = (name: string, word: string) => [...searchWords(name), ...wordsIn(name)].some((part) => part.startsWith(word));
/** Whether every word stands in one of the texts. */
const holds = (words: readonly string[], texts: readonly (string | null | undefined)[]) => {
  const all = texts.map((text) => plain(text ?? ''));
  return words.every((word) => all.some((text) => text.includes(word)));
};

/** How much of a text stands before the words that were found in it. */
const BEFORE = 28;
/** The part of a longer text that holds the first of these words. */
export function partWith(words: readonly string[], text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  // Without their accents some letters are more than one, so the place is looked up word by word
  const parts = line.split(' ');
  const at = parts.findIndex((part) => words.some((word) => plain(part).includes(word)));
  let from = Math.max(0, at);
  for (let room = BEFORE; from > 0 && parts[from - 1].length < room; from -= 1) room -= parts[from - 1].length + 1;
  return `${from > 0 ? '… ' : ''}${parts.slice(from).join(' ')}`;
}

const taskTexts = (task: FoundTask) => [task.issueKey, task.title, task.assigneeName, ...task.labels];
const pullTexts = ({ title, repository, number, reviewers }: TrackerPullRequest) => [title, repository, `#${number}`, ...reviewers];
const taskFound = ({ issueKey, title }: FoundTask): WorkFound => ({ kind: 'task', ref: issueKey, text: title });
const pullFound = ({ number, title }: TrackerPullRequest): WorkFound => ({ kind: 'pull_request', ref: `#${number}`, text: title });
const waitFound = ({ on, kind, ref, text }: WorkstreamWait): WorkFound => ({ kind: kind === 'review' ? 'pull_request' : 'task', ref, text: `${on}: ${text}` });

type Waits = readonly WorkstreamWait[];
/** Everybody else whose review a pull request waits for, called as they are in the rest of the page and not as GitHub has them. */
export const reviewersOf = ({ url }: Pick<TrackerPullRequest, 'url'>, waits: Waits): string[] =>
  waits.filter((wait) => wait.kind === 'review' && wait.url === url && wait.on !== 'you').map(({ on }) => on);

/** A search among the tasks and pull requests of one list. */
export const tasksWith = (query: string, tasks: readonly FoundTask[]) => tasks.filter((task) => holds(searchWords(query), taskTexts(task)));
export const pullsWith = (query: string, pulls: readonly FoundPullRequest[], waits: Waits = []) =>
  pulls.filter((pull) => holds(searchWords(query), [...pullTexts(pull), ...reviewersOf(pull, waits)]));

/** What a workstream holds beyond its row, once it is read. */
export type WorkInside = Pick<FoundWorkstreamDetail, 'tasks' | 'pullRequests'> & Partial<Pick<FoundWorkstreamDetail, 'waits'>>;

/** Null when the words stand nowhere in it. */
function hitFor(row: FoundWorkstream, groupName: string, words: readonly string[], inside: WorkInside | undefined): WorkHit | null {
  if (holds(words, [row.name, groupName])) return { row, found: null };
  // Somebody's name finds what they have to do there: a thing with all the other words, or else one where the names on the row have those
  const theirs = (inside?.waits ?? []).filter(({ on }) => on !== 'you' && words.some((word) => begins(on, word)));
  const doing = (...more: string[]) => theirs.find(({ on, text, ref }) => holds(words.filter((word) => !begins(on, word)), [text, ref, ...more]));
  const wait = doing() ?? doing(row.name, groupName, ...row.waitsOn);
  if (wait) return { row, found: waitFound(wait) };
  const done = doneIn(row);
  const seen = [row.name, groupName, done ? done.what : row.status, done?.look ?? row.next?.text, ...row.waitsOn];
  if (holds(words, seen)) return { row, found: null };
  const texts = ({ what, look, thread }: FinishedWork) => [what, look, thread];
  const behind = [row.context, row.about, ...row.places.map(({ name }) => name), ...row.finished.flatMap(texts)];
  const tasks = inside?.tasks ?? [];
  const pulls = inside?.pullRequests ?? [];
  if (!holds(words, [...seen, ...behind, ...theirs.map(({ on }) => on), ...tasks.flatMap(taskTexts), ...pulls.flatMap(pullTexts)])) return null;
  // The thing that explains it best: one that holds every word the row does not show
  const missing = words.filter((word) => !holds([word], seen));
  if (row.context && holds(missing, [row.context])) return { row, found: { kind: 'context', ref: null, text: partWith(missing, row.context) } };
  const piece = row.finished.find((one) => holds(missing, texts(one)));
  if (piece) return { row, found: { kind: 'finished', ref: null, text: texts(piece).find((text) => holds(missing, [text])) ?? piece.what } };
  const task = tasks.find((one) => holds(missing, taskTexts(one)));
  if (task) return { row, found: taskFound(task) };
  const pull = pulls.find((one) => holds(missing, pullTexts(one)));
  if (pull) return { row, found: pullFound(pull) };
  const place = row.places.find(({ name }) => holds(missing, [name]));
  return { row, found: place ? { kind: 'place', ref: null, text: place.name } : theirs[0] ? waitFound(theirs[0]) : null };
}

/** What a search finds among the work of a group that belongs to no workstream. Beside other words, those of the group's name need not stand in it. */
function looseWith(words: readonly string[], groupName: string, inside: WorkInside | undefined): Pick<WorkSection, 'loose' | 'looseFound'> {
  const own = words.filter((word) => !begins(groupName, word));
  const rest = (own.length > 0 ? own : words).join(' ');
  const tasks = tasksWith(rest, inside?.tasks ?? []);
  const pulls = pullsWith(rest, inside?.pullRequests ?? [], inside?.waits);
  if (tasks.length + pulls.length === 0) return { loose: null, looseFound: null };
  return {
    loose: { tasks: tasks.length, pullRequests: pulls.length },
    looseFound: { first: tasks[0] ? taskFound(tasks[0]) : pullFound(pulls[0]), words: rest },
  };
}

export interface ListedWork {
  tab: WorkTab;
  query: string;
  /** The tasks and pull requests of a workstream, as far as they are read. */
  inside?: (id: string) => WorkInside | undefined;
  /** Those of a group that belong to none of its workstreams, the newest first. */
  without?: (groupId: string) => WorkInside | undefined;
  /** The places to keep. What is new comes after its equals, so that as little as possible moves. */
  order?: WorkOrder | null;
}

/** The parts of the page in their order. */
export function listWork({ groups, rows }: ShownWork, { tab, query, inside, without, order = null }: ListedWork): WorkSection[] {
  const words = searchWords(query);
  const names = new Map(groups.map(({ id, name }) => [id, name]));
  /** The place a row keeps. Behind the line of the quiet ones it has none to keep, once it is not quiet any more. */
  const placeOf = (row: FoundWorkstream) => {
    const place = order?.rows.get(row.id);
    return place?.folded && row.standing !== 'quiet' ? undefined : place;
  };
  const standingOf = (row: FoundWorkstream) => placeOf(row)?.standing ?? row.standing;
  const inOrder = ({ row: a }: WorkHit, { row: b }: WorkHit) =>
    rank(standingOf(a)) - rank(standingOf(b)) || (placeOf(a)?.at ?? LAST) - (placeOf(b)?.at ?? LAST);
  const hits = rows
    .filter((row) => inTab(row, tab) || placeOf(row) !== undefined)
    .flatMap((row) => hitFor(row, names.get(row.groupId) ?? '', words, words.length > 0 ? inside?.(row.id) : undefined) ?? []);
  // Somebody who looks for something sees it at once. So does somebody whose whole work rests.
  const whole = tab === 'all' && words.length === 0;
  const folds = whole && hits.some(({ row }) => row.standing !== 'quiet');

  const sections = groups.flatMap((group): WorkSection[] => {
    const own = hits.filter(({ row }) => row.groupId === group.id && !row.pinned).sort(inOrder);
    const searched = tab === 'all' && words.length > 0;
    // What was read of it can be from before the last of it went to a workstream
    const some = group.loose.tasks + group.loose.pullRequests > 0;
    const { loose, looseFound } = searched && some ? looseWith(words, group.name, without?.(group.id)) : { loose: whole && some ? group.loose : null, looseFound: null };
    const found = searched && group.context && holds(words, [group.context]) ? partWith(words, group.context) : null;
    if (own.length === 0 && !loose && !found) return [];
    const quiet = own.filter(({ row }) => placeOf(row)?.folded ?? (folds && row.standing === 'quiet'));
    return [{
      id: group.id, name: group.name, pinned: false, count: own.length, rows: own.filter((hit) => !quiet.includes(hit)), quiet, loose, looseFound, found,
    }];
  });
  const best = ({ rows: shown, quiet }: WorkSection) =>
    Math.min(WORKSTREAM_STANDINGS.length, ...[...shown, ...quiet].map(({ row }) => rank(row.standing)));
  const groupAt = ({ id }: WorkSection) => order?.groups.get(id) ?? LAST;
  sections.sort((a, b) => groupAt(a) - groupAt(b) || best(a) - best(b));

  const pinned = hits.filter(({ row }) => row.pinned).sort(inOrder);
  return pinned.length === 0 ? sections : [
    { id: PINNED, name: 'Pinned', pinned: true, count: pinned.length, rows: pinned, quiet: [], loose: null, looseFound: null, found: null }, ...sections,
  ];
}

/** The rows as they stand on the page, with the folded ones where their fold is open. */
export const rowsInOrder = (sections: readonly WorkSection[], unfolded: ReadonlySet<string>): FoundWorkstream[] =>
  sections.flatMap(({ id, rows, quiet }) => [...rows, ...(unfolded.has(id) ? quiet : [])].map(({ row }) => row));

/** The one to show when nobody chose: the first that needs the person, or else the most pressing one. */
export function firstToShow(sections: readonly WorkSection[]): string | null {
  const hits = sections.flatMap(({ rows, quiet }) => [...rows, ...quiet]);
  return [...hits].sort(byStanding)[0]?.row.id ?? null;
}

// ---- What a person picks one from ----

/** Zero for one that is called just what was typed. It stands first, because Enter takes the first one. */
const exactly = (name: string, query: string) => Number(plain(name) !== plain(query.trim()));

/** The groups that a name may mean, and whether one of them is called just that. */
export function groupsNamed(groups: readonly WorkGroup[], query: string): { found: WorkGroup[]; same: boolean } {
  const words = searchWords(query);
  const visible = groups.filter(({ hidden }) => !hidden);
  const found = visible.filter(({ name }) => holds(words, [name])).sort((a, b) => exactly(a.name, query) - exactly(b.name, query));
  return { found, same: visible.some(({ name }) => exactly(name, query) === 0) };
}

export interface OtherWork {
  row: FoundWorkstream;
  groupName: string;
}

/** Words that say which work it is. Short ones such as "and" say nothing. */
const tellingWords = (name: string) => wordsIn(name).filter((word) => word.length > 3);
const alike = (a: string, b: string) => {
  const [one, other] = [plain(a), plain(b)];
  return one.includes(other) || other.includes(one) || tellingWords(a).some((word) => tellingWords(b).includes(word));
};

/**
 * The ones that a workstream may be part of: those with a like name first, then those of its own group, then the others.
 * `name` is what they are compared with, for a repository or project that goes to one of them.
 */
export function otherWork(row: FoundWorkstream, rows: readonly FoundWorkstream[], groups: readonly WorkGroup[], query = '', name = row.name): OtherWork[] {
  const words = searchWords(query);
  const names = new Map(groups.filter(({ hidden }) => !hidden).map(({ id, name: group }) => [id, group]));
  const near = (other: FoundWorkstream) => (alike(name, other.name) ? 0 : other.groupId === row.groupId ? 1 : 2);
  return rows
    .filter((other) => other.id !== row.id && names.has(other.groupId) && holds(words, [other.name, names.get(other.groupId)]))
    .sort((a, b) => exactly(a.name, query) - exactly(b.name, query) || near(a) - near(b))
    .map((other) => ({ row: other, groupName: names.get(other.groupId)! }));
}

export interface OtherPlace {
  place: WorkPlace;
  /** The first of the workstreams that hold it. */
  holder: FoundWorkstream;
}

/** The repositories and projects that a workstream does not have yet: those of its own group first, each once. */
export function otherPlaces(row: FoundWorkstream, rows: readonly FoundWorkstream[], groups: readonly WorkGroup[], query = ''): OtherPlace[] {
  const words = searchWords(query);
  const names = new Map(groups.filter(({ hidden }) => !hidden).map(({ id, name }) => [id, name]));
  const seen = new Set(row.places.map(({ id }) => id));
  /** Zero for a repository that is called just what was typed, also without its owner. */
  const called = ({ place: { name } }: OtherPlace) => Math.min(exactly(name, query), exactly(name.split('/').at(-1)!, query));
  return rows
    .filter((other) => other.id !== row.id && names.has(other.groupId))
    .sort((a, b) => Number(a.groupId !== row.groupId) - Number(b.groupId !== row.groupId))
    .flatMap((holder) => placesInOrder(holder.places).flatMap((place) => {
      if (seen.has(place.id) || !holds(words, [place.name, place.part?.text, holder.name, names.get(holder.groupId)])) return [];
      seen.add(place.id);
      return [{ place, holder }];
    }))
    .sort((a, b) => called(a) - called(b));
}

// ---- What one workstream holds ----

export const isOpenTask = ({ stateGroup }: Pick<FoundTask, 'stateGroup'>) => stateGroup !== 'completed' && stateGroup !== 'cancelled';

const PILL_ORDER: readonly ReviewPill['kind'][] = [
  'review_by_you', 'blocked_on_reviewer', 'review_required', 'changes_requested', 'checks_failing', 'conflicts', 'ready_to_merge', 'approved', 'draft', 'open',
];
/** What the person has to do stands before what others have to. */
export const pillsInOrder = (pills: readonly ReviewPill[]): ReviewPill[] =>
  [...pills].sort((a, b) => PILL_ORDER.indexOf(a.kind) - PILL_ORDER.indexOf(b.kind));

/** Whose turn it is on a pull request, or what stops it. */
export type PullTurn = 'you' | 'stuck' | 'others' | 'ready' | 'open' | 'idle';
/** What needs something stands before what goes on by itself. */
const TURN_ORDER: readonly PullTurn[] = ['you', 'stuck', 'others', 'ready', 'open', 'idle'];
const TURN_OF: Record<ReviewPill['kind'], PullTurn> = {
  review_by_you: 'you', changes_requested: 'stuck', checks_failing: 'stuck', conflicts: 'stuck', blocked_on_reviewer: 'others', review_required: 'others',
  ready_to_merge: 'ready', approved: 'ready', draft: 'idle', open: 'open',
};
export const pullTurn = ({ pills }: Pick<TrackerPullRequest, 'pills'>): PullTurn => TURN_ORDER.find((turn) => pills.some(({ kind }) => TURN_OF[kind] === turn)) ?? 'open';

const hasPill = (pulls: readonly TrackerPullRequest[], ...kinds: ReviewPill['kind'][]) =>
  pulls.some(({ pills }) => pills.some(({ kind }) => kinds.includes(kind)));

/** `today` as `2026-12-24`, on the person's calendar. */
export const isLate = (task: Pick<FoundTask, 'stateGroup' | 'dueDate'>, today: string) =>
  isOpenTask(task) && task.dueDate !== null && task.dueDate < today;

/** The person's own first, then what moves or is stuck, then what is still to begin. */
function pressing(task: FoundTask, today: string): number {
  if (hasPill(task.pullRequests, 'review_by_you') || (task.mine && task.dueDate !== null && task.dueDate <= today && isOpenTask(task))) return 0;
  if (task.stateGroup === 'started' || isLate(task, today) || task.pullRequests.length > 0) return 1;
  return task.stateGroup === 'backlog' ? 3 : 2;
}

export interface WorkContents {
  tasks: FoundTask[];
  done: FoundTask[];
  pullRequests: FoundPullRequest[];
}

/** What a workstream or a group holds, sorted for reading. `newest` keeps the order of the server, which is by time. */
export function contentsOf({ tasks, pullRequests }: WorkInside, today: string, order: 'pressing' | 'newest' = 'pressing'): WorkContents {
  const [open, done] = [tasks.filter(isOpenTask), tasks.filter((task) => !isOpenTask(task))];
  if (order === 'newest') return { tasks: open, done, pullRequests: [...pullRequests] };
  const rank = (pull: FoundPullRequest) => TURN_ORDER.indexOf(pullTurn(pull));
  return {
    tasks: open.sort((a, b) => pressing(a, today) - pressing(b, today)),
    done,
    pullRequests: [...pullRequests].sort((a, b) => rank(a) - rank(b)),
  };
}

/** What the panel shows of a workstream, in the order of its switch. */
export const PANEL_PARTS = ['needs', 'done', 'pulls', 'about'] as const;
export type PanelPart = (typeof PANEL_PARTS)[number];

/** How many things there need the person: questions, reviews, and late or due tasks. */
export const needsIn = ({ asks }: Pick<FoundWorkstream, 'asks'>, detail: Pick<FoundWorkstreamDetail, 'waits'> | undefined) =>
  asks + (detail?.waits ?? []).filter(({ on }) => on === 'you').length;

/** The parts that have something in them. Until it is read, the row knows whether something needs the person. */
export function partsOf(row: Pick<FoundWorkstream, 'asks' | 'standing' | 'counts' | 'finished'>, detail: Pick<FoundWorkstreamDetail, 'waits'> | undefined): PanelPart[] {
  const has: Record<PanelPart, boolean> = {
    needs: needsIn(row, detail) > 0 || (!detail && row.standing === 'needs_you'), done: row.finished.length > 0, pulls: row.counts.pullRequests > 0, about: true,
  };
  return PANEL_PARTS.filter((part) => has[part]);
}

/** The part that shows: the one that was asked for, or else the first that has something in it. */
export const partShown = (parts: readonly PanelPart[], asked: PanelPart | null): PanelPart => (asked && parts.includes(asked) ? asked : parts[0]);

const PLACE_ORDER: readonly WorkPlace['kind'][] = ['repository', 'linear', 'plane', 't3_project'];
/** Repositories first. With `each`, no more than so many of a kind. */
export function placesInOrder(places: readonly WorkPlace[], each = Infinity): WorkPlace[] {
  return PLACE_ORDER.flatMap((kind) => places.filter((place) => place.kind === kind).slice(0, each));
}
