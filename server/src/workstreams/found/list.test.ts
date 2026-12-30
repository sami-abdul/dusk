import { BRAND } from '@dusk/shared/brand';
import { foundWorkstreamDetailSchema, workGroupDetailSchema, workstreamsAnswerSchema } from '@dusk/shared/schemas';
import { NO_BUILDS } from '@dusk/shared/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ask, away, busy, known, machine, many, NOW, project, pull, reviews, row, scattered, source, thread } from '../../__tests__/made-up-work.js';
import { STARTING_WORKSPACES } from '../../config.js';
import { Store } from '../../db.js';
import { setPersonTimeZone } from '../../person-time.js';
import type { MachineThreadList } from '../../t3-host/aggregator.js';
import type { BoardRow, WorkFacts } from './facts.js';
import { pullsOf } from './seen.js';
import { FoundWorkstreams, type FoundDependencies } from './service.js';
import type { WorkSource } from './source.js';
import type { OpenAsk } from './standing.js';

const noTools = { held: () => ({ configured: [], unavailable: [], workstreams: [], syncedAt: null }), read: async () => undefined };
let store: Store;
let open: FoundWorkstreams[];
beforeEach(() => {
  store = new Store(':memory:');
  open = [];
});
afterEach(() => {
  vi.useRealTimers();
  setPersonTimeZone(null);
  for (const one of open) one.stop();
});

/** A start of the server, on what it stored before. */
function start(from: ReturnType<typeof source>, more: Partial<FoundDependencies> = {}) {
  const found = new FoundWorkstreams({ store, config: { workspaces: STARTING_WORKSPACES }, machines: () => [], tools: noTools, source: from, ...more });
  open.push(found);
  return found;
}
async function look(found: FoundWorkstreams) {
  found.find();
  await vi.waitFor(() => expect(found.answer().finding.state).toMatch(/done|failed/));
  return workstreamsAnswerSchema.strict().parse(found.answer());
}
const names = (found: FoundWorkstreams) => {
  const { groups, workstreams } = found.answer();
  return Object.fromEntries(groups.map(({ id, name }) => [name, workstreams.filter(({ groupId }) => groupId === id).map((one) => one.name).sort()]));
};
const ids = (found: FoundWorkstreams) => new Map(found.answer().workstreams.map(({ id, name }) => [name, id]));
const called = (found: FoundWorkstreams, name: string) => found.answer().workstreams.find((one) => one.name === name)!;
/** The same facts before these machines and tools said anything. Only GitHub knows the pull requests that the tasks of the trackers carry. */
function without(given: WorkFacts, ...these: string[]): Partial<WorkFacts> {
  const isMissing = ({ tracker }: { tracker: string }) => these.includes(tracker);
  const pulls = these.includes('github') ? [] : given.board.filter((one) => isMissing(one)).flatMap(pullsOf);
  const board = given.board.filter((one) => !isMissing(one)).map((one) => (!these.includes('github') ? one
    : { ...one, unmatchedPrs: [], issues: one.issues.map((issue) => ({ ...issue, pullRequests: [] })) }));
  return {
    ...given, me: these.includes('github') ? { ...given.me, logins: [] } : given.me,
    machines: given.machines.map((one) => (these.includes(one.environmentId) ? { ...one, projects: [], threads: [] } : one)),
    board: [...board, ...(pulls.length ? [reviews(pulls)] : [])],
  };
}
/** Lets this much time pass, with the work of each look done in between. Only with fake timers. */
async function pass(ms: number) {
  await vi.advanceTimersByTimeAsync(ms);
  for (let i = 0; i < 50; i++) await new Promise((resolve) => setImmediate(resolve));
  await vi.advanceTimersByTimeAsync(0);
}
const freeze = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: Date.parse('2026-12-24T09:00:00.000Z') });
const missing = (...all: string[]): Partial<WorkSource> => ({
  away: () => away({ machines: new Set(all.filter((one) => /^[A-Z]/.test(one))), tools: new Set(all.filter((one) => /^[a-z]/.test(one))) }),
});

