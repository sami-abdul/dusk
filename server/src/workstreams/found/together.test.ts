import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { busy, but, type Ids } from '../../__tests__/made-up-plan.js';
import { source, thread } from '../../__tests__/made-up-work.js';
import { pass, Plan } from '../../__tests__/picked-plan.js';
import { STARTING_WORKSPACES } from '../../config.js';
import { Store } from '../../db.js';
import type { WorkstreamsChanged } from '../../types.js';
import { FoundWorkstreams } from './service.js';

/*
 * What the person changes in a list that a plan sorted. Their word goes before the plan's at every later look, after a
 * restart and in every later answer. What the plan said lies beneath it, and is there again when they take theirs back.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const PHONE = 'repository:github.com/northwind/px-mobile';
let store: Store;
let plan: Plan;
let from: ReturnType<typeof source>;
let found: FoundWorkstreams;

/** The server starts on what it stored, and looks. */
async function start() {
  const noTools = { held: () => ({ configured: [], unavailable: [], workstreams: [], syncedAt: null }), read: async () => undefined };
  found = new FoundWorkstreams({ store, config: { workspaces: STARTING_WORKSPACES }, machines: () => [], tools: noTools, source: from, sorter: plan, warn: (err) => { throw err; } });
  found.start();
  await pass(1_100);
}
async function restart() {
  found.stop();
  await start();
}
/** One row out of two, a row with another name, and a client with another one. */
const better = (all: Ids) => but(all, [
  { name: 'Patient app', group: all.group('Northwind'), has: all.rows('Patient app', 'Px mobile') }, { name: 'Online shop', group: all.group('Contoso'), has: [all.row('Shop')] },
], [{ id: all.group('Contoso'), name: 'Retail' }]);
/** A new thread of the person's, and the look for it. */
async function begin(...lines: Parameters<typeof thread>) {
  const { machines: [one] } = from.facts();
  from.now({ machines: [{ ...one, threads: [...one.threads, thread(...lines)] }] });
  found.noticed();
  await pass(MINUTE);
}
/** The person has the plan sort again, and it says this. */
async function ask(say: (ids: Ids) => unknown) {
  found.find();
  await pass();
  plan.now.answer(say);
  await pass();
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: Date.parse('2026-12-24T09:00:00.000Z') });
  [store, plan, from] = [new Store(':memory:'), new Plan(), source(busy())];
  await start();
  plan.now.answer(better);
  await pass();
});
afterEach(() => {
  found.stop();
  vi.useRealTimers();
});

const NEWS = ['Garden shed', 'Choir'];
const row = (name: string) => {
  const one = found.answer().workstreams.find((other) => other.name === name);
  if (!one) throw new Error(`Nothing is called "${name}" among ${found.answer().workstreams.map((other) => other.name).join(', ')}`);
  return one;
};
const id = (name: string) => row(name).id;
const group = (name: string) => found.answer().groups.find((one) => one.name === name)!.id;
const names = () => {
  const { groups, workstreams } = found.answer();
  return Object.fromEntries(groups.map((one) => [one.name, workstreams.filter(({ groupId }) => groupId === one.id).map(({ name }) => name).filter((name) => !NEWS.includes(name)).sort()] as const).filter(([, all]) => all.length));
};
/** All that the person knows the list by, without what came to it later. */
const picture = () => {
  const { groups, workstreams, dismissed } = found.answer();
  return {
    groups: groups.map(({ id: key, name, hidden, context }) => ({ key, name, hidden, context })),
    workstreams: workstreams.filter(({ name }) => !NEWS.includes(name)).map(({ id: key, groupId, name, namedBy, context, pinned, counts, places }) => ({ key, groupId, name, namedBy, context, pinned, counts, places: places.map((one) => one.id).sort() }))
      .sort((a, b) => a.key.localeCompare(b.key)),
    dismissed,
  };
};

