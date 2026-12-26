import { workBuildsAnswerSchema } from '@dusk/shared/schemas';
import { describe, expect, it } from 'vitest';
import { apart, ask as question, asked, away, facts, known, machine, many, NOW, project, pull, pullSource, review, reviews, row, thread } from '../../__tests__/made-up-work.js';
import type { KnownPull } from '../../pulls/types.js';
import type { MachineWork } from '../../t3-host/work-list.js';
import type { WorkBuild } from '../../types.js';
import { Builds } from './builds.js';
import type { WorkFacts } from './facts.js';
import { listOf, looking } from './look.js';
import { atOnce } from './slices.js';
import type { OpenAsk } from './standing.js';

const SHOP = 'northwind/shop';
const daysAgo = (days: number) => new Date(NOW - days * 86_400_000).toISOString();
const projects = [project('s', 'shop', SHOP), project('d', 'desk', 'contoso/desk')];
const studio = (...threads: MachineWork['threads']) => machine('Studio', projects, threads);
/** The person's own thread for all of the shop, which hands out work. */
const lead = (more: Parameters<typeof thread>[2] = {}) => thread('s', 'Northwind: Lantern', { id: 'lead', made: 30, ...more });
/** One that an agent of the person's works in. */
const worker = (id: string, more: Parameters<typeof thread>[2] = {}) => thread('s', `Worker ${id}`, { id, by: 'agent', from: 'Studio:lead', made: 5, moved: 3, ...more });

interface Now { later?: MachineWork[]; pulls?: KnownPull[]; asks?: OpenAsk[] }
/** The workstream of that thread as it stands now. `later` is what the machines say after the look. */
function builds(given: Partial<WorkFacts>, { later, pulls = [], asks = [] }: Now = {}, refOf = 'Studio:lead') {
  const seen = facts(given);
  const list = listOf(atOnce(looking(seen)), { kept: [], groups: [], rows: [], away: away(), asked: true });
  const made = new Builds({ list, machines: later ?? seen.machines, pulls: pullSource(pulls), asks, now: { putOff: new Map(), me: seen.me, people: list.people, now: NOW, today: '2026-12-24' } });
  const here = list.rows.find(({ share }) => share!.threads.some(({ ref }) => ref === refOf))!;
  const page = (before?: string) => workBuildsAnswerSchema.parse(made.page(here, before));
  return { ...made.of(here)!, page, called: (title: string): WorkBuild => page().builds.find((one) => one.title === title)! };
}
/** Each build by its title, with where it stands and the threads on it. The ones that are at work have a star. */
const inShort = (all: readonly WorkBuild[]) => Object.fromEntries(all.map(({ title, stage, agents }) => [title, [stage, ...agents.map((one) => `${one.title}${one.running ? '*' : ''}`)].join(' ')]));