describe('the list', () => {
  it('has the groups and workstreams that a colleague would write down, and "Work" gives way to them', async () => {
    const found = start(source(busy()));
    expect(names(found)).toEqual({ Work: [], Personal: [] });
    const { groups, finding } = await look(found);
    expect(Object.keys(names(found))).toEqual(['Northwind', 'Contoso', 'Personal']);
    expect(names(found)).toMatchObject({ Contoso: ['Shop', 'Website relaunch'], Northwind: ['Billing', 'Data cleanup', 'Exports', 'Patient app', 'Reports', 'Staff portal'] });
    expect(groups.map(({ loose }) => loose)).toEqual([{ tasks: 1, pullRequests: 1 }, { tasks: 0, pullRequests: 0 }, { tasks: 0, pullRequests: 0 }]);
    expect(finding).toMatchObject({ state: 'done', by: 'rules', plan: null, reason: null, note: null, missing: [] });
    expect(Date.parse(finding.foundAt!)).toBeGreaterThan(Date.now() - 10_000);
  });

  it('says of each how it stands, where it lives and what is in it', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    const found = start(source(busy(), { asks: () => [ask('card-1', 'Studio:billing', 'Which tax rate?'), ask('card-2', 'Attic:t1', 'Elsewhere')] }));
    await look(found);
    const billing = called(found, 'Billing');
    expect(billing).toMatchObject({
      standing: 'needs_you', status: 'One question waits for you.', next: { text: 'Answer: Which tax rate?', url: null }, asks: 1, askCards: ['card-1'],
      counts: { threads: 1, tasks: 2, pullRequests: 1 }, movedAt: '2026-12-24T09:00:00.000Z',
      places: [{ kind: 'repository', name: 'northwind/platform', part: null, shared: true }, { kind: 'linear', name: 'Platform', part: { by: 'start', text: 'Billing' }, shared: true }],
    });
    // Whatever needs the person stands first, and the rest goes by the day when it moved. The review in another one has no day.
    expect(found.answer().workstreams.map(({ name }) => name).slice(0, 2)).toEqual(['Billing', 'Exports']);
    expect(called(found, 'Website relaunch')).toMatchObject({ standing: 'moving', nextNeeded: { what: 'Review “Correct the footer”', day: null, now: false } });
    expect(found.answer().workstreams.at(-1)).toMatchObject({ name: 'Data cleanup', standing: 'quiet' });
    const { tasks, pullRequests } = found.detail(billing.id);
    expect(tasks.map(({ issueKey, mine }) => [issueKey, mine])).toEqual([['NW-31', true], ['NW-32', false]]);
    expect(pullRequests.map(({ number, movedAt }) => [number, movedAt])).toEqual([[88, '2026-12-24T09:00:00.000Z']]);
    const [group] = found.answer().groups;
    const under = found.groupDetail(group.id);
    // No thread worked on that one, and GitHub's own list has no time.
    expect([under.tasks.map(({ issueKey }) => issueKey), under.pullRequests.map(({ number, movedAt }) => [number, movedAt])]).toEqual([['NW-37'], [[90, null]]]);
  });

  it('has those that stand alike in the order in which they need the person, and the pinned ones before them', async () => {
    const day = (card: string, ref: string, on: string) => ask(card, ref, 'Which one?', { day: on });
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-24T09:00:00.000Z') });
    const life = busy();
    const portal = life.machines[0].threads.find(({ title }) => title === 'Northwind: Staff portal')!;
    const found = start(source(life, { asks: () => [day('card-1', 'Studio:billing', '2027-01-20'), day('card-2', 'Studio:shop', '2026-12-26'), day('card-3', `Studio:${portal.id}`, '2026-12-24'), ask('card-4', 'Studio:patient', 'And now?')] }));
    await look(found);
    const order = () => found.answer().workstreams.map(({ name }) => name).slice(0, 5);
    // An agent that stands still now goes before a day that is not over.
    expect(order()).toEqual(['Patient app', 'Staff portal', 'Shop', 'Billing', 'Exports']);
    found.change(ids(found).get('Billing')!, { pinned: true });
    expect(order()).toEqual(['Billing', 'Patient app', 'Staff portal', 'Shop', 'Exports']);
  });

  it('says of a group when it needs the person for what is in none of its workstreams', async () => {
    const life = busy();
    const board = [...life.board, row('linear:linearProjects', 'Office', 'Northwind', [['NW-90', 'Order the signs', { by: 'Theo Lindqvist', due: '2026-12-01' }]])];
    const asks = [ask('card-1', 'Studio:new', 'Which size?', { day: '2027-01-05' }), ask('card-2', 'Studio:billing', 'Which tax rate?')];
    const found = start(source({ ...life, board }, { asks: () => asks, threadNow: (_machine, id) => (id === 'new' ? { title: 'Northwind: Posters', place: null } : null) }));
    const { groups } = await look(found);
    // The question of Billing is in its row.
    expect(groups.map(({ name, nextNeeded, askCards }) => [name, nextNeeded?.what ?? null, askCards])).toEqual([['Northwind', 'Which size?', ['card-1']], ['Contoso', null, []], ['Personal', null, []]]);
    expect(workGroupDetailSchema.strict().parse(found.groupDetail(groups[0].id))).toMatchObject({ nextNeeded: { card: 'card-1', day: '2027-01-05' }, thenNeeded: [], tasks: expect.any(Array) });
  });

  it('counts an ask that the list has in no group in the group of its card, and without one in the first that is shown', async () => {
    let [asks, putOff]: OpenAsk[][] = [[], []];
    const found = start(source(busy(), { asks: () => asks, asksPutOff: () => putOff }));
    const { groups: [northwind, contoso] } = await look(found);
    const needs = () => Object.fromEntries(found.answer().groups.map(({ name, nextNeeded, askCards }) => [name, [nextNeeded?.what ?? null, askCards]]));
    // Nobody knows these threads, for example because each run of a schedule begins one.
    asks = [ask('card-1', 'Attic:t1', 'Which day?', { now: true }, contoso.id), ask('card-2', 'Attic:t2', 'Which town?'), ask('card-3', 'Attic:t3', 'Which door?', { now: true }, 'gone-1')];
    expect(needs()).toEqual({ Northwind: ['Which town?', ['card-2', 'card-3']], Contoso: ['Which day?', ['card-1']], Personal: [null, []] });
    // One group alone says the same, and claims none of the others.
    expect([northwind, contoso].map(({ id }) => found.groupDetail(id).askCards)).toEqual([['card-2', 'card-3'], ['card-1']]);
    found.changeGroup(northwind.id, { hidden: true });
    expect(needs()).toEqual({ Northwind: [null, []], Contoso: ['Which day?', ['card-1', 'card-2', 'card-3']], Personal: [null, []] });
    // The Inbox shows none that was put off, and the group still says when it comes back.
    [asks, putOff] = [[], [ask('card-2', 'Attic:t2', 'Which town?', { day: '2099-01-02', is: 'from' })]];
    expect(needs()).toEqual({ Northwind: [null, []], Contoso: ['Which town?', []], Personal: [null, []] });
  });

  it('keeps every ID, and the name that the person knows until it is said nowhere any more or they look again', async () => {
    freeze();
    const life = busy();
    const [studio, laptop] = life.machines;
    const from = source(life);
    const found = start(from);
    found.start();
    await pass(1_100);
    const before = ids(found);
    const groups = found.answer().groups.map(({ id }) => id);
    // The rules like the words of a thread better than those of a tracker.
    const threads = studio.threads.map((one) => (one.title === 'Lisbon trip' ? { ...one, title: 'Porto trip' } : one));
    from.now({ machines: [{ ...studio, threads: [...threads, thread('pf', 'Northwind: Data cleanup 2026'), thread('sw', 'Contoso / Gift cards')] }, laptop] });
    found.noticed();
    await pass(60_000);
    const { 'Lisbon trip': trip, ...rest } = Object.fromEntries(before);
    expect(Object.fromEntries(ids(found))).toEqual({ ...rest, 'Porto trip': trip, 'Gift cards': expect.any(String) });
    expect(found.answer().groups.map(({ id }) => id)).toEqual(groups);
    vi.useRealTimers();
    await look(found);
    expect(ids(found).get('Data cleanup 2026')).toBe(before.get('Data cleanup'));
  });

  it('is there again right after a restart, before any machine or tool answered', async () => {
    const life = busy();
    const first = start(source(life));
    await look(first);
    const { groups, workstreams, finding } = first.answer();
    first.stop();
    const again = start(source({}, { isRead: () => false }));
    expect(again.answer()).toMatchObject({ groups, workstreams, finding: { ...finding, unread: true } });
    const [{ groupId, id }] = workstreams.filter(({ name }) => name === 'Shop');
    expect(again.filing().groupOf('Studio', 'shop')).toEqual({ groupId, workstreamId: id });
    // Nobody can say yet whether a thread that no row names is new.
    expect(again.filing().groupOf('Studio', 'other')).toBeUndefined();
    // Then everything answers, and nothing has moved.
    const once = start(source(life));
    await look(once);
    expect(once.answer()).toMatchObject({ groups, workstreams });
  });

  it('takes the rows that an earlier version stored, which knew no progress and no builds', async () => {
    const first = start(source(busy()));
    const { workstreams } = await look(first);
    const opened = workstreams.map(({ id }) => foundWorkstreamDetailSchema.strict().parse(first.detail(id)));
    expect(opened.flatMap(({ tasks }) => tasks)).not.toEqual([]);
    first.stop();
    const { list } = store.db.prepare('SELECT list FROM work_list').get() as { list: string };
    const earlier = JSON.stringify(JSON.parse(list, (key, value) => (['progress', 'stages'].includes(key) ? undefined : value)));
    expect(earlier.length).toBeLessThan(list.length);
    store.db.prepare('UPDATE work_list SET list = ?').run(earlier);
    const again = start(source({}, { isRead: () => false }));
    expect(workstreamsAnswerSchema.parse(again.answer()).workstreams).toEqual(workstreams.map((one) => ({ ...one, progress: null, stages: NO_BUILDS })));
    for (const { id } of workstreams) foundWorkstreamDetailSchema.strict().parse(again.detail(id));
  });

  it.each([['a busy life', busy], ['a scattered one', scattered]] as const)('of %s is the same after a restart, whichever machine or tool is away', async (_name, make) => {
    const life = make();
    const first = start(source(life));
    await look(first);
    const { groups, workstreams } = first.answer();
    const details = workstreams.map(({ id }) => first.detail(id));
    first.stop();
    for (const these of [['Studio'], ['Laptop'], ['linear'], ['plane'], ['github'], ['linear', 'github'], ['Studio', 'Laptop'], ['Studio', 'Laptop', 'linear', 'plane', 'github']]) {
      const from = source(without(life, ...these), missing(...these));
      const found = start(from);
      await look(found);
      expect([these, found.answer().workstreams]).toEqual([these, workstreams]);
      expect(found.answer().groups).toEqual(groups);
      expect(found.answer().workstreams.map(({ id }) => found.detail(id))).toEqual(details);
      // A second look goes on with the same, and so does the next start.
      await look(found);
      expect(found.answer()).toMatchObject({ groups, workstreams });
      found.stop();
    }
    const back = start(source(life));
    await look(back);
    expect(back.answer()).toMatchObject({ groups, workstreams });
  });

  it('takes in what is new while a machine is away, and what that says when it is back', async () => {
    const life = busy();
    const [studio, laptop] = life.machines;
    const first = start(source(life));
    await look(first);
    const before = ids(first);
    first.stop();
    const news = { ...laptop, projects: [...laptop.projects, project('kiosk', 'kiosk', 'northwind/kiosk')], threads: [...laptop.threads, thread('kiosk', 'Northwind: Kiosk')] };
    const from = source(without({ ...life, machines: [studio, news] }, 'Studio'), missing('Studio'));
    const found = start(from);
    await look(found);
    expect(Object.fromEntries(ids(found))).toEqual({ ...Object.fromEntries(before), Kiosk: expect.any(String) });
    const fewer = { ...studio, threads: studio.threads.filter(({ title }) => title !== 'Lisbon trip') };
    from.now({ machines: [fewer, news] });
    Object.assign(from, missing());
    await look(found);
    expect([ids(found).has('Lisbon trip'), ids(found).has('Kiosk'), ids(found).get('Billing')]).toEqual([false, true, before.get('Billing')]);
  });

  it('says of no agent that it is at work as long as its machine is away', async () => {
    const at = (running: boolean) => ({ machines: [machine('Studio', [project('a', 'a', 'contoso/rota')], [{ ...thread('a', 'Rota', { moved: 20 }), running }])] });
    const first = start(source(at(true)));
    await look(first);
    expect(called(first, 'Rota')).toMatchObject({ standing: 'moving', status: 'An agent is at work.' });
    first.stop();
    const found = start(source(without({ ...busy(), ...at(true), board: [] }, 'Studio'), missing('Studio')));
    await look(found);
    expect(called(found, 'Rota')).toMatchObject({ standing: 'quiet', status: null });
  });

  it('goes by the day and by what is asked right after a restart, and knows of a row from an earlier version only what is asked there', async () => {
    const friday = ask('card-1', 'Studio:billing', 'Which tax rate?', { day: '2026-12-25' });
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-24T09:00:00.000Z') });
    const life = busy();
    // A task of their own for that day too, in another one.
    life.board.find(({ title }) => title === 'Data cleanup')!.issues[0].dueDate = '2026-12-25';
    const first = start(source(life, { asks: () => [friday, ask('card-2', 'Studio:shop', 'Which colour?')] }));
    await look(first);
    expect(['Billing', 'Data cleanup', 'Shop'].map((name) => called(first, name).standing)).toEqual(['moving', 'quiet', 'needs_you']);
    first.stop();
    const next = (asks: OpenAsk[]) => start(source({}, { isRead: () => false, asks: () => asks }));
    vi.setSystemTime(Date.parse('2026-12-25T09:00:00.000Z'));
    const today = next([friday]);
    expect(called(today, 'Billing')).toMatchObject({ standing: 'needs_you', apart: 'moving', status: 'One question waits for you.', askCards: ['card-1'], nextNeeded: { day: '2026-12-25' } });
    expect(called(today, 'Data cleanup')).toMatchObject({ standing: 'needs_you', apart: 'quiet', nextNeeded: { what: 'Remove doubled patients', day: '2026-12-25' } });
    // Its question was answered just before, and no version may say that it needs the person for nothing.
    expect(called(today, 'Shop')).toMatchObject({ standing: 'moving', status: null, asks: 0, askCards: [], nextNeeded: null });
    today.stop();
    const { list } = store.db.prepare('SELECT list FROM work_list').get() as { list: string };
    const stored = JSON.parse(list) as { workstreams: { shown: Record<string, unknown> | null }[] };
    for (const { shown } of stored.workstreams) if (shown) for (const key of ['apart', 'nextNeeded', 'thenNeeded']) delete shown[key];
    store.db.prepare('UPDATE work_list SET list = ?').run(JSON.stringify(stored));
    const rows = workstreamsAnswerSchema.strict().parse(next([friday]).answer()).workstreams;
    expect(rows.find(({ name }) => name === 'Billing')).toMatchObject({ standing: 'needs_you', apart: 'moving', nextNeeded: { what: 'Which tax rate?' } });
    expect(rows.find(({ name }) => name === 'Shop')).toMatchObject({ standing: 'moving', apart: 'moving', nextNeeded: null });
  });

  it('shows what is asked in one whose machine is away, and not an ask that was answered', async () => {
    const life = busy();
    const trip = life.machines[0].threads.find(({ title }) => title === 'Lisbon trip')!;
    const asks = [ask('card-1', 'Studio:shop', 'Which colour?'), ask('card-2', `Studio:${trip.id}`, 'Which hotel?')];
    const first = start(source(life, { asks: () => asks }));
    await look(first);
    first.stop();
    const found = start(source(without(life, 'Studio'), { ...missing('Studio'), asks: () => asks }));
    await look(found);
    expect(called(found, 'Shop')).toMatchObject({ standing: 'needs_you', status: 'One question waits for you.', askCards: ['card-1'], counts: { threads: 1, tasks: 3 } });
    expect(called(found, 'Lisbon trip')).toMatchObject({ next: { text: 'Answer: Which hotel?' }, askCards: ['card-2'] });
    asks.length = 0;
    expect(called(found, 'Shop')).toMatchObject({ status: 'Three tasks are open.', askCards: [] });
    expect(called(found, 'Lisbon trip')).toMatchObject({ standing: 'quiet', status: null, next: null, asks: 0, askCards: [], counts: { threads: 1 }, places: [{ name: 'Personal' }] });
  });

  it('loses nothing of a machine that sends its list while the others are sorted', async () => {
    const life = busy();
    const first = start(source(life));
    await look(first);
    first.stop();
    const machines = new Set(['Studio']);
    const from = source(without(life, 'Studio'));
    // It arrives as soon as the facts were read.
    const found = start({ ...from, facts: () => { queueMicrotask(() => machines.clear()); return from.facts(); }, away: () => away({ machines: new Set(machines) }) });
    await look(found);
    expect(ids(found)).toEqual(ids(first));
  });

  it('shows the work of a machine that is off when the settings file lost its group meanwhile', async () => {
    const workspaces = ['north', 'south'].map((id) => ({ ...STARTING_WORKSPACES[0], id, label: id }));
    const given = { workspaces, ownWorkspaces: true, machines: [machine('Studio', [project('a', 'a', 'x/a')], [thread('a', 'south: Rota')])] };
    const first = start(source(given), { config: { workspaces } });
    await look(first);
    expect(called(first, 'Rota').groupId).toBe('south');
    first.stop();
    const fewer = { ...given, workspaces: workspaces.slice(0, 1), machines: [machine('Studio', [], [])] };
    const found = start(source(fewer, missing('Studio')), { config: { workspaces: fewer.workspaces } });
    expect(names(found)).toEqual({ north: ['Rota'] });
    await look(found);
    // Without that group in the list, the name says it.
    expect(Object.values(names(found)).flat()).toEqual(['South rota']);
  });

  it('takes one out when its work is over, and gives it its ID again when it comes back', async () => {
    const life = busy();
    const from = source(life);
    const found = start(from);
    await look(found);
    const before = ids(found);
    const [studio, laptop] = life.machines;
    from.now({ machines: [{ ...studio, threads: studio.threads.map((one) => (one.title === 'Lisbon trip' ? { ...one, settled: true } : one)) }, laptop] });
    await look(found);
    expect(ids(found).has('Lisbon trip')).toBe(false);
    // Not even a restart in between forgets it.
    found.stop();
    const again = start(from);
    from.now(life);
    await look(again);
    expect(ids(again)).toEqual(before);
  });

  it('calls no two alike, also when one of them is on a machine that is away', async () => {
    const studio = machine('Studio', [project('a', 'a', 'northwind/a')], ['Rota', 'Menu', 'Stock'].map((name) => thread('a', `Northwind: ${name}`)));
    const first = start(source({ machines: [studio] }));
    await look(first);
    expect(names(first).Northwind).toEqual(['Menu', 'Rota', 'Stock']);
    first.stop();
    const laptop = machine('Laptop', [project('b', 'b', 'northwind/b')], [thread('b', 'Northwind: Menu'), thread('b', 'Northwind: Budget')]);
    const found = start(source({ machines: [laptop, machine('Studio', [], [])] }, missing('Studio')));
    await look(found);
    const all = found.answer().workstreams.map(({ name }) => name);
    expect(new Set(all).size).toBe(all.length);
    expect(all).toEqual(expect.arrayContaining(['Menu', 'Rota', 'Stock', 'Budget']));
  });

  it('cuts the group name off a stored name at the next look, keeps one the person gave, lets two groups share a name, and keeps Website 2', async () => {
    const workspaces = [
      { ...STARTING_WORKSPACES[0], id: 'launch', label: 'Acme: Launch', threadTitlePatterns: ['^launch:'] },
      { ...STARTING_WORKSPACES[0], id: 'other', label: 'Fabrikam', githubOrgs: ['fabrikam-labs'] },
      { ...STARTING_WORKSPACES[0], id: 'third', label: 'Contoso', githubOrgs: ['contoso'] },
    ];
    const given = {
      workspaces, ownWorkspaces: true,
      machines: [machine('Studio', [project('a', 'a', 'danareyes/a'), project('b', 'b', 'fabrikam-labs/website'), project('c', 'c', 'contoso/website')], [
        thread('a', 'Launch: Security', { made: 20 }), thread('b', 'Fabrikam: Website', { made: 20 }), thread('c', 'Contoso: Website', { made: 20 }),
      ])],
    };
    const from = source(given);
    const first = start(from, { config: { workspaces } });
    await look(first);
    expect(names(first)).toEqual({ 'Acme: Launch': ['Security'], Fabrikam: ['Website'], Contoso: ['Website'] });
    // Pretend an earlier version had stored the long name with the group in front, kept across an automatic look.
    first.stop();
    const { list: raw } = store.db.prepare('SELECT list FROM work_list').get() as { list: string };
    const stored = JSON.parse(raw);
    stored.workstreams = stored.workstreams.map((one: { name: string; threads: string[]; places: unknown[] }) =>
      (one.name === 'Security' ? { ...one, name: 'Acme: Launch security', given: { own: { threads: one.threads, places: one.places } } } : one));
    store.db.prepare('UPDATE work_list SET list = ?').run(JSON.stringify(stored));
    freeze();
    const again = start(from, { config: { workspaces } });
    again.start();
    await pass(1_100);
    expect(names(again)).toEqual({ 'Acme: Launch': ['Security'], Fabrikam: ['Website'], Contoso: ['Website'] });
    // A second Website arriving in a group that already has one becomes Website 2 and stays Website 2 on later automatic looks.
    const [studioMac] = given.machines;
    const fabSite = again.answer().workstreams.find(({ groupId, name }) => groupId === 'other' && name === 'Website')!;
    again.change(fabSite.id, { groupId: 'launch' });
    from.now({ machines: [{ ...studioMac, projects: [...studioMac.projects, project('d', 'd', 'danareyes/d')], threads: [...studioMac.threads, thread('d', 'Launch: Website', { made: 2 })] }] });
    again.noticed();
    await pass(60_000);
    expect(names(again)['Acme: Launch']).toEqual(['Security', 'Website', 'Website 2']);
    from.now({ machines: [{ ...studioMac, projects: [...studioMac.projects, project('d', 'd', 'danareyes/d')], threads: [...studioMac.threads, thread('d', 'Launch: Website', { made: 2 }), thread('a', 'Launch: Check', { made: 1 })] }] });
    again.noticed();
    await pass(60_000);
    expect(names(again)['Acme: Launch']).toEqual(['Check', 'Security', 'Website', 'Website 2']);
    vi.useRealTimers();
    // Giving the first row the explicit name "Website" keeps the second row as "Website 2" (never "Website 2 2"), and moving a third Website in makes "Website 3".
    const firstSite = again.answer().workstreams.find(({ groupId, name }) => groupId === 'launch' && name === 'Website')!;
    again.change(firstSite.id, { name: 'Website' });
    await look(again);
    expect(names(again)['Acme: Launch']).toEqual(['Check', 'Security', 'Website', 'Website 2']);
    const contosoSite = again.answer().workstreams.find(({ groupId, name }) => groupId !== 'launch' && name === 'Website')!;
    again.change(contosoSite.id, { groupId: 'launch', name: 'Temp site' });
    again.change(contosoSite.id, { name: null });
    await look(again);
    expect(names(again)['Acme: Launch']).toEqual(['Check', 'Security', 'Website', 'Website 2', 'Website 3']);
    // A name that the person gave themself stays as they wrote it.
    again.change(called(again, 'Security').id, { name: 'Acme: Launch security' });
    await look(again);
    expect(names(again)['Acme: Launch']).toContain('Acme: Launch security');
  });

  it('says that nobody has read the tasks and reviews yet, until the first look since the start is through', async () => {
    const life = busy();
    let isBroken = false;
    // It is in none of the workstreams, and late.
    Object.assign(life.board.flatMap(({ issues }) => issues).find(({ issueKey }) => issueKey === 'NW-37')!, { assigneeName: 'Dana Reyes', dueDate: '2026-12-01' });
    const from = source(life);
    const all = { ...from, facts: () => { if (isBroken) throw new Error('Private detail'); return from.facts(); } };
    const says = (found: FoundWorkstreams) => { const { finding, groups } = found.answer(); return [finding.state, finding.unread, groups[0].nextNeeded?.what ?? null]; };
    const first = start(all, { warn: () => undefined });
    expect(says(first).slice(0, 2)).toEqual(['never', true]);
    await look(first);
    expect(says(first)).toEqual(['done', false, 'Move the servers']);
    first.stop();
    // What is in no workstream is in no row, so nothing of it is known from before.
    const next = start(all, { warn: () => undefined });
    expect(says(next)).toEqual(['done', true, null]);
    isBroken = true;
    await look(next);
    expect(says(next)).toEqual(['failed', true, null]);
    isBroken = false;
    await look(next);
    expect(says(next)).toEqual(['done', false, 'Move the servers']);
    // One that fails later leaves all that is known.
    isBroken = true;
    await look(next);
    expect(says(next)).toEqual(['failed', false, 'Move the servers']);
  });

  it('says so in words when something goes wrong, and keeps the list', async () => {
    const life = busy();
    let isBroken = false;
    const warn = vi.fn();
    const from = source(life);
    const found = start({ ...from, facts: () => { if (isBroken) throw new Error('Private detail'); return from.facts(); } }, { warn });
    await look(found);
    const { workstreams } = found.answer();
    isBroken = true;
    const { finding, workstreams: after } = await look(found);
    expect(after).toEqual(workstreams);
    expect(finding).toMatchObject({ state: 'failed', by: 'rules', note: `Something went wrong while ${BRAND.name} sorted your work.` });
    expect(warn).toHaveBeenCalledTimes(1);
    // The list is the one from before after a restart too, and that look is long over.
    found.stop();
    expect(start(from).answer()).toMatchObject({ workstreams, finding: { state: 'done', by: 'rules', note: null } });
  });
});

