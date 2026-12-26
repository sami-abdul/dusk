import { WORKSTREAM_STANDINGS } from '@dusk/shared';
import { plainWords } from '@dusk/shared/markdown';
import { compareNextWhen, whenBucketRank, type CardWhen, type WhenHeading } from '@dusk/shared/when-needed';
import { whenOf } from './workstreams-need';
import type {
  FinishedWork, FoundPullRequest, FoundTask, FoundWorkstream, FoundWorkstreamDetail, ReviewPill, TrackerPullRequest, WorkBuildCounts, WorkGroup, WorkPlace,
  WorkstreamNeed, WorkstreamsAnswer, WorkstreamStanding, WorkstreamWait,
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

/** One with its place: how pressing it is, and the day on which it needs the person. */
export interface PlacedHit extends WorkHit {
  level: number;
  day: WhenHeading;
}

/** A line for what a group needs the person for in none of its workstreams, and how many rows of its day stand above it. */
export interface GroupNeed {
  group: WorkGroup;
  under: number;
}

/** One part of the list: a group, the pinned ones, or a day on which the person is needed. */
export interface WorkSection {
  /** The ID of the group or of the day, or `pinned`. */
  id: string;
  name: string;
  kind: 'group' | 'pinned' | 'day';
  /** The day, where that is what it stands for. */
  day: WhenHeading | null;
  /** How many stand in it, the quiet ones too. */
  count: number;
  rows: PlacedHit[];
  /** Those that one line stands for until it is pressed. */
  quiet: PlacedHit[];
  /** What belongs to the group and to none of its workstreams. In a search, how much of that has the words. With nothing counted, its line is there for `nextNeeded` alone. */
  loose: WorkGroup['loose'] | null;
  /** The newest of those that a search found, and the words that it found them by. */
  looseFound: { first: WorkFound; words: string } | null;
  /** The words of a search, where the person wrote them about the group. */
  found: string | null;
  /** What the group needs the person for in what belongs to none of its workstreams. Null once that is dealt with and its line is still there. */
  nextNeeded?: WorkstreamNeed | null;
  /** On a day: the groups that need the person then for something like that, or did until they dealt with it. */
  groups: GroupNeed[];
}

export const PINNED = 'pinned';

/** What an agent finished there, once that is what the workstream stands for. */
export const doneIn = ({ standing, finished }: Pick<FoundWorkstream, 'standing' | 'finished'>): FinishedWork | null => (standing === 'done' ? finished[0] ?? null : null);

const rank = (standing: WorkstreamStanding) => WORKSTREAM_STANDINGS.indexOf(standing);
/** How soon the person has to look at one. What is finished comes right after what needs them today, and before a later day. */
const LEVELS = ['overdue', 'today', 'done', 'later', 'no_date', 'moving', 'waiting', 'quiet'] as const;
const QUIET = LEVELS.indexOf('quiet');
function levelOf({ standing, apart, nextNeeded }: FoundWorkstream, { heading, countsToday }: CardWhen): number {
  const own = nextNeeded ? apart : standing;
  return LEVELS.indexOf(countsToday ? heading.standing : own === 'done' ? 'done' : nextNeeded ? heading.standing : own === 'needs_you' ? 'today' : own);
}
/** How pressing a whole group is. A day to come does not move it. */
const pressingAt = (level: number): WorkstreamStanding => {
  const is = LEVELS[level];
  return is === 'overdue' || is === 'today' ? 'needs_you' : is === 'later' || is === 'no_date' ? 'moving' : is;
};

/** Which of two days comes first. */
const compareDays = (a: WhenHeading, b: WhenHeading) => whenBucketRank(a.kind) - whenBucketRank(b.kind) || a.id.localeCompare(b.id);
/** Whether something needs the person before the day under which it stands. There it cannot stay, whoever is at the list. */
const isBefore = (now: WhenHeading | null, day: WhenHeading | null | undefined) => Boolean(now && day && compareDays(now, day) < 0);

/** Where everything stood when the list was last put in order. */
export interface WorkOrder {
  /** The place of each group. */
  groups: Map<string, number>;
  /** The place of each row, how pressing it was when it got that place, on which day, and whether it was among the quiet ones. */
  rows: Map<string, { at: number; folded: boolean } & Pick<PlacedHit, 'level' | 'day'>>;
  /** The place among the rows of each line for what a group needs the person for, and its day. Null where the group itself stands over it. */
  needs: Map<string, { at: number; day: WhenHeading | null }>;
}

/** What stands in one part of the list, from the top down: its rows, and the lines of what groups need the person for. */
const linesOf = ({ id, rows, quiet, groups, nextNeeded }: WorkSection): ({ hit: PlacedHit; folded: boolean } | { needs: string })[] => {
  const after = (under: number) => groups.flatMap((line) => (line.under === under ? [{ needs: line.group.id }] : []));
  return [
    ...rows.flatMap((hit, at) => [...after(at), { hit, folded: false }]), ...after(rows.length),
    ...quiet.map((hit) => ({ hit, folded: true })), ...(nextNeeded === undefined ? [] : [{ needs: id }]),
  ];
};

export function orderOf(sections: readonly WorkSection[]): WorkOrder {
  const order: WorkOrder = { groups: new Map(), rows: new Map(), needs: new Map() };
  takeIn(order, sections);
  return order;
}
/**
 * Gives a place to what came into the list since, right where it stands: what is new, a row that came out from behind the
 * line of the quiet ones, and what went under an earlier day. Without one it would go somewhere else as soon as the person
 * has answered it.
 */
export function takeIn(order: WorkOrder, sections: readonly WorkSection[]): void {
  let nextGroup = Math.max(-1, ...order.groups.values()) + 1;
  let next = Math.max(-1, ...[...order.rows.values(), ...order.needs.values()].map(({ at }) => at)) + 1;
  for (const section of sections) {
    if (!order.groups.has(section.id)) order.groups.set(section.id, nextGroup++);
    for (const line of linesOf(section)) {
      if ('needs' in line) {
        const its = order.needs.get(line.needs);
        if (!its || isBefore(section.day, its.day)) order.needs.set(line.needs, { at: next++, day: section.day });
        continue;
      }
      const { hit: { row, level, day }, folded } = line;
      const place = order.rows.get(row.id);
      if (place && !(place.folded && level !== QUIET) && !isBefore(day, place.day)) continue;
      order.rows.set(row.id, { at: next++, level, day, folded });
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

/** Whether it stands behind the line of the quiet ones, as long as anything else is listed. */
export const rests = ({ standing, nextNeeded }: Pick<FoundWorkstream, 'standing' | 'nextNeeded'>): boolean => standing === 'quiet' && !nextNeeded;

/** Under "Needs you" stands what needs the person on any day. */
export const inTab = (row: FoundWorkstream, tab: WorkTab): boolean =>
  tab === 'all' || row.standing === tab || (tab === 'needs_you' && Boolean(row.nextNeeded));

/** The numbers of the tabs. The one of "Needs you" is what needs them today, as everywhere else. */
export function countWork({ groups, rows }: ShownWork, nowMs: number): Record<WorkTab, number> {
  const its = (tab: WorkTab) => rows.filter((row) => tab === 'all' || row.standing === tab).length;
  return {
    all: its('all'), needs_you: its('needs_you') + groups.filter(({ nextNeeded }) => whenOf(nextNeeded, nowMs).countsToday).length,
    done: its('done'), moving: its('moving'), waiting: its('waiting'),
  };
}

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

const taskTexts = (task: FoundTask) => [task.issueKey, task.title, plainWords(task.title), task.assigneeName, ...task.labels];
const pullTexts = ({ title, repository, number, reviewers }: TrackerPullRequest) => [title, plainWords(title), repository, `#${number}`, ...reviewers];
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
  const doing = (...more: string[]) => theirs.find(({ on, text, ref }) => holds(words.filter((word) => !begins(on, word)), [text, plainWords(text), ref, ...more]));
  const wait = doing() ?? doing(row.name, groupName, ...row.waitsOn);
  if (wait) return { row, found: waitFound(wait) };
  const done = doneIn(row);
  const seen = [row.name, groupName, done ? done.what : row.status, done?.look ?? row.next?.text, row.nextNeeded?.what, ...row.waitsOn];
  if (holds(words, seen)) return { row, found: null };
  const texts = ({ what, look, thread }: FinishedWork) => [what, look, thread];
  const behind = [row.context, row.about, ...row.places.map(({ name }) => name), ...row.finished.flatMap(texts)];
  const tasks = inside?.tasks ?? [];
  const pulls = inside?.pullRequests ?? [];
  const waits = inside?.waits ?? [];
  if (!holds(words, [...seen, ...behind, ...theirs.map(({ on }) => on), ...waits.flatMap(({ text, ref }) => [text, plainWords(text), ref]), ...tasks.flatMap(taskTexts), ...pulls.flatMap(pullTexts)])) return null;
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
  if (place) return { row, found: { kind: 'place', ref: null, text: place.name } };
  if (theirs[0]) return { row, found: waitFound(theirs[0]) };
  const matchedWait = waits.find(({ text, ref }) => holds(missing, [text, plainWords(text), ref]));
  return { row, found: matchedWait ? (matchedWait.on === 'you' ? { kind: matchedWait.kind === 'review' ? 'pull_request' : 'task', ref: matchedWait.ref, text: matchedWait.text } : waitFound(matchedWait)) : null };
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
  /** What day it is, on the clock of the person. */
  nowMs: number;
  /** The tasks and pull requests of a workstream, as far as they are read. */
  inside?: (id: string) => WorkInside | undefined;
  /** Those of a group that belong to none of its workstreams, the newest first. */
  without?: (groupId: string) => WorkInside | undefined;
  /** The places to keep. What is new comes after its equals, so that as little as possible moves. */
  order?: WorkOrder | null;
}

/** The parts of the page in their order. */
export function listWork({ groups, rows }: ShownWork, { tab, query, nowMs, inside, without, order = null }: ListedWork): WorkSection[] {
  const words = searchWords(query);
  const names = new Map(groups.map(({ id, name }) => [id, name]));
  // Somebody who looks for something sees it at once. So does somebody whose whole work rests.
  const whole = tab === 'all' && words.length === 0;
  const found = rows.flatMap((row) => {
    const when = whenOf(row.nextNeeded, nowMs);
    const now = levelOf(row, when);
    const place = order?.rows.get(row.id);
    // Behind the line of the quiet ones a row has no place to keep, once it is not quiet any more, and none under a day that is too late now
    const kept = (place?.folded && now !== QUIET) || (tab === 'needs_you' && isBefore(when.heading, place?.day)) ? undefined : place;
    if (!inTab(row, tab) && !kept) return [];
    const hit = hitFor(row, names.get(row.groupId) ?? '', words, words.length > 0 ? inside?.(row.id) : undefined);
    return hit ? [{ hit: { ...hit, level: kept?.level ?? now, day: kept?.day ?? when.heading }, when, now, at: kept?.at ?? LAST, folded: kept?.folded }] : [];
  });
  type Found = (typeof found)[number];
  const folds = whole && found.some(({ now }) => now !== QUIET);
  const inOrder = (a: Found, b: Found) => a.hit.level - b.hit.level || a.at - b.at || compareNextWhen(a.when, b.when);
  const none = { day: null, quiet: [], loose: null, looseFound: null, found: null, groups: [] };
  /** Whether a group has something for the person in none of its workstreams that the words fit. */
  const needs = ({ name, nextNeeded }: WorkGroup) => Boolean(nextNeeded && holds(words, [name, nextNeeded.what]));

  if (tab === 'needs_you') {
    const lines = [
      ...found.map(({ hit, when, at }) => ({ hit, group: null, day: hit.day, when, at })),
      ...groups.flatMap((group) => {
        const [when, place] = [whenOf(group.nextNeeded, nowMs), order?.needs.get(group.id)];
        const kept = needs(group) && isBefore(when.heading, place?.day) ? undefined : place;
        const day = kept?.day ?? (needs(group) ? when.heading : null);
        return day ? [{ hit: null, group, day, when, at: kept?.at ?? LAST }] : [];
      }),
    ].sort((a, b) => a.at - b.at || compareNextWhen(a.when, b.when));
    const days = new Map<string, WorkSection & { day: WhenHeading }>();
    for (const { hit, group, day, when } of lines) {
      if (!days.has(day.id)) days.set(day.id, { ...none, id: day.id, name: day.label, kind: 'day', day, count: 0, rows: [], groups: [] });
      const its = days.get(day.id)!;
      // One that the person dealt with keeps its place there, and counts no more
      if ((hit?.row ?? group)?.nextNeeded && when.heading.id === day.id) its.count += 1;
      if (hit) its.rows.push(hit);
      else its.groups.push({ group, under: its.rows.length });
    }
    return [...days.values()].sort((a, b) => compareDays(a.day, b.day));
  }

  const sections = groups.flatMap((group): WorkSection[] => {
    const own = found.filter(({ hit: { row } }) => row.groupId === group.id && !row.pinned).sort(inOrder);
    const searched = tab === 'all' && words.length > 0;
    // What was read of it can be from before the last of it went to a workstream
    const some = group.loose.tasks + group.loose.pullRequests > 0;
    const { loose: its, looseFound } = searched && some ? looseWith(words, group.name, without?.(group.id)) : { loose: whole && some ? group.loose : null, looseFound: null };
    // What needs the person there has a line also where nothing else is loose or was found, and keeps it once it is dealt with
    const kept = order?.needs.has(group.id) ?? false;
    const loose = its ?? (tab === 'all' && (kept || needs(group)) ? { tasks: 0, pullRequests: 0 } : null);
    const context = searched && group.context && holds(words, [group.context]) ? partWith(words, group.context) : null;
    if (own.length === 0 && !loose && !context) return [];
    const isQuiet = ({ folded, now }: Found) => folded ?? (folds && now === QUIET);
    return [{
      ...none, id: group.id, name: group.name, kind: 'group', count: own.length, loose, looseFound, found: context, nextNeeded: loose ? group.nextNeeded ?? (kept ? null : undefined) : undefined,
      rows: own.filter((one) => !isQuiet(one)).map(({ hit }) => hit), quiet: own.filter(isQuiet).map(({ hit }) => hit),
    }];
  });
  const now = new Map(found.map((one) => [one.hit.row.id, one.now]));
  const best = ({ rows: shown, quiet, nextNeeded = null }: WorkSection) => (whenOf(nextNeeded, nowMs).countsToday ? 0
    : Math.min(WORKSTREAM_STANDINGS.length, ...[...shown, ...quiet].map(({ row }) => rank(pressingAt(now.get(row.id) ?? QUIET)))));
  const groupAt = ({ id }: WorkSection) => order?.groups.get(id) ?? LAST;
  sections.sort((a, b) => groupAt(a) - groupAt(b) || best(a) - best(b));

  const pinned = found.filter(({ hit }) => hit.row.pinned).sort(inOrder).map(({ hit }) => hit);
  return pinned.length === 0 ? sections : [{ ...none, id: PINNED, name: 'Pinned', kind: 'pinned', count: pinned.length, rows: pinned }, ...sections];
}

/** The rows as they stand on the page, with the folded ones where their fold is open. */
export const rowsInOrder = (sections: readonly WorkSection[], unfolded: ReadonlySet<string>): FoundWorkstream[] =>
  sections.flatMap(({ id, rows, quiet }) => [...rows, ...(unfolded.has(id) ? quiet : [])].map(({ row }) => row));

/** A line that the arrow keys go to: a workstream, or under a day what a group needs the person for. */
export interface WorkStop {
  kind: 'work' | 'group';
  id: string;
}

export const stopsIn = (sections: readonly WorkSection[], unfolded: ReadonlySet<string>): WorkStop[] =>
  sections.flatMap((section) => linesOf(section).flatMap((line): WorkStop[] => {
    if ('needs' in line) return section.day ? [{ kind: 'group', id: line.needs }] : [];
    return line.folded && !unfolded.has(section.id) ? [] : [{ kind: 'work', id: line.hit.row.id }];
  }));

/**
 * What to show when nobody chose: by day the first line there is, and by group the one that needs the person first, or else
 * the most pressing one. Where no workstream is listed, it is the first group that needs them.
 */
export function firstToShow(sections: readonly WorkSection[], nowMs: number): WorkStop | null {
  if (sections[0]?.day) return stopsIn(sections, new Set())[0] ?? null;
  const [first] = sections.flatMap(({ rows, quiet }) => [...rows, ...quiet]).map(({ row, level }) => ({ id: row.id, level, when: whenOf(row.nextNeeded, nowMs) }))
    .sort((a, b) => a.level - b.level || compareNextWhen(a.when, b.when));
  if (first) return { kind: 'work', id: first.id };
  const group = sections.find(({ nextNeeded }) => nextNeeded);
  return group ? { kind: 'group', id: group.id } : null;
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

/** Everything that is being built: open pull requests, and threads at work that have none yet. */
export const openIn = ({ landed, ...open }: WorkBuildCounts) => Object.values(open).reduce((sum, n) => sum + n, 0);
/** How many lines its pull requests have in the panel: the open ones, the threads at work without one, and those that were merged a short while ago. */
export const pullLines = ({ counts, stages, hasLanded }: Pick<FoundWorkstream, 'counts' | 'stages' | 'hasLanded'>) => Math.max(counts.pullRequests, openIn(stages)) + (stages.landed || Number(Boolean(hasLanded)));

/** What the panel shows of a workstream, in the order of its switch. */
export const PANEL_PARTS = ['needs', 'done', 'pulls', 'about'] as const;
export type PanelPart = (typeof PANEL_PARTS)[number];

type Waiting = Pick<FoundWorkstreamDetail, 'waits'> & Partial<Pick<FoundWorkstreamDetail, 'modules'>>;
const waitsForThem = (detail: Waiting | undefined) => (detail?.waits ?? []).filter(({ on }) => on === 'you');

/** Which of these needs stand in no review or task there, such as a day that an agent named. Those that a question says are not asked for here. */
export const needsAlone = (beside: readonly WorkstreamNeed[], detail: Waiting | undefined): WorkstreamNeed[] =>
  beside.filter((need) => !(need.about && (!detail || waitsForThem(detail).some(({ about }) => about === need.about))));

interface Needing {
  /** The questions that wait there. */
  asks: number;
  /** What the person is needed for next, as far as none of those questions says it. */
  beside: readonly WorkstreamNeed[];
}
/** How many things there need the person: questions, reviews, late or due tasks, and what an agent needs them for on a day to come. */
export const needsIn = ({ asks, beside }: Needing, detail: Waiting | undefined) => asks + waitsForThem(detail).length + needsAlone(beside, detail).length;

/** The parts that have something in them. Until it is read, the row knows whether something needs the person. What is finished comes before what needs them on a later day. */
export function partsOf(row: Needing & Partial<Pick<FoundWorkstream, 'progress'>> & Pick<FoundWorkstream, 'standing' | 'counts' | 'stages' | 'finished'>, detail: Waiting | undefined): PanelPart[] {
  const has: Record<PanelPart, boolean> = {
    needs: needsIn(row, detail) > 0 || (!detail && (row.standing === 'needs_you' || row.beside.length > 0)), done: row.finished.length > 0,
    pulls: pullLines(row) > 0 || row.counts.tasks > 0 || !!row.progress?.all || !!detail?.modules?.length, about: true,
  };
  const parts = PANEL_PARTS.filter((part) => has[part]);
  return row.standing === 'done' ? parts.sort((a, b) => Number(b === 'done') - Number(a === 'done')) : parts;
}

/** The part that shows: the one that was asked for, or else the first that has something in it. */
export const partShown = (parts: readonly PanelPart[], asked: PanelPart | null): PanelPart => (asked && parts.includes(asked) ? asked : parts[0]);

const PLACE_ORDER: readonly WorkPlace['kind'][] = ['repository', 'linear', 'plane', 't3_project'];
/** Repositories first. With `each`, no more than so many of a kind. */
export function placesInOrder(places: readonly WorkPlace[], each = Infinity): WorkPlace[] {
  return PLACE_ORDER.flatMap((kind) => places.filter((place) => place.kind === kind).slice(0, each));
}
