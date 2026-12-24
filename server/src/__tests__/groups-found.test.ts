import { afterEach, describe, expect, it, vi } from 'vitest';
import { STARTING_WORKSPACES } from '../config.js';
import { ContextService } from '../contexts/service.js';
import { Store } from '../db.js';
import type { ContextVisibilityState, InboxCard, RuntimeConfig, T3Project, WorkspaceDefinition, WorkstreamsAnswer } from '../types.js';
import type { WorkFacts } from '../workstreams/found/facts.js';
import { FoundWorkstreams } from '../workstreams/found/service.js';
import { anotherMachine, at, cleanUp, cleanup, dusk, listed, NEEDS, said } from './fixtures/linked-machine.js';
import { machine, many, project, source, thread } from './made-up-work.js';

/** Where cards stand when the real list says it, of made-up work. `groups.test.ts` has the rest, with a made-up list. */

afterEach(cleanUp);

const own = (id: string, label: string, more: object = {}): WorkspaceDefinition =>
  ({ ...STARTING_WORKSPACES[1]!, id, label, threadTitlePatterns: [`^${label}`], ...more });

/** The two parts that decide it, the list and the groups, over a database with a card for each of these threads. */
function inbox(given: Partial<WorkFacts>, asks: Record<string, string>, more: Parameters<typeof source>[1] = {}) {
  const { workspaces = STARTING_WORKSPACES } = given;
  const config = { workspaces, t3EnvironmentId: 'Studio' } as RuntimeConfig;
  const store = new Store(':memory:');
  const from = source({ ...given, ownWorkspaces: workspaces !== STARTING_WORKSPACES }, more);
  const tools = { held: () => ({ configured: [], unavailable: [], workstreams: [], syncedAt: null }), read: async () => undefined };
  const work = new FoundWorkstreams({ store, config, machines: () => [], tools, source: from, refiled: () => void contexts.getState() });
  const contexts = new ContextService(store, config, () => ({
    list: () => work.filing(), routeOf: () => ({ mode: 'all', workspaceIds: [], updatedAt: null }),
  }));
  cleanup.push(() => { work.stop(); store.close(); });
  contexts.getState();
  const ask = (ref: string, workspace: string) => {
    const [on, id] = ref.split(':');
    store.upsertCard({
      id: ref, fingerprint: ref, kind: 'decision', workspace, priority: 'normal', basePriority: 'normal', score: 50, status: 'open',
      title: ref, summary: ref, body: ref, recommendedDefault: null, defaultDeadlinePkt: null, reversibleDefault: false, items: [],
      threadId: on === 'Studio' ? id : `@${on}/${id}`, threadTitle: null, threadLink: `t3-thread://v2/${on}/${id}`, sourceRef: null, sender: null,
      channel: null, buriedTurns: 0, askCreatedAt: at(0), snoozedUntil: null, resolvedAt: null, resolutionNote: null, appliedRuleIds: [], metadata: {},
    });
  };
  for (const [ref, workspace] of Object.entries(asks)) ask(ref, workspace);
  const group = (name: string) => work.answer().groups.find((one) => one.name === name)!.id;
  const workstream = (name: string) => work.answer().workstreams.find((one) => one.name === name)!.id;
  return {
    ask,
    rename: (name: string, to: string) => void work.changeGroup(group(name), { name: to }),
    move: (name: string, to: string) => void work.change(workstream(name), { groupId: group(to) }),
    /** Without `of` it is out of date, and with it a duplicate of that one. */
    dismiss: (name: string, of?: string) => void work.dismiss(workstream(name), of ? { why: 'duplicate', of: workstream(of) } : { why: 'out_of_date' }),
    /** Has the work found, with what is new of it. */
    async look(news: Partial<WorkFacts> = {}) {
      from.now(news);
      work.find();
      await vi.waitFor(() => expect(work.answer().finding.state).toBe('done'));
    },
    /** The names in the menu, and the one that each card stands under. Null is in none, and shown under All. */
    shows() {
      const names = new Map(contexts.getState().contexts.map(({ contextId, label }) => [contextId, label]));
      return { menu: [...names.values()], cards: Object.fromEntries(store.listCards().map(({ id, groupId }) => [id, groupId ? names.get(groupId) : null])) };
    },
    rows: () => store.listCards().map(({ groupId: _group, ...rest }) => rest),
  };
}