describe('whose build it is', () => {
  it('is the work of the thread that opened it, and not of the one that hands out the work', () => {
    const all = many(3, (letter, i) => [SHOP, i + 1, `Part ${letter}`, `feat/${letter}`, { source: 'agent' }] as const).map((one) => [...one] as [string, number, string, string, { source: string }]);
    const workers = ['a', 'b', 'c'].map((letter, i) => worker(letter, { branch: `feat/${letter}`, pulls: [[SHOP, i + 1, `Part ${letter}`, `feat/${letter}`, { source: 'created' }]] }));
    const { open, stages, running } = builds({ machines: [studio(lead({ running: true, pulls: all }), ...workers)] });
    expect(inShort(open)).toEqual({ 'Part a': 'idle Worker a', 'Part b': 'idle Worker b', 'Part c': 'idle Worker c' });
    expect([stages.running, stages.idle, running]).toEqual([0, 3, 1]);
  });

  it('is on the upper one of a stack when it opened only that', () => {
    const { open } = builds({ machines: [studio(lead({ moved: 9 }), worker('a', { running: true, branch: 'feat/upper', pulls: [[SHOP, 1, 'Lower', 'feat/lower', { source: 'stack' }], [SHOP, 2, 'Upper', 'feat/upper', { source: 'created' }]] }))] });
    expect(inShort(open)).toEqual({ Upper: 'running Worker a*', Lower: 'idle' });
  });

  it('goes by the branch when nobody is said to have opened it, and then by the only one that names it', () => {
    const { open } = builds({
      machines: [studio(
        lead(), worker('a', { branch: 'feat/labels' }), worker('b', { pulls: [[SHOP, 1, 'Labels', 'feat/labels', { source: 'agent' }], [SHOP, 2, 'Photos', 'fix/photos', { source: 'agent' }]] }),
        worker('c', { branch: 'main', pulls: [[SHOP, 3, 'Weekly release', 'main', { source: 'stack' }]] }),
        ...['d', 'e'].map((id) => worker(id, { pulls: [[SHOP, 4, 'Prices', 'feat/prices', { source: 'agent' }]] })),
      )],
    });
    expect(inShort(open)).toEqual({ Labels: 'idle Worker a', Photos: 'idle Worker b', 'Weekly release': 'idle', Prices: 'idle' });
  });

  it('leaves out who only reviews it, and one that hands out work also without a word about it', () => {
    const { open } = builds({ machines: [studio(
      lead({ running: true, pulls: [[SHOP, 1, 'Labels', 'feat/labels', { source: 'agent' }]] }), worker('a', { running: true, pulls: [[SHOP, 2, 'Photos', 'feat/photos', { toReview: true }]] }),
      worker('b', { moved: 0, settled: true }),
    )] });
    expect(inShort(open)).toEqual({ Labels: 'idle', Photos: 'idle', 'Worker a': 'running Worker a*' });
  });

  it('has the agents that work for its own thread, while they do', () => {
    const under = (id: string, more: Parameters<typeof thread>[2] = {}) => thread('s', `Helper ${id}`, { id, by: 'agent', under: 'a', root: 'lead', running: true, ...more });
    const { open, called } = builds({ machines: [studio(
      lead(), worker('a', { branch: 'feat/labels', pulls: [[SHOP, 1, 'Labels', 'feat/labels', { source: 'created' }]] }), under('b', { branch: 'feat/labels' }), under('c', { running: false }),
      under('d', { branch: 'feat/photos', pulls: [[SHOP, 2, 'Photos', 'feat/photos', { source: 'created' }]] }), worker('e', { branch: 'feat/labels', moved: 1 }),
    )] });
    expect(inShort(open)).toEqual({ Labels: 'running Worker a Helper b* Worker e', Photos: 'running Helper d*' });
    expect(called('Labels').agents[1]).toMatchObject({ ref: 'Studio:b', link: 't3-thread://v2/Studio/b', machine: 'Studio', running: true });
  });
});

describe('what a thread is at work on', () => {
  const made = (number: number, title: string, branch: string, moved = 2) => [SHOP, number, title, branch, { source: 'created', moved }] as [string, number, string, string, object];
  it('is its only open one, whatever branch T3 names', () => {
    const { open } = builds({ machines: [studio(lead({ moved: 9 }), worker('a', { running: true, branch: 'feat/before', pulls: [made(1, 'Labels', 'feat/labels')], merged: [made(2, 'Before', 'feat/before')] }))] }, { pulls: [known(SHOP, 2, 'Before', { state: 'merged', mergedAt: daysAgo(1), branch: 'feat/before' })] });
    expect(inShort(open)).toEqual({ Labels: 'running Worker a*' });
  });
  it.each([
    ['the one whose branch it is on', 'feat/b', { 'Part a': 'idle Worker a', 'Part b': 'running Worker a*', 'Part c': 'idle Worker a' }],
    ['the one that moved last, when it is on none of them', 'feat/before', { 'Part a': 'idle Worker a', 'Part b': 'idle Worker a', 'Part c': 'running Worker a*' }],
  ])('is %s of several, and never all of them', (_which, branch, stands) => {
    const { open, stages } = builds({ machines: [studio(lead({ moved: 9 }), worker('a', { running: true, branch, pulls: [made(1, 'Part a', 'feat/a', 4), made(2, 'Part b', 'feat/b', 3), made(3, 'Part c', 'feat/c', 1)] }))] });
    expect(inShort(open)).toEqual(stands);
    expect(stages).toMatchObject({ running: 1, idle: 2 });
  });

  it('is itself as long as it has no pull request, and the pull request once it has one', () => {
    const before = [studio(lead({ moved: 9 }), worker('a', { running: true, branch: 'feat/labels' }))];
    const first = builds({ machines: before });
    expect(first.open).toMatchObject([{ id: 'thread:Studio:a', title: 'Worker a', stage: 'running', pull: null, startedAt: daysAgo(5) }]);
    const later = [studio(lead({ moved: 9 }), worker('a', { running: true, branch: 'feat/labels', pulls: [made(1, 'Labels', 'feat/labels')] }))];
    expect(builds({ machines: before }, { later }).open).toMatchObject([{ id: 'pull:https://github.com/northwind/shop/pull/1', title: 'Labels', stage: 'running', agents: [{ title: 'Worker a', running: true }] }]);
  });

  it('is over a day after it last worked, and when all that it made has landed', () => {
    const merged = known(SHOP, 1, 'Labels', { state: 'merged', mergedAt: daysAgo(0.2) });
    const { open } = builds({ machines: [studio(
      lead({ moved: 0.5 }), worker('a', { moved: 0.5 }), worker('b', { moved: 1.5 }), worker('c', { moved: 0.1, settled: true }), worker('d', { moved: 0.1, merged: [made(1, 'Labels', 'feat/labels')] }),
    )] }, { pulls: [merged] });
    expect(inShort(open)).toEqual({ 'Worker a': 'idle Worker a' });
  });

  it('is its own work in a thread that the person opened twice more out of', () => {
    const fork = (id: string) => ({ ...thread('s', `Another way ${id}`, { id, made: 3, moved: 9 }), parentThreadId: 'lead' });
    expect(inShort(builds({ machines: [studio(lead({ running: true }), fork('a'), fork('b'))] }).open)).toEqual({ 'Northwind: Lantern': 'running Northwind: Lantern*' });
  });
});

