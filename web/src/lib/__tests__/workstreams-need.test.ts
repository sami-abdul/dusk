import { describe, expect, it } from 'vitest';
import type { WorkstreamNeed, WorkstreamWait } from '@/lib/types';
import { inTheirOrder, needsInOrder, nextLineOf, needWords, noNeedYet, onTheirClock, rowNeed } from '@/lib/workstreams-need';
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

  it('says first what comes first by this clock, when the server goes by another zone', () => {
    // For the server the day of the task has begun, or is over already. Here it is tomorrow, or today
    const [task, asked] = [on(25), need('Pick a colour', { now: true })];
    const shop = (nextNeeded: WorkstreamNeed, ...thenNeeded: WorkstreamNeed[]) => row('shop', 'north', { standing: 'needs_you', apart: 'waiting', nextNeeded, thenNeeded });
    expect(onTheirClock(shop(task, asked), NOW)).toMatchObject({ standing: 'needs_you', nextNeeded: asked, thenNeeded: [task] });
    expect(onTheirClock(shop(on(24), asked), NOW)).toMatchObject({ nextNeeded: asked, thenNeeded: [on(24)] });
    // And here it is over already, while for the server it is still today
    expect(onTheirClock(shop(asked, on(23)), NOW)).toMatchObject({ nextNeeded: on(23), thenNeeded: [asked] });
    // What is overdue by now stands behind the first one no more
    expect(needsInOrder(shop(on(21), on(24, { at: at(24, 9) }), task), NOW)).toMatchObject({ nextNeeded: on(21), thenNeeded: [task] });
    const loose = group('north', 'Northwind', { nextNeeded: asked, thenNeeded: [task] });
    expect(needsInOrder(loose, NOW)).toBe(loose);
  });

  it('says nothing of it until Dusk has looked, and nothing at all beside a server that does not know it', () => {
    const quiet = row('shop', 'north');
    const said = (state: 'reading' | 'failed' | 'done', unread = true, one = quiet) => rowNeed(one, NOW, noNeedYet({ state, unread })).when;
    expect([said('reading'), said('failed'), said('failed', false), said('done', false)]).toEqual(['Still looking', 'Not known yet', 'Nothing for you', 'Nothing for you']);
    expect(said('reading', true, { ...quiet, nextNeeded: on(29) })).toBe('Needs you Tue 29 Dec');
    const { nextNeeded: _next, thenNeeded: _then, ...before } = quiet;
    expect(rowNeed(before as typeof quiet, NOW)).toEqual({ tone: 'none', when: '', what: null });
  });
});

it('puts everything that needs them in one workstream in the order of the rows', () => {
  const wait = (kind: WorkstreamWait['kind'], text: string, since: string): WorkstreamWait => ({ on: 'you', kind, text, ref: null, since, url: null, about: text });
  const needs = [on(29), need('Pick a colour', { now: true }), on(24, { what: 'Pick a day', at: at(24, 20) })];
  const waits = [wait('review', 'Look at the new menu', '2026-12-20T09:00:00.000Z'), wait('due', 'Call the bank', '2026-12-24'), wait('late', 'Pay the printer', '2026-12-21'), wait('late', 'Order the signs', '2026-12-01')];
  expect(inTheirOrder(needs, waits, NOW).map(({ need: its, wait: one }) => its?.what ?? one!.text))
    .toEqual(['Order the signs', 'Pay the printer', 'Pick a colour', 'Pick a day', 'Call the bank', 'File the grant', 'Look at the new menu']);
});

