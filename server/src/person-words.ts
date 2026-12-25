import { momentOf, personOffsetMs } from './person-time.js';

/*
 * What a plan says about words that a person wrote is checked against those words, and a time that it names against the
 * person's own clock.
 */

const DAY_MS = 86_400_000;
const DAYS_AHEAD = 10;

const WEEKDAY = new Intl.DateTimeFormat('en-GB', { weekday: 'long', timeZone: 'UTC' });
/** A day as a plan reads it, such as "Monday 2026-12-28". `wall` is the person's clock, written as if it were UTC. */
const dayWords = (wall: number) => `${WEEKDAY.format(wall)} ${new Date(wall).toISOString().slice(0, 10)}`;

/** The person's own clock for a question, and the days ahead with their dates. */
export function wallClock(nowMs: number, offsetAt = personOffsetMs): { now: string; days: string[] } {
  const wall = nowMs + offsetAt(nowMs);
  return {
    now: `${dayWords(wall)} ${new Date(wall).toISOString().slice(11, 16)}`,
    days: Array.from({ length: DAYS_AHEAD }, (_, index) => dayWords(wall + (index + 1) * DAY_MS)),
  };
}

/** A moment as the person's clock shows it, in the form that a plan writes one in. */
export function clockAt(moment: string, offsetAt = personOffsetMs): string {
  const at = Date.parse(moment);
  return new Date(at + offsetAt(at)).toISOString().slice(0, 16);
}

/** The moment that a plan means by the person's clock, or null for one that is no time ahead. */
export function momentAhead(at: string, nowMs: number, offsetAt = personOffsetMs): string | null {
  const [, date, clock] = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::\d{2})?$/.exec(at.trim()) ?? [];
  const wall = date ? Date.parse(`${date}T${clock}:00.000Z`) : NaN;
  if (!Number.isFinite(wall) || !new Date(wall).toISOString().startsWith(date)) return null;
  const moment = momentOf(wall, offsetAt);
  return moment > nowMs + 60_000 && moment < nowMs + 366 * DAY_MS ? new Date(moment).toISOString() : null;
}

/** Words as they are compared: a plan may write another kind of quote mark, dash or space than the person did. */
const even = (text: string) => text.normalize('NFKC').replace(/[\u2018\u2019\u201a\u2032`\u00b4]/g, "'").replace(/[\u201c\u201d\u201e\u00ab\u00bb]/g, '"')
  .replace(/[\u2010-\u2015\u2212]/g, '-').replace(/\s+/g, ' ').trim().toLowerCase();

/** Whether a part that a plan copied stands in what the person wrote. A part without a letter or a number says nothing. */
export function standsIn(part: string, words: string): boolean {
  const found = even(part);
  return /[\p{L}\p{N}]/u.test(found) && even(words).includes(found);
}

/** Whether a text has this name in it, as words of their own and not inside a longer one. */
export function isNamedIn(name: string, text: string): boolean {
  const found = even(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return /[\p{L}\p{N}]/u.test(found) && new RegExp(`(?<![\\p{L}\\p{N}])${found}(?![\\p{L}\\p{N}])`, 'u').test(even(text));
}
