import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { busy, but, type Ids } from '../../__tests__/made-up-plan.js';
import { apart, row as project, source, thread } from '../../__tests__/made-up-work.js';
import { pass, Plan } from '../../__tests__/picked-plan.js';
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
const CUTS = 'repository:github.com/abc-laboratories/recorder';
let store: Store;
let plan: Plan;
let from: ReturnType<typeof source>;
let found: FoundWorkstreams;

/** The server starts on what it stored, and looks. */
async function start() {
  const noTools = { held: () => ({ configured: [], unavailable: [], workstreams: [], syncedAt: null }), read: async () => undefined };
  found = new FoundWorkstreams({ store, config: { workspaces: from.facts().workspaces }, machines: () => [], tools: noTools, source: from, sorter: plan, warn: (err) => { throw err; } });
  found.start();
  await pass(1_100);
}
async function restart() {
  found.stop();
  await start();
}
/** Twice one row out of two, a row with another name, a loose thread in a row, and a client with another name. */
const better = (all: Ids) => but(all, [
  { name: 'Bookings', group: all.group('Northwind'), has: all.rows('Patient app', 'Px mobile') }, { name: 'Office files', group: all.group('Northwind'), has: all.rows('Reports', 'Exports') },
  { name: 'Online shop', group: all.group('Contoso'), has: [all.row('Shop')] }, { name: 'Taxes 2026', group: all.group('Personal'), has: [all.row('Taxes 2026'), all.thread('Why is my printer offline?')] },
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

/** A person with this work, and what their plan makes of it. With null no plan may sort. */
async function live(life: ReturnType<typeof busy>, say: ((ids: Ids) => unknown) | null) {
  [store, plan, from] = [new Store(':memory:'), new Plan(), source(life)];
  if (!say) plan.why = { reason: 'off', note: 'Tidying is off, so no plan sorts your work.' };
  await start();
  if (say) plan.now.answer(say);
  await pass();
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'], now: Date.parse('2026-12-24T09:00:00.000Z') });
  await live(busy(), better);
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

const SORTED = { Personal: ['Lisbon trip', 'Taxes 2026'], Northwind: ['Billing', 'Bookings', 'Office files'], Retail: ['Newsletter', 'Online shop'] };
/** Each change of the person's, and what the list says after it. */
const CHANGES: [what: string, change: () => WorkstreamsChanged, after: Record<string, string[]>][] = [
  ['a name for one that the plan named', () => found.change(id('Online shop'), { name: 'Storefront' }), { ...SORTED, Retail: ['Newsletter', 'Storefront'] }],
  ['one that the plan named in another group', () => found.change(id('Online shop'), { groupId: group('Northwind') }), { ...SORTED, Northwind: ['Billing', 'Bookings', 'Office files', 'Online shop'], Retail: ['Newsletter'] }],
  ['one that the plan put together in another group', () => found.change(id('Office files'), { groupId: group('Retail') }), { ...SORTED, Northwind: ['Billing', 'Bookings'], Retail: ['Newsletter', 'Office files', 'Online shop'] }],
  ['one that the plan put a loose thread into in a new group', () => found.change(id('Taxes 2026'), { newGroup: 'Money' }), { ...SORTED, Personal: ['Lisbon trip'], Money: ['Taxes 2026'] }],
  ['one that is pinned', () => found.change(id('Bookings'), { pinned: true }), SORTED],
  ['words about one', () => found.change(id('Bookings'), { context: 'For the doctors, on the phone and in the browser.', contextWas: null }), SORTED],
  ['one that the plan put together as a duplicate', () => found.merge(id('Office files'), id('Billing')), { ...SORTED, Northwind: ['Billing', 'Bookings'] }],
  ['a duplicate of one that the plan put together', () => found.merge(id('Billing'), id('Office files')), { ...SORTED, Northwind: ['Bookings', 'Office files'] }],
  ['one that the plan put together out of date', () => found.dismiss(id('Office files'), { why: 'out_of_date' }), { ...SORTED, Northwind: ['Billing', 'Bookings'] }],
  ['one that the plan put together and that is wrong', () => found.dismiss(id('Office files'), { why: 'wrong' }), { ...SORTED, Northwind: ['Billing', 'Bookings'] }],
  ['one that the plan named and that is wrong', () => found.dismiss(id('Online shop'), { why: 'wrong' }), { ...SORTED, Retail: ['Newsletter'] }],
  ['a repository out of one that the plan put together', () => found.move(PHONE, { workstreamId: id('Billing') }), SORTED],
  ['a workstream made of such a repository', () => found.move(PHONE, { newName: 'Phone app', groupId: group('Northwind') }), { ...SORTED, Northwind: ['Billing', 'Bookings', 'Office files', 'Phone app'] }],
  ['a name for a group that the plan named', () => found.changeGroup(group('Retail'), { name: 'Shops' }), { Personal: SORTED.Personal, Northwind: SORTED.Northwind, Shops: SORTED.Retail }],
  ['a group that is hidden', () => found.changeGroup(group('Retail'), { hidden: true }), SORTED],
];

/** Goes over later looks, a restart and another answer of the plan, and none of it may change the list. */
async function stands(now: ReturnType<typeof picture>) {
  for (const title of NEWS) {
    await begin('home', title, { made: 1 });
    expect(picture()).toEqual(now);
  }
  for (const then of [restart, () => ask((all) => all.same()), restart]) {
    await then();
    expect(picture()).toEqual(now);
  }
}

describe('what the person changes in a list that a plan sorted', () => {
  it.each(CHANGES)('stands at later looks, after a restart and in the next answer: %s', async (_what, change, after) => {
    expect(names()).toEqual(SORTED);
    const before = picture();
    change();
    const now = picture();
    expect([names(), JSON.stringify(now) === JSON.stringify(before)]).toEqual([after, false]);
    await stands(now);
  });

  it.each<[what: string, change: () => WorkstreamsChanged]>([
    ['one that goes to another group', () => found.change(id('Intake'), { groupId: 'globex' })],
    ['one that comes from another group', () => found.change(id('Invoices'), { groupId: 'abc' })],
    ['a duplicate', () => found.merge(id('Intake'), id('Invoices'))],
    ['a repository', () => found.move(CUTS, { workstreamId: id('Invoices') })],
    ['a workstream made of a repository', () => found.move(CUTS, { newName: 'Cuts', groupId: 'globex' })],
    ['a project', () => found.move('plane:planeProjects:recorder', { workstreamId: id('Invoices') })],
    ['words that name a project', () => found.change(id('Invoices'), { context: 'The project Recorder is part of it.', contextWas: null })],
  ])('stands across the border of a client that is kept apart, with all that it has without a plan: %s', async (_what, change) => {
    const inEach = () => {
      const { groups, workstreams } = found.answer();
      return Object.fromEntries(workstreams.map(({ name, groupId, counts, places }) => [name, { in: groups.find((one) => one.id === groupId)!.name, counts, places: places.map((one) => one.id).sort() }]));
    };
    const lists = [];
    for (const say of [null, (all: Ids) => all.same()]) {
      found.stop();
      await live(apart(), say);
      const before = inEach();
      change();
      lists.push(inEach());
      expect(lists.at(-1)).not.toEqual(before);
    }
    expect(lists[1]).toEqual(lists[0]);
    await stands(picture());
  });

  it('leaves one that the person wrote about by itself, also when the text brings in more than was in it', async () => {
    const life = busy();
    const { machines: [one], board } = life;
    found.stop();
    await live({
      ...life, board: [...board, project('linear:linearProjects', 'Winter sale', 'Contoso', [['CO-1', 'Pick the goods']])],
      machines: [{ ...one, threads: [...one.threads, thread('px', 'Why is the list empty?', { id: 'empty', made: 3 })] }],
    }, better);
    const ids = () => ['Winter sale', 'Bookings'].map(id);
    const before = ids();
    found.change(before[0], { context: 'The repository northwind/px-mobile is part of it.', contextWas: null });
    expect([ids(), ['Winter sale', 'Bookings'].map((name) => row(name).places.some((place) => place.id === PHONE))]).toEqual([before, [true, false]]);
    await stands(picture());
  });

  it('takes along over that border what works for a loose thread that the plan had put into it', async () => {
    const life = apart();
    const { machines: [one] } = life;
    // Several work in that repository, so the thread is in none of their workstreams.
    const agent = (title: string, number: number) => thread('api', title, { by: 'agent', from: 'Studio:slow', pulls: [['abc-laboratories/abc-api', number, title]] });
    found.stop();
    await live({ ...life, machines: [{ ...one, threads: [...one.threads, thread('api', 'Why is it so slow?', { id: 'slow', made: 3 }), agent('Measure it', 81), agent('Cut the query', 82)] }] }, (all) => (
      but(all, [{ name: 'Intake', group: all.group('ABC'), has: [all.row('Intake'), all.thread('Why is it so slow?')] }])));
    const inIt = () => { const { counts, places } = row('Intake'); return { counts, places: places.map((place) => place.id).sort() }; };
    const before = inIt();
    expect(before.counts).toMatchObject({ pullRequests: 3 });
    found.change(id('Intake'), { groupId: 'globex' });
    expect([row('Intake').groupId, inIt()]).toEqual(['globex', before]);
    await stands(picture());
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

describe('what the plan said', () => {
  it('lies beneath the name of the person, and stands again when they take that back', async () => {
    const one = id('Online shop');
    found.change(one, { name: 'Storefront' });
    await ask((all) => but(all, [{ name: 'Web shop', group: all.group('Retail'), has: [all.row('Storefront')] }]));
    expect(row('Storefront')).toMatchObject({ id: one, namedBy: 'person' });
    await restart();
    found.change(one, { name: null });
    for (let i = 0; i < 3; i++) {
      expect(row('Online shop')).toMatchObject({ id: one, namedBy: 'plan' });
      await restart();
    }
  });

  it('keeps its name for a workstream when the person takes the larger part out of that', async () => {
    const { machines: [one] } = from.facts();
    from.now({ machines: [{ ...one, threads: [...one.threads, ...['a', 'b', 'c', 'd', 'e'].map((letter) => thread('px', `Screen ${letter}`, { by: 'agent' }))] }] });
    await restart();
    const app = id('Bookings');
    found.move(PHONE, { newName: 'Phone app', groupId: group('Northwind') });
    for (let i = 0; i < 2; i++) {
      expect([row('Bookings').id, row('Phone app').places.map((place) => place.id)]).toEqual([app, [PHONE]]);
      await restart();
    }
  });

  it('gives a group the name of the person and no other one, and what a title calls by any of its names goes there', async () => {
    const shops = group('Retail');
    found.changeGroup(shops, { name: 'Shops' });
    await ask((all) => but(all, [], [{ id: all.group('Shops'), name: 'Commerce' }]));
    expect(found.answer().groups.find(({ id: key }) => key === shops)).toMatchObject({ name: 'Shops' });
    for (const title of ['Contoso / Gift cards', 'Retail / Garden', 'Retail / Kitchen', 'Shops / Lamps', 'Shops / Rugs']) await begin('home', title, { made: 1 });
    expect(names().Shops).toEqual(['Garden', 'Gift cards', 'Kitchen', 'Lamps', 'Newsletter', 'Online shop', 'Rugs']);
    expect(found.answer().groups.map(({ name }) => name).filter((name) => ['Contoso', 'Retail', 'Commerce', 'Shops'].includes(name))).toEqual(['Shops']);
  });
});

describe('a group that the person made', () => {
  it.each(['Money', 'Finances'])('is the one that a later look finds under its name, with all that the plan put into it: %s', async (name) => {
    const { made } = found.change(id('Lisbon trip'), { newGroup: 'Money' });
    await begin('home', 'Pension letters', { made: 1 });
    await ask((all) => but(all, [{ name: 'Pension', group: all.group('Money'), has: [all.row('Pension letters')] }]));
    if (name !== 'Money') found.changeGroup(made!, { name });
    const isRight = (...its: string[]) => {
      expect(names()).toEqual({ ...SORTED, Personal: ['Taxes 2026'], [name]: its });
      expect(found.answer().groups.filter((one) => one.name === name).map((one) => one.id)).toEqual([made]);
    };
    isRight('Lisbon trip', 'Pension');
    for (const title of ['Budget', 'Savings']) await begin('home', `${name} / ${title}`, { made: 1 });
    for (const then of [restart, () => ask((all) => all.same()), restart]) {
      isRight('Budget', 'Lisbon trip', 'Pension', 'Savings');
      await then();
    }
    isRight('Budget', 'Lisbon trip', 'Pension', 'Savings');
    // The plan reads one group too.
    expect(plan.now.ids.sent.groups.map((one) => one.name).filter((one) => ['Money', 'Finances'].includes(one))).toEqual([name]);
  });

  it('keeps what titles put under its first name when the person calls it otherwise and goes on with that', async () => {
    // No answer of the plan knows it yet.
    const { made } = found.change(id('Lisbon trip'), { newGroup: 'Money' });
    for (const title of ['Budget', 'Rent']) await begin('home', `Money / ${title}`, { made: 1 });
    found.changeGroup(made!, { name: 'Finances' });
    for (const title of ['Loans', 'Savings']) await begin('home', `Finances / ${title}`, { made: 1 });
    for (const then of [restart, () => ask((all) => all.same()), restart, restart]) {
      expect([names(), group('Finances')]).toEqual([{ ...SORTED, Personal: ['Taxes 2026'], Finances: ['Budget', 'Lisbon trip', 'Loans', 'Rent', 'Savings'] }, made]);
      await then();
    }
  });

  it('is the one that the plan means by a name like it, and not by one with another number', async () => {
    found.changeGroup(group('Retail'), { name: 'Shops' });
    for (const title of ['Lamps', 'Rugs', 'Vases', 'Clocks']) await begin('home', title, { made: 1 });
    await ask((all) => but(all, [
      ...['Lamps', 'Rugs'].map((name) => ({ name, group: 'N1', has: [all.row(name)] })), ...['Vases', 'Clocks'].map((name) => ({ name, group: 'N2', has: [all.row(name)] })),
    ], [{ id: 'N1', name: 'Shop' }, { id: 'N2', name: 'Shop 2' }]));
    for (let i = 0; i < 2; i++) {
      expect(names()).toEqual({ Personal: SORTED.Personal, Northwind: SORTED.Northwind, Shops: ['Lamps', 'Newsletter', 'Online shop', 'Rugs'], 'Shop 2': ['Clocks', 'Vases'] });
      await restart();
    }
  });

  it('takes nothing of one that is found later, when their names differ in a number alone', async () => {
    found.change(id('Lisbon trip'), { newGroup: 'Lantern 2' });
    await ask((all) => all.same());
    for (const title of ['Menu', 'Rota']) await begin('home', `Lantern: ${title}`, { made: 1 });
    const after = { ...SORTED, Personal: ['Taxes 2026'], 'Lantern 2': ['Lisbon trip'], Lantern: ['Menu', 'Rota'] };
    expect([names(), found.answer().unsorted]).toEqual([after, 2]);
    // Nor does it hide that one.
    found.changeGroup(group('Lantern 2'), { hidden: true });
    await pass(MINUTE);
    expect([names(), found.answer().unsorted]).toEqual([after, 2]);
    await ask((all) => all.same());
    expect(plan.now.ids.sent.groups.map((one) => one.name).filter((one) => one.startsWith('Lantern'))).toEqual(['Lantern']);
    expect([names(), found.answer().unsorted]).toEqual([after, 0]);
  });
});

describe('the question', () => {
  /** What it says of one row. */
  const sent = (name: string) => {
    const { groups, list } = plan.now.ids.sent;
    const one = list.find((other) => other.name === name);
    return one && { group: groups.find(({ id: key }) => key === one.group)!.name, settled: one.settled, last: one.last, threads: Object.values(one.threads ?? {}) };
  };

  it('is about the list as the person has it when it goes out, and says what they settled', async () => {
    await begin('home', 'Garden shed', { made: 1 });
    // The look for that thread is over, and the plan is asked an hour after the last time.
    found.change(id('Online shop'), { name: 'Storefront' });
    found.merge(id('Billing'), id('Office files'));
    found.change(id('Lisbon trip'), { groupId: group('Northwind') });
    found.dismiss(id('Taxes 2026'), { why: 'out_of_date' });
    found.changeGroup(group('Retail'), { name: 'Shops' });
    expect(plan.questions).toHaveLength(1);
    await pass(HOUR);
    expect(plan.questions).toHaveLength(2);
    expect(plan.now.ids.sent.groups.map(({ name }) => name).sort()).toEqual(['Northwind', 'Personal', 'Shops', 'Work']);
    expect(plan.now.ids.sent.list.map(({ name }) => name).sort()).toEqual(['Bookings', 'Garden shed', 'Lisbon trip', 'Newsletter', 'Office files', 'Storefront']);
    expect(sent('Storefront')).toEqual({ group: 'Shops', settled: true, last: undefined, threads: ['Contoso / Shop'] });
    expect(sent('Office files')).toMatchObject({ group: 'Northwind', settled: true, threads: expect.arrayContaining(['Northwind: Billing', 'Northwind: Exports', 'Northwind: Reports']) });
    expect(sent('Lisbon trip')).toMatchObject({ group: 'Northwind', settled: true });
    expect(sent('Bookings')).toMatchObject({ group: 'Northwind', settled: undefined, last: true });
  });

  it.each([['Retail', 'Online shop'], ['Northwind', 'Billing']])('tells a group of the person\'s from another one whose name differs in a number alone, also when one of them is hidden: %s', async (name, its) => {
    const { made } = found.change(id('Lisbon trip'), { newGroup: `${name} 2` });
    const sentNow = async () => { await ask((all) => all.same()); return Object.fromEntries([its, 'Lisbon trip'].map((one) => [one, sent(one)?.group])); };
    const now = picture();
    expect(await sentNow()).toEqual({ [its]: name, 'Lisbon trip': `${name} 2` });
    expect(picture()).toEqual(now);
    for (const [one, left] of [[made!, { [its]: name }], [group(name), { 'Lisbon trip': `${name} 2` }]] as const) {
      const { undo } = found.changeGroup(one, { hidden: true });
      const hid = picture();
      expect([await sentNow(), picture()]).toEqual([left, hid]);
      found.changeGroup(one, { hidden: false });
      expect([undo, picture()]).toEqual([expect.any(String), now]);
    }
  });

  it('is answered over what the person changed meanwhile, and none of that is undone', async () => {
    found.find();
    await pass();
    found.change(id('Online shop'), { name: 'Storefront', groupId: group('Northwind') });
    found.merge(id('Office files'), id('Billing'));
    found.dismiss(id('Lisbon trip'), { why: 'wrong' });
    found.move(PHONE, { workstreamId: id('Newsletter') });
    found.changeGroup(group('Retail'), { name: 'Shops' });
    const now = picture();
    // The plan knows nothing of all this.
    plan.now.answer((all) => but(all, [
      { name: 'Shop and news', group: all.group('Retail'), has: all.rows('Online shop', 'Newsletter') }, { name: 'Travel', group: all.group('Personal'), has: [all.row('Lisbon trip')] },
      { name: 'Exports', group: all.group('Northwind'), has: [all.thread('Northwind: Exports')] }, { name: 'Health', group: all.group('Personal'), has: [all.row('Bookings')] },
    ], [{ id: all.group('Retail'), name: 'Commerce' }]));
    await pass();
    const after = picture();
    // It can still move what the person left alone.
    const isFree = ({ name }: { name: string }) => name === 'Bookings';
    const [was, is] = [now, after].map(({ workstreams }) => workstreams.filter((one) => !isFree(one)).map(({ namedBy: _by, ...one }) => one));
    expect(is).toEqual(was);
    expect([after.groups, after.dismissed, after.workstreams.filter(isFree)]).toMatchObject([now.groups, now.dismissed, [{ key: now.workstreams.find(isFree)!.key, name: 'Bookings', namedBy: 'plan' }]]);
  });
});

it('counts what no plan has placed as it stands in the list, also when a change is taken back', async () => {
  await begin('home', 'Garden shed', { made: 1 });
  await begin('sw', 'Contoso / Gift cards', { made: 1 });
  expect(found.answer().unsorted).toBe(2);
  // The person said where it goes, so nothing of it waits.
  for (const change of [() => found.merge(id('Garden shed'), id('Lisbon trip')), () => found.dismiss(id('Garden shed'), { why: 'out_of_date' }), () => found.changeGroup(group('Personal'), { hidden: true })]) {
    const { unsorted, undo } = change();
    expect([unsorted, found.undo(undo!).unsorted]).toEqual([1, 2]);
  }
  // One for whom no plan may sort waits for none.
  plan.why = { reason: 'off', note: 'Tidying is off, so no plan sorts your work.' };
  expect(found.answer().unsorted).toBe(0);
});