describe('a card of a thread', () => {
  const studio = machine('Studio', [project('shop', 'shop', 'northwind/shop'), project('tools', 'tools', 'dana/tools')], [
    thread('shop', 'Northwind: Checkout', { id: 'checkout' }), thread('shop', 'Northwind: Returns', { id: 'returns' }),
    thread('tools', 'Harbor: Stock', { id: 'stock' }), thread('tools', 'Northwind: Scanner', { id: 'scanner' }), thread('tools', 'Harbor: Rota', { id: 'rota' }),
    ...many(3, (letter) => thread('tools', `Bump the build tools, part ${letter}`, { id: `bump-${letter}`, by: 'agent' })),
  ]);
  const laptop = machine('Laptop', [project('shop', 'shop', 'northwind/shop')], [thread('shop', 'Read the log of last night', { id: 'log', by: 'agent' })]);

  it('stands under the group of its workstream, and on another machine under that of the same project', async () => {
    const { look, shows, rows } = inbox({ machines: [studio, laptop] }, {
      'Studio:checkout': 'work', 'Studio:stock': 'work', 'Studio:scanner': 'work', 'Studio:bump-a': 'work', 'Laptop:log': 'work', 'Attic:gone': 'work',
    });
    const all = (group: string) => Object.fromEntries(rows().map(({ id }) => [id, group]));
    const before = rows();
    expect(shows()).toEqual({ menu: ['Work', 'Personal'], cards: all('Work') });
    await look();
    expect(shows()).toEqual({
      menu: ['Northwind', 'Harbor'],
      cards: {
        'Studio:checkout': 'Northwind', 'Studio:stock': 'Harbor', 'Studio:scanner': 'Northwind', 'Laptop:log': 'Northwind',
        // The repository of the one is in two groups, and nobody has the machine of the other. "Work" is gone, and they are not.
        'Studio:bump-a': null, 'Attic:gone': null,
      },
    });

    // Another title in T3 is another group, and a group that nothing is in any more is no longer in the menu.
    const threads = studio.threads.map((one) => ({ ...one, title: one.title.replace('Harbor', 'Northwind') }));
    await look({ machines: [{ ...studio, threads }, laptop] });
    expect(shows()).toMatchObject({ menu: ['Northwind'], cards: { 'Studio:stock': 'Northwind', 'Studio:bump-a': 'Northwind' } });
    expect(rows()).toEqual(before);
  });

  it('stays where the person put its workstream, also once they dismiss that, and goes with a duplicate to the other one', async () => {
    const { look, shows, rows, move, dismiss } = inbox({ machines: [studio, laptop] }, { 'Studio:checkout': 'work', 'Studio:stock': 'work', 'Studio:rota': 'work' });
    await look();
    const before = rows();
    move('Stock', 'Northwind');
    dismiss('Stock');
    // Its title goes on naming Harbor.
    const dismissed = { 'Studio:checkout': 'Northwind', 'Studio:stock': 'Northwind', 'Studio:rota': 'Harbor' };
    expect(shows().cards).toEqual(dismissed);
    await look();
    expect(shows().cards).toEqual(dismissed);
    dismiss('Rota', 'Checkout');
    expect(shows().cards).toEqual({ ...dismissed, 'Studio:rota': 'Northwind' });
    await look();
    expect(shows().cards).toEqual({ ...dismissed, 'Studio:rota': 'Northwind' });
    expect(rows()).toEqual(before);
  });

  it('stands where the settings file files it when that names the repository, and else by the work', async () => {
    const workspaces = [own('north', 'North', { githubRepos: ['northwind/shop'], fallback: true }), own('dana', 'Dana', { githubOrgs: ['dana'] })];
    const { look, shows } = inbox({ workspaces, machines: [studio, laptop] }, {
      'Studio:checkout': 'north', 'Studio:stock': 'dana', 'Studio:bump-a': 'dana', 'Laptop:log': 'north', 'Attic:gone': 'dana',
    });
    expect(shows().menu).toEqual(['North', 'Dana']);
    await look();
    expect(shows()).toEqual({
      menu: ['North', 'Dana', 'Harbor'],
      cards: { 'Studio:checkout': 'North', 'Studio:stock': 'Harbor', 'Studio:bump-a': 'Dana', 'Laptop:log': 'North', 'Attic:gone': 'Dana' },
    });
  });
});

