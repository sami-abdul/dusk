import { describe, expect, it } from 'vitest';
import type { WorkstreamNeed } from '@/lib/types';
import { nextLineOf, needWords, onTheirClock, rowNeed } from '@/lib/workstreams-need';
import { group, need, NOW, piece, row } from './work-builders';

const DAY = 86_400_000;
/** A moment of December 2026, on the clock of whoever runs the test. */
const at = (day: number, hours: number, minutes = 0) => new Date(2026, 11, day, hours, minutes).toISOString();
const on = (day: number, more: Partial<WorkstreamNeed> = {}) => need('File the grant', { day: `2026-12-${day}`, ...more });
const said = (one: WorkstreamNeed, nowMs = NOW) => { const { tone, when } = needWords(one, nowMs); return `${tone}: ${when}`; };

describe('when a workstream needs the person', () => {
  it('names the day, and the time where there is one', () => {
    expect(said(need('Answer it', { now: true }))).toBe('due: Needs you now');
    expect([said(on(24)), said(on(24, { at: at(24, 14) }))]).toEqual(['due: Needs you today', 'due: Needs you today, 14:00']);
    expect([said(on(25)), said(on(25, { at: at(25, 10) }))]).toEqual(['later: Needs you tomorrow', 'later: Needs you tomorrow, 10:00']);
    expect(said(on(29, { at: at(29, 8) }))).toBe('later: Needs you Tue 29 Dec, 08:00');
    expect(said(need('Look at it when there is time'))).toBe('later: Needs you, no date');
  });

  it('says since when it is overdue, and that something which could begin is there to begin', () => {
    expect([said(on(21)), said(on(23)), said(on(24, { at: at(24, 9, 30) }))]).toEqual(['overdue: Overdue since Mon 21 Dec', 'overdue: Overdue since yesterday', 'overdue: Overdue since 09:30']);
    expect([said(on(21, { is: 'from' })), said(on(24, { is: 'from', at: at(24, 9, 30) }))]).toEqual(['due: Needs you now', 'due: Needs you now']);
    expect(said(on(24, { is: 'from', at: at(24, 16) }))).toBe('due: Needs you today, 16:00');
  });

  it('says for what in plain words, without the full stop of a sentence', () => {
    expect(needWords(need('**File** the [grant](https://example.com).'), NOW).what).toBe('File the grant');
    expect(needWords(need(' '), NOW).what).toBeNull();
  });
});

describe('what a row says of it', () => {
  it('has a word in every case, also for one that is finished and for one that needs nobody', () => {
    const finished = [piece('flow', 'The booking flow', { look: 'Open it on a phone' })];
    expect(rowNeed(row('shop', 'north'), NOW)).toEqual({ tone: 'none', when: 'Nothing for you', what: null });
    expect(rowNeed(row('booked', 'north', { standing: 'done', finished }), NOW)).toEqual({ tone: 'look', when: 'Ready for you', what: 'Open it on a phone' });
    // A question comes before the look, and so does one for a later day, which has a date to keep
    expect(rowNeed(row('booked', 'north', { standing: 'done', finished, nextNeeded: on(29) }), NOW)).toMatchObject({ tone: 'later', what: 'File the grant' });
  });

  it('needs the person only from its day on, whatever the clock of the server says', () => {
    const shop = row('shop', 'north', { standing: 'waiting', nextNeeded: on(25) });
    const stands = (one = shop, days = 0) => onTheirClock(one, NOW + days * DAY).standing;
    expect([stands(), stands(shop, 1), stands(shop, 2)]).toEqual(['waiting', 'needs_you', 'needs_you']);
    // The server is a day ahead, such as in another part of the world
    expect(stands({ ...shop, standing: 'needs_you' })).toBe('waiting');
    expect(stands({ ...shop, standing: 'needs_you', nextNeeded: need('Look at it') })).toBe('waiting');
    // The list draws only what changed
    expect(onTheirClock(shop, NOW)).toBe(shop);
  });
});

describe('the line over the list', () => {
  const groups = [group('north', 'Northwind'), group('harbor', 'Harbor Studio')];
  const line = (rows: Parameters<typeof nextLineOf>[0]['rows'], of = groups) => {
    const { tone, lead, when, of: where, what } = nextLineOf({ groups: of, rows }, NOW);
    return [tone, [lead, when, where?.name, what].filter(Boolean).join(' | ')];
  };
  const talk = row('talk', 'harbor', { name: 'Talk in Lisbon', nextNeeded: on(29, { at: at(29, 8) }) });

  it('names what needs the person first in all of it, and where', () => {
    const shop = row('shop', 'north', { name: 'Online shop', nextNeeded: on(24, { what: 'Pick a day', at: at(24, 14) }) });
    expect(line([talk, shop])).toEqual(['due', 'Next for you: | today, 14:00 | Online shop | Pick a day']);
    expect(line([talk, shop, row('app', 'north', { name: 'App', nextNeeded: on(21) })])).toEqual(['overdue', 'Next for you: | overdue since Mon 21 Dec | App | File the grant']);
  });

  it('says that nothing needs them today, and what comes after that', () => {
    expect(line([talk, row('shop', 'north')])).toEqual(['later', 'Nothing needs you today. Next: | Tue 29 Dec, 08:00 | Talk in Lisbon | File the grant']);
    expect(line([row('shop', 'north', { nextNeeded: need('Look at it when there is time') })])).toEqual(['none', 'Nothing needs you today.']);
    expect(line([row('shop', 'north')])).toEqual(['none', 'Nothing needs you.']);
  });

  it('takes in what belongs to a group and to none of its workstreams', () => {
    const loose = [groups[0], { ...groups[1], nextNeeded: on(25, { what: 'Renew the certificate' }) }];
    expect(line([talk], loose)).toEqual(['later', 'Nothing needs you today. Next: | tomorrow | Harbor Studio | Renew the certificate']);
  });
});