describe('the line over the list', () => {
  const groups = [group('north', 'Northwind'), group('harbor', 'Harbor Studio')];
  const looked = { unread: false, state: 'done' } as const;
  type Line = Parameters<typeof nextLineOf>[0];
  const line = (rows: Line['rows'], { groups: of = groups, finding = looked }: Partial<Pick<Line, 'groups' | 'finding'>> = {}) => {
    const { overdue, tone, lead, next } = nextLineOf({ groups: of, rows, finding }, NOW)!;
    return [overdue, tone, [lead, next?.when, next?.of.name, next?.what].filter(Boolean).join(' | ')];
  };
  const talk = row('talk', 'harbor', { name: 'Talk in Lisbon', nextNeeded: on(29, { at: at(29, 8) }) });
  const shop = row('shop', 'north', { name: 'Online shop', nextNeeded: on(24, { what: 'Pick a day', at: at(24, 14) }) });
  const late = row('app', 'north', { name: 'App', nextNeeded: on(21) });

  it('says how much is overdue, and when the person is needed next from now on', () => {
    expect(line([talk, shop])).toEqual([0, 'due', 'Next: | today, 14:00 | Online shop | Pick a day']);
    expect(line([late, talk, shop, { ...late, id: 'site' }])).toEqual([2, 'due', 'Next: | today, 14:00 | Online shop | Pick a day']);
    expect(line([late, talk])).toEqual([1, 'later', 'Next: | Tue 29 Dec, 08:00 | Talk in Lisbon | File the grant']);
    // An agent that stands still now cannot wait for two o'clock
    expect(line([shop, row('site', 'north', { name: 'Site', nextNeeded: need('Pick a colour', { now: true }) })])).toEqual([0, 'due', 'Next: | now | Site | Pick a colour']);
  });

  it('names what comes after something overdue in the same workstream, and leads to just that', () => {
    const grant = on(25, { what: 'File the grant' });
    const both = row('app', 'north', { name: 'App', nextNeeded: on(21, { what: 'Pay the printer' }), thenNeeded: [grant] });
    expect(line([both, talk])).toEqual([1, 'later', 'Next: | tomorrow | App | File the grant']);
    expect(nextLineOf({ groups, rows: [both], finding: looked }, NOW)!.next).toMatchObject({ of: { kind: 'work', id: 'app' }, need: grant });
    // Two of their hours have passed since the server said so, and the one of this afternoon is still to come
    const hours = [on(24, { at: at(24, 9) }), on(24, { what: 'Pick a day', at: at(24, 16, 30) }), grant];
    expect(line([row('app', 'north', { name: 'App', nextNeeded: on(21), thenNeeded: hours })])).toEqual([1, 'due', 'Next: | today, 16:30 | App | Pick a day']);
  });

  it('says that nothing else has a date, that nothing needs them today, or that nothing does', () => {
    const undated = row('site', 'north', { nextNeeded: need('Look at it when there is time') });
    expect([line([late]), line([late, undated])]).toEqual([[1, 'later', 'Nothing else has a date.'], [1, 'later', 'Nothing else has a date.']]);
    expect(line([talk, row('shop', 'north')])).toEqual([0, 'later', 'Nothing needs you today. Next: | Tue 29 Dec, 08:00 | Talk in Lisbon | File the grant']);
    expect([line([undated]), line([row('shop', 'north')])]).toEqual([[0, 'none', 'Nothing needs you today.'], [0, 'none', 'Nothing needs you.']]);
  });

  it('takes in what belongs to a group and to none of its workstreams', () => {
    const loose = [groups[0], { ...groups[1], nextNeeded: on(21), thenNeeded: [on(25, { what: 'Renew the certificate' })] }];
    expect(line([talk], { groups: loose })).toEqual([1, 'later', 'Next: | tomorrow | Harbor Studio | Renew the certificate']);
  });

  it('claims nothing before the first look is through, and says nothing beside a server that does not know it', () => {
    const [looking, failed] = [{ unread: true, state: 'reading' }, { unread: true, state: 'failed' }] as const;
    expect([line([], { finding: looking }), line([], { finding: failed })]).toEqual([[0, 'later', 'Dusk is still looking.'], [0, 'later', 'The last look did not work.']]);
    expect(line([late, talk], { finding: looking })).toEqual([1, 'later', 'Dusk is still looking. So far: | Tue 29 Dec, 08:00 | Talk in Lisbon | File the grant']);
    // What waits today waits, whatever else there is
    expect(line([shop], { finding: looking })).toEqual([0, 'due', 'Next: | today, 14:00 | Online shop | Pick a day']);
    const { nextNeeded: _next, ...before } = talk;
    expect(nextLineOf({ groups, rows: [before as typeof talk], finding: looked }, NOW)).toBeNull();
  });
});
