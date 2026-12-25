import { describe, expect, it } from 'vitest';
import { ask, facts, machine, NOW, project, pull, row, thread } from '../../__tests__/made-up-work.js';
import type { TrackerPullRequest } from '../../types.js';
import { gather } from './facts.js';
import { needsIn } from './needs.js';
import { People } from './people.js';
import { shareOut } from './shares.js';
import { namesIn, standingOf, waitsIn, type Now, type OpenAsk } from './standing.js';

describe('how people are called', () => {
  const people = new People(['Theo Lindqvist', 'Dr. Omar Haddad', 'Mia Chen', 'Mia Osei', 'theolindqvist', 'Northwind Platform Team', 'anna-lena.vogt@example.com']);
  it('spells out a login of somebody who shares the first name with another one', () => {
    expect(['jo.berg', 'Jo Smith'].map((name) => new People(['Jo Smith', 'jo.berg']).call(name))).toEqual(['Jo Berg', 'Jo']);
  });
  it.each([
    ['Theo Lindqvist', 'Theo'], ['theolindqvist', 'Theo'], ['@tlindqvist', 'Theo'], ['theo.lindqvist@example.com', 'Theo'], ['Dr. Omar Haddad', 'Omar'], ['ohaddad', 'Omar'],
    // Two people share the first name, and "mia" alone could be either.
    ['Mia Chen', 'Mia Chen'], ['mchen', 'Mia Chen'], ['mia', 'Mia'],
    ['Northwind Platform Team', 'Northwind Platform Team'], ['northwind/reviewers', 'northwind/reviewers'],
    ['jo.berg', 'Jo'], ['quietbear42', 'Quietbear42'], ['Lucía Peña (Contoso)', 'Lucía'],
  ])('%s is %s', (name, call) => {
    expect(people.call(name)).toBe(call);
  });
});

