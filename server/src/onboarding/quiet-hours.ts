import { defaultOnboardingPreferences } from '@dusk/shared/types';
import type { QuietHoursConfig } from '@dusk/shared/types';

const PKT_OFFSET_MINUTES = 5 * 60;
const DAY_MINUTES = 24 * 60;

const mod = (value: number, base: number) => ((value % base) + base) % base;

/** The clock of each zone read so far. Making one takes ten times as long as reading it. */
const clocks = new Map<string, Intl.DateTimeFormat>();

function clockOf(timeZone: string): Intl.DateTimeFormat {
  const kept = clocks.get(timeZone);
  if (kept) return kept;
  const clock = new Intl.DateTimeFormat('en-US', {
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
  return clock;
}

/** Minutes the zone is ahead of UTC at `at`. */
export function timeZoneOffsetMinutes(timeZone: string, at: Date): number {
  const parts = clockOf(timeZone).formatToParts(at);
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'), get('second'));
  const wholeSeconds = at.getTime() - at.getUTCMilliseconds();
  return Math.round((asUtc - wholeSeconds) / 60_000);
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
 * Minutes ahead of UTC in the first zone the runtime knows, else in the process's own zone. An
 * unknown zone name falls through instead of throwing, so a bad saved zone never stops startup.
 */
function firstZoneOffsetMinutes(zones: Array<string | null>, at: Date): number {
  for (const zone of zones) {
    if (!zone) continue;
    try {
      return timeZoneOffsetMinutes(zone, at);
    } catch {
      // Not a zone this runtime knows: try the next one.
    }
  }
  return -at.getTimezoneOffset();
}

/**
 * Converts quiet hours in the operator's zone to the whole PKT hours the push gate reads. Quiet
 * hours saved without a zone read in `fallbackZone`, the server's own zone unless a caller names
 * one. The window only grows when rounding: the start rounds down and the end rounds up. Disabled
 * quiet hours, or a start equal to the end, map to `{0, 0}`, which the gate reads as never quiet.
 * A window that rounding grows to the whole day maps to `{0, 24}`, which the gate reads as always
 * quiet, since equal hours would read as never quiet.
 */
export function quietHoursToPkt(
  quiet: QuietHoursConfig,
  at = new Date(),
  fallbackZone: string | null = serverTimeZone()
): { start: number; end: number } {
  if (!quiet.enabled || quiet.start === quiet.end) return { start: 0, end: 0 };
  const offset = firstZoneOffsetMinutes([quiet.timezone, fallbackZone], at);
  const toPktMinutes = (clock: string) => {
    const [hours, minutes] = clock.split(':').map(Number);
    return mod(hours * 60 + minutes - offset + PKT_OFFSET_MINUTES, DAY_MINUTES);
  };
  const start = Math.floor(toPktMinutes(quiet.start) / 60);
  const end = Math.ceil(toPktMinutes(quiet.end) / 60) % 24;
  if (start === end) return { start: 0, end: 24 };
  return { start, end };
}

/**
 * Quiet hours before setup: setup's own default, 22:00 to 08:00, read in this server's zone, so a
 * newcomer anywhere gets their own night, not Karachi's.
 */
export function defaultQuietHoursPkt(at = new Date()): { start: number; end: number } {
  return quietHoursToPkt(defaultOnboardingPreferences().quietHours, at);
}
