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
    ['Mia Chen', 'Mia Chen'], ['mchen', 'Mia Chen'], ['mia', 'mia'],
    ['Northwind Platform Team', 'Northwind Platform Team'], ['northwind/reviewers', 'northwind/reviewers'],
    ['jo.berg', 'Jo'], ['quietbear42', 'quietbear42'], ['Lucía Peña (Contoso)', 'Lucía'],
  ])('%s is %s', (name, call) => {
    expect(people.call(name)).toBe(call);
  });
});

describe('how a workstream stands', () => {
  const today = '2026-12-24';
  const blockedOn = (...who: string[]): TrackerPullRequest => ({ ...pull('northwind/app', 4, 'New start page'), reviewers: who, pills: [{ kind: 'blocked_on_reviewer', label: `PR open · Code review blocked on ${who.join(', ')}` }] });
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
  const ask = { card: 'card-1', ref: 'Studio:app', since: null, text: `Which of the two colours for the button do you want, the blue one from the old page or the green one that the new brand book asks for on every page?\nMore` };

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
  });

  it('waits on the others by their first names', () => {
    const said = stand([['NW-1', 'Design the icons', { by: 'Omar Haddad', due: '2026-12-22' }], ['NW-2', 'Nobody has this one', { due: '2026-12-01' }]], { pulls: [blockedOn('tlindqvist', 'danareyes')] });
    expect(said).toMatchObject({ standing: 'waiting', status: "Theo still has one review to do, and one task of Omar's is late.", waitsOn: ['Omar', 'Theo'], next: null });
    expect(stand([['NW-1', 'Icons', { by: 'Omar Haddad', state: 'unstarted' }]])).toMatchObject({ waitsOn: [], status: 'One task is open.' });
  });

  it('moves while an agent works or something changed this week, and is quiet otherwise', () => {
    expect(stand([], { line: { moved: 3 } })).toMatchObject({ standing: 'moving', status: null, next: null, counts: { threads: 1, tasks: 0, pullRequests: 0 } });
    expect(stand([])).toMatchObject({ standing: 'quiet', status: null });
    expect(stand([], { line: { settled: true } })).toMatchObject({ standing: 'quiet', status: 'Nothing is open.', counts: { threads: 0 } });
    expect(stand([['NW-1', 'Icons', { moved: 1 }]])).toMatchObject({ standing: 'moving', status: 'One task is open.', movedAt: new Date(NOW - 86_400_000).toISOString() });
  });

  it('names the own task that was begun as the next step, and not one of the backlog', () => {
    const own = { by: 'Dana Reyes' };
    expect(stand([['NW-1', 'Some day', { ...own, state: 'backlog' }], ['NW-2', 'Not begun', { ...own, state: 'unstarted' }], ['NW-3', 'Begun', { ...own, moved: 9 }]]).next).toEqual({ text: 'Begun', url: 'https://example.com/NW-3' });
    expect(stand([['NW-1', 'Some day', { ...own, state: 'backlog' }]]).next).toBeNull();
  });
});