describe('the groups', () => {
  const two = (first: string, second: string, line = {}) => [machine('Studio', [project('a', 'a', 'acme/a'), project('b', 'b', 'acme/b')], [
    thread('a', `${first}: Shop`, { id: 'shop', ...line }), thread('a', `${first}: Blog`, { id: 'blog', ...line }), thread('b', `${second}: Taxes`, { id: 'taxes' }), thread('b', `${second}: Rent`, { id: 'rent' }),
  ])];

  it('keep their ID when the person calls them otherwise', async () => {
    const from = source({ machines: two('Northwind', 'Contoso') });
    const found = start(from);
    await look(found);
    const [shop, taxes] = [called(found, 'Shop').groupId, called(found, 'Taxes').groupId];
    from.now({ machines: two('Zenith', 'Contoso') });
    await look(found);
    expect(called(found, 'Shop').groupId).toBe(shop);
    expect(found.answer().groups.map(({ id, name }) => [id, name])).toEqual([[shop, 'Zenith'], [taxes, 'Contoso']]);
    expect(found.filing().went).toEqual({});
  });

  it('say where their work went when they are gone, also over a restart and a second move', async () => {
    const from = source({ machines: two('Northwind', 'Contoso') });
    const found = start(from);
    await look(found);
    const [northwind, contoso] = [called(found, 'Shop').groupId, called(found, 'Taxes').groupId];
    from.now({ machines: two('Contoso', 'Contoso') });
    await look(found);
    expect(called(found, 'Shop').groupId).toBe(contoso);
    expect(found.filing().went).toEqual({ [northwind]: contoso });
    found.stop();
    const again = start(from);
    expect(again.filing().went).toEqual({ [northwind]: contoso });
    from.now({ machines: two('Personal', 'Personal') });
    await look(again);
    expect(again.filing().went).toEqual({ [northwind]: 'personal', [contoso]: 'personal' });
    // It is back, and so is its ID.
    from.now({ machines: two('Northwind', 'Personal') });
    await look(again);
    expect(called(again, 'Shop').groupId).toBe(northwind);
    expect(again.filing().went).toEqual({ [contoso]: expect.any(String) });
  });

  it('are none that is called after the owner of a repository as long as that can be the person', async () => {
    const { machines, ...life } = scattered();
    const own = machine('Porch', [project('garden', 'garden', 'danareyes/garden')], [thread('garden', 'Water the beds', { made: 9 })]);
    let tools: Partial<ReturnType<typeof away>> = { tools: new Set(['github']) };
    const from = source({ ...life, machines: [...machines, own], me: { names: [], logins: [] } }, { away: () => away(tools) });
    const found = start(from);
    await look(found);
    const first = names(found);
    expect(Object.keys(first).sort()).toEqual(['Contoso', 'Northwind', 'Personal']);
    tools = { accounts: new Map([['github', 'cli']]) };
    from.now({ me: life.me });
    await look(found);
    expect(names(found)).toEqual(first);
    // Where GitHub does not know them, an owner is a group, also while it is asked again after a start.
    from.now({ me: { names: [], logins: [] } });
    tools = { ...tools, isNameless: true };
    store = new Store(':memory:');
    for (const now of [tools, { tools: new Set(['github'] as const) }]) {
      tools = now;
      const other = start(from);
      await look(other);
      expect(Object.keys(names(other))).toContain('Danareyes');
      other.stop();
    }
  });

  it('are the same ones when the person makes one again that left the list', async () => {
    const from = source({ machines: two('Northwind', 'Contoso') });
    const found = start(from);
    await look(found);
    const northwind = called(found, 'Shop').groupId;
    from.now({ machines: two('Contoso', 'Contoso') });
    await look(found);
    expect(found.answer().groups.map(({ id }) => id)).not.toContain(northwind);
    expect(found.makeGroup('northwind').made).toBe(northwind);
    from.now({ machines: two('Northwind', 'Contoso') });
    await look(found);
    expect(found.answer().groups.filter(({ name }) => name === 'Northwind').map(({ id }) => id)).toEqual([northwind]);
  });

  it('of a fresh copy stay when the person named or hid them, and one that they made is the found one of its name', async () => {
    const found = start(source({ machines: two('Northwind', 'Contoso') }));
    found.changeGroup('work', { name: 'Northwind' });
    found.changeGroup('personal', { hidden: true });
    const { made } = found.makeGroup('contoso');
    await look(found);
    expect([called(found, 'Shop').groupId, called(found, 'Taxes').groupId]).toEqual(['work', made]);
    expect(found.answer().groups.map(({ name, hidden }) => [name, hidden])).toEqual([['contoso', false], ['Northwind', false], ['Personal', true]]);
  });

  it('of a fresh copy that the person hid gets none of the work that nothing places', async () => {
    const private_ = [project('diary', 'Personal'), project('misc', 'misc')];
    const machines = [...two('Northwind', 'Contoso'), machine('Laptop', private_, [thread('diary', 'Marathon training'), thread('misc', 'Lisbon trip', { id: 'trip' })])];
    const from = source({ machines });
    const found = start(from);
    await look(found);
    expect(names(found)).toMatchObject({ Personal: ['Lisbon trip', 'Marathon training'] });
    found.changeGroup('personal', { hidden: true });
    await look(found);
    // What stands in their own folder of that name is what they hid.
    expect(names(found)).toMatchObject({ Work: ['Lisbon trip'], Personal: ['Marathon training'] });
    expect(found.filing().groupOf('Laptop', 'trip')).toMatchObject({ groupId: 'work' });
    found.changeGroup('work', { hidden: true });
    found.changeGroup('personal', { hidden: false });
    await look(found);
    expect(names(found)).toMatchObject({ Personal: ['Lisbon trip', 'Marathon training'] });
  });

  it('of the settings file that the person hid gets none of it either, whatever they call it', async () => {
    const workspaces = ['acme', 'other'].map((id) => ({ ...STARTING_WORKSPACES[0], id, label: id }));
    const found = start(source({ workspaces, ownWorkspaces: true, machines: [machine('Studio', [project('misc', 'misc')], [thread('misc', 'Lisbon trip')])] }), { config: { workspaces } });
    await look(found);
    expect(names(found)).toEqual({ acme: [], other: [], Personal: ['Lisbon trip'] });
    const [, , personal] = found.answer().groups;
    found.changeGroup(personal.id, { hidden: true });
    await look(found);
    // It stays in the list, or nobody could show it again.
    expect(names(found)).toEqual({ acme: ['Lisbon trip'], other: [], Personal: [] });
    found.changeGroup(personal.id, { hidden: false, name: 'Home' });
    found.changeGroup('acme', { hidden: true, name: 'Personal' });
    await look(found);
    const { groups, workstreams: [trip] } = found.answer();
    expect(groups.find(({ id }) => id === trip.groupId)).toMatchObject({ hidden: false });
  });

  it('looks again by itself when a group is hidden, since the rest may have to go elsewhere', async () => {
    freeze();
    const found = start(source({ machines: [...two('Northwind', 'Contoso'), machine('Laptop', [project('misc', 'misc')], [thread('misc', 'Lisbon trip')])] }));
    found.start();
    await pass(1_100);
    expect(names(found)).toMatchObject({ Personal: ['Lisbon trip'] });
    found.changeGroup('personal', { hidden: true });
    await pass(60_000);
    expect(names(found)).toMatchObject({ Work: ['Lisbon trip'] });
  });

  it('of the settings file has the found one in it that comes with its name, and all of its own', async () => {
    const workspaces = [
      { ...STARTING_WORKSPACES[0], id: 'acme', label: 'Acme', isolated: true, githubOrgs: ['acme'], linearTeams: ['Acme'] }, { ...STARTING_WORKSPACES[0], id: 'other', label: 'Other' },
    ];
    const from = source({
      workspaces, ownWorkspaces: true, machines: [machine('Studio', [project('a', 'a', 'acme/shop'), project('b', 'b', 'dana/notes')], [
        thread('a', 'Acme: Shop', { issues: ['AC-1'] }), thread('b', 'Zenith: Rota'), thread('b', 'Zenith: Menu'),
      ])],
      board: [row('linear:linearTeams', 'Acme', null, [['AC-1', 'Shop: Gift cards', { by: 'Dana Reyes' }], ['AC-2', 'Shop: Returns']], 'acme')],
    });
    const [zenith, without_] = [from.facts().machines, from.facts().machines.map((one) => ({ ...one, threads: one.threads.slice(0, 1) }))];
    const found = start(from, { config: { workspaces } });
    await look(found);
    const { counts } = called(found, 'Shop');
    expect([counts.tasks, names(found)]).toEqual([2, { Acme: ['Shop'], Other: [], Zenith: ['Menu', 'Rota'] }]);
    expect(() => found.changeGroup('acme', { name: 'Zenith' })).toThrow('Another group has this name.');
    // Dusk knows the group from before, and nothing is in it now.
    from.now({ machines: without_ });
    await look(found);
    const { undo } = found.changeGroup('acme', { name: 'Zenith' });
    from.now({ machines: zenith });
    for (let i = 0; i < 2; i++) {
      await look(found);
      expect([names(found), called(found, 'Shop')]).toMatchObject([{ Zenith: ['Menu', 'Rota', 'Shop'], Other: [] }, { groupId: 'acme', counts }]);
    }
    const back = found.undo(undo!);
    expect(back.groups.map(({ name }) => name)).toEqual(['Acme', 'Other', 'Zenith']);
    await look(found);
    expect(names(found)).toEqual({ Acme: ['Shop'], Other: [], Zenith: ['Menu', 'Rota'] });
  });

  it('that one took in stay in it when it gets another name', async () => {
    const from = source({ machines: two('Northwind', 'Contoso') });
    const found = start(from);
    found.changeGroup('work', { name: 'Northwind' });
    for (const name of ['Fabrikam', 'Zenith']) {
      await look(found);
      found.changeGroup('work', { name });
    }
    await look(found);
    expect([called(found, 'Shop').groupId, found.answer().groups.map(({ name }) => name)]).toEqual(['work', ['Contoso', 'Zenith']]);
  });
});

