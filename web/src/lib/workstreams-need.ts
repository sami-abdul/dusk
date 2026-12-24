import { plainWords } from '@dusk/shared/markdown';
import {
  calendarDayOf, compareCardWhen, formatClock, formatWeekdayDay, resolveWhenPoint, whenWordsInSentence, type CardWhen,
} from '@dusk/shared/when-needed';
import type { FoundWorkstream, WorkGroup, WorkstreamNeed } from './types';

/**
 * When the person is needed next in their work, and for what. The server names the day, and only the page knows the clock
 * that they live by, so it is the page that calls it today. The rules are those of Needs you.
 */

export const whenOf = (need: WorkstreamNeed | null, nowMs: number): CardWhen => resolveWhenPoint(need, nowMs);

/** One that needs the person on a later day alone stands as its work does. "Needs you" is what waits now or today. */
export function onTheirClock(row: FoundWorkstream, nowMs: number): FoundWorkstream {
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

/** What every row says of it, always at the same place. */
export const rowNeed = ({ nextNeeded, apart, finished: [piece] }: Pick<FoundWorkstream, 'nextNeeded' | 'apart' | 'finished'>, nowMs: number): NeedWords =>
  nextNeeded ? needWords(nextNeeded, nowMs)
    : apart === 'done' && piece ? { tone: 'look', when: 'Ready for you', what: piece.look } : NO_NEED;

export interface NextLine {
  tone: 'overdue' | 'due' | 'later' | 'none';
  /** What stands before the time, or the whole line when nothing is to come. */
  lead: string;
  when: string;
  /** Where: a workstream, or a group for what is in none of its workstreams. */
  of: { kind: 'work' | 'group'; id: string; name: string } | null;
  what: string;
}

/** The line over the list: when the person is needed next in all of it, where, and for what. */
export function nextLineOf({ groups, rows }: { groups: readonly WorkGroup[]; rows: readonly FoundWorkstream[] }, nowMs: number): NextLine {
  const all = [...rows.map((of) => ({ of, kind: 'work' as const })), ...groups.map((of) => ({ of, kind: 'group' as const }))];
  const [first] = all.flatMap(({ of, kind }) => (of.nextNeeded ? [{ of: { kind, id: of.id, name: of.name }, need: of.nextNeeded, at: whenOf(of.nextNeeded, nowMs) }] : []))
    .sort((a, b) => compareCardWhen(a.at, b.at));
  const standing = first?.at.heading.standing;
  if (!first || standing === 'no_date') return { tone: 'none', lead: first ? 'Nothing needs you today.' : 'Nothing needs you.', when: '', of: null, what: '' };
  const later = standing === 'later';
  return {
    tone: standing === 'today' ? 'due' : first.at.heading.standing === 'overdue' ? 'overdue' : 'later',
    lead: later ? 'Nothing needs you today. Next:' : 'Next for you:',
    when: whenInWords(first.need, nowMs), of: first.of, what: whatOf(first.need),
  };
}
