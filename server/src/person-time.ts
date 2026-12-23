import { serverTimeZone, timeZoneOffsetMinutes } from './onboarding/quiet-hours.js';

// One server serves one person, so their zone is kept once here. It is the zone their browser named
// when they saved their quiet hours. Until then it is this server's own.
let savedZone: string | null = null;
const serverZone = serverTimeZone();

const QUARTER_HOUR_MS = 15 * 60_000;
/** How far the saved zone's clock is ahead of UTC, by quarter of an hour: no clock changes in between. */
const offsets = new Map<number, number>();
const MAX_OFFSETS = 5_000;

/**
 * Takes the person's zone. Null follows the server's own, and so does a zone this runtime does not
 * know. Reads after this use it at once.
 */
export function setPersonTimeZone(zone: string | null): void {
  if (zone === savedZone) return;
  offsets.clear();
  savedZone = zone;
  try {
    if (zone) timeZoneOffsetMinutes(zone, new Date());
  } catch {
    savedZone = null;
  }
}

/** The name of the zone the person lives in, or null when nothing names it. */
export const personTimeZone = (): string | null => savedZone ?? serverZone;

/** How far the person's clock is ahead of UTC at a moment. Both are milliseconds. */
export function personOffsetMs(at: number): number {
  if (!savedZone) return -new Date(at).getTimezoneOffset() * 60_000;
  const quarter = Math.floor(at / QUARTER_HOUR_MS);
  const kept = offsets.get(quarter);
  if (kept !== undefined) return kept;
  const offset = timeZoneOffsetMinutes(savedZone, new Date(at)) * 60_000;
  if (offsets.size >= MAX_OFFSETS) offsets.clear();
  offsets.set(quarter, offset);
  return offset;
}

/**
 * The moment at which a clock shows a date and time. `wall` is that date and time written as if it
 * were UTC, and `offsetAt` says how far the clock is ahead of UTC at a moment.
 */
export function momentOf(wall: number, offsetAt = personOffsetMs): number {
  // The clock can change during that day, so the offset is read again at the moment it gave.
  return wall - offsetAt(wall - offsetAt(wall));
}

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
