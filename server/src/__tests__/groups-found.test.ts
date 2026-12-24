import { afterEach, describe, expect, it, vi } from 'vitest';
import { STARTING_WORKSPACES } from '../config.js';
import { ContextService } from '../contexts/service.js';
import { Store } from '../db.js';
import type { ContextVisibilityState, InboxCard, RuntimeConfig, WorkspaceDefinition, WorkstreamsAnswer } from '../types.js';
import type { WorkFacts } from '../workstreams/found/facts.js';
import { FoundWorkstreams } from '../workstreams/found/service.js';
import { anotherMachine, at, cleanUp, cleanup, dusk, listed, NEEDS, said } from './fixtures/linked-machine.js';
import { machine, many, project, source, thread } from './made-up-work.js';

/** Where cards stand when the real list says it, of made-up work. `groups.test.ts` has the rest, with a made-up list. */

afterEach(cleanUp);

const own = (id: string, label: string, more: object = {}): WorkspaceDefinition =>
  ({ ...STARTING_WORKSPACES[1]!, id, label, threadTitlePatterns: [`^${label}`], ...more });

/** The two parts that decide it, the list and the groups, over a database with a card for each of these threads. */
function inbox(given: Partial<WorkFacts>, asks: Record<string, string>) {
  const { workspaces = STARTING_WORKSPACES } = given;
  const config = { workspaces, t3EnvironmentId: 'Studio' } as RuntimeConfig;
  const store = new Store(':memory:');
  const from = source({ ...given, ownWorkspaces: workspaces !== STARTING_WORKSPACES });
  const tools = { held: () => ({ configured: [], unavailable: [], workstreams: [], syncedAt: null }), read: async () => undefined };
  const work = new FoundWorkstreams({ store, config, machines: () => [], tools, source: from, refiled: () => void contexts.getState() });
  const contexts = new ContextService(store, config, () => ({
    list: () => work.filing(), routeOf: () => ({ mode: 'all', workspaceIds: [], updatedAt: null }),
  }));
  cleanup.push(() => { work.stop(); store.close(); });
  contexts.getState();
  for (const [ref, workspace] of Object.entries(asks)) {
    const [on, id] = ref.split(':');
    store.upsertCard({
      id: ref, fingerprint: ref, kind: 'decision', workspace, priority: 'normal', basePriority: 'normal', score: 50, status: 'open',
      title: ref, summary: ref, body: ref, recommendedDefault: null, defaultDeadlinePkt: null, reversibleDefault: false, items: [],
      threadId: on === 'Studio' ? id : `@${on}/${id}`, threadTitle: null, threadLink: `t3-thread://v2/${on}/${id}`, sourceRef: null, sender: null,
      channel: null, buriedTurns: 0, askCreatedAt: at(0), snoozedUntil: null, resolvedAt: null, resolutionNote: null, appliedRuleIds: [], metadata: {},
    });
  }
  return {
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
  ask('t-2', 'Northwind: Stock', 3);
  t3.send(t3.updated(t3.rows.get('t-2')!));
  await first.shows('Northwind: Stock');
  await find();
  const moved = { menu: ['Northwind'], cards: { 'Northwind: Checkout': 'Northwind', 'Northwind: Returns': 'Northwind', 'Northwind: Stock': 'Northwind', 'Harbor: Rota': 'Northwind' } };
  expect([await shows(), (await groups()).movedGroups]).toEqual([moved, { [harbor]: northwind }]);

  await first.close();
  t3.state.away = true;
  t3.drop();
  const again = await dusk(null, first.dbPath);
  expect([await shows(again), (await groups(again)).movedGroups]).toEqual([moved, { [harbor]: northwind }]);
}, 30_000);
