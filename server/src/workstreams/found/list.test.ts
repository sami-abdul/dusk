import { workstreamsAnswerSchema } from '@dusk/shared/schemas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { busy, machine, many, project, pull, row, source, thread } from '../../__tests__/made-up-work.js';
import { STARTING_WORKSPACES } from '../../config.js';
import { Store } from '../../db.js';
import type { MachineThreadList } from '../../t3-host/aggregator.js';
import type { WorkFacts } from './facts.js';
import { FoundWorkstreams, type FoundDependencies } from './service.js';
import type { WorkSource } from './source.js';

const noTools = { held: () => ({ configured: [], unavailable: [], workstreams: [], syncedAt: null }), read: async () => undefined };
let store: Store;
let open: FoundWorkstreams[];
beforeEach(() => {
  store = new Store(':memory:');
  open = [];
});
afterEach(() => {
  vi.useRealTimers();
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
/** The same facts without what a machine or a tool says, as before it sent anything. */
const without = (given: WorkFacts, away: { machine?: string; tool?: string }): Partial<WorkFacts> => ({
  ...given, machines: given.machines.filter(({ environmentId }) => environmentId !== away.machine), board: given.board.filter(({ tracker }) => tracker !== away.tool),
});
/** Lets this much time pass, with the work of each look done in between. Only with fake timers. */
async function pass(ms: number) {
  await vi.advanceTimersByTimeAsync(ms);
  for (let i = 0; i < 50; i++) await new Promise((resolve) => setImmediate(resolve));
  await vi.advanceTimersByTimeAsync(0);
}
const freeze = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: Date.parse('2026-12-24T09:00:00.000Z') });
const missing = (...all: string[]): Partial<WorkSource> => ({
  away: () => ({ machines: new Set(all.filter((one) => /^[A-Z]/.test(one))), tools: new Set(all.filter((one) => /^[a-z]/.test(one))) }),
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
    const found = start(source(busy(), { asks: () => [{ card: 'card-1', ref: 'Studio:billing', text: 'Which tax rate?\nThere are two.' }, { card: 'card-2', ref: 'Attic:t1', text: 'Elsewhere' }] }));
    await look(found);
    const billing = called(found, 'Billing');
    expect(billing).toMatchObject({
      standing: 'needs_you', status: 'One question waits for you.', next: { text: 'Answer: Which tax rate?', url: null }, asks: 1, askCards: ['card-1'],
      counts: { threads: 1, tasks: 2, pullRequests: 1 }, movedAt: '2026-12-24T09:00:00.000Z',
      places: [{ kind: 'repository', name: 'northwind/platform', part: null, shared: true }, { kind: 'linear', name: 'Platform', part: { by: 'start', text: 'Billing' }, shared: true }],
    });
    // Whatever needs the person stands first, and the rest goes by the day when it moved.
    expect(found.answer().workstreams.map(({ name }) => name).slice(0, 2)).toEqual(['Billing', 'Website relaunch']);
    expect(found.answer().workstreams.at(-1)).toMatchObject({ name: 'Data cleanup', standing: 'quiet' });
    const { tasks, pullRequests } = found.detail(billing.id);
    expect([tasks.map(({ issueKey, mine }) => [issueKey, mine]), pullRequests.map(({ number }) => number)]).toEqual([[['NW-31', true], ['NW-32', false]], [88]]);
    const [group] = found.answer().groups;
    const under = found.groupDetail(group.id);
    expect([under.tasks.map(({ issueKey }) => issueKey), under.pullRequests.map(({ number }) => number)]).toEqual([['NW-37'], [90]]);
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
    expect(again.answer()).toMatchObject({ groups, workstreams, finding });
    const [{ groupId, id }] = workstreams.filter(({ name }) => name === 'Shop');
    expect(again.filing().groupOf('Studio', 'shop')).toEqual({ groupId, workstreamId: id });
    // Nobody can say yet whether a thread that no row names is new.
    expect(again.filing().groupOf('Studio', 'other')).toBeUndefined();
    // Then everything answers, and nothing has moved.
    const once = start(source(life));
    await look(once);
    expect(once.answer()).toMatchObject({ groups, workstreams });
  });

  it.each([['a machine', { machine: 'Studio' }], ['another machine', { machine: 'Laptop' }], ['a tracker', { tool: 'linear' }], ['GitHub', { tool: 'github' }]] as const)(
    'leaves the work of %s that is away as it was, and takes it up when it is back', async (_name, away) => {
      const life = busy();
      const first = start(source(life));
      await look(first);
      const before = ids(first);
      first.stop();
      const from = source(without(life, away), missing(...Object.values(away)));
      const found = start(from);
      await look(found);
      expect(ids(found)).toEqual(before);
      const plain = (one: FoundWorkstreams) => one.answer().workstreams.map(({ name, standing, status, next, waitsOn, counts, movedAt }) => ({ name, standing, status, next, waitsOn, counts, movedAt }));
      expect([names(found), plain(found)]).toEqual([names(first), plain(first)]);
      from.now(life);
      Object.assign(from, missing());
      await look(found);
      expect(found.answer()).toMatchObject({ groups: first.answer().groups, workstreams: first.answer().workstreams });
    });

  it('shows what is asked in one whose machine is away, and not an ask that was answered', async () => {
    const life = busy();
    const trip = life.machines[0].threads.find(({ title }) => title === 'Lisbon trip')!;
    const asks = [{ card: 'card-1', ref: 'Studio:shop', text: 'Which colour?' }, { card: 'card-2', ref: `Studio:${trip.id}`, text: 'Which hotel?' }];
    const first = start(source(life, { asks: () => asks }));
    await look(first);
    first.stop();
    const found = start(source(without(life, { machine: 'Studio' }), { ...missing('Studio'), asks: () => asks }));
    await look(found);
    // Its tasks are known, and its thread is on the machine that is away.
    const counts = { threads: 1, tasks: 3, pullRequests: 0 };
    expect(called(found, 'Shop')).toMatchObject({ standing: 'needs_you', status: 'One question waits for you.', askCards: ['card-1'], counts });
    expect(called(found, 'Lisbon trip')).toMatchObject({ standing: 'needs_you', status: 'One question waits for you.', next: { text: 'Answer: Which hotel?' }, askCards: ['card-2'] });
    asks.length = 0;
    expect(called(found, 'Shop')).toMatchObject({ status: 'Three tasks are open.', askCards: [], counts });
    expect(called(found, 'Lisbon trip')).toMatchObject({ standing: 'moving', status: null, next: null, asks: 0, askCards: [], counts: { threads: 1 }, places: [{ name: 'Personal' }] });
    // Nothing of it can be read, and that is no reason to say that nothing is there.
    expect(found.detail(called(found, 'Lisbon trip').id)).toMatchObject({ waits: [], tasks: [], pullRequests: [] });
  });

  it('loses nothing of a machine that sends its list while Dusk sorts', async () => {
    const life = busy();
    const first = start(source(life));
    await look(first);
    first.stop();
    const away = missing('Studio').away!();
    const from = source(without(life, { machine: 'Studio' }), { away: () => away });
    // It arrives as soon as the facts were read.
    const found = start({ ...from, facts: () => { queueMicrotask(() => (away.machines as Set<string>).clear()); return from.facts(); }, away: () => ({ ...away, machines: new Set(away.machines) }) });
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
    const fewer = { ...given, workspaces: workspaces.slice(0, 1), machines: [] };
    const found = start(source(fewer, missing('Studio')), { config: { workspaces: fewer.workspaces } });
    expect(names(found)).toEqual({ north: ['Rota'] });
    await look(found);
    expect(names(found)).toEqual({ north: ['Rota'] });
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
    const found = start(source({ machines: [laptop] }, missing('Studio')));
    await look(found);
    const all = found.answer().workstreams.map(({ name }) => name);
    expect(new Set(all).size).toBe(all.length);
    expect(all).toEqual(expect.arrayContaining(['Menu', 'Rota', 'Stock', 'Budget']));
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
    expect(finding).toMatchObject({ state: 'failed', by: 'rules', note: expect.stringMatching(/^Something went wrong .+ This is the list from before\. Try again in a moment\.$/) });
    expect(finding.note).not.toContain('Private');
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

  it('of a fresh copy stay when the person named or hid them, and one that they made is the found one of its name', async () => {
    const found = start(source({ machines: two('Northwind', 'Contoso') }));
    found.changeGroup('work', { name: 'Northwind' });
    found.changeGroup('personal', { hidden: true });
    const { made } = found.makeGroup('contoso');
    await look(found);
    expect([called(found, 'Shop').groupId, called(found, 'Taxes').groupId]).toEqual(['work', made]);
    expect(found.answer().groups.map(({ name, hidden }) => [name, hidden])).toEqual([['contoso', false], ['Northwind', false], ['Personal', true]]);
  });

  it('of the settings file keeps its work together when the person gives it the name of a found one', async () => {
    const workspaces = [
      { ...STARTING_WORKSPACES[0], id: 'acme', label: 'Acme', isolated: true, githubOwners: ['acme'], linearTeams: ['Acme'] }, { ...STARTING_WORKSPACES[0], id: 'other', label: 'Other' },
    ];
    const from = source({
      workspaces, ownWorkspaces: true, machines: [machine('Studio', [project('a', 'a', 'acme/shop'), project('b', 'b', 'dana/notes')], [
        thread('a', 'Acme: Shop', { issues: ['AC-1'] }), thread('b', 'Zenith: Rota'), thread('b', 'Zenith: Menu'),
      ])],
      board: [row('linear:linearTeams', 'Acme', null, [['AC-1', 'Shop: Gift cards', { by: 'Dana Reyes' }], ['AC-2', 'Shop: Returns']], 'acme')],
    });
    const found = start(from, { config: { workspaces } });
    await look(found);
    const { counts } = called(found, 'Shop');
    expect(counts.tasks).toBe(2);
    found.changeGroup('acme', { name: 'Zenith' });
    const fresh = start(from, { config: { workspaces } });
    await look(fresh);
    expect(called(fresh, 'Shop')).toMatchObject({ groupId: 'acme', counts });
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
    const without_ = start(source(without(given as WorkFacts, { tool: 'linear' }), missing('linear')));
    await look(without_);
    expect(places.map((place) => without_.filing().groupOfPlace(place))).toEqual([undefined, null, null]);
    const alone = start(source(without(given as WorkFacts, { machine: 'Laptop' }), missing('Laptop')));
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
    const found = start(source({ ...life, machines: [hers, life.machines[1]] }, { placeOf: (_machine, id) => places[id] ?? null }));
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
      { ...STARTING_WORKSPACES[0], id: 'north', label: 'Northwind', githubRepos: ['northwind/app', 'northwind/old'], githubOwners: ['northwind'] },
      { ...STARTING_WORKSPACES[0], id: 'south', label: 'Southwind', githubRepos: [], githubOwners: [] },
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

  it('waits for the machines that are still sending, and not for longer than a minute', async () => {
    let isRead = false;
    const facts = vi.fn(source(busy()).facts);
    const machines = [list('Studio', 'sending'), list('Laptop', 'read', true)];
    const found = start({ ...source({}, { isRead: () => isRead }), facts }, { machines: () => machines });
    found.start();
    await pass(20_000);
    expect(facts).not.toHaveBeenCalled();
    expect(found.answer().finding).toMatchObject({ state: 'never', missing: ['Studio'] });
    await pass(41_000);
    expect(facts).toHaveBeenCalledTimes(1);
    expect(found.answer().finding.state).toBe('done');

    const second = start({ ...source({}, { isRead: () => isRead }), facts });
    second.start();
    await pass(5_000);
    expect(facts).toHaveBeenCalledTimes(1);
    isRead = true;
    second.noticed();
    await pass(1_100);
    expect(facts).toHaveBeenCalledTimes(2);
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

  it('never looks by itself while there is no machine and no tool, and says what the first look does', async () => {
    let isThere = false;
    const told: string[] = [];
    const found = start(source(busy(), { isThere: () => isThere }), { announce: ({ state }) => told.push(state) });
    found.start();
    await pass(120_000);
    expect(found.answer().finding.state).toBe('never');
    isThere = true;
    found.noticed();
    await pass(1_100);
    expect(told.slice(-2)).toEqual(['reading', 'done']);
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
