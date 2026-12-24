import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { busy, but, type Ids } from '../../__tests__/made-up-plan.js';
import { apart, source, thread } from '../../__tests__/made-up-work.js';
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

  it.each(CHANGES)('is nowhere in what is kept of an answer, so it can be taken back after one too: %s', async (_what, change) => {
    const before = picture();
    const { undo } = change();
    await ask((all) => all.same());
    found.undo(undo!);
    expect(picture()).toEqual(before);
    await restart();
    expect(picture()).toEqual(before);
  });

  it('comes back with all that it had, whatever the plan said since', async () => {
    const before = picture();
    const [files, billing, shop] = ['Office files', 'Billing', 'Online shop'].map(id);
    found.merge(files, billing);
    found.dismiss(shop, { why: 'wrong' });
    await ask((all) => but(all, [{ name: 'Money', group: all.group('Northwind'), has: [all.row('Billing'), all.row('Bookings')] }]));
    expect(names()).toMatchObject({ Northwind: ['Money'], Retail: ['Newsletter'] });
    await restart();
    for (const one of [files, shop]) found.restore(one);
    const now = picture();
    const its = (all: typeof now) => all.workstreams.filter(({ key }) => [files, shop].includes(key));
    expect(its(now)).toEqual(its(before));
    await ask((all) => all.same());
    expect(picture()).toEqual(now);
  });
});

