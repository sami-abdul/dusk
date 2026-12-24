import type { Needed, NeedsOperatorItem } from '@dusk/shared/types';
import { extractDeadlineLabel, parseDeadlineToIso } from '../collectors/deadlines.js';
import { endOfPersonDay, momentOf, personClock, personToday } from '../person-time.js';
import { namesDay } from './day-words.js';
import { loose } from './words.js';

/**
 * When the person is needed, as a plan reads it. The plan says what the words mean, such as "Tue next week", and code counts
 * the day from the one on which they were written. A time has to stand in the words. Without one that holds only the day is left.
 */

/**
 * `day`: "today", "tomorrow", "in 10 days", "Tue", "Tue next week", "Tue in 2 weeks", or a date, "2026-12-30".
 * `time` on 24 hours with the zone that the words name, "18:30 Istanbul", or ''.
 */
export interface GivenNeed { is: Needed['is']; day: string; time: string }
/** The words it comes from, and when the ones that name the day were written. */
export interface NeedWords extends Pick<Needed, 'quote' | 'messageId' | 'saidBy'> { at: string | null }

const DAY_MS = 24 * 3_600_000;
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
/** 0 is Monday. */
const weekday = (day: string): number => (new Date(day).getUTCDay() + 6) % 7;

const dayAt = (ms: number) => personToday(new Date(ms));
/** A date with its weekday, "Thu 2026-12-24", so that a plan does not have to work it out. */
export const namedDay = (day: string): string => `${WEEKDAYS[weekday(day)]} ${day}`;

const NAME = '(mon|tue|wed|thu|fri|sat|sun)[a-z]*';
const DATE = new RegExp(`^(?:${NAME} )?(\\d{4}-\\d\\d-\\d\\d)$`);
const COUNTED = new RegExp(`^(?:(today|tomorrow)|in (\\d{1,3}) days?|${NAME}(?: (?:(this|next) week|in (\\d{1,2}) weeks?))?)$`);
const indexOf = (name: string): number => WEEKDAYS.findIndex((one) => one.toLowerCase() === name);

/** The day that is meant. Null when it is none of the calendar, another day of the week than the plan says, or nothing that code can count. */
function dateOf(given: string, is: Needed['is'], written: number): string | null {
  const words = given.trim().toLowerCase();
  const [, called, date] = DATE.exec(words) ?? [];
  if (date) {
    const isDay = Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date;
    return isDay && (!called || indexOf(called) === weekday(date)) ? date : null;
  }
  const [counted, near, days, name, week, weeks] = COUNTED.exec(words) ?? [];
  if (!counted || !Number.isFinite(written)) return null;
  const from = dayAt(written);
  let ahead = near ? Number(near === 'tomorrow') : Number(days);
  if (name) {
    ahead = indexOf(name) - weekday(from) + 7 * (week === 'next' ? 1 : Number(weeks ?? 0));
    // Its own weekday is that day itself for something that is due, and the one after it for something that begins.
    if (!week && !weeks && (ahead < 0 || (ahead === 0 && is === 'from'))) ahead += 7;
  }
  return new Date(Date.parse(from) + ahead * DAY_MS).toISOString().slice(0, 10);
}