describe('where a build stands', () => {
  const own = (running = false) => worker('a', { running, pulls: [[SHOP, 1, 'Labels', 'feat/labels', { source: 'created' }]] });
  const stand = (more: Partial<KnownPull>, { running = false, asks = [] }: { running?: boolean; asks?: OpenAsk[] } = {}) =>
    builds({ machines: [studio(lead({ moved: 9 }), own(running))] }, { pulls: [known(SHOP, 1, 'Labels', more)], asks }).called('Labels');
  const ask: OpenAsk = { ...question('card-1', 'Studio:a', 'Which colour?'), since: daysAgo(0.1) };

  it.each<[string, Partial<KnownPull>]>([
    ['idle', {}], ['idle', { decision: 'none' }], ['idle', { checks: 'passing' }], ['idle', { decision: 'approved', checks: 'running' }], ['idle', { decision: 'approved', checks: 'passing', draft: true }],
    ['ready', { decision: 'approved', checks: 'passing' }], ['ready', { decision: 'none', checks: 'none' }], ['review', { decision: 'required', checks: 'passing' }],
    ['review', { decision: 'none', checks: 'passing', asked: [asked('Theo Lindqvist')] }], ['review', { draft: true, asked: [asked('Theo Lindqvist')] }], ['idle', { draft: true, decision: 'required' }],
    ['held', { decision: 'changes' }], ['held', { conflict: true, asked: [asked('Theo Lindqvist')] }], ['held', { checks: 'failing' }], ['landed', { state: 'merged', mergedAt: daysAgo(1), checks: 'failing', conflict: true }],
  ])('is %s with %o', (stage, more) => {
    expect(stand(more).stage).toBe(stage);
  });

  it('keeps the board reviews until GitHub says who is still asked', () => {
    const other = pull(SHOP, 2, 'Photos');
    other.pills = [{ kind: 'blocked_on_reviewer', label: 'PR open · Code review blocked on Morgan' }];
    const given = { machines: [studio(lead())], board: [reviews([pull(SHOP, 1, 'Labels', true), other])] };
    const pending = builds(given, { pulls: [known(SHOP, 1, 'Labels', { decision: 'required' })] });
    expect(pending.called('Labels')).toMatchObject({ stage: 'review', reviewers: ['you'] });
    expect(pending.called('Photos')).toMatchObject({ stage: 'review', reviewers: ['Morgan'] });
    const read = builds(given, { pulls: [known(SHOP, 1, 'Labels', { decision: 'approved', asked: [] })] });
    expect(read.called('Labels')).toMatchObject({ approved: true, reviewers: [] });
  });

  it('is held while its agent waits for an answer, and runs again when the agent does', () => {
    expect(stand({}, { asks: [ask] })).toMatchObject({ stage: 'held', holds: [{ kind: 'ask', on: 'you', since: daysAgo(0.1), card: 'card-1', url: null }] });
    expect(stand({ checks: 'failing' }, { running: true })).toMatchObject({ stage: 'running', holds: [{ kind: 'checks', on: null }] });
  });

  it('names all that holds it back, the one to deal with first is first', () => {
    const { stage, holds, reviewers, reviews: said } = stand({
      conflict: true, checks: 'failing', decision: 'changes', asked: [asked('Theo Lindqvist', daysAgo(3)), asked('Dana', daysAgo(1), 'danareyes')],
      reviews: [review('Omar Haddad', 'changes', daysAgo(2), { url: 'https://github.com/northwind/shop/pull/1#r1' }), review('Lint', 'commented', daysAgo(4), { kind: 'agent', url: 'javascript:alert(1)' })], rounds: { count: 3, found: 9, fixed: 8 },
    }, { asks: [ask] });
    expect(stage).toBe('held');
    expect(holds.map(({ kind, on, since }) => [kind, on, since])).toEqual([
      ['ask', 'you', daysAgo(0.1)], ['changes', null, daysAgo(2)], ['conflict', null, null], ['checks', null, null], ['review', 'you', daysAgo(1)], ['review', 'Theo', daysAgo(3)],
    ]);
    expect(holds[1].url).toBe('https://github.com/northwind/shop/pull/1#r1');
    expect(reviewers).toEqual(['you', 'Theo']);
    expect(said.map(({ by, agent, said: what, url }) => [by, agent, what, url])).toEqual([
      ['Omar', false, 'changes', 'https://github.com/northwind/shop/pull/1#r1'], ['Lint', true, 'commented', null], ['An agent', true, 'rounds', 'https://github.com/northwind/shop/pull/1'],
    ]);
  });

  it('waits on nobody in particular when only the repository wants a review, and on its author when it is somebody else\'s', () => {
    expect(stand({ decision: 'required', readyAt: daysAgo(2) }).holds).toEqual([{ kind: 'review', on: null, since: daysAgo(2), url: 'https://github.com/northwind/shop/pull/1', card: null }]);
    const theirs = known(SHOP, 7, 'Prices', { conflict: true, author: { login: 'theolindqvist', name: 'Theo Lindqvist', kind: 'person' }, openedAt: daysAgo(6) });
    const { called } = builds({ machines: [studio(lead({ pulls: [[SHOP, 1, 'Labels', 'feat/labels', { source: 'created' }]] }))], board: [reviews([pull(SHOP, 7, 'Prices')])] }, { pulls: [theirs] });
    expect(called('Prices')).toMatchObject({ stage: 'held', holds: [{ kind: 'conflict', on: 'Theo' }], pull: { number: 7, author: 'Theo', draft: false }, agents: [], startedAt: daysAgo(6) });
  });

  it('is held up by its task too, and does not count as held for that alone', () => {
    const board = [row('linear:linearProjects', 'Lantern', null, [['NW-1', 'Labels by mail', { by: 'Omar Haddad', moved: 4 }]])];
    board[0].issues[0].stateName = 'Blocked';
    const { called } = builds({ machines: [studio(lead(), worker('a', { pulls: [[SHOP, 1, 'NW-1 Labels', 'feat/labels', { source: 'created' }]] }))], board }, { pulls: [known(SHOP, 1, 'NW-1 Labels', { decision: 'none', checks: 'passing' })] });
    expect(called('NW-1 Labels')).toMatchObject({ stage: 'ready', holds: [{ kind: 'task', on: 'Omar', since: daysAgo(4), url: 'https://example.com/NW-1' }], task: 'NW-1', taskId: 'NW-1' });
  });
});