describe('what the person writes about their work', () => {
  const write = (name: string, context: string | null) => found.change(id(name), { context, contextWas: row(name).context });
  const describeGroup = (name: string, context: string | null) => found.changeGroup(group(name), { context, contextWas: found.answer().groups.find((one) => one.name === name)!.context });
  /** The plan has this question now. All that it does not have as it stood is named. */
  const opened = () => plan.now.ids.sent.list.filter(({ last }) => !last).map(({ name }) => name);
  /** Has nothing sorted again for a day. */
  const isDone = async () => { const { length } = plan.questions; for (let hour = 0; hour < 24; hour++) await pass(HOUR); expect(plan.questions).toHaveLength(length); };
  const answer = async (say: (ids: Ids) => unknown) => { plan.now.answer(say); await pass(); };

  it('has the plan sort again by itself, and what it makes of the words stays', async () => {
    await pass(HOUR);
    write('Newsletter', 'It goes to the clinics of Northwind, with the bookings.');
    await pass(4_000);
    expect([plan.questions.length, found.answer().finding.state]).toEqual([1, 'done']);
    await pass(2_000);
    expect([plan.questions.length, found.answer().finding.state]).toEqual([2, 'asking']);
    expect(plan.now.ids.sent.list.find(({ name }) => name === 'Newsletter')).toMatchObject({ context: 'It goes to the clinics of Northwind, with the bookings.' });
    expect(opened()).toEqual(['Newsletter']);
    // Without the words no plan can put the work of two clients together.
    await answer((all) => but(all, [{ name: 'Bookings', group: all.group('Northwind'), has: all.rows('Bookings', 'Newsletter') }, { name: 'Shop news', group: all.group('Northwind'), has: [all.row('Online shop')] }]));
    expect(names()).toEqual({ ...SORTED, Retail: ['Online shop'] });
    expect(row('Bookings')).toMatchObject({ context: 'It goes to the clinics of Northwind, with the bookings.', namedBy: 'plan' });
    await stands(picture());
    await isDone();

    // The words are gone, so the plan can take apart what they held together.
    write('Bookings', null);
    await pass(MINUTE);
    expect(opened()).toEqual(['Bookings']);
    await answer((all) => but(all, [{ name: 'Newsletter', group: all.group('Retail'), has: [all.thread('Contoso / Newsletter')] }]));
    expect(names()).toEqual(SORTED);
    await stands(picture());
    await isDone();
  });

  it('moves a repository to the workstream that they say it belongs to', async () => {
    write('Billing', 'The code for phones is only for paying.');
    await pass(MINUTE);
    await answer((all) => but(all, [{ name: 'Billing', group: all.group('Northwind'), has: [all.row('Billing'), all.place('px-mobile')] }]));
    const at = (name: string) => row(name).places.map((place) => place.id);
    for (let i = 0; i < 2; i++) {
      expect([at('Billing').includes(PHONE), at('Bookings').includes(PHONE)]).toEqual([true, false]);
      await stands(picture());
    }
  });

  it('counts for a group too, and only for what goes there or leaves it', async () => {
    describeGroup('Retail', 'All that sells, and the billing for it.');
    await pass(MINUTE);
    expect(plan.now.ids.sent.groups.find(({ name }) => name === 'Retail')).toMatchObject({ context: 'All that sells, and the billing for it.' });
    await answer((all) => but(all, [
      { name: 'Billing', group: all.group('Retail'), has: [all.row('Billing')] }, { name: 'Office files', group: all.group('Retail'), has: [all.row('Office files')] }, { name: 'Lisbon trip', group: all.group('Northwind'), has: [all.row('Lisbon trip')] },
    ]));
    expect(names()).toEqual({ ...SORTED, Northwind: ['Bookings', 'Office files'], Retail: ['Billing', 'Newsletter', 'Online shop'] });
    await stands(picture());
    await isDone();
  });

  it('is read once, a minute after the last question at the earliest, and only when they press while they tidy by hand', async () => {
    await pass(30_000);
    write('Billing', 'Invoices');
    await pass(10_000);
    write('Newsletter', 'Every month');
    await pass(15_000);
    expect(plan.questions).toHaveLength(1);
    await pass(10_000);
    expect([plan.questions.length, opened().sort()]).toEqual([2, ['Billing', 'Newsletter']]);
    // What they write while the plan reads goes into the next question.
    write('Lisbon trip', 'In May');
    await pass(10_000);
    await answer((all) => all.same());
    await pass(MINUTE);
    expect([plan.questions.length, opened()]).toEqual([3, ['Lisbon trip']]);
    await answer((all) => all.same());
    // Neither the same words again nor another change of the person's is anything to read.
    const { undo } = write('Billing', null);
    found.undo(undo!);
    found.change(id('Billing'), { pinned: true });
    found.dismiss(id('Newsletter'), { why: 'out_of_date' });
    await isDone();
    plan.alone = false;
    write('Billing', 'Invoices and reminders');
    await isDone();
    found.find();
    await pass();
    expect(opened()).toEqual(['Billing']);
  });

  it('goes to no plan from a hidden group, and to the next one that sorts when the last gave no answer', async () => {
    describeGroup('Retail', 'All that sells');
    found.changeGroup(group('Retail'), { hidden: true });
    await isDone();
    found.changeGroup(group('Retail'), { hidden: false });
    await pass(MINUTE);
    expect(plan.questions).toHaveLength(2);
    plan.now.fail({ reason: 'no_answer', note: 'Studio Max did not answer in time.' });
    await pass(16 * MINUTE);
    expect([plan.questions.length, plan.now.ids.sent.groups.find(({ name }) => name === 'Retail')?.context]).toEqual([3, 'All that sells']);
  });

  it('keeps nothing of what they deleted', async () => {
    write('Billing', 'Owed by the baker');
    await pass(MINUTE);
    await answer((all) => all.same());
    write('Billing', null);
    await pass(MINUTE);
    await answer((all) => all.same());
    await restart();
    expect(JSON.stringify(['work_list', 'work_plan', 'work_groups'].map((table) => store.db.prepare(`SELECT * FROM ${table}`).all()))).not.toContain('baker');
  });
});

