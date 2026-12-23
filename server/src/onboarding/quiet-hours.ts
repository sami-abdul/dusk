import { defaultOnboardingPreferences } from '@dusk/shared/types';
import type { QuietHoursConfig } from '@dusk/shared/types';

const PKT_OFFSET_MINUTES = 5 * 60;
const DAY_MINUTES = 24 * 60;

const mod = (value: number, base: number) => ((value % base) + base) % base;

/** Minutes the zone is ahead of UTC at `at`. */
export function timeZoneOffsetMinutes(timeZone: string, at: Date): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(at);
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
 * Converts quiet hours in the person's zone to the hours of Pakistan time the alert gate reads, with
 * the minutes as a fraction, so 22:30 there is 22.5. Quiet hours saved without a zone read in
 * `fallbackZone`, the server's own zone unless a caller names one. Disabled quiet hours, or a start
 * equal to the end, map to `{0, 0}`, which the gate reads as never quiet.
 */
export function quietHoursToPkt(
  quiet: QuietHoursConfig,
  at = new Date(),
  fallbackZone: string | null = serverTimeZone()
): { start: number; end: number } {
  if (!quiet.enabled || quiet.start === quiet.end) return { start: 0, end: 0 };
  const offset = firstZoneOffsetMinutes([quiet.timezone, fallbackZone], at);
  const toPktHour = (clock: string) => {
    const [hours, minutes] = clock.split(':').map(Number);
    return mod(hours * 60 + minutes - offset + PKT_OFFSET_MINUTES, DAY_MINUTES) / 60;
  };
  return { start: toPktHour(quiet.start), end: toPktHour(quiet.end) };
}

/**
 * The window the alert gate reads, on the server's own clock: what Settings shows while the person
 * has saved no quiet hours, from setup's default or a settings file.
 */
export function quietHoursFromPkt(
  { start, end }: { start: number; end: number },
  at = new Date(),
  zone: string | null = serverTimeZone()
): QuietHoursConfig {
  if (start === end) return { ...defaultOnboardingPreferences().quietHours, enabled: false, timezone: zone };
  const offset = firstZoneOffsetMinutes([zone], at);
  const clock = (hour: number) => {
    const minutes = mod(Math.round(hour * 60) - PKT_OFFSET_MINUTES + offset, DAY_MINUTES);
    return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
  };
  // Only a settings file can name the whole day. It has no two times that say so.
  const until = end - start === 24 ? end - 1 / 60 : end;
  return { enabled: true, start: clock(start), end: clock(until), timezone: zone };
}

/**
 * Quiet hours before setup: setup's own default, 22:00 to 08:00, read in this server's zone, so a
 * newcomer anywhere gets their own night, not Karachi's.
 */
export function defaultQuietHoursPkt(at = new Date()): { start: number; end: number } {
  return quietHoursToPkt(defaultOnboardingPreferences().quietHours, at);
}