describe('what each machine and tool last said', () => {
  const sources = () => (store.db.prepare('SELECT source FROM work_seen ORDER BY source').all() as { source: string }[]).map(({ source: one }) => one);

  it('is stored after the first look and at the end, and forgotten with a machine or a tool that is taken out', async () => {
    freeze();
    const life = busy();
    const [studio, laptop] = life.machines;
    const from = source(life);
    const found = start(from);
    found.start();
    await pass(1_100);
    expect(sources()).toEqual(['accounts', 'board', 'logins', 'machine:Laptop', 'machine:Studio']);
    const board = () => JSON.stringify(store.db.prepare(`SELECT seen FROM work_seen WHERE source = 'board'`).get());
    expect(board()).toContain('Product photos');
    from.now({ machines: [studio], board: life.board.filter(({ tracker }) => tracker !== 'plane') });
    found.noticed();
    await pass(60_000);
    expect(sources()).toEqual(['accounts', 'board', 'logins', 'machine:Studio']);
    expect(board()).not.toContain('Product photos');
    // A thread more is written later, and at the latest when Dusk stops.
    const stored = () => String((store.db.prepare(`SELECT seen FROM work_seen WHERE source = 'machine:Studio'`).get() as { seen: string }).seen);
    from.now({ machines: [{ ...studio, threads: [...studio.threads, thread('home', 'Garden shed')] }] });
    found.noticed();
    await pass(60_000);
    expect([ids(found).has('Garden shed'), stored().includes('Garden shed')]).toEqual([true, false]);
    found.stop();
    expect(stored()).toContain('Garden shed');
    expect(laptop.threads).toHaveLength(2);
  });

  it('has the login of the person for a day without pull requests, when GitHub names nobody', async () => {
    const life = scattered();
    const first = start(source(life));
    await look(first);
    const { groups, workstreams } = first.answer();
    first.stop();
    const found = start(source({ ...life, me: { ...life.me, logins: [] } }, { away: () => away({ isNameless: true }) }));
    await look(found);
    expect(found.answer()).toMatchObject({ groups, workstreams });
  });

  it('has no title in it that the settings file keeps out', async () => {
    const life = busy();
    const [studio, laptop] = life.machines;
    const found = start(source({ ...life, machines: [{ ...studio, threads: [...studio.threads, thread('home', 'private diary')] }, laptop] }));
    const stored = () => {
      const all = JSON.stringify(store.db.prepare('SELECT seen FROM work_seen').all());
      return ['Lisbon trip', 'private diary'].map((title) => all.includes(title));
    };
    await look(found);
    await vi.waitFor(() => expect(sources()).toContain('machine:Laptop'));
    expect(stored()).toEqual([true, false]);
    found.stop();
    expect(stored()).toEqual([true, false]);
  });

  it('stands in for a tool with the account that said it, and with another one only until that was asked', async () => {
    const life = busy();
    const asked = (account: string) => ({ away: () => away({ accounts: new Map([['plane', account]]) }) });
    const first = start(source(life, asked('linked:1')));
    await look(first);
    const { workstreams } = first.answer();
    first.stop();
    const inStore = (text: string) => JSON.stringify(store.db.prepare('SELECT seen FROM work_seen').all()).includes(text);
    const from = source(without(life, 'plane'));
    const found = start(from);
    // Plane is down, and then the person signs in again. Nobody can say yet whether that is the account from before.
    for (const accounts of [[['plane', 'linked:1']], []] as [string, string][][]) {
      Object.assign(from, { away: () => away({ tools: new Set(['plane']), accounts: new Map(accounts) }) });
      await look(found);
      expect(found.answer().workstreams).toEqual(workstreams);
    }
    expect(inStore('Product photos')).toBe(true);
    // It was asked with that one, and does not answer.
    Object.assign(from, { away: () => away({ tools: new Set(['plane']), accounts: new Map([['plane', 'linked:2']]) }) });
    await look(found);
    expect(called(found, 'Shop').counts.tasks).toBeLessThan(workstreams.find(({ name }) => name === 'Shop')!.counts.tasks);
    await vi.waitFor(() => expect(inStore('Product photos')).toBe(false));
  });

  it('stands beside the part that a tool sent since the start, until that part is all that counts', async () => {
    const life = busy();
    const accounts = new Map([['plane', 'linked:1']]);
    const first = start(source(life, { away: () => away({ accounts }) }));
    await look(first);
    first.stop();
    const part = (...tasks: string[]) => [
      ...life.board.filter(({ tracker }) => tracker !== 'plane'),
      { ...row('plane:planeProjects', 'Shop', null, [['SHOP-1', 'Product photos'], ...tasks.map((key) => [key, `New one, ${key}`] as [string, string])]), unmatchedPrs: [pull('contoso/shop-web', 12, 'Gift cards')] },
    ];
    const from = source({ ...life, board: part('SHOP-2') }, { away: () => away({ accounts, tools: new Set(['plane']) }) });
    const found = start(from);
    const shop = () => { const { tasks, pullRequests } = called(found, 'Shop').counts; return [tasks, pullRequests]; };
    const before = called(first, 'Shop').counts;
    await look(found);
    expect(names(found)).toEqual(names(first));
    expect(shop()).toEqual([before.tasks + 1, before.pullRequests + 1]);
    // Another part comes, and then a smaller one.
    for (const tasks of [['SHOP-2', 'SHOP-3'], []]) {
      from.now({ board: part(...tasks) });
      await look(found);
      expect(shop()).toEqual([before.tasks + 2, before.pullRequests + 1]);
    }
    found.stop();
    const { seen } = store.db.prepare(`SELECT seen FROM work_seen WHERE source = 'board'`).get() as { seen: string };
    const stored = JSON.parse(seen) as BoardRow[];
    // Nothing of it is there twice.
    expect(stored.map(({ id }) => id).sort()).toEqual(life.board.map(({ id }) => id).sort());
    expect(stored.find(({ title }) => title === 'Shop')).toMatchObject({ issues: [{ issueKey: 'SHOP-1' }, { issueKey: 'SHOP-2' }, { issueKey: 'SHOP-3' }], unmatchedPrs: [{ number: 12 }] });
    const later = start(source({ ...life, board: part() }, { away: () => away({ accounts }) }));
    await look(later);
    expect(called(later, 'Shop').counts.tasks).toBe(1);
  });

  it('takes no pull request of another GitHub account back', async () => {
    const life = scattered();
    const first = start(source(life, { away: () => away({ accounts: new Map([['github', 'linked:1']]) }) }));
    await look(first);
    const pulls = (found: FoundWorkstreams) => found.answer().workstreams.map(({ name, counts }) => [name, counts.pullRequests]);
    const all = pulls(first);
    first.stop();
    const say = async (account: string, isAway = true) => {
      const found = start(source(without(life, 'github'), { away: () => away({ tools: new Set(isAway ? ['github'] : []), accounts: new Map([['github', account]]) }) }));
      await look(found);
      return pulls(found);
    };
    expect(await say('linked:1')).toEqual(all);
    const another = await say('linked:2');
    // As if GitHub had said that there is none.
    expect(another).not.toEqual(all);
    expect(await say('linked:2', false)).toEqual(another);
  });

  it('is as if it was never there when it cannot be read', async () => {
    const life = busy();
    const first = start(source(life));
    await look(first);
    const before = ids(first);
    first.stop();
    store.db.exec(`UPDATE work_seen SET seen = '{"half' WHERE source = 'machine:Laptop'`);
    const found = start(source(without(life, 'Laptop'), missing('Laptop')));
    const { finding } = await look(found);
    expect([finding.state, ids(found).get('Billing')]).toEqual(['done', before.get('Billing')]);
    // It has its ID again when the machine is back.
    const back = start(source(life));
    await look(back);
    expect(ids(back)).toEqual(before);
  });
});