describe('the task of a build', () => {
  const board = [row('linear:linearProjects', 'Lantern', null, [['NW-90', 'Clean up'], ['NW-131', 'Return policy'], ['NW-140', 'Send the bill']])];
  it.each<[string, string, string, Parameters<typeof thread>[2] & { title?: string }, string | null, string | null]>([
    ['its own words before those of its thread', 'NW-131: Return policy', 'feat/x', { title: 'NW-90 clean-up' }, 'NW-131', 'name'],
    ['its branch', 'Return policy', 'dana/nw-131-return-policy', {}, 'NW-131', 'name'],
    ['its own words before the link of T3', 'NW-140 Send the bill', 'feat/x', { issues: ['NW-131', 'NW-140'] }, 'NW-140', 'tool'],
    ['the only one that T3 links to its thread', 'Send the bill', 'feat/x', { title: 'NW-90 clean-up', issues: ['NW-140'] }, 'NW-140', 'tool'],
    ['the title of its thread, when T3 links two', 'Send the bill', 'feat/x', { title: 'NW-90 clean-up', issues: ['NW-140', 'NW-131'] }, 'NW-90', 'name'],
    ['nothing, when the branch of its thread names one and it comes from another branch', 'Send the bill', 'feat/x', { branch: 'feat/nw-140' }, null, null],
    ['nothing that no tracker knows', 'UTF-8 for all', 'feat/x', {}, null, null],
  ])('is %s', (_which, title, branch, { title: name = 'Worker', ...more }, task, taskBy) => {
    const one = { ...worker('a', { ...more, pulls: [[SHOP, 1, title, branch, { source: 'created' }]] }), title: name };
    expect(builds({ machines: [studio(lead(), one)], board }).called(title)).toMatchObject({ task, taskBy });
  });

  it('uses the unique tracker link even if the pull title names another task', () => {
    const title = 'NW-90 old name';
    const track = row('linear:linearProjects', 'Lantern', null, [['NW-90', 'Old'], ['NW-91', 'New', { pulls: [pull(SHOP, 1, title)] }]]);
    const one = worker('a', { pulls: [[SHOP, 1, title, 'feat/nw-90', { source: 'created' }]] });
    expect(builds({ machines: [studio(lead(), one)], board: [track] }).called(title)).toMatchObject({ task: 'NW-91', taskBy: 'tool' });
  });

  it('is the one that the thread above names, when nothing else does', () => {
    const over = { ...lead(), title: 'Lantern: NW-90 clean-up' };
    expect(builds({ machines: [studio(over, worker('a', { pulls: [[SHOP, 1, 'Sweep', 'feat/sweep', { source: 'created' }]] }))], board }).called('Sweep')).toMatchObject({ task: 'NW-90', taskBy: 'name' });
  });
});

