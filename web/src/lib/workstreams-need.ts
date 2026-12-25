import { plainWords } from '@dusk/shared/markdown';
import {
  calendarDayOf, compareNextWhen, formatClock, formatWeekdayDay, resolveWhenPoint, whenWordsInSentence, type CardWhen,
} from '@dusk/shared/when-needed';
import { BRAND } from '@dusk/shared';
import type { FoundWorkstream, WorkGroup, WorkstreamNeed, WorkstreamsFinding, WorkstreamWait } from './types';

/**
 * When the person is needed next in their work, and for what. The server names the day, and only the page knows the clock
 * that they live by, so it is the page that calls it today. The rules are those of Needs you.
 */

export const whenOf = (need: WorkstreamNeed | null, nowMs: number): CardWhen => resolveWhenPoint(need, nowMs);

/**
 * What a row or a group needs the person for, by this clock: the first, and after it what is not overdue. An hour can have
 * passed since the server looked, and near midnight one that knows another zone has them in another order.
 */
export function needsInOrder<T extends Pick<WorkGroup, 'nextNeeded' | 'thenNeeded'>>(one: T, nowMs: number): T {
  if (!one.nextNeeded || !one.thenNeeded.length) return one;
  const told = [one.nextNeeded, ...one.thenNeeded];
  const [first, ...rest] = told.map((need) => ({ need, when: whenOf(need, nowMs) })).sort((a, b) => compareNextWhen(a.when, b.when));
  const [nextNeeded, ...thenNeeded] = [first, ...rest.filter(({ when }) => when.heading.standing !== 'overdue')].map(({ need }) => need);
  return thenNeeded.length === one.thenNeeded.length && thenNeeded.every((need, at) => need === one.thenNeeded[at]) ? one : { ...one, nextNeeded, thenNeeded };
}

/** One that needs the person on a later day alone stands as its work does. "Needs you" is what waits now or today. */
export function onTheirClock(told: FoundWorkstream, nowMs: number): FoundWorkstream {
  const row = needsInOrder(told, nowMs);
  if (!row.nextNeeded) return row;
  const standing = whenOf(row.nextNeeded, nowMs).countsToday ? 'needs_you' : row.apart;
  return standing === row.standing ? row : { ...row, standing };
}

/** When, inside a sentence: "now", "today, 14:00", "Tue 29 Dec, 08:00", or "overdue since Mon 21 Dec". Empty without a day. */
export function whenInWords(need: WorkstreamNeed, nowMs: number): string {
  const { heading: { standing }, item } = whenOf(need, nowMs);
  const today = calendarDayOf(nowMs).ordinal;
  if (standing === 'overdue' && item) {
    const days = today - item.day.ordinal;
    return `overdue since ${days === 0 && item.atMs !== null ? formatClock(item.atMs) : days === 1 ? 'yesterday' : formatWeekdayDay(item.day)}`;
  }
  // What waits already waits for no other day, and what could begin at nine can still begin at ten
  if (standing === 'today' && (item?.day.ordinal !== today || (item.is === 'from' && item.atMs !== null && item.atMs <= nowMs))) return 'now';
  return whenWordsInSentence(need, nowMs);
}

/** For what, as it stands inside a longer line. */
export const whatOf = ({ what }: Pick<WorkstreamNeed, 'what'>): string => plainWords(what).trim().replace(/\.$/, '');

/** `due`: now or today. `later`: on another day, or on none. `look`: something finished waits for a look. */
export type NeedTone = 'overdue' | 'due' | 'later' | 'look' | 'none';

export interface NeedWords {
  tone: NeedTone;
  /** A sentence of its own, such as "Needs you today, 14:00". */
  when: string;
  what: string | null;
}

export function needWords(need: WorkstreamNeed, nowMs: number): NeedWords {
  const { standing } = whenOf(need, nowMs).heading;
  const when = whenInWords(need, nowMs);
  return {
    tone: standing === 'overdue' ? 'overdue' : standing === 'today' ? 'due' : 'later',
    when: standing === 'overdue' ? `O${when.slice(1)}` : when ? `Needs you ${when}` : 'Needs you, no date',
    what: whatOf(need) || null,
  };
}

/** Said where nothing needs the person, so that the place is never empty. */
export const NO_NEED: NeedWords = { tone: 'none', when: 'Nothing for you', what: null };
/** The page of today beside a server of before, which says nothing of it. Then nobody can say that nothing needs them. */
const UNTOLD: NeedWords = { ...NO_NEED, when: '' };

