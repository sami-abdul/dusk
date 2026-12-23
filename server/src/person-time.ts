import { serverTimeZone, timeZoneOffsetMinutes } from './onboarding/quiet-hours.js';

// One server serves one person, so their zone is kept once here. It is the zone their browser named
// when they saved their quiet hours. Until then it is this server's own.
let savedZone: string | null = null;

/** Takes the person's zone, or null to follow the server's own. Reads after this use it at once. */
export function setPersonTimeZone(zone: string | null): void {
  savedZone = zone;
}

function offsetMs(at: Date): number {
  for (const zone of [savedZone, serverTimeZone()]) {
    if (!zone) continue;
    try {
      return timeZoneOffsetMinutes(zone, at) * 60_000;
    } catch {
      // A zone this runtime does not know: read the next one.
    }
  }
  return -at.getTimezoneOffset() * 60_000;
}

/** The date where the person is, such as `2026-12-23`. */
export function personToday(at = new Date()): string {
  return new Date(at.getTime() + offsetMs(at)).toISOString().slice(0, 10);
}

/** The last minute of a day where the person is, or null for text that is no date. */
export function endOfPersonDay(day: string | null | undefined): string | null {
  const wall = Date.parse(`${day}T23:59:00.000Z`);
  if (!day || !Number.isFinite(wall) || new Date(wall).toISOString().slice(0, 10) !== day) return null;
  // The clock can change during that day, so the offset is read again at the moment it gave.
  const first = wall - offsetMs(new Date(wall));
  return new Date(wall - offsetMs(new Date(first))).toISOString();
}
