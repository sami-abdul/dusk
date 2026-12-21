import { afterEach, describe, expect, it } from 'vitest';
import {
  formatLocalTime,
  localDateOffset,
  nextMondayLocalDate,
  pktHourOnLocalClock,
  tomorrowLocalDate,
  tomorrowMorningIso,
} from '@/lib/api';

// Sunday 20:00 in London is already Monday in Karachi and Kolkata.
const SUNDAY_EVENING = Date.parse('2026-12-20T20:00:00Z');
const SUMMER_NOON = Date.parse('2026-07-01T12:00:00Z');

const startZone = process.env.TZ;

/** Moves this process to `zone`, and checks the clock really moved: `ahead` is minutes ahead of UTC at `at`. */
function viewIn(zone: string, ahead: number, at = SUNDAY_EVENING) {
  process.env.TZ = zone;
  expect(0 - new Date(at).getTimezoneOffset()).toBe(ahead);
}

afterEach(() => {
  if (startZone === undefined) delete process.env.TZ;
  else process.env.TZ = startZone;
});

describe('Times on the viewer clock', () => {
  it('shows a quiet hour kept in Pakistan time on the clock of any zone', () => {
    viewIn('Asia/Karachi', 300);
    expect(pktHourOnLocalClock(22, SUNDAY_EVENING)).toBe('22:00');
    expect(pktHourOnLocalClock(0, SUNDAY_EVENING)).toBe('00:00');

    viewIn('Asia/Kolkata', 330);
    expect(pktHourOnLocalClock(22, SUNDAY_EVENING)).toBe('22:30');
    expect(pktHourOnLocalClock(8, SUNDAY_EVENING)).toBe('08:30');
    // An hour before 05:00 in Karachi falls on the previous day in UTC.
    expect(pktHourOnLocalClock(3, SUNDAY_EVENING)).toBe('03:30');

    viewIn('UTC', 0);
    expect(pktHourOnLocalClock(22, SUNDAY_EVENING)).toBe('17:00');
    expect(pktHourOnLocalClock(3, SUNDAY_EVENING)).toBe('22:00');

    viewIn('America/New_York', -300);
    expect(pktHourOnLocalClock(22, SUNDAY_EVENING)).toBe('12:00');
    expect(pktHourOnLocalClock(8, SUNDAY_EVENING)).toBe('22:00');

    viewIn('Europe/London', 60, SUMMER_NOON);
    expect(pktHourOnLocalClock(22, SUMMER_NOON)).toBe('18:00');
  });

  it('counts calendar days from the viewer date', () => {
    viewIn('Asia/Karachi', 300);
    expect(localDateOffset(0, SUNDAY_EVENING)).toBe('2026-12-21');
    expect(tomorrowLocalDate(SUNDAY_EVENING)).toBe('2026-12-22');
    // Already Monday here, so the next Monday is a week on.
    expect(nextMondayLocalDate(SUNDAY_EVENING)).toBe('2026-12-28');
    expect(localDateOffset(12, SUNDAY_EVENING)).toBe('2027-01-02');

    viewIn('Asia/Kolkata', 330);
    expect(localDateOffset(0, SUNDAY_EVENING)).toBe('2026-12-21');
    expect(tomorrowLocalDate(SUNDAY_EVENING)).toBe('2026-12-22');
    expect(nextMondayLocalDate(SUNDAY_EVENING)).toBe('2026-12-28');

    viewIn('UTC', 0);
    expect(localDateOffset(0, SUNDAY_EVENING)).toBe('2026-12-20');
    expect(tomorrowLocalDate(SUNDAY_EVENING)).toBe('2026-12-21');
    expect(nextMondayLocalDate(SUNDAY_EVENING)).toBe('2026-12-21');
    expect(localDateOffset(12, SUNDAY_EVENING)).toBe('2027-01-01');
    expect(localDateOffset(-21, SUNDAY_EVENING)).toBe('2026-11-29');

    viewIn('America/New_York', -300);
    expect(localDateOffset(0, SUNDAY_EVENING)).toBe('2026-12-20');
    expect(nextMondayLocalDate(SUNDAY_EVENING)).toBe('2026-12-21');
  });

  it('puts tomorrow morning at 09:00 on the viewer clock', () => {
    viewIn('Asia/Karachi', 300);
    expect(tomorrowMorningIso(SUNDAY_EVENING)).toBe('2026-12-22T04:00:00.000Z');
    viewIn('Asia/Kolkata', 330);
    expect(tomorrowMorningIso(SUNDAY_EVENING)).toBe('2026-12-22T03:30:00.000Z');
    viewIn('UTC', 0);
    expect(tomorrowMorningIso(SUNDAY_EVENING)).toBe('2026-12-21T09:00:00.000Z');
    viewIn('America/New_York', -300);
    expect(tomorrowMorningIso(SUNDAY_EVENING)).toBe('2026-12-21T14:00:00.000Z');
  });

  it('formats an instant on the viewer clock, or in a zone it names', () => {
    const iso = new Date(SUNDAY_EVENING).toISOString();
    viewIn('Asia/Kolkata', 330);
    expect(formatLocalTime(iso)).toBe('21 Dec, 01:30');
    viewIn('America/New_York', -300);
    expect(formatLocalTime(iso)).toBe('20 Dec, 15:00');
    expect(formatLocalTime(iso, 'Asia/Kolkata')).toBe('21 Dec, 01:30');
    expect(formatLocalTime(iso, 'Asia/Karachi')).toBe('21 Dec, 01:00');
    expect(formatLocalTime(null)).toBe('');
    expect(formatLocalTime(undefined)).toBe('');
    // Text that is not a time, or a zone this browser does not know, shows as given.
    expect(formatLocalTime('not a time')).toBe('not a time');
    expect(formatLocalTime(iso, 'Mars/Olympus')).toBe(iso);
  });
});