/** A figure that can be a time of the clock: "18:30", "20h30", "5 pm", "17 Uhr", or "10". */
const CLOCK = /(?<![\d:.,/-])(\d{1,2})(?:[:.h](\d{2}))?(?!\d|[:./-]\d|(?:st|nd|rd|th)\b)(?:\s*(?:([ap])\.?m\b\.?|(uhr|h|o['\u2019]clock)\b))?/gi;
/** What makes a time of a figure alone: 'at 10', and no month, people or pages behind it. */
const TIME_BEFORE = /(?:\b(?:at|by|before|until|till|around|from|after|between|and|to|um|bis|ab|gegen|vor|nach|zwischen|und)|@)\s*$/i;
const TIME_BEHIND = /^\s*(?:$|[^\p{L}\p{N}\s]|(?:on|in|at|today|tonight|tomorrow|sharp|or|and|to|your|if|when|so|then|for|please|am|heute|morgen|oder|und)\b)/iu;

/** Whether the words name this time, "17:00" also as "5 pm". The figure of a date or a count is none. */
function namesTime(quote: string, hour: number, minute: number, zone: string): boolean {
  if (hour === 12 && minute === 0 && /\b(?:noon|midday)\b/i.test(quote)) return true;
  return [...quote.matchAll(CLOCK)].some(({ index, 0: all, 1: figure, 2: minutes, 3: half, 4: unit }) => {
    const behind = quote.slice(index + all.length);
    const isAlone = !half && !unit && (!minutes || !all.includes(':'));
    if (isAlone && !(TIME_BEFORE.test(quote.slice(0, index)) && (TIME_BEHIND.test(behind) || (zone && loose(behind).text.trim().startsWith(zone))))) return false;
    const named = Number(figure);
    const hours = half ? [(named % 12) + (/p/i.test(half) ? 12 : 0)] : named <= 12 ? [named, (named + 12) % 24] : [named];
    return hours.includes(hour) && Number(minutes ?? 0) === minute;
  });
}

/** The moment, where the words name the time and code knows the zone they name. "Today" is the day in that zone. */
function momentIn(day: string, time: string, quote: string, writtenAt?: string): string | null {
  const [, hour, minute, zone] = /^([01]?\d|2[0-3]):([0-5]\d)(?:\s+(.{1,40}))?$/.exec(time.trim()) ?? [];
  // "Your time" is the person's own clock.
  const zoned = loose(zone ?? '').text.replace(/^\(|\)$/g, '').replace(/^your (?:local )?time$/, '');
  if (!hour || !namesTime(quote, Number(hour), Number(minute), zoned)) return null;
  if (zoned && !loose(quote).text.includes(zoned)) return null;
  const text = `${day} ${hour.padStart(2, '0')}:${minute}${zoned && ` ${zone}`}`;
  // A zone that code does not know is not in what it read.
  return loose(extractDeadlineLabel(text) ?? '').text.endsWith(zoned || minute) ? parseDeadlineToIso(text, writtenAt) : null;
}

/** Null when there is no such day, when it lies before the words, or more than a year after them. */
export function neededBy({ is, day: given, time }: GivenNeed, { at: writtenAt, ...words }: NeedWords, naming = words.quote): Needed | null {
  const written = Date.parse(writtenAt ?? '');
  const day = dateOf(given, is, written);
  if (!day) return null;
  const near = /^(?:today|tomorrow)$/i.exec(given.trim())?.[0];
  const momentOn = (one: string) => {
    const moment = momentIn(one, time, words.quote, writtenAt ?? undefined);
    // "By 18:00" can stand a minute after it. "By midnight" is the end of that day, not its start.
    return moment && !(Date.parse(moment) < written - 30 * 60_000) ? moment : null;
  };
  // "By 18:00", written in the evening, is tomorrow, unless the words say "today".
  const isNextDay = /^today$/i.test(near ?? '') && !/\b(?:today|tonight|heute)\b/i.test(words.quote);
  const at = momentOn(near ?? day) ?? (isNextDay ? momentOn('tomorrow') : null);
  // A plan can give a day to words that name none. A time alone is the next one on the clock, and what is due today stands there anyway.
  const isSoon = at !== null && Date.parse(at) - written < DAY_MS && momentIn(near ?? day, time, naming, writtenAt ?? undefined) !== null;
  const isNamed = /^today$/i.test(near ?? '') || isSoon || namesDay(naming, day);
  if (!isNamed) return null;
  const need = { is, day: at ? dayAt(Date.parse(at)) : day, at, ...words };
  if (Number.isFinite(written) && (need.day < dayAt(written) || Date.parse(need.day) > Date.parse(dayAt(written)) + 366 * DAY_MS)) return null;
  return need;
}

/** The first moment that counts for it: the time, or the start of the day where the person is. */
export const firstMoment = ({ at, day }: Pick<Needed, 'at' | 'day'>): number => (at ? Date.parse(at) : momentOf(Date.parse(day)));

/** As the rules write a deadline. "From" is none. */
export function deadlineOf({ is, day, at, quote }: Needed): Pick<NeedsOperatorItem, 'deadlinePkt' | 'deadlineAt'> {
  if (is === 'from') return { deadlinePkt: null, deadlineAt: null };
  const byRules = extractDeadlineLabel(quote);
  const label = at && byRules && parseDeadlineToIso(quote, at) === at ? byRules : `${day}${at ? ` ${personClock(Date.parse(at))}` : ''}`;
  return { deadlinePkt: label, deadlineAt: at ?? endOfPersonDay(day) };
}
