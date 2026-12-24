import { describe, expect, it } from 'vitest';
import { facts, machine, NOW, project, pull, row, thread } from '../../__tests__/made-up-work.js';
import type { TrackerPullRequest } from '../../types.js';
import { gather } from './facts.js';
import { People } from './people.js';
import { shareOut } from './shares.js';
import { namesIn, standingOf, waitsIn, type OpenAsk } from './standing.js';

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
  function stand(issues: Issues, { line = {}, pulls = [], asks = [] }: { line?: Parameters<typeof thread>[2]; pulls?: TrackerPullRequest[]; asks?: OpenAsk[] } = {}) {
    const work = gather(facts({
      machines: [machine('Studio', [project('a', 'a', 'northwind/app')], [thread('a', 'App', { id: 'app', moved: 20, ...line })])],
      board: [row('linear:linearProjects', 'App', null, [...issues, ['NW-0', 'Carries the pull requests', { state: 'completed', moved: 30, pulls }]])],
    }));
    const holder = { threads: ['Studio:app'], places: [{ id: 'linear:linearProjects:app', part: null }] };
    const share = shareOut(work, [holder], new Map()).of.get(holder)!;
    const now = { me: { names: ['Dana Reyes'], logins: ['danareyes'] }, people: new People(['Theo Lindqvist', 'Omar Haddad', ...namesIn(share)]), now: NOW, today };
    return { ...standingOf(share, asks, now), waits: waitsIn(share, now) };
  }
  const ask = { card: 'card-1', ref: 'Studio:app', text: `Which of the two colours for the button do you want, the blue one from the old page or the green one that the new brand book asks for on every page?\nMore` };

  it('needs the person first of all, with one next step', () => {
    const said = stand([['NW-1', 'Send the contract', { by: 'Dana Reyes', due: today }], ['NW-2', 'Pay the printer', { by: 'Dana Reyes', due: '2026-12-20' }]], { asks: [ask], pulls: [pull('northwind/app', 3, 'Correct the footer', true)] });
    expect(said).toMatchObject({ standing: 'needs_you', status: 'One question and one review wait for you, one task is late, and one task is due today.', asks: 1, askCards: ['card-1'], waitsOn: [] });
    expect(said.next!.text).toMatch(/^Answer: Which of the two colours .{60,100}…$/);
    expect(said.waits.map(({ kind, on, text }) => [kind, on, text])).toEqual([['late', 'you', 'Pay the printer'], ['review', 'you', 'Correct the footer'], ['due', 'you', 'Send the contract']]);
  });

  it('names a next step by its words, without the marks around them, and cuts only the words', () => {
    const next = (text: string) => stand([], { asks: [{ ...ask, text }] }).next!.text;
    const link = `[#12](https://github.com/northwind/app/pull/12/files/${'a'.repeat(120)})`;
    expect(next(`**Approve ${link}** and run \`pnpm release\`, *not* 2 * 3 * 4\n${link}`)).toBe('Answer: Approve #12 and run pnpm release, not 2 * 3 * 4');
    expect(next(`## ${'Is this right? '.repeat(9)}`)).toBe(`Answer: ${'Is this right? '.repeat(7)}Is this right?…`);
    expect(stand([['NW-1', 'Rename `cart` to **basket**', { by: 'Dana Reyes' }]]).next!.text).toBe('Rename cart to basket');
    expect(next('Delete `*.log`, `tmp/*` and **`**/old`**?')).toBe('Answer: Delete *.log, tmp/* and **/old?');
    expect(next('Approve ~~old~~ **the new pri…')).toBe('Answer: Approve old the new pri…');
    expect(next('Keep `**bold**` as written')).toBe('Answer: Keep **bold** as written');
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

  it('moves while an agent works or something changed this week, and is quiet otherwise', () => {
    expect(stand([], { line: { moved: 3 } })).toMatchObject({ standing: 'moving', status: null, next: null, counts: { threads: 1, tasks: 0, pullRequests: 0 } });
    expect(stand([])).toMatchObject({ standing: 'quiet', status: null });
    expect(stand([], { line: { settled: true } })).toMatchObject({ standing: 'quiet', status: 'Nothing is open.', counts: { threads: 0 } });
    expect(stand([['NW-1', 'Icons', { moved: 1 }]])).toMatchObject({ standing: 'moving', status: 'One task is open.', movedAt: new Date(NOW - 86_400_000).toISOString() });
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