describe('the filing', () => {
  it('says that nobody can say while something is away that could, and names no group that is not in the list', async () => {
    const life = busy();
    const [studio, laptop] = life.machines;
    const plain = { ...studio, threads: studio.threads.filter(({ projectId }) => projectId !== 'home'), projects: studio.projects.filter(({ id }) => id !== 'home') };
    const clock = many(4, (_, i) => thread('pf', `Look at the plants 0${i + 4}:00`, { id: `clock-${i}`, made: i, byClock: true }));
    const given = { ...life, machines: [{ ...plain, threads: [...plain.threads, ...clock, thread('gone', 'private diary', { id: 'diary' })] }, { ...laptop, threads: laptop.threads.slice(0, 1) }] };
    const places = [{ kind: 'task', tracker: 'linear', key: 'NW-99' }, { kind: 'task', tracker: 'plane', key: 'X-1' }, { kind: 'repository', key: 'github.com/zenith/x' }] as const;
    const found = start(source(given));
    await look(found);
    expect(Object.keys(names(found))).toEqual(['Northwind', 'Contoso']);
    // "Personal" gave way, so nothing is filed there.
    expect(found.filing().groupOf('Studio', 'diary')).toBeNull();
    expect(places.map((place) => found.filing().groupOfPlace(place))).toEqual([null, null, null]);
    const without_ = start(source(without(given as WorkFacts, 'linear'), missing('linear')));
    await look(without_);
    expect(places.map((place) => without_.filing().groupOfPlace(place))).toEqual([undefined, null, null]);
    const alone = start(source(without(given as WorkFacts, 'Laptop'), missing('Laptop')));
    await look(alone);
    expect(places.map((place) => alone.filing().groupOfPlace(place))).toEqual([null, null, undefined]);
  });

  it('puts an agent that is in no workstream where the thread is that it works for, whichever comes first in the list', async () => {
    const life = busy();
    const [studio, laptop] = life.machines;
    const agent = thread('home', 'Copy the prices', { id: 'agent', by: 'agent', from: 'Laptop:closed' });
    const closed = thread('ios', 'Prices for the clinic', { id: 'closed', settled: true, moved: 60, made: 70 });
    const found = start(source({ ...life, machines: [{ ...studio, threads: [agent, ...studio.threads] }, { ...laptop, threads: [...laptop.threads, closed] }] }));
    await look(found);
    const [northwind] = found.answer().groups;
    expect([found.filing().groupOf('Laptop', 'closed'), found.filing().groupOf('Studio', 'agent')]).toMatchObject([{ groupId: northwind.id }, { groupId: northwind.id }]);
  });

  it('knows the group of every thread, repository, task and project, and of an agent by whom it works for', async () => {
    const life = busy();
    const studio = life.machines[0];
    const hers = { ...studio, threads: [...studio.threads, thread('pf', 'Northwind', { id: 'head' }), thread('home', 'private diary', { id: 'diary' })] };
    const places: Record<string, string> = { late: 'repository:github.com/contoso/shop-web', nowhere: 'repository:github.com/zenith/x' };
    const found = start(source({ ...life, machines: [hers, life.machines[1]] }, { threadNow: (_machine, id) => (places[id] ? { title: 'Which colour?', place: places[id] } : null) }));
    await look(found);
    const filing = found.filing();
    const [northwind, contoso] = found.answer().groups.map(({ id }) => id);
    const billing = { groupId: northwind, workstreamId: called(found, 'Billing').id };
    expect(filing.groupOf('Studio', 'billing')).toEqual(billing);
    const agents = studio.threads.filter(({ title }) => title.startsWith('Invoice table'));
    expect(agents.map(({ id }) => filing.groupOf('Studio', id))).toEqual(agents.map(() => billing));
    // The whole of a group, and none of its workstreams.
    expect(filing.groupOf('Studio', 'head')).toEqual({ groupId: northwind, workstreamId: null });
    // An agent that nobody of the person's started, by the repository that it is in.
    expect(filing.groupOf('Studio', studio.threads.find(({ title }) => title.startsWith('Look at log line'))!.id)).toMatchObject({ groupId: contoso });
    // One that the settings file keeps out, on a fresh copy.
    expect(filing.groupOf('Studio', 'diary')).toEqual({ groupId: 'personal', workstreamId: null });
    // Those that came after the look, and a machine that nobody knows.
    expect(filing.groupOf('Studio', 'late')).toEqual({ groupId: contoso, workstreamId: null });
    expect([filing.groupOf('Studio', 'nowhere'), filing.groupOf('Attic', 'billing')]).toEqual([undefined, undefined]);

    expect(filing.groupOfPlace({ kind: 'repository', key: 'GitHub.com/Contoso/shop-web' })).toBe(contoso);
    expect(filing.groupOfPlace({ kind: 'repository', key: 'github.com/zenith/x' })).toBeNull();
    expect(filing.groupOfPlace({ kind: 'task', tracker: 'linear', key: 'nw-31' })).toBe(northwind);
    expect(filing.groupOfPlace({ kind: 'task', tracker: 'linear', key: 'NW-37' })).toBe(northwind);
    expect(filing.groupOfPlace({ kind: 'task', tracker: 'plane', key: 'NW-37' })).toBeNull();
    expect(filing.groupOfPlace({ kind: 't3_project', environmentId: 'Laptop', projectId: 'ios' })).toBe(northwind);
    expect(filing.groupOfPlace({ kind: 't3_project', environmentId: 'Studio', projectId: 'home' })).toBe('personal');
    expect(filing.groups).toEqual(found.answer().groups.map(({ id, name, hidden }) => ({ id, name, hidden })));
  });

  it('knows the group of a task that came after the look by the project that it is in, when all of that is in one', async () => {
    const life = busy();
    const module = (name: string, over: string, key: string) => row('plane:planeModules', name, over, [[key, 'Two shifts']]);
    const more = [module('Northwind Rota', 'Services', 'SV-1'), module('Contoso Podcast', 'Services', 'SV-2'), module('Contoso Kitchen', 'House', 'HS-1')];
    const found = start(source({ ...life, board: [...life.board, ...more] }));
    await look(found);
    const [northwind, contoso] = found.answer().groups.map(({ id }) => id);
    const at = (tracker: 'linear' | 'plane', key: string, project?: string | null) => found.filing().groupOfPlace({ kind: 'task', tracker, key, project });
    expect([at('linear', 'NW-99', 'Platform'), at('plane', 'HS-9', 'House')]).toEqual([northwind, contoso]);
    // One project with a module of each client.
    expect([at('plane', 'SV-1', 'Services'), at('plane', 'SV-2', 'Services'), at('plane', 'SV-9', 'Services')]).toEqual([northwind, contoso, null]);
    expect([at('plane', 'NW-99', 'Platform'), at('linear', 'NW-99', 'Lab'), at('linear', 'NW-99', null), at('linear', 'NW-99')]).toEqual([null, null, null, null]);
    // Of one that it knows, the list itself says it.
    expect(at('linear', 'NW-31', 'House')).toBe(northwind);
  });

  it('does not file a new Linear task by a Linear team that shares a project name', async () => {
    const life = busy();
    const team = row('linear:linearTeams', 'Platform', 'Contoso', [['CN-1', 'Contoso platform ops']]);
    const onlyTeam = row('linear:linearTeams', 'Shared', 'Contoso', [['CN-2', 'Contoso shared ops']]);
    const found = start(source({ ...life, board: [...life.board, team, onlyTeam] }));
    await look(found);
    const [northwind, contoso] = found.answer().groups.map(({ id }) => id);
    const at = (key: string, project: string) => found.filing().groupOfPlace({ kind: 'task', tracker: 'linear', key, project });
    // Both Linear teams actually sit in a group (not Northwind).
    const cn1 = found.filing().groupOfPlace({ kind: 'task', tracker: 'linear', key: 'CN-1' });
    const cn2 = found.filing().groupOfPlace({ kind: 'task', tracker: 'linear', key: 'CN-2' });
    expect(cn1).not.toBeNull();
    expect(cn1).not.toBe(northwind);
    expect(cn2).not.toBeNull();
    // Even with a Linear team "Platform" in another group, the Linear project "Platform" in Northwind wins.
    expect(at('NW-99', 'Platform')).toBe(northwind);
    // And when only a Linear team named "Shared" exists, a new task in project "Shared" does not go to that team's group.
    expect(at('NW-100', 'Shared')).toBeNull();
    expect(contoso).toBeTruthy();
  });

  it('is the same one until an answer of it changes, and says so once for each new one', async () => {
    const life = busy();
    const refiled = vi.fn();
    const from = source(life);
    const found = start(from, { refiled });
    await look(found);
    expect(refiled).toHaveBeenCalledTimes(1);
    const filing = found.filing();
    // The page tells its windows of a new look, and no card has to move for it.
    from.now({ board: life.board.map((one) => ({ ...one, issues: one.issues.map((issue) => ({ ...issue, priority: 'high' })) })) });
    await look(found);
    expect([found.filing(), refiled.mock.calls.length]).toEqual([filing, 1]);
    found.changeGroup(filing.groups[0].id, { hidden: true });
    expect(refiled).toHaveBeenCalledTimes(2);
    expect(found.filing()).toMatchObject({ version: filing.version + 1, groups: [{ hidden: true }, { hidden: false }, { hidden: false }] });
    expect(filing.groups[0].hidden).toBe(false);
  });

  it('goes by what the settings file names itself, then by the work there, and an owner is only a guess', async () => {
    const workspaces = [
      { ...STARTING_WORKSPACES[0], id: 'north', label: 'Northwind', githubRepos: ['northwind/app', 'northwind/old'], githubOrgs: ['northwind'] },
      { ...STARTING_WORKSPACES[0], id: 'south', label: 'Southwind', githubRepos: [], githubOrgs: [] },
    ];
    const from = source({
      workspaces, ownWorkspaces: true,
      machines: [machine('Studio', [project('a', 'a', 'northwind/app'), project('b', 'b', 'northwind/tools')], [
        thread('a', 'Northwind: App'), thread('b', 'Southwind: Tools', { id: 'tools' }), thread('b', 'Southwind: Tool shed'),
      ])],
    });
    const found = start(from, { config: { workspaces } });
    await look(found);
    const at = (key: string) => found.filing().groupOfPlace({ kind: 'repository', key: `github.com/northwind/${key}` });
    expect(called(found, 'Tools').groupId).toBe('south');
    expect([at('app'), at('old'), at('tools')]).toEqual(['north', 'north', 'south']);
    expect(found.filing().groupOf('Studio', 'tools')).toMatchObject({ groupId: 'south' });
  });
});