describe('a card of a thread that is in no workstream', () => {
  const done = (at: string, title: string, id: string) => thread(at, title, { id, settled: true, made: 90, moved: 80 });

  it('stands under the group whose whole name the title begins with, also when the thread is settled', async () => {
    const workspaces = [own('launch', 'Acme: Launch', { githubRepos: ['northwind/shop'], fallback: true }), own('services', 'Acme: Services'), own('clinic', 'Clinic', { isolated: true, githubRepos: ['clinic/files'] })];
    const studio = machine('Studio', [project('desk', 'Desk'), project('shop', 'shop', 'northwind/shop'), project('files', 'files', 'clinic/files')], [
      thread('shop', 'Acme: Launch the shop', { id: 'shop' }), done('desk', 'Acme: Services HQ', 'main'), done('desk', 'acme services - old prices', 'prices'),
      // It says one of the two, and not which.
      done('desk', 'Acme: Party', 'party'), done('desk', 'Acme: Servicestation map', 'map'),
      // Nothing takes what is the clinic's out of it, and an agent stays where the thread is that it works for.
      done('files', 'Acme: Services for the clinic', 'files'), thread('desk', 'Acme: Services, read the prices', { id: 'agent', by: 'agent', from: 'Studio:shop' }),
    ]);
    const ids = studio.threads.map(({ id }) => `Studio:${id}`);
    const { look, shows } = inbox({ workspaces, machines: [studio] }, Object.fromEntries(ids.map((id) => [id, 'gone'])));
    await look();
    expect(shows().cards).toEqual({
      'Studio:shop': 'Acme: Launch', 'Studio:main': 'Acme: Services', 'Studio:prices': 'Acme: Services', 'Studio:party': null, 'Studio:map': null,
      'Studio:files': 'Clinic', 'Studio:agent': 'Acme: Launch',
    });
  });

  it('crosses no border of a client that is kept apart, also when titles speak of that one by the name that the person gave it', async () => {
    const workspaces = [own('launch', 'Launch', { githubRepos: ['northwind/shop'], fallback: true, isolated: false }), own('clinic', 'Clinic', { isolated: true, githubRepos: ['clinic/files'] })];
    const studio = machine('Studio', [project('desk', 'Desk'), project('shop', 'shop', 'northwind/shop'), project('files', 'files', 'clinic/files')], [
      ...['Checkout', 'Returns'].map((name) => thread('shop', `Launch: ${name}`)), ...['Rota', 'Beds'].map((name) => thread('files', `Clinic: ${name}`)),
      done('desk', 'Harbor: Old notes', 'desk'), done('shop', 'Harbor: Old notes', 'shop'), done('files', 'Launch: Old notes', 'files'),
    ]);
    const { look, shows, rename } = inbox({ workspaces, machines: [studio] }, { 'Studio:desk': 'gone', 'Studio:shop': 'gone', 'Studio:files': 'gone' });
    await look();
    rename('Clinic', 'Harbor');
    expect(shows().cards).toEqual({ 'Studio:desk': 'Harbor', 'Studio:shop': 'Launch', 'Studio:files': 'Harbor' });
    // From now on the look finds that name too.
    await look({ machines: [{ ...studio, threads: [...studio.threads, thread('desk', 'Harbor: Lamps'), thread('desk', 'Harbor: Prices')] }] });
    expect(shows()).toEqual({ menu: ['Launch', 'Harbor'], cards: { 'Studio:desk': 'Harbor', 'Studio:shop': 'Launch', 'Studio:files': 'Harbor' } });
  });

  it('tells a group from one that has a number after the same name', async () => {
    const workspaces = [own('second', 'Acme 2', { fallback: true }), own('first', 'Acme')];
    const studio = machine('Studio', [project('desk', 'Desk')], [
      thread('desk', 'Sort the desk', { id: 'desk' }), done('desk', 'Acme: Old prices', 'prices'), done('desk', 'Acme', 'main'),
      done('desk', 'Acme 2: Old prices', 'prices-2'), done('desk', 'Acme 2', 'main-2'), done('desk', 'Acme 3: Old prices', 'prices-3'),
    ]);
    const { look, shows } = inbox({ workspaces, machines: [studio] }, { 'Studio:prices': 'gone', 'Studio:main': 'gone', 'Studio:prices-2': 'gone', 'Studio:main-2': 'gone', 'Studio:prices-3': 'gone' });
    await look();
    expect(shows().cards).toEqual({
      'Studio:prices': 'Acme', 'Studio:main': 'Acme', 'Studio:prices-2': 'Acme 2', 'Studio:main-2': 'Acme 2', 'Studio:prices-3': 'Acme',
    });
  });

  it('stays there when the person calls the group otherwise, and a new one is there before the next look', async () => {
    const studio = machine('Studio', [project('tools', 'tools', 'dana/tools')], [
      thread('tools', 'Harbor: Stock', { id: 'stock' }), thread('tools', 'Harbor: Rota', { id: 'rota' }),
      thread('tools', 'Northwind: Checkout', { id: 'checkout' }), thread('tools', 'Northwind: Returns', { id: 'returns' }), done('tools', 'Harbor: Boat photos', 'photos'),
    ]);
    const titles: Record<string, string> = { late: 'Harbor: Pier sign', later: 'Marina: Ropes', other: 'Sort the ropes' };
    const { look, shows, ask, rename } = inbox({ machines: [studio] }, { 'Studio:photos': 'work' }, {
      threadNow: (_machine, id) => (titles[id] ? { title: titles[id], place: 'repository:github.com/dana/tools' } : null),
    });
    await look();
    expect(shows().cards).toEqual({ 'Studio:photos': 'Harbor' });
    ask('Studio:late', 'work');
    ask('Studio:other', 'work');
    expect(shows().cards).toEqual({ 'Studio:photos': 'Harbor', 'Studio:late': 'Harbor', 'Studio:other': null });
    rename('Harbor', 'Marina');
    ask('Studio:later', 'work');
    expect(shows().cards).toEqual({ 'Studio:photos': 'Marina', 'Studio:late': 'Marina', 'Studio:later': 'Marina', 'Studio:other': null });
  });
});

