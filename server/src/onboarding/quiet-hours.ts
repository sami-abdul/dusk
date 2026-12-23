import { defaultOnboardingPreferences } from '@dusk/shared/types';
import type { QuietHoursConfig } from '@dusk/shared/types';

const DAY_MINUTES = 24 * 60;
/** The zone earlier versions counted quiet hours in. The hours in a settings file still count in it. */
export const EARLIER_QUIET_ZONE = 'Asia/Karachi';
const PKT_OFFSET_MINUTES = 5 * 60;

const mod = (value: number, base: number) => ((value % base) + base) % base;
const minuteOfDay = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));

/** One clock for each zone asked about: every open card asks on every sync, and making one is slow. */
const clocks = new Map<string, Intl.DateTimeFormat>();
function clockIn(timeZone: string): Intl.DateTimeFormat {
  let clock = clocks.get(timeZone);
  if (!clock) {
    clock = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    clocks.set(timeZone, clock);
  }
  return clock;
}

/** Minutes the zone is ahead of UTC at `at`. */
export function timeZoneOffsetMinutes(timeZone: string, at: Date): number {
  const parts = clockIn(timeZone).formatToParts(at);
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'), get('second'));
  const wholeSeconds = at.getTime() - at.getUTCMilliseconds();
  return Math.round((asUtc - wholeSeconds) / 60_000);
}

/**
 * Minutes ahead of UTC in a saved zone, else on this server's own clock. A name this runtime does
 * not know counts as none, so a bad saved zone never stops startup.
 */
export function offsetMinutesIn(savedZone: string | null, at: Date): number {
  try {
    if (savedZone) return timeZoneOffsetMinutes(savedZone, at);
  } catch {
    // Not a zone this runtime knows.
  }
  return -at.getTimezoneOffset();
}

/** The zone this server runs in, or null when the runtime cannot name one. */
export function serverTimeZone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
}

/**
 * Whether `at` falls into the quiet hours, on the clock of the zone they were saved in. The zone is
 * kept by name, so the hours stay in place when that clock changes for summer time.
 */
export function isQuietAt(quiet: QuietHoursConfig, at: Date): boolean {
  if (!quiet.enabled || quiet.start === quiet.end) return false;
  const now = mod(Math.floor(at.getTime() / 60_000) + offsetMinutesIn(quiet.timezone, at), DAY_MINUTES);
  const [start, end] = [minuteOfDay(quiet.start), minuteOfDay(quiet.end)];
  return start < end ? now >= start && now < end : now >= start || now < end;
}

/**
 * The hours in a settings file, which count in Pakistan time as they always have. Two equal hours
 * mean never, and `0` to `24` means the whole day, which ends at `24:00` here.
 */
export function quietHoursFromFile({ start, end }: { start: number; end: number }): QuietHoursConfig {
  const inDay = [start, end].every((hour) => hour >= 0 && hour <= 24);
  if (!inDay || start === end) {
    return { ...defaultOnboardingPreferences().quietHours, enabled: false, timezone: EARLIER_QUIET_ZONE };
  }
  const clock = (hour: number) => {
    const minutes = Math.round(hour * 60);
    return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
  };
  return { enabled: true, start: clock(start), end: clock(end), timezone: EARLIER_QUIET_ZONE };
}

/** Whether a person set these hours. Nobody did while they are setup's own and name no zone. */
export function quietHoursChosen(quiet: QuietHoursConfig): boolean {
  const { enabled, start, end } = defaultOnboardingPreferences().quietHours;
  return quiet.timezone !== null || quiet.enabled !== enabled || quiet.start !== start || quiet.end !== end;
}

/** The quiet hours as hours of Pakistan time today, for a page of an earlier version. */
export function quietHoursToPkt(quiet: QuietHoursConfig, at = new Date()): { start: number; end: number } {
  if (!quiet.enabled || quiet.start === quiet.end) return { start: 0, end: 0 };
  const offset = offsetMinutesIn(quiet.timezone, at);
  const inPkt = (clock: string) => mod(minuteOfDay(clock) - offset + PKT_OFFSET_MINUTES, DAY_MINUTES) / 60;
  return { start: inPkt(quiet.start), end: inPkt(quiet.end) };
}