const SORTED = { Personal: ['Lisbon trip', 'Taxes 2026'], Northwind: ['Billing', 'Exports', 'Patient app', 'Reports'], Retail: ['Newsletter', 'Online shop'] };
/** Each change of the person's, and what the list says after it. */
const CHANGES: [what: string, change: () => WorkstreamsChanged, after: Record<string, string[]>][] = [
  ['a name for one that the plan named', () => found.change(id('Online shop'), { name: 'Storefront' }), { ...SORTED, Retail: ['Newsletter', 'Storefront'] }],
  ['one that the plan named in another group', () => found.change(id('Online shop'), { groupId: group('Northwind') }), { ...SORTED, Northwind: ['Billing', 'Exports', 'Online shop', 'Patient app', 'Reports'], Retail: ['Newsletter'] }],
  ['one that the plan put together in a new group', () => found.change(id('Patient app'), { newGroup: 'Health' }), { ...SORTED, Northwind: ['Billing', 'Exports', 'Reports'], Health: ['Patient app'] }],
  ['one that is pinned', () => found.change(id('Patient app'), { pinned: true }), SORTED],
  ['words about one', () => found.change(id('Patient app'), { context: 'For the doctors, on the phone and in the browser.', contextWas: null }), SORTED],
  ['one that the plan put together as a duplicate', () => found.merge(id('Patient app'), id('Billing')), { ...SORTED, Northwind: ['Billing', 'Exports', 'Reports'] }],
  ['a duplicate of one that the plan put together', () => found.merge(id('Billing'), id('Patient app')), { ...SORTED, Northwind: ['Exports', 'Patient app', 'Reports'] }],
  ['one that the plan put together out of date', () => found.dismiss(id('Patient app'), { why: 'out_of_date' }), { ...SORTED, Northwind: ['Billing', 'Exports', 'Reports'] }],
  ['one that the plan put together and that is wrong', () => found.dismiss(id('Patient app'), { why: 'wrong' }), { ...SORTED, Northwind: ['Billing', 'Exports', 'Reports'] }],
  ['one that the plan named and that is wrong', () => found.dismiss(id('Online shop'), { why: 'wrong' }), { ...SORTED, Retail: ['Newsletter'] }],
  ['a repository out of one that the plan put together', () => found.move(PHONE, { workstreamId: id('Reports') }), SORTED],
  ['a workstream made of such a repository', () => found.move(PHONE, { newName: 'Phone app', groupId: group('Northwind') }), { ...SORTED, Northwind: ['Billing', 'Exports', 'Patient app', 'Phone app', 'Reports'] }],
  ['a name for a group that the plan named', () => found.changeGroup(group('Retail'), { name: 'Shops' }), { Personal: SORTED.Personal, Northwind: SORTED.Northwind, Shops: SORTED.Retail }],
  ['a group that is hidden', () => found.changeGroup(group('Retail'), { hidden: true }), SORTED],
];

describe('what the person changes in a list that a plan sorted', () => {
  it.each(CHANGES)('stands at later looks, after a restart and in the next answer: %s', async (_what, change, after) => {
    expect(names()).toEqual(SORTED);
    const before = picture();
    change();
    const now = picture();
    expect([names(), JSON.stringify(now) === JSON.stringify(before)]).toEqual([after, false]);
    for (const title of NEWS) {
      await begin('home', title, { made: 1 });
      expect(picture()).toEqual(now);
    }
    await restart();
    expect(picture()).toEqual(now);
    await ask((all) => all.same());
    expect(picture()).toEqual(now);
    await restart();
    expect(picture()).toEqual(now);
  });

  it.each(CHANGES)('leaves the list of the plan when it is taken back: %s', async (_what, change) => {
    const before = picture();
    found.undo(change().undo!);
    expect(picture()).toEqual(before);
    // Later than the next look too.
    const { undo } = change();
    await begin('home', NEWS[0], { made: 1 });
    found.undo(undo!);
    expect(picture()).toEqual(before);
    await begin('home', NEWS[1], { made: 1 });
    expect(picture()).toEqual(before);
    await restart();
    expect(picture()).toEqual(before);
  });
});