describe('what the person took out of the list', () => {
  /** The plan puts the same things together again, and gives the name that is gone to something else. */
  const again = (all: Ids) => but(all, [
    { name: 'Files', group: all.group('Northwind'), has: [all.thread('Northwind: Reports'), all.thread('Northwind: Exports')] }, { name: 'Office files', group: all.group('Northwind'), has: [all.row('Garden shed')] },
  ]);

  it.each(['wrong', 'out_of_date'] as const)('is named to the plan, and it does not bring it back: %s', async (why) => {
    found.dismiss(id('Office files'), { why });
    await begin('home', 'Garden shed', { made: 1 });
    const now = picture();
    await ask((all) => {
      const { dismissed } = all.sent;
      if (why === 'out_of_date') expect(dismissed).toEqual({ over: ['Office files'] });
      else expect(dismissed).toEqual({ wrong: [{ name: 'Office files', had: expect.arrayContaining([all.thread('Northwind: Reports'), all.thread('Northwind: Exports')]) }] });
      return why === 'wrong' ? again(all) : but(all, [{ name: 'Office files', group: all.group('Northwind'), has: [all.row('Garden shed')] }]);
    });
    const rest = () => { const { workstreams, ...more } = picture(); return { ...more, workstreams: workstreams.filter(({ name }) => name !== 'Garden shed') }; };
    for (const then of [async () => undefined, restart, () => ask((all) => all.same()), restart]) {
      await then();
      expect(rest()).toEqual({ ...now, workstreams: now.workstreams });
      expect(found.answer().workstreams.map(({ name }) => name)).toContain('Garden shed');
    }
  });
});

describe('a row of the rules that the plan made two of', () => {
  const REPOSITORY = 'repository:github.com/contoso/shop-web';
  beforeEach(async () => {
    await begin('sw', 'Fix the checkout button', { id: 'button', made: 3 });
    await ask((all) => but(all, [{ name: 'Checkout', group: all.group('Retail'), has: [all.thread('Fix the checkout button')] }]));
  });

  it.each<[string, () => WorkstreamsChanged]>([
    ['is pinned', () => found.change(id('Checkout'), { pinned: true })], ['gets a name', () => found.change(id('Checkout'), { name: 'Till' })], ['goes into another group', () => found.change(id('Checkout'), { groupId: group('Personal') })],
    ['is described', () => found.change(id('Checkout'), { context: 'The last step in the shop.', contextWas: null })], ['gets another one into it', () => found.merge(id('Billing'), id('Checkout'))],
    ['goes into another one', () => found.merge(id('Checkout'), id('Billing'))], ['is out of date', () => found.dismiss(id('Checkout'), { why: 'out_of_date' })],
  ])('leaves the other one as it was when one of them %s, and has its repository', async (_what, change) => {
    const [checkout, billing] = ['Checkout', 'Billing'].map(id);
    const others = () => picture().workstreams.filter(({ key }) => ![checkout, billing].includes(key));
    const before = others();
    expect(before.map(({ name }) => name).sort()).toEqual(['Bookings', 'Lisbon trip', 'Newsletter', 'Office files', 'Online shop', 'Taxes 2026']);
    const { places } = row('Checkout');
    expect(places.map((place) => place.id)).toEqual([REPOSITORY]);
    change();
    for (let i = 0; i < 2; i++) {
      expect(others()).toEqual(before);
      const its = found.answer().workstreams.find(({ id: key }) => key === checkout);
      if (its) expect(its.places.map((place) => place.id)).toContain(REPOSITORY);
      await restart();
    }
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
    expect(sent('Storefront')).toEqual({ group: 'Shops', settled: true, last: true, threads: ['Contoso / Shop'] });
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
  const shed = id('Garden shed');
  for (const change of [
    () => found.merge(shed, id('Lisbon trip')), () => found.dismiss(shed, { why: 'out_of_date' }), () => found.changeGroup(group('Personal'), { hidden: true }), () => found.change(shed, { name: 'Shed' }), () => found.change(shed, { newGroup: 'House' }),
  ]) {
    const { unsorted, undo } = change();
    expect([unsorted, found.undo(undo!).unsorted]).toEqual([1, 2]);
  }
  // One for whom no plan may sort waits for none.
  plan.why = { reason: 'off', note: 'Tidying is off, so no plan sorts your work.' };
  expect(found.answer().unsorted).toBe(0);
});