describe('when it looks', () => {
  const list = (label: string, state: MachineThreadList['state'], arrived = false): MachineThreadList => ({ environmentId: label, label, state, arrived, threads: [] });
  beforeEach(() => void freeze());

  it('waits for the machines that are still sending when it never looked before, and not for longer than a minute', async () => {
    const facts = vi.fn(source(busy()).facts);
    const machines = [list('Studio', 'sending'), list('Laptop', 'read', true)];
    const found = start({ ...source({}, { isRead: () => false }), facts }, { machines: () => machines });
    found.start();
    await pass(20_000);
    expect(facts).not.toHaveBeenCalled();
    expect(found.answer().finding).toMatchObject({ state: 'reading', foundAt: null, missing: ['Studio'] });
    await pass(41_000);
    expect(facts).toHaveBeenCalledTimes(1);
    expect(found.answer().finding.state).toBe('done');

    // From then on it knows what each of them said last, and waits for none. It looks once more when all have answered.
    found.stop();
    let isRead = false;
    const from = source({}, { isRead: () => isRead });
    const again = start({ ...from, facts });
    again.start();
    await pass(1_100);
    expect(facts).toHaveBeenCalledTimes(2);
    from.now({});
    again.noticed();
    await pass(3_000);
    expect(facts).toHaveBeenCalledTimes(2);
    isRead = true;
    again.noticed();
    await pass(1_100);
    expect(facts).toHaveBeenCalledTimes(3);
    from.now({});
    again.noticed();
    await pass(3_000);
    expect(facts).toHaveBeenCalledTimes(3);
  });

  it('looks once for a burst of news, then not for a while, and not at all when nothing is new', async () => {
    const from = source(busy());
    const facts = vi.fn(from.facts);
    const found = start({ ...from, facts });
    found.start();
    for (let i = 0; i < 20; i++) found.noticed();
    await pass(1_100);
    expect(facts).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 30; i++) {
      found.noticed();
      await pass(2_000);
    }
    expect(facts).toHaveBeenCalledTimes(1);
    from.now({});
    found.noticed();
    await pass(1_100);
    expect(facts).toHaveBeenCalledTimes(2);
    from.now({});
    found.noticed();
    await pass(5_000);
    expect(facts).toHaveBeenCalledTimes(2);
    await pass(60_000);
    expect(facts).toHaveBeenCalledTimes(3);
    // Work gets old without any news.
    await pass(3_700_000);
    expect(facts).toHaveBeenCalledTimes(4);
    found.stop();
    from.now({});
    found.noticed();
    await pass(3_700_000);
    expect([facts.mock.calls.length, vi.getTimerCount()]).toEqual([4, 0]);
  });

  it('tells the windows that a tool has been read, also when all is as they last heard', async () => {
    const told: string[] = [];
    const found = start(source(busy()), { announce: ({ state }) => told.push(state) });
    found.start();
    await pass(60_000);
    told.length = 0;
    found.noticed();
    await pass(1_100);
    expect(told).toEqual([]);
    found.noticed(true);
    await pass(1_100);
    expect(told).toEqual(['done']);
  });

  it('says at once that a question was answered or came, and reads none of them once it has stopped', async () => {
    const asks = [ask('card-1', 'Studio:billing', 'Which tax rate?'), ask('card-2', 'Attic:t1', 'Elsewhere')];
    const read = vi.fn(() => [...asks]);
    const announce = vi.fn();
    const found = start(source(busy(), { asks: read }), { announce });
    found.start();
    await pass(5_000);
    expect(called(found, 'Billing')).toMatchObject({ standing: 'needs_you', asks: 1 });
    announce.mockClear();
    asks.shift();
    found.noticed();
    expect([announce.mock.calls.length, called(found, 'Billing').asks]).toEqual([1, 0]);
    // Nobody hears of news that changes no question. One that stands in no workstream counts in a group
    found.noticed();
    expect([announce.mock.calls.length, found.answer().groups[0].askCards]).toEqual([1, ['card-2']]);
    asks.length = 0;
    found.noticed();
    expect([announce.mock.calls.length, found.answer().groups[0].askCards]).toEqual([2, []]);
    found.stop();
    read.mockClear();
    found.noticed();
    expect(read).not.toHaveBeenCalled();
  });

  it('announces right away when the sole initial question is answered before any earlier noticed()', async () => {
    const asks = [ask('card-1', 'Studio:billing', 'Which tax rate?')];
    const announce = vi.fn();
    const found = start(source(busy(), { asks: () => [...asks] }), { announce });
    found.start();
    await pass(5_000);
    announce.mockClear();
    asks.length = 0;
    found.noticed();
    expect([announce.mock.calls.length, called(found, 'Billing').asks]).toEqual([1, 0]);
    found.stop();
  });

  it('says at once that a question moved to another day, or was put off', async () => {
    const [today, tuesday] = [ask('card-1', 'Studio:billing', 'Which tax rate?'), ask('card-1', 'Studio:billing', 'Which tax rate?', { day: '2026-12-29' })];
    let [asks, putOff, tasks] = [[today], [] as (typeof today)[], new Map<string, number>()];
    const announce = vi.fn();
    const found = start(source(busy(), { asks: () => asks, asksPutOff: () => putOff, tasksPutOff: () => tasks }), { announce });
    found.start();
    await pass(5_000);
    announce.mockClear();
    asks = [tuesday];
    found.noticed();
    expect(announce).toHaveBeenCalledTimes(1);
    expect(called(found, 'Billing')).toMatchObject({ standing: 'moving', asks: 1, askCards: ['card-1'], nextNeeded: { what: 'Which tax rate?', day: '2026-12-29', card: 'card-1' } });
    // The Inbox no longer shows it, so nothing counts it, and the row still says when it comes back.
    [asks, putOff] = [[], [ask('card-1', 'Studio:billing', 'Which tax rate?', { day: '2026-12-28', at: '2026-12-28T06:00:00.000Z', is: 'from' })]];
    found.noticed();
    expect(announce).toHaveBeenCalledTimes(2);
    expect(called(found, 'Billing')).toMatchObject({ standing: 'moving', asks: 0, askCards: [], nextNeeded: { day: '2026-12-28', is: 'from', card: 'card-1' } });
    putOff = [];
    tasks = new Map([['linear:NW-31', Date.parse('2026-12-28T06:00:00.000Z')]]);
    found.noticed();
    expect([announce.mock.calls.length, called(found, 'Billing').nextNeeded]).toEqual([3, null]);
  });

  it('needs the person from midnight of their clock on, when nothing else happens', async () => {
    // Their midnight is at 18:30 of this clock, and it looks again by itself at each full hour.
    setPersonTimeZone('Asia/Kolkata');
    const announce = vi.fn();
    const found = start(source(busy(), { asks: () => [ask('card-1', 'Studio:billing', 'Which tax rate?', { day: '2026-12-25' })] }), { announce });
    found.start();
    await pass(60_000);
    await pass(9.5 * 3_600_000 - 120_000);
    announce.mockClear();
    expect(called(found, 'Billing')).toMatchObject({ standing: 'moving', nextNeeded: { day: '2026-12-25' } });
    await pass(62_000);
    expect([announce.mock.calls.length, called(found, 'Billing').standing]).toEqual([1, 'needs_you']);
    // And from the next one on it is late, which the row says by its day.
    announce.mockClear();
    await pass(24 * 3_600_000);
    expect(called(found, 'Billing')).toMatchObject({ standing: 'needs_you', nextNeeded: { day: '2026-12-25' } });
    found.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('looks when somebody opens the list, since nobody said what the machines sent while no window was open', async () => {
    const from = source(busy());
    const facts = vi.fn(from.facts);
    const found = start({ ...from, facts });
    found.start();
    await pass(60_000);
    from.now({});
    await pass(60_000);
    expect(facts).toHaveBeenCalledTimes(1);
    found.look();
    await pass(1_100);
    expect(facts).toHaveBeenCalledTimes(2);
  });

  it('looks again a while after the person wrote what belongs where, and once for several texts', async () => {
    const from = source(busy());
    const facts = vi.fn(from.facts);
    const told: string[] = [];
    const found = start({ ...from, facts }, { announce: ({ state }) => told.push(state) });
    found.start();
    await pass(1_100);
    const write = (name: string, context: string) => found.change(called(found, name).id, { context });
    write('Billing', 'Invoices.');
    await pass(3_000);
    write('Shop', 'All of the shop.');
    await pass(4_500);
    expect([facts.mock.calls.length, found.answer().finding.state]).toEqual([1, 'done']);
    told.length = 0;
    await pass(1_000);
    expect([facts.mock.calls.length, told[0], told.at(-1), found.answer().finding.state]).toEqual([2, 'reading', 'done', 'done']);
    // The same text once more says nothing new, and neither does a name.
    write('Shop', 'All of the shop.');
    found.change(called(found, 'Shop').id, { name: 'Web shop' });
    await pass(10_000);
    expect(facts).toHaveBeenCalledTimes(2);
  });

  it('never looks by itself while there is no machine and no tool, and says what the first look does', async () => {
    let [isThere, isRead] = [false, true];
    const told: string[] = [];
    const found = start(source(busy(), { isThere: () => isThere, isRead: () => isRead }), { announce: ({ state }) => told.push(state) });
    found.start();
    await pass(120_000);
    expect(found.answer().finding.state).toBe('never');
    // One that is taken out again before it answered leaves nothing to wait for.
    isRead = false;
    for (const [there, state] of [[true, 'reading'], [false, 'never']] as const) {
      isThere = there;
      found.noticed();
      await pass(1_100);
      expect([told.at(-1), found.answer().finding.state]).toEqual([state, state]);
    }
    [isThere, isRead] = [true, true];
    found.noticed();
    await pass(1_100);
    expect(told.slice(-2)).toEqual(['reading', 'done']);
  });

  it('does not look for the first time because the person wrote about a group, also after a restart', async () => {
    const from = source({}, { isThere: () => false });
    const found = start(from);
    found.start();
    found.changeGroup('work', { context: 'All for Northwind.' });
    await pass(10_000);
    expect(found.answer().finding).toMatchObject({ state: 'never', foundAt: null });
    found.stop();
    expect(start(from).answer()).toMatchObject({ finding: { state: 'never', foundAt: null }, groups: [{ context: 'All for Northwind.' }, {}] });
  });

  it('has the tools read first when the person asks, waits no longer than some seconds, and looks once more for a second press', async () => {
    const from = source(busy());
    const facts = vi.fn(from.facts);
    const read = vi.fn(() => new Promise(() => {}));
    const found = start({ ...from, facts }, { tools: { ...noTools, read }, settled: async () => undefined });
    expect(found.find()).toMatchObject({ finding: { state: 'reading' }, workstreams: [] });
    await pass(5_000);
    expect([read.mock.calls.length, facts.mock.calls.length]).toEqual([1, 0]);
    found.find();
    await pass(16_000);
    expect([facts.mock.calls.length, found.answer().finding.state]).toEqual([1, 'reading']);
    await pass(21_000);
    expect([facts.mock.calls.length, found.answer().finding.state]).toEqual([2, 'done']);
  });
});

describe('what an open workstream shows between looks', () => {
  it.each(['linear:linearProjects', 'plane:planeProjects'] as const)('counts only the steps of a whole project from %s', async (at) => {
    const board = row(at, 'Lantern', null, [['NW-1', 'Lights'], ['NW-2', 'Glass'], ['NW-3', 'Lamp', { called: 'In review' }]]);
    const rest = row(at, 'Lantern', null, [['NW-4', 'Switch', { state: 'completed' }], ['NW-5', 'Wire', { state: 'cancelled' }]]);
    const all = [...board.issues, ...rest.issues];
    all[1].parent = all[3].parent = all[0].id;
    const projects = new Map<string, typeof all>();
    const from = source({ board: [board] }, { whole: () => new Map(projects) });
    const found = start(from);
    const { workstreams } = await look(found);
    expect(workstreams).toHaveLength(1);
    expect(workstreams[0].progress).toBeNull();
    projects.set(`${at}:lantern`, all);
    expect(found.answer().workstreams[0].progress).toEqual({ all: 3, done: 1, moving: 1, review: 1 });
    projects.clear();
    expect(found.answer().workstreams[0].progress).toBeNull();
  });

  it('updates a run, an ask and a merge without another look at all the work', async () => {
    const pulls = new Map<string, ReturnType<typeof known>>();
    const questions: OpenAsk[] = [];
    const given = busy();
    const owner = given.machines[0].threads.find((t) => t.id === 'billing')!;
    owner.pulls[0].source = 'created';
    const from = source(given, { pulls: { known: () => pulls }, asks: () => questions });
    const news = vi.fn();
    const found = start(from, { announce: news });
    const { workstreams, finding } = await look(found);
    const id = workstreams.find((one) => one.name === 'Billing')!.id;
    const first = found.detail(id).builds.find((one) => one.pull?.number === 88)!;
    expect(first).toBeDefined();
    vi.useFakeTimers();
    const list = from.facts().machines;
    const change = (running: boolean) => from.now({ machines: list.map((one) => ({ ...one, threads: one.threads.map((t) => t.id === 'billing' ? { ...t, running } : t) })) });
    change(true);
    news.mockClear();
    found.noticed();
    await vi.advanceTimersByTimeAsync(1500);
    expect(news).toHaveBeenCalled();
    const stage = () => found.detail(id).builds.find((one) => one.id === first.id)?.stage;
    expect(stage()).toBe('running');
    change(false);
    questions.push(ask('colour', 'Studio:billing', 'Which colour?'));
    found.noticed();
    expect(stage()).toBe('held');
    pulls.set(first.id, known('northwind/platform', 88, 'Colour', { state: 'merged', mergedAt: new Date().toISOString() }));
    found.pullsMoved();
    await vi.advanceTimersByTimeAsync(1500);
    expect(stage()).toBe('landed');
    expect(found.answer().finding.foundAt).toBe(finding.foundAt);
  });
});

it('keeps older merges when the thread leaves T3, only while the source still knows them', async () => {
  const old = new Date(Date.now() - 50 * 86_400_000).toISOString();
  const pull = known('northwind/platform', 88, 'A past change', { state: 'merged', mergedAt: old });
  const pulls = new Map([[pull.id, pull]]);
  const from = source(busy(), { pulls: { known: () => pulls, last: (id) => pulls.get(id) ?? null } });
  const found = start(from);
  await look(found);
  const id = called(found, 'Billing').id;
  expect(found.detail(id)).toMatchObject({ hasLanded: true, older: { landed: 1 } });
  found.stop();
  const current = busy();
  const machines = current.machines.map((one) => ({ ...one, threads: one.threads.map((t) => ({ ...t, pulls: [] })) }));
  const board = current.board.map((one) => ({ ...one, unmatchedPrs: [], issues: one.issues.map((issue) => ({ ...issue, pullRequests: [] })) }));
  from.now({ board, machines });
  const again = start(from);
  await look(again);
  const before = again.detail(id).older!.before;
  expect(again.landed(id, before).builds.map(({ id }) => id)).toEqual([pull.id]);
  pulls.clear();
  again.pullsMoved();
  expect(again.landed(id, before).builds).toEqual([]);
});

describe('modules in the panel', () => {
  it.each(['linear:linearProjects', 'plane:planeProjects'] as const)('groups nested steps, keeps the numbers and respects a move in %s', async (at) => {
    const board = row(at, 'Lantern', null, [
      ['NW-1', 'Lights'], ['NW-2', 'Glass'], ['NW-3', 'Lamp', { pulls: [pull('northwind/shop', 77, 'NW-3 change lamp', true)] }],
      ['NW-4', 'Switch', { state: 'completed' }], ['NW-5', 'Wire', { called: 'Blocked', by: 'Riley' }], ['NW-6', 'Box'],
    ]);
    const [root, glass, lamp, done, wire, box] = board.issues;
    glass.parent = root.id;
    lamp.parent = done.parent = glass.id;
    lamp.milestone = wire.milestone = { id: 'release', name: 'First release' };
    box.parent = 'outside';
    box.milestone = { id: 'whole', name: 'Lantern' };
    const from = source({ board: [board] }, { whole: () => new Map([[`${at}:lantern`, board.issues]]) });
    const found = start(from);
    const { workstreams: [one] } = await look(found);
    const panel = () => foundWorkstreamDetailSchema.parse(found.detail(one.id));
    const module = (at.startsWith('linear') ? 'milestone' : 'module') + ':release';
    const { builds: [build], modules, tasks, progress } = panel();
    expect(progress).toMatchObject({ all: 4, done: 1, review: 1 });
    expect(modules).toHaveLength(2);
    expect(modules).toContainEqual(expect.objectContaining({ id: 'task:NW-1', progress: { all: 2, review: 1, moving: 0, done: 1 } }));
    expect(tasks.find(({ id }) => id === lamp.id)?.module).toBe('task:NW-1');
    expect(tasks.find(({ id }) => id === box.id)?.module).toBeNull();
    expect(build).toMatchObject({ taskId: lamp.id, module: 'task:NW-1' });
    expect(() => found.moveBuild(build.id, { task: 'outside' })).toThrow(/task/);
    expect(() => found.moveBuild(build.id, { module: 'outside' })).toThrow(/module/);
    const moved = found.moveBuild(build.id, { task: wire.id });
    expect(moved.undo).toBeTruthy();
    expect(panel().builds[0]).toMatchObject({ taskBy: 'person', task: 'NW-5', module });
    expect(panel().builds[0].holds.some(({ kind }) => kind === 'task')).toBe(true);
    expect(panel().modules.find(({ id }) => id === module)?.progress?.review).toBe(1);
    found.undo(moved.undo!);
    expect(panel().builds[0]).toEqual(build);
    const byModule = found.moveBuild(build.id, { module });
    expect(panel().builds[0]).toMatchObject({ taskBy: 'person', taskId: null, module });
    expect(found.moveBuild(build.id, { module }).undo).toBe(byModule.undo);
    found.stop();
    const again = start(from);
    await look(again);
    expect(again.detail(one.id).builds[0]).toMatchObject({ taskId: null, module });
    again.moveBuild(build.id, { asFound: true });
    expect(again.detail(one.id).builds[0]).toMatchObject({ taskId: lamp.id, module: 'task:NW-1' });
  });

  it('uses the lead thread of two workers without a tracker', async () => {
    const machines = [machine('Studio', [project('s', 'shop', 'northwind/shop')], [
      thread('s', 'Northwind: Invoices', { id: 'lead', made: 30 }),
      ...['Tax', 'Price'].map((title) => thread('s', title, { from: 'Studio:lead', by: 'agent', running: true })),
    ])];
    const found = start(source({ machines }));
    const { workstreams: [one] } = await look(found);
    const { modules, builds } = found.detail(one.id);
    expect(modules).toMatchObject([{ kind: 'thread', progress: null, stages: { running: 2 } }]);
    expect(builds.map(({ module }) => module)).toEqual(['thread:Studio:lead', 'thread:Studio:lead']);
  });
});

it('keeps independent choices in two panels that share a pull, also after restart and on earlier pages', async () => {
  const repo = 'northwind/shop';
  const shared = pull(repo, 77, 'Shop update', true);
  const board = ['Billing', 'Reports'].map((name, i) => {
    const project = row('linear:linearProjects', name, 'Northwind', [
      [`NW-${2 * i + 1}`, 'Check', { pulls: [shared] }], [`NW-${2 * i + 2}`, 'Finish'],
    ]);
    project.issues[1].milestone = { id: name, name: 'Release' };
    return project;
  });
  const pulls = new Map<string, ReturnType<typeof known>>();
  const from = source({ board }, { pulls: { known: () => pulls } });
  const found = start(from);
  await look(found);
  const [billing, reports] = ['Billing', 'Reports'].map((name) => called(found, name).id);
  const { id } = found.detail(reports).builds[0];
  expect(found.detail(billing).builds[0].id).toBe(id);
  found.moveBuild(id, { task: 'NW-4' }, reports);
  expect(found.detail(reports).builds[0]).toMatchObject({ task: 'NW-4', taskBy: 'person' });
  expect(found.detail(billing).builds[0].taskBy).not.toBe('person');
  expect(() => found.moveBuild(id, { task: 'NW-4' }, billing)).toThrow(/task/);
  expect(() => found.moveBuild(id, { module: 'milestone:Billing' }, reports)).toThrow(/module/);
  expect(() => found.moveBuild(id, { module: null })).toThrow(/workstream/);
  found.moveBuild(id, { module: 'milestone:Billing' }, billing);
  const unlink = found.moveBuild(id, { task: null }, reports);
  expect(found.detail(reports).builds[0].task).toBeNull();
  expect(found.detail(billing).builds[0].module).toBe('milestone:Billing');
  found.undo(unlink.undo!);
  expect(found.detail(reports).builds[0].task).toBe('NW-4');
  found.stop();
  const again = start(from);
  await look(again);
  expect(again.detail(reports).builds[0].task).toBe('NW-4');
  expect(again.detail(billing).builds[0].module).toBe('milestone:Billing');
  pulls.set(id, known(repo, 77, 'Shop update', { state: 'merged', mergedAt: new Date(Date.now() - 50 * 86_400_000).toISOString() }));
  again.pullsMoved();
  const earlier = (row: string) => again.landed(row, again.detail(row).older!.before).builds[0];
  expect(earlier(reports).task).toBe('NW-4');
  expect(earlier(billing).module).toBe('milestone:Billing');
  again.moveBuild(id, { asFound: true }, billing);
  expect(earlier(billing).taskBy).not.toBe('person');
  expect(earlier(reports).task).toBe('NW-4');
});