describe('what landed', () => {
  const landed = (number: number, days: number) => known(SHOP, number, `Part ${number}`, { state: 'merged', mergedAt: daysAgo(days) });
  const merged = (count: number) => Array.from({ length: count }, (_, i) => [SHOP, i + 1, `Part ${i + 1}`, `feat/${i + 1}`, { source: 'created' }] as [string, number, string, string, object]);

  it('stands there for 30 days, and older ones come when they are asked for', () => {
    const { page, stages, open } = builds({ machines: [studio(lead({ merged: merged(5) }))] }, { pulls: [landed(1, 2), landed(2, 40), landed(3, 1), landed(4, 50), known(SHOP, 5, 'Given up', { state: 'closed', closedAt: daysAgo(1) })] });
    const first = page();
    expect(first.builds.map(({ title, stage, landedAt }) => [title, stage, landedAt])).toEqual([['Part 3', 'landed', daysAgo(1)], ['Part 1', 'landed', daysAgo(2)]]);
    expect([stages.landed, open.length, first.older]).toEqual([2, 0, { landed: 2, before: daysAgo(2), key: expect.any(String) }]);
    const next = page(first.older!.before);
    expect([next.builds.map(({ title }) => title), next.older]).toEqual([['Part 2', 'Part 4'], null]);
  });

  it('comes 40 at a time, even when several landed at the same moment', () => {
    const all = Array.from({ length: 90 }, (_, i) => landed(i + 1, i < 38 ? i / 10 : i < 43 ? 5 : 6 + i / 10));
    const { page, stages } = builds({ machines: [studio(lead({ merged: merged(90) }))] }, { pulls: all });
    const [first, seen] = [page(), new Set<string>()];
    expect([first.builds.length, first.older, stages.landed]).toEqual([40, { landed: 50, key: expect.any(String), before: `${daysAgo(5)}|${first.builds.at(-1)!.id}` }, 90]);
    for (let next: ReturnType<typeof page> | null = first; next; next = next.older && page(next.older.before)) for (const { id } of next.builds) {
      expect(seen.has(id)).toBe(false);
      seen.add(id);
    }
    expect(seen.size).toBe(90);
  });

  it('changes nothing about how the work is sorted', () => {
    const names = (more: Parameters<typeof thread>[2]) => {
      const seen = facts({ machines: [studio(lead(), thread('d', 'Contoso: Rota', { id: 'rota', made: 9, ...more }))], board: [row('linear:linearProjects', 'Lantern', null, [['NW-1', 'Labels']])] });
      const { rows } = listOf(atOnce(looking(seen)), { kept: [], groups: [], rows: [], away: away(), asked: true });
      return rows.map(({ one, share }) => [one.name, one.places.map(({ id }) => id), share!.pulls.length, share!.threads.length]);
    };
    expect(names({ merged: [[SHOP, 3, 'NW-1 Labels', 'feat/labels']] })).toEqual(names({}));
  });
});