describe('how a workstream stands', () => {
  const today = '2026-12-24';
  const inReview = (number: number, title: string, ...who: string[]): TrackerPullRequest =>
    ({ ...pull('northwind/app', number, title), reviewers: who, pills: [{ kind: 'blocked_on_reviewer', label: `PR open · Code review blocked on ${who.join(', ')}` }] });
  const startPage = inReview(4, 'New start page', 'tlindqvist', 'danareyes');
  const startPageAnd = (kind: TrackerPullRequest['pills'][number]['kind']): TrackerPullRequest => ({ ...startPage, pills: [...startPage.pills, { kind, label: `PR open · ${kind}` }] });
  type Issues = Parameters<typeof row>[3];
  /** One workstream with this thread, these tasks and these pull requests in it. */
  function stand(issues: Issues, { line = {}, pulls = [], asks = [], putOff = {} }: { line?: Parameters<typeof thread>[2]; pulls?: TrackerPullRequest[]; asks?: OpenAsk[]; putOff?: Record<string, string> } = {}) {
    const work = gather(facts({
      machines: [machine('Studio', [project('a', 'a', 'northwind/app')], [thread('a', 'App', { id: 'app', moved: 20, ...line })])],
      board: [row('linear:linearProjects', 'App', null, [...issues, ['NW-0', 'Carries the pull requests', { state: 'completed', moved: 30, pulls }]])],
    }));
    const holder = { threads: ['Studio:app'], places: [{ id: 'linear:linearProjects:app', part: null }] };
    const share = shareOut(work, [holder], new Map()).of.get(holder)!;
    const now: Now = {
      me: { names: ['Dana Reyes'], logins: ['danareyes'] }, people: new People(['Theo Lindqvist', 'Omar Haddad', ...namesIn(share)]), now: NOW, today, zone: 'UTC',
      putOff: new Map(Object.entries(putOff).map(([key, until]) => [`linear:${key}`, Date.parse(until)])),
    };
    return { ...standingOf(share, asks, needsIn(share, asks, now), now), waits: waitsIn(share, now) };
  }
  const colour = ask('card-1', 'Studio:app', 'Which of the two colours do you want?');

  it('needs the person first of all, with one next step', () => {
    const said = stand([['NW-1', 'Send the contract', { by: 'Dana Reyes', due: today }], ['NW-2', 'Pay the printer', { by: 'Dana Reyes', due: '2026-12-20' }]], { asks: [colour], pulls: [pull('northwind/app', 3, 'Correct the footer', true)] });
    expect(said).toMatchObject({ standing: 'needs_you', status: 'One question and one review wait for you, one task is late, and one task is due today.', asks: 1, askCards: ['card-1'], waitsOn: [] });
    // The late task is before the question of today, and the review has no day.
    expect(said).toMatchObject({ apart: 'moving', nextNeeded: { what: 'Pay the printer', day: '2026-12-20' }, next: { text: 'Pay the printer', url: 'https://example.com/NW-2' } });
    expect(said.waits.map(({ kind, on, text }) => [kind, on, text])).toEqual([['late', 'you', 'Pay the printer'], ['review', 'you', 'Correct the footer'], ['due', 'you', 'Send the contract']]);
    // What is overdue hides nothing that is still ahead.
    expect(said.thenNeeded).toMatchObject([{ what: 'Which of the two colours do you want?', now: true, card: 'card-1' }, { what: 'Send the contract', day: today }, { what: 'Review “Correct the footer”' }]);
  });

  it('names what an agent asks as the next step, and a task by its words', () => {
    expect(stand([], { asks: [colour] })).toMatchObject({ standing: 'needs_you', status: 'One question waits for you.', next: { text: 'Answer: Which of the two colours do you want?', url: null } });
    expect(stand([['NW-1', 'Rename `cart` to **basket**', { by: 'Dana Reyes' }]]).next!.text).toBe('Rename cart to basket');
    const taskNext = (title: string) => stand([['NW-1', title, { by: 'Dana Reyes' }]]).next!.text;
    expect(taskNext('Delete `*.log`, `tmp/*` and **`**/old`**?')).toBe('Delete *.log, tmp/* and **/old?');
    expect(taskNext('Approve ~~old~~ **the new pri…')).toBe('Approve old the new pri…');
    expect(taskNext('Keep `**bold**` as written')).toBe('Keep **bold** as written');
  });

  const omars = (title: string, more: Issues[number][2] = {}): Issues[number] => ['NW-1', title, { by: 'Omar Haddad', moved: 4, ...more }];
  const own = { by: 'Dana Reyes' };
  const late = { due: '2026-12-20' };
  const blocked = { called: 'Blocked' };
  it.each<[string, Issues, TrackerPullRequest[], string, string[]]>([
    ['the only pull request', [], [startPage], 'Everything waits for Theo\'s review of “New start page”.', ['Theo']],
    ['the pull request of a task, the person\'s own too', [['NW-1', 'Start page', { ...own, moved: 0, pulls: [startPage] }], ['NW-2', 'Some day', { ...own, state: 'backlog' }]], [], 'Everything waits for Theo\'s review of “New start page”.', ['Theo']],
    ['the pull request of the person\'s own task, however late that is', [['NW-1', 'Start page', { ...own, ...late, pulls: [startPage] }]], [], 'Everything waits for Theo\'s review of “New start page”.', ['Theo']],
    ['the reviewer of a late task, and not whoever has it', [omars('Start page', { ...late, pulls: [startPage] })], [], 'Everything waits for Theo\'s review of “New start page”.', ['Theo']],
    ['a late task that nobody moved lately, beside one that is not begun', [omars('Draw the icons', late), ['NW-2', 'Order the signs', { state: 'unstarted', moved: 0 }]], [], 'Everything waits for Omar\'s late task “Draw the icons”.', ['Omar']],
    ['a task that was blocked today', [omars('Draw the icons', { ...blocked, moved: 0 })], [], 'Everything waits for Omar\'s blocked task “Draw the icons”.', ['Omar']],
    ['two people, beside a task that somebody has put down', [omars('Draw the icons', late), ['NW-2', 'Order the signs', { by: 'Mia Chen', moved: 3 }]], [startPage], 'It waits for Theo\'s review of “New start page” and Omar\'s late task “Draw the icons”.', ['Omar', 'Theo']],
    ['two of the same kind', [], [startPage, inReview(5, 'New footer', 'ohaddad')], 'Everything waits for Theo and Omar\'s two reviews.', ['Theo', 'Omar']],
    ['four people', [], [inReview(5, 'New footer', 'tlindqvist', 'ohaddad', 'mchen', 'afaris')], 'Everything waits for Theo, Omar, Mchen and Afaris\'s review of “New footer”.', ['Theo', 'Omar', 'Mchen', 'Afaris']],
    ['one with a long name', [omars(`**Icons** for ${'all the pages and '.repeat(5)}more`, late)], [], 'Everything waits for Omar\'s late task “Icons for all the pages and all the pages and all the pages…”.', ['Omar']],
  ])('waits when all of it stands still for somebody else: %s', (_which, issues, pulls, status, waitsOn) => {
    const said = stand(issues, { pulls });
    expect(said).toMatchObject({ standing: 'waiting', status, waitsOn, next: null });
    expect(said.waits.map(({ on }) => on)).not.toContain('you');
  });

  it.each<[string, Issues, Parameters<typeof stand>[1], string, string]>([
    ['something waits for the person too', [['NW-1', 'Send the contract', { ...own, due: today }]], {}, 'needs_you', 'One task is due today.'],
    ['an agent is at work', [], { line: { running: true } }, 'moving', 'An agent is at work, and Theo still has one review to do.'],
    ['the person has a task to go on with', [['NW-1', 'Send the contract', { ...own, state: 'unstarted', moved: 9 }]], {}, 'quiet', 'Theo still has one review to do.'],
    ['another pull request waits for no review', [], { pulls: [startPage, pull('northwind/app', 5, 'New footer')] }, 'quiet', 'Theo still has one review to do.'],
    ['its checks failed too, for whoever made it', [omars('Start page', { pulls: [startPageAnd('checks_failing')] })], { pulls: [] }, 'moving', 'Theo still has one review to do.'],
    ['the late task of the person has a merge conflict too', [['NW-1', 'Start page', { ...own, ...late, pulls: [startPageAnd('conflicts')] }]], { pulls: [] }, 'needs_you', 'One task is late.'],
    ['the late task of the person is not begun, and a pull request only names it', [['NW-1', 'Order the signs', { ...own, ...late, state: 'unstarted', pulls: [startPage] }]], { pulls: [] }, 'needs_you', 'One task is late.'],
    ['the person has to review it too', [['NW-1', 'Start page', { ...own, ...late, pulls: [startPageAnd('review_by_you')] }]], { pulls: [] }, 'needs_you', 'One review waits for you, and one task is late.'],
    ['somebody moved another task since yesterday', [['NW-1', 'Draw the icons', { by: 'Omar Haddad', moved: 1 }]], {}, 'moving', 'Theo still has one review to do.'],
    ['somebody moved the late one since yesterday', [omars('Draw the icons', { ...late, moved: 1 })], {}, 'moving', "Theo still has one review to do, and one task of Omar's is late."],
  ])('does not wait while %s, and the panel still says who has something to do', (_why, issues, more, standing, status) => {
    const said = stand(issues, { pulls: [startPage], ...more });
    expect(said).toMatchObject({ standing, status, waitsOn: [] });
    expect(said.waits.map(({ on }) => on)).toContain('Theo');
  });

  it('waits on nobody who only has a task to do', () => {
    expect(stand([omars('Icons', { state: 'unstarted' })])).toMatchObject({ standing: 'moving', waitsOn: [], status: 'One task is open.' });
  });

  it('moves while an agent works or something open changed this week, and is quiet otherwise', () => {
    expect(stand([], { line: { moved: 3 } })).toMatchObject({ standing: 'quiet', status: null, next: null, counts: { threads: 1, tasks: 0, pullRequests: 0 } });
    expect(stand([])).toMatchObject({ standing: 'quiet', status: null });
    expect(stand([], { line: { settled: true } })).toMatchObject({ standing: 'quiet', status: 'Nothing is open.', counts: { threads: 0 } });
    expect(stand([['NW-1', 'Icons', { moved: 1 }]])).toMatchObject({ standing: 'moving', status: 'One task is open.', movedAt: new Date(NOW - 86_400_000).toISOString() });
    expect(stand([], { line: { running: true } })).toMatchObject({ standing: 'moving', status: 'An agent is at work.' });
  });

  const tuesday = ask('card-2', 'Studio:app', 'File the grant', { day: '2026-12-29', at: '2026-12-29T05:00:00.000Z' });
  it('stands as it does without what is for a later day, and says when that is', () => {
    const later = { asks: 1, askCards: ['card-2'], nextNeeded: { what: 'File the grant', day: '2026-12-29', at: '2026-12-29T05:00:00.000Z', card: 'card-2' } };
    expect(stand([], { asks: [tuesday], line: { running: true } })).toMatchObject({ ...later, standing: 'moving', apart: 'moving', status: 'An agent is at work.', next: null });
    // Theo holds up all but that question, so it is not everything.
    expect(stand([], { asks: [tuesday], pulls: [startPage] })).toMatchObject({ ...later, standing: 'waiting', apart: 'waiting', status: 'It waits for Theo\'s review of “New start page”.', waitsOn: ['Theo'] });
    expect(stand([], { asks: [tuesday], line: { settled: true } })).toMatchObject({ ...later, standing: 'quiet', status: 'Nothing is open for today.' });
    // Moved recently with nothing open today stays quiet and says nothing is open for today.
    expect(stand([], { asks: [tuesday], line: { moved: 1 } })).toMatchObject({ ...later, standing: 'quiet', apart: 'quiet', status: 'Nothing is open for today.' });
    // One for today beside it is all that counts.
    expect(stand([], { asks: [colour, tuesday], pulls: [startPage] })).toMatchObject({
      standing: 'needs_you', apart: 'waiting', status: 'One question waits for you.', next: { text: 'Answer: Which of the two colours do you want?' }, waitsOn: [], asks: 2, askCards: ['card-1', 'card-2'],
    });
  });

  it('names behind the first one the next few that are not overdue, and nothing when all of it is', () => {
    const [printer, sign, bank]: Issues = [['NW-1', 'Pay the printer', { ...own, due: '2026-11-24' }], ['NW-2', 'Order the signs', { ...own, due: '2026-12-22' }], ['NW-3', 'Call the bank', { ...own, due: '2026-12-29' }]];
    const says = (issues: Issues, asks: OpenAsk[] = []) => { const { nextNeeded, thenNeeded } = stand(issues, { asks }); return [nextNeeded?.what, ...thenNeeded.map(({ what }) => what)]; };
    expect(says([printer, sign, bank])).toEqual(['Pay the printer', 'Call the bank']);
    expect(says([printer, sign])).toEqual(['Pay the printer']);
    expect(says([bank], [tuesday])).toEqual(['File the grant', 'Call the bank']);
    // "Now" is said once. Where the page lives by another clock, the day behind it can come first.
    expect(says([bank], [colour, { ...colour, card: 'card-3' }])).toEqual(['Which of the two colours do you want?', 'Call the bank']);
  });

  it('names more than one of them, since an hour passes before the next look and the page can live by another clock', () => {
    const due = (title: string, day: string): Issues[number] => [title, title, { ...own, due: day }];
    const by = (what: string, hour: string) => ask(what, 'Studio:app', what, { day: today, at: `${today}T${hour}:00.000Z` });
    const says = (issues: Issues, asks: OpenAsk[]) => stand(issues, { asks }).thenNeeded.map(({ what }) => what);
    const later = new Date(NOW + 3_600_000).toISOString().slice(11, 16);
    const latest = new Date(NOW + 3 * 3_600_000).toISOString().slice(11, 16);
    expect(says([due('Pay the printer', '2026-12-01')], [by('Pick a day', later), by('Pick a room', latest)])).toEqual(['Pick a day', 'Pick a room']);
    // A day that ended a moment ago is still today further west. One of that day is enough, and none of the day before
    expect(says([due('Pay the printer', '2026-12-01'), due('Order the signs', '2026-12-22'), due('Send the invoice', '2026-12-23'), due('Call the bank', '2026-12-23'), due('File the grant', '2026-12-29')], []))
      .toEqual(['Send the invoice', 'File the grant']);
    // However many there are, those of one time stand there once, and the list ends somewhere
    expect(says(Array.from({ length: 9 }, (_, at) => due(`Day ${at}`, `2027-01-0${at + 1}`)).flatMap((one) => [one, due(`${one[0]}, too`, one[2]!.due!)]), []))
      .toEqual(['Day 1', 'Day 2', 'Day 3', 'Day 4', 'Day 5']);
  });

  it('names every question whose time is ahead, since the panel has a line for each that the person put off', () => {
    const due = Array.from({ length: 7 }, (_, at): Issues[number] => [`NW-${at}`, `Day ${at}`, { ...own, due: `2027-01-0${at + 1}` }]);
    const until = (what: string, day: string) => ask(what, 'Studio:app', what, { day, at: `${day}T06:00:00.000Z`, is: 'from' });
    const says = (asks: OpenAsk[]) => stand(due, { asks }).thenNeeded.map(({ what }) => what);
    // Two that were put off until the same hour, and one until after all of the five times
    expect(says([until('Pick a day', '2026-12-28'), until('Pick a room', '2026-12-28'), until('Pick a song', '2027-02-01')]))
      .toEqual(['Pick a room', 'Day 0', 'Day 1', 'Day 2', 'Day 3', 'Day 4', 'Pick a song']);
    // What waits now stands there as its card
    expect(says([colour, { ...colour, card: 'card-3' }])).toEqual(['Day 0', 'Day 1', 'Day 2', 'Day 3', 'Day 4']);
  });

  it('does not need the person for a review that has no day, and still names it', () => {
    expect(stand([], { pulls: [pull('northwind/app', 3, 'Correct the footer', true)] })).toMatchObject({
      standing: 'quiet', status: 'One pull request is open.', next: null, nextNeeded: { what: 'Review “Correct the footer”', now: false, day: null, url: 'https://github.com/northwind/app/pull/3' },
    });
  });

  it('leaves a late task that the person put off alone until its time comes', () => {
    const printer: Issues = [['NW-1', 'Pay the printer', { by: 'Dana Reyes', due: '2026-12-20', state: 'unstarted' }]];
    expect(stand(printer, { putOff: { 'NW-1': '2026-12-28T06:00:00.000Z' } })).toMatchObject({
      standing: 'moving', status: 'One task is open.', waits: [], nextNeeded: { what: 'Pay the printer', day: '2026-12-28', at: '2026-12-28T06:00:00.000Z', is: 'from' },
    });
    expect(stand(printer, { putOff: { 'NW-1': '2026-12-24T08:59:00.000Z' } })).toMatchObject({ standing: 'needs_you', status: 'One task is late.', waits: [{ kind: 'late' }], nextNeeded: { day: '2026-12-20', is: 'by' } });
    // It is for this evening, and not late by then.
    expect(stand(printer, { putOff: { 'NW-1': '2026-12-24T18:00:00.000Z' } })).toMatchObject({ standing: 'needs_you', status: 'One task is open.', waits: [] });
  });

  it('names the own task that was begun as the next step, and not one of the backlog', () => {
    expect(stand([['NW-1', 'Some day', { ...own, state: 'backlog' }], ['NW-2', 'Not begun', { ...own, state: 'unstarted' }], ['NW-3', 'Begun', { ...own, moved: 9 }]]).next).toEqual({ text: 'Begun', url: 'https://example.com/NW-3' });
    expect(stand([['NW-1', 'Some day', { ...own, state: 'backlog' }]]).next).toBeNull();
    // Theo has the pull request of the one that was begun.
    expect(stand([['NW-2', 'Not begun', { ...own, state: 'unstarted' }], ['NW-3', 'Begun', { ...own, pulls: [startPage] }]]).next).toEqual({ text: 'Not begun', url: 'https://example.com/NW-2' });
    // Its checks failed too, and that is not for Theo to put right.
    expect(stand([['NW-3', 'Begun', { ...own, pulls: [startPageAnd('checks_failing')] }]])).toMatchObject({ standing: 'moving', waitsOn: [], next: { text: 'Begun', url: 'https://example.com/NW-3' } });
  });
});
