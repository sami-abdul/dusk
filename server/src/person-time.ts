import { offsetMinutesIn, serverTimeZone } from './onboarding/quiet-hours.js';

// One server serves one person, so their zone is kept once here. It is the zone their browser named
// when they saved their quiet hours. Until then it is this server's own.
let savedZone: string | null = null;

/** Takes the person's zone, or null to follow the server's own. Reads after this use it at once. */
export function setPersonTimeZone(zone: string | null): void {
  savedZone = zone;
}

/** The name of the zone the person lives in, or null when nothing names it. */
export const personTimeZone = (): string | null => savedZone ?? serverTimeZone();

/** How far the person's clock is ahead of UTC at a moment. Both are milliseconds. */
export const personOffsetMs = (at: number): number => offsetMinutesIn(savedZone, new Date(at)) * 60_000;

/**
 * The moment at which a clock shows a date and time. `wall` is that date and time written as if it
 * were UTC, and `offsetAt` says how far the clock is ahead of UTC at a moment.
 */
export function momentOf(wall: number, offsetAt = personOffsetMs): number {
  // The clock can change during that day, so the offset is read again at the moment it gave.
  return wall - offsetAt(wall - offsetAt(wall));
}

/** The first moment of the year 10000. A time from there on has five digits for its year and sorts before every other. */
const YEAR_10000 = Date.UTC(10_000);

/** A time that came from outside, as an ISO text. Null for one that no date with four digits for its year can say. */
export const isoTime = (ms: number): string | null => (ms >= 0 && ms < YEAR_10000 ? new Date(ms).toISOString() : null);

/** The clock where the person is, such as `18:05`. */
export const personClock = (at: number): string => new Date(at + personOffsetMs(at)).toISOString().slice(11, 16);

/** The date where the person is, such as `2026-12-23`. */
export function personToday(at = new Date()): string {
  return new Date(at.getTime() + personOffsetMs(at.getTime())).toISOString().slice(0, 10);
}

/** The last minute of a day where the person is, or null for text that is no date. */
export function endOfPersonDay(day: string | null | undefined): string | null {
  const wall = Date.parse(`${day}T23:59:00.000Z`);
  if (!day || !Number.isFinite(wall) || new Date(wall).toISOString().slice(0, 10) !== day) return null;
  return new Date(momentOf(wall)).toISOString();
}