describe('between two looks', () => {
  const made = (number: number, title: string) => [SHOP, number, title, `feat/${number}`, { source: 'created' }] as [string, number, string, string, object];
  const before = [studio(lead({ moved: 9 }), worker('a', { pulls: [made(1, 'Labels')] }))];

  it('takes in a run that began, a merge, a new pull request and a new agent', () => {
    const later = [studio(lead({ moved: 9 }), worker('a', { running: true, pulls: [made(1, 'Labels'), made(2, 'Photos')] }), thread('s', 'Look at the photos', { id: 'new', by: 'agent', under: 'a', root: 'lead', running: true }), worker('b', { running: true }))];
    const now = builds({ machines: before }, { later, pulls: [known(SHOP, 1, 'Labels', { state: 'merged', mergedAt: daysAgo(0) })] });
    expect(inShort(now.page().builds)).toEqual({ Photos: 'running Worker a* Look at the photos*', 'Worker b': 'running Worker b*', Labels: 'landed Worker a' });
    expect([now.share.pulls, now.running, now.stages]).toMatchObject([[{ id: 'pull:https://github.com/northwind/shop/pull/2' }], 3, { running: 2, landed: 1 }]);
  });

  it('says no title that the settings file keeps out, and nothing of a repository that no look has seen', () => {
    const later = [studio(...before[0].threads, thread('s', 'private: a gift', { id: 'gift', by: 'agent', from: 'Studio:lead', running: true, pulls: [made(3, 'Gift')] }), worker('b', { running: true, moved: 0, pulls: [['contoso/till', 1, 'Till', 'feat/till', { source: 'created' }]] }))];
    expect(inShort(builds({ machines: before }, { later }).open)).toEqual({ Labels: 'idle Worker a' });
  });

  it('forgets a thread that left the list of its machine, and keeps the pull request', () => {
    expect(inShort(builds({ machines: before }, { later: [studio(lead({ moved: 9 }))] }).open)).toEqual({ Labels: 'idle' });
  });
});

it('keeps the task and its hold inside the group even for a unique key, a tool link or an attached pull', () => {
  const given = apart();
  const repo = 'globex/billing-service';
  const other = given.board.flatMap(({ issues }) => issues).find(({ issueKey }) => issueKey === 'ABC-1')!;
  Object.assign(other, { stateName: 'Blocked', assigneeName: 'Ivy Example', pullRequests: [pull(repo, 43, 'Attached')] });
  const child = { by: 'agent' as const, from: 'Studio:invoices' };
  given.machines[0].threads.push(
    thread('bill', 'Tax', { ...child, pulls: [[repo, 42, 'ABC-1 add a tax', 'feat/tax', { source: 'created' }]] }),
    thread('bill', 'Attach', { ...child, pulls: [[repo, 43, 'Attached', 'feat/attach', { source: 'created' }]] }),
    thread('bill', 'Send receipts', { ...child, issues: ['ABC-1'], running: true }),
    thread('bill', 'GLO-1 retry', { ...child, running: true }),
  );
  const { called } = builds(given, {}, 'Studio:invoices');
  expect(called('GLO-1 retry').task).toBe('GLO-1');
  for (const title of ['ABC-1 add a tax', 'Send receipts', 'Attached']) {
    expect(called(title), title).toMatchObject({ taskId: null, task: null, holds: [] });
  }
});