type Looked = Pick<WorkstreamsFinding, 'unread' | 'state'>;
/** What stands there instead until the first look since the start is through. Before that nobody has seen the tasks and the reviews. */
export const noNeedYet = ({ unread, state }: Looked): NeedWords => (!unread ? NO_NEED : { ...NO_NEED, when: state === 'failed' ? 'Not known yet' : 'Still looking' });

/** One thing that needs the person in a workstream or a group and is no question: a review, a late or due task, or what else they are needed for there. */
export type NeededThere = { need: WorkstreamNeed; wait: null } | { need: null; wait: WorkstreamWait };

/** All of those in the order of the rows: what is overdue, then what waits now, then by its time. A review has no day. */
export function inTheirOrder(needs: readonly WorkstreamNeed[], waits: readonly WorkstreamWait[], nowMs: number): NeededThere[] {
  const dayOf = ({ kind, since }: WorkstreamWait) => (kind === 'late' || kind === 'due' ? since?.slice(0, 10) ?? null : null);
  return [
    ...needs.map((need) => ({ of: { need, wait: null } as NeededThere, when: whenOf(need, nowMs) })),
    ...waits.map((wait) => ({ of: { need: null, wait } as NeededThere, when: resolveWhenPoint({ now: false, day: dayOf(wait), at: null, is: 'by' }, nowMs) })),
  ].sort((a, b) => compareNextWhen(a.when, b.when)).map(({ of }) => of);
}

/** What every row says of it, always at the same place. */
export const rowNeed = ({ nextNeeded, apart, finished: [piece] }: Pick<FoundWorkstream, 'nextNeeded' | 'apart' | 'finished'>, nowMs: number, none = NO_NEED): NeedWords =>
  nextNeeded ? needWords(nextNeeded, nowMs)
    : apart === 'done' && piece ? { tone: 'look', when: 'Ready for you', what: piece.look } : nextNeeded === undefined ? UNTOLD : none;

/** Where something needs the person: in a workstream, or in a group for what is in none of its workstreams. */
export interface NeedPlace {
  kind: 'work' | 'group';
  id: string;
  name: string;
}

/** The line over the list. It says two things: how much is overdue, and when the person is needed next from now on. */
export interface NextLine {
  /** How many lines stand under "Overdue". */
  overdue: number;
  /** `due`: now or today. `none`: nothing needs them at all. */
  tone: 'due' | 'later' | 'none';
  /** What stands before the time, or all there is to say when nothing is ahead. */
  lead: string;
  next: { of: NeedPlace; need: WorkstreamNeed; when: string; what: string } | null;
}

/** Null when the server says nothing of it, since an older one runs. */
export function nextLineOf({ groups, rows, finding }: { groups: readonly WorkGroup[]; rows: readonly FoundWorkstream[]; finding: Looked }, nowMs: number): NextLine | null {
  const all = [...rows.map((of) => ({ of, kind: 'work' as const })), ...groups.map((of) => ({ of, kind: 'group' as const }))];
  if (all.some(({ of: { nextNeeded } }) => nextNeeded === undefined)) return null;
  const needs = all.flatMap(({ of, kind }) => [of.nextNeeded, ...of.thenNeeded].flatMap((need) => (need ? [{ of: { kind, id: of.id, name: of.name }, need, at: whenOf(need, nowMs) }] : [])));
  const overdue = all.filter(({ of }) => whenOf(of.nextNeeded, nowMs).heading.standing === 'overdue').length;
  const [first] = needs.filter(({ at: { heading } }) => heading.standing === 'today' || heading.standing === 'later').sort((a, b) => compareNextWhen(a.at, b.at));
  const next = first ? { of: first.of, need: first.need, when: whenInWords(first.need, nowMs), what: whatOf(first.need) } : null;
  if (first?.at.countsToday) return { overdue, tone: 'due', lead: 'Next:', next };
  if (finding.unread) {
    const looking = finding.state === 'failed' ? 'The last look did not work.' : `${BRAND.name} is still looking.`;
    return { overdue, tone: 'later', lead: next ? `${looking} So far:` : looking, next };
  }
  if (next) return { overdue, tone: 'later', lead: overdue > 0 ? 'Next:' : 'Nothing needs you today. Next:', next };
  if (overdue > 0) return { overdue, tone: 'later', lead: 'Nothing else has a date.', next };
  return { overdue, tone: 'none', lead: needs.length > 0 ? 'Nothing needs you today.' : 'Nothing needs you.', next };
}