it('puts every ask of a linked machine under its group of the Workstreams page, quietly, and keeps it there while that machine is off', async () => {
  const t3 = await anotherMachine();
  const ask = (id: string, title: string, minute = 1) =>
    t3.hold(listed(id, title, { updatedAt: at(minute) }), [said(`u-${id}`, 'user', 'Go on', 0), said(`ask-${id}`, 'assistant', NEEDS(`choose for ${id}`), 1)]);
  const titles = ['Northwind: Checkout', 'Northwind: Returns', 'Harbor: Stock', 'Harbor: Rota'];
  titles.forEach((title, i) => ask(`t-${i}`, title));
  const first = await dusk(t3);
  await vi.waitFor(async () => expect(await first.cards()).toHaveLength(4), { timeout: 5000 });

  const cards = async (of = first) => Object.values<InboxCard>(await of.board());
  const groups = async (of = first) => (await of.call('GET', '/settings/contexts')).body as ContextVisibilityState;
  /** The names in the menu, and the one that the ask of each thread stands under. */
  const shows = async (of = first) => {
    const names = new Map((await groups(of)).contexts.map(({ contextId, label }) => [contextId, label]));
    return { menu: [...names.values()], cards: Object.fromEntries((await cards(of)).map(({ threadTitle, groupId }) => [threadTitle, names.get(groupId ?? '')])) };
  };
  const plain = async () => (await cards()).map(({ groupId: _group, ...rest }) => rest);
  /** The group of each project that a new thread can start in. */
  const projects = async (of = first) => (await of.call('GET', '/snapshot')).body.projects.map(({ title, groupId }: T3Project) => [title, groupId]);
  const find = async () => {
    await first.call('POST', '/workstreams/find');
    await vi.waitFor(async () => expect((await first.call('GET', '/workstreams')).body.finding.state).toBe('done'), { timeout: 5000 });
  };
  // This database was there before its first start, so it has the workspaces from before Work and Personal.
  expect(await shows()).toEqual({ menu: ['Primary Client', 'Agency & Products', 'Personal'], cards: Object.fromEntries(titles.map((title) => [title, 'Agency & Products'])) });
  const [before, alerted] = [await plain(), [...first.alerts]];

  await find();
  expect(await shows()).toEqual({ menu: ['Northwind', 'Harbor'], cards: Object.fromEntries(titles.map((title) => [title, title.split(':')[0]])) });
  expect([await plain(), first.alerts]).toEqual([before, alerted]);
  // The page has each ask in its workstream too, and the two agree.
  const { workstreams } = (await first.call('GET', '/workstreams')).body as WorkstreamsAnswer;
  expect(workstreams.flatMap(({ groupId, askCards }) => askCards.map((id) => [id, groupId])).sort())
    .toEqual((await cards()).map(({ id, groupId }) => [id, groupId]).sort());

  // With another title in T3 nothing is left of a group, and whoever has it chosen is told where its work went.
  const [northwind, harbor] = (await groups()).contexts.map(({ contextId }) => contextId);
  expect(await projects()).toEqual([['website', null]]);
  ask('t-2', 'Northwind: Stock', 3);
  t3.send(t3.updated(t3.rows.get('t-2')!));
  await first.shows('Northwind: Stock');
  await find();
  const moved = { menu: ['Northwind'], cards: { 'Northwind: Checkout': 'Northwind', 'Northwind: Returns': 'Northwind', 'Northwind: Stock': 'Northwind', 'Harbor: Rota': 'Northwind' } };
  expect([await shows(), (await groups()).movedGroups]).toEqual([moved, { [harbor]: northwind }]);
  // All the work in the project is of one group now, so it is too, and leaves the form for a new thread with it.
  expect(await projects()).toEqual([['website', northwind]]);
  await first.call('PATCH', '/settings/contexts', { contextId: northwind, hidden: true });
  expect(await projects()).toEqual([]);
  await first.call('PATCH', '/settings/contexts', { contextId: northwind, hidden: false });

  await first.close();
  // Nobody has looked since this start. The project is where the list from before has the work in its repository.
  const early = await dusk(null, first.dbPath);
  await vi.waitFor(async () => expect(await projects(early)).toEqual([['website', northwind]]), { timeout: 5000 });
  await early.close();

  t3.state.away = true;
  t3.drop();
  const again = await dusk(null, first.dbPath);
  expect([await shows(again), (await groups(again)).movedGroups]).toEqual([moved, { [harbor]: northwind }]);
}, 30_000);
