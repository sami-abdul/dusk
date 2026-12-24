import { BRAND } from '@dusk/shared/brand';
import { workstreamsAnswerSchema } from '@dusk/shared/schemas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { busy, but, BY_RULES, dataOf, Ids } from '../../__tests__/made-up-plan.js';
import { facts, source, thread } from '../../__tests__/made-up-work.js';
import { STARTING_WORKSPACES } from '../../config.js';
import { Store } from '../../db.js';
import type { Ask, WhyNot } from './plan.js';
import type { Sorter } from './planning.js';
import { FoundWorkstreams, type FoundDependencies } from './service.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const FULL: WhyNot = { reason: 'no_room', note: 'Studio Max is out of room, so it did not sort your work.' };
const SILENT: WhyNot = { reason: 'no_answer', note: 'Studio Max did not answer in time.' };
const OFF: WhyNot = { reason: 'off', note: 'Tidying is off, so no plan sorts your work.' };
const STANDS = { state: 'done', by: 'plan', plan: 'Studio Max', reason: null, note: null };
const NAMES: Record<string, string> = { studio: 'Studio Max', dana: 'Dana Pro' };

/** A plan that the person picked. It answers when a test has it answer. */
class Plan implements Sorter {
  readonly questions: { ids: Ids; signal: AbortSignal; answer: (say: (ids: Ids) => unknown) => void; fail: (why: WhyNot) => void }[] = [];
  /** The one that is picked, why no plan may sort, and why this one gets no question. */
  id = 'studio';
  why: WhyNot | null = null;
  full: WhyNot | null = null;
  alone = true;
  /** What T3 still has to say of the plan before a question goes out. */
  ready: Promise<void> | null = null;

  picked = () => (this.why ? null : this.id);
  isPicked = (id: string | null) => !this.why && this.id === id;
  refusal = () => this.why;
  byItself = () => this.alone;
  asking: Sorter['asking'] = ({ onAsk, isCurrent }): Ask => async (text, _schema, validator, signal) => {
    await this.ready;
    const why = this.why ?? this.full;
    if (why) return { ok: false, ...why };
    if (signal!.aborted || !isCurrent()) return { ok: false, ...SILENT };
    onAsk(NAMES[this.id]);
    const ids = new Ids(dataOf(text));
    return new Promise((resolve) => {
      this.questions.push({ ids, signal: signal!, answer: (say) => resolve({ ok: true, data: validator.parse(say(ids)), plan: NAMES[this.id] }), fail: (why) => resolve({ ok: false, ...why }) });
    });
  };

  /** The question that is out. */
  get now() {
    return this.questions.at(-1)!;
  }
}

let store: Store;
let open: FoundWorkstreams[];
let plan: Plan;
const warn = vi.fn();
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: Date.parse('2026-12-24T09:00:00.000Z') });
  store = new Store(':memory:');
  [open, plan] = [[], new Plan()];
  warn.mockReset();
});
afterEach(() => {
  for (const one of open) one.stop();
  vi.useRealTimers();
});

/** Lets this much time pass, with the work of each look done in between. */
async function pass(ms = 0) {
  await vi.advanceTimersByTimeAsync(ms);
  for (let i = 0; i < 50; i++) await new Promise((resolve) => setImmediate(resolve));
  await vi.advanceTimersByTimeAsync(0);
}
/** A start of the server on what it stored before, with its first look. */
async function start(from: ReturnType<typeof source>, more: Partial<FoundDependencies> = {}) {
  const noTools = { held: () => ({ configured: [], unavailable: [], workstreams: [], syncedAt: null }), read: async () => undefined };
  const found = new FoundWorkstreams({ store, config: { workspaces: STARTING_WORKSPACES }, machines: () => [], tools: noTools, source: from, sorter: plan, warn, ...more });
  open.push(found);
  found.start();
  await pass(1_100);
  return found;
}
/** Adds threads of the person's to what the machine has. */
function add(from: ReturnType<typeof source>, ...threads: ReturnType<typeof thread>[]) {
  const { machines: [one] } = from.facts();
  from.now({ machines: [{ ...one, threads: [...one.threads, ...threads] }] });
}
const names = (found: FoundWorkstreams) => {
  const { groups, workstreams } = found.answer();
  return Object.fromEntries(groups.map(({ id, name }) => [name, workstreams.filter(({ groupId }) => groupId === id).map((one) => one.name).sort()] as const).filter(([, all]) => all.length));
};
const ids = (found: FoundWorkstreams) => new Map(found.answer().workstreams.map(({ id, name }) => [name, id]));
const finding = (found: FoundWorkstreams) => workstreamsAnswerSchema.strict().parse(found.answer()).finding;

/** One row out of two, a row with another name, and a client with another one. */
const better = (all: Ids) => but(all, [
  { name: 'Patient app', group: all.group('Northwind'), has: all.rows('Patient app', 'Px mobile') }, { name: 'Online shop', group: all.group('Contoso'), has: [all.row('Shop')] },
], [{ id: all.group('Contoso'), name: 'Retail' }]);
const BETTER = { Personal: BY_RULES.Personal, Northwind: ['Billing', 'Exports', 'Patient app', 'Reports'], Retail: ['Newsletter', 'Online shop'] };
const same = (all: Ids) => all.same();

describe('the picked plan', () => {
  it('sorts the work by itself as soon as it is found, and nobody waits for it', async () => {
    const from = source(busy());
    const found = await start(from);
    expect(names(found)).toEqual(BY_RULES);
    expect(finding(found)).toMatchObject({ state: 'asking', plan: 'Studio Max', reason: null, note: null });
    const before = ids(found);
    const groups = found.answer().groups.map(({ id }) => id);
    add(from, thread('sw', 'Contoso / Gift cards'));
    found.noticed();
    await pass(MINUTE);
    expect(names(found).Contoso).toContain('Gift cards');
    expect([finding(found).state, plan.questions.length]).toEqual(['asking', 1]);

    plan.now.answer(better);
    await pass();
    expect(names(found)).toEqual({ ...BETTER, Retail: ['Gift cards', 'Newsletter', 'Online shop'] });
    expect(finding(found)).toMatchObject({ ...STANDS, foundAt: '2026-12-24T09:01:01.100Z' });
    expect(['Patient app', 'Online shop', 'Billing'].map((name) => ids(found).get(name))).toEqual(['Patient app', 'Shop', 'Billing'].map((name) => before.get(name)));
    expect(found.answer().groups.map(({ id }) => id)).toEqual(groups);
    expect(found.answer().workstreams.find(({ name }) => name === 'Online shop')).toMatchObject({ namedBy: 'plan' });
  });

  it('is not asked again as long as nothing is new', async () => {
    const from = source(busy());
    const found = await start(from);
    plan.now.answer(better);
    for (let hour = 0; hour < 26; hour++) await pass(HOUR);
    // More work for a row that it named says nothing new, and neither do an agent's threads.
    add(from, thread('pa', 'Look at the log', { by: 'agent' }), thread('sw', 'Contoso / Online shop', { made: 1 }));
    found.noticed();
    for (let hour = 0; hour < 3; hour++) await pass(HOUR);
    expect([found.answer().unsorted, plan.questions.length, names(found)]).toEqual([0, 1, BETTER]);
  });

  it('gets what is new an hour after the last question, and until then the list says how much that is', async () => {
    const from = source(busy());
    const found = await start(from);
    plan.now.answer(better);
    await pass(10 * MINUTE);
    add(from, thread('home', 'Garden shed', { made: 1 }), thread('home', 'Who can repair the roof?', { made: 1 }));
    found.noticed();
    await pass(MINUTE);
    expect([names(found).Personal, found.answer().unsorted, plan.questions.length]).toEqual([['Garden shed', ...BY_RULES.Personal], 2, 1]);
    await pass(47 * MINUTE);
    expect(plan.questions).toHaveLength(1);
    await pass(3 * MINUTE);
    expect(finding(found)).toMatchObject({ state: 'asking', by: 'plan' });
    expect(plan.now.ids.sent.list.filter(({ last }) => !last).map(({ name }) => name)).toEqual(['Garden shed']);
    plan.now.answer((all) => but(all, [{ name: 'House repairs', group: all.group('Personal'), has: [all.row('Garden shed'), all.thread('Who can repair the roof?')] }]));
    await pass();
    expect([names(found), found.answer().unsorted, plan.questions.length]).toEqual([{ ...BETTER, Personal: ['House repairs', ...BY_RULES.Personal] }, 0, 2]);
  });

  it('gets it after a minute when much is new', async () => {
    const from = source(busy());
    const found = await start(from);
    plan.now.answer(better);
    await pass(30_000);
    add(from, ...['Garden shed', 'Choir', 'Dog school', 'Family album', 'Kitchen'].map((title) => thread('home', title, { made: 1 })));
    found.noticed();
    await pass(2_000);
    expect([found.answer().unsorted, plan.questions.length]).toEqual([5, 1]);
    await pass(MINUTE);
    expect(plan.questions).toHaveLength(2);
  });

  it('is asked at once when the person wants it, and a question that is out makes way', async () => {
    const found = await start(source(busy()));
    plan.now.answer(same);
    await pass(MINUTE);
    found.find();
    expect(finding(found)).toMatchObject({ state: 'reading', by: 'plan' });
    await pass();
    expect([finding(found).state, plan.questions.length]).toEqual(['asking', 2]);
    const second = plan.now;
    found.find();
    expect([second.signal.aborted, finding(found).state]).toEqual([true, 'reading']);
    await pass();
    second.answer((all) => but(all, [{ name: 'Too late', group: all.group('Contoso'), has: all.rows('Shop', 'Newsletter') }]));
    await pass();
    expect([finding(found).state, plan.questions.length, names(found)]).toEqual(['asking', 3, BY_RULES]);
    plan.now.answer((all) => but(all, [{ name: 'Shop and news', group: all.group('Contoso'), has: all.rows('Shop', 'Newsletter') }]));
    await pass();
    expect([finding(found), names(found).Contoso]).toMatchObject([STANDS, ['Shop and news']]);
  });

  it('holds over a restart, without another question', async () => {
    const first = await start(source(busy()));
    plan.now.answer(better);
    await pass();
    const { groups, workstreams } = first.answer();
    first.stop();
    const again = await start(source(busy()));
    expect(again.answer()).toMatchObject({ groups, workstreams, finding: STANDS, unsorted: 0 });
    for (let hour = 0; hour < 3; hour++) await pass(HOUR);
    expect([plan.questions.length, names(again)]).toEqual([1, BETTER]);
  });

  it('is asked again when the server stopped before it answered', async () => {
    const first = await start(source(busy()));
    first.stop();
    expect(plan.now.signal.aborted).toBe(true);
    const second = await start(source(busy()));
    expect([plan.questions.length, finding(second).state]).toEqual([2, 'asking']);
    // One that broke down with the question out does not ask again and again.
    const third = await start(source(busy()));
    expect([plan.questions.length, finding(third)]).toMatchObject([2, { state: 'done', by: 'rules', reason: 'no_answer', note: 'Your plan has not sorted your work yet.' }]);
    await pass(14 * MINUTE);
    expect(plan.questions).toHaveLength(2);
    await pass(MINUTE);
    expect(plan.questions).toHaveLength(3);
  });

  it('is still asked for a press that a stop of the server cut off, also when nothing is new and the person tidies by hand', async () => {
    const first = await start(source(busy()));
    plan.now.answer(better);
    await pass();
    plan.alone = false;
    first.find();
    await pass();
    expect(plan.questions).toHaveLength(2);
    first.stop();
    const second = await start(source(busy()));
    expect([plan.questions.length, finding(second).state]).toEqual([3, 'asking']);
    // One that broke down with it waits like any other question.
    const third = await start(source(busy()));
    await pass(14 * MINUTE);
    expect([plan.questions.length, finding(third)]).toMatchObject([3, STANDS]);
    await pass(MINUTE);
    expect(plan.questions).toHaveLength(4);
    plan.now.answer(same);
    await pass();
    third.stop();
    await start(source(busy()));
    await pass(HOUR);
    expect(plan.questions).toHaveLength(4);
  });

  it('waits until every machine answered, or for a minute', async () => {
    const found = await start(source(busy(), { isRead: () => false }));
    expect(finding(found).state).toBe('never');
    await pass(58_000);
    expect(plan.questions).toHaveLength(0);
    await pass(2_000);
    expect(plan.questions).toHaveLength(1);
    plan.now.fail(SILENT);
    await pass();
    // The list is there from the start now, and what is new in it has not all arrived.
    found.stop();
    await start(source(busy(), { isRead: () => false }));
    await pass(20 * MINUTE);
    expect(plan.questions).toHaveLength(2);
  });
});

describe('another plan, or none', () => {
  it('is asked at once when the person picks it, also when they tidy by hand, and only once', async () => {
    const found = await start(source(busy()));
    plan.now.answer(better);
    await pass();
    [plan.id, plan.alone] = ['dana', false];
    found.sorterChanged();
    expect(finding(found)).toMatchObject({ state: 'reading', by: 'plan', plan: 'Studio Max' });
    await pass();
    expect([plan.questions.length, finding(found)]).toMatchObject([2, { state: 'asking', plan: 'Dana Pro' }]);
    plan.now.answer(same);
    await pass();
    expect([finding(found), names(found)]).toMatchObject([{ ...STANDS, plan: 'Dana Pro' }, BETTER]);
    found.sorterChanged();
    await pass(HOUR);
    expect(plan.questions).toHaveLength(2);
  });

  it('gets the work that is found after it was picked', async () => {
    [plan.why, plan.alone] = [OFF, false];
    const from = source(facts({}));
    const found = await start(from);
    plan.why = null;
    found.sorterChanged();
    await pass();
    expect([plan.questions.length, finding(found)]).toMatchObject([0, { state: 'done', by: null, note: null }]);
    from.now(busy());
    found.noticed();
    await pass(MINUTE);
    expect([plan.questions.length, finding(found).state]).toEqual([1, 'asking']);
  });

  it('is asked about what is new as if nothing had happened, once the person goes back to it from one that failed', async () => {
    const from = source(busy());
    const found = await start(from);
    plan.now.answer(better);
    await pass();
    plan.id = 'dana';
    found.sorterChanged();
    await pass();
    for (let i = 0; i < 6; i++) {
      plan.now.fail(SILENT);
      const { length } = plan.questions;
      while (plan.questions.length === length) await pass(15 * MINUTE);
    }
    plan.now.fail(SILENT);
    await pass();
    const { length } = plan.questions;
    plan.id = 'studio';
    found.sorterChanged();
    add(from, ...['Garden shed', 'Choir', 'Dog school', 'Family album', 'Kitchen'].map((title) => thread('home', title, { made: 1 })));
    found.noticed();
    await pass(2 * MINUTE);
    expect([plan.questions.length - length, finding(found)]).toMatchObject([1, { state: 'asking', plan: 'Studio Max' }]);
  });

  it('gets the list of a look that the person just asked for, and not the one before', async () => {
    let read = async () => undefined as void;
    const from = source(busy());
    const found = await start(from, { tools: { held: () => ({ configured: [], unavailable: [], workstreams: [], syncedAt: null }), read: () => read() } });
    plan.now.answer(better);
    await pass();
    let isRead = () => undefined as void;
    read = () => new Promise((resolve) => { isRead = resolve; });
    found.find();
    plan.id = 'dana';
    found.sorterChanged();
    await pass(1_000);
    expect(plan.questions).toHaveLength(1);
    add(from, thread('home', 'Garden shed', { made: 1 }));
    isRead();
    await pass();
    expect([plan.questions.length, plan.now.ids.sent.list.map(({ name }) => name)]).toEqual([2, expect.arrayContaining(['Garden shed'])]);
  });

  it('is asked at once with another model when the last question got no answer, and goes on with one that is out', async () => {
    const found = await start(source(busy()));
    // The question is out to this very plan, with the model from before.
    found.sorterChanged();
    await pass();
    expect([plan.questions.length, plan.now.signal.aborted, finding(found).state]).toEqual([1, false, 'asking']);
    plan.now.answer(better);
    await pass();
    const GONE: WhyNot = { reason: 'no_plan', note: 'Studio Max no longer offers the model you picked. Pick another one.' };
    [plan.alone, plan.full] = [false, GONE];
    found.find();
    await pass();
    expect([plan.questions.length, finding(found)]).toMatchObject([1, { state: 'failed', ...GONE }]);
    plan.full = null;
    found.sorterChanged();
    await pass();
    expect([plan.questions.length, finding(found).state]).toEqual([2, 'asking']);
    plan.now.answer(same);
    await pass();
    // Nobody waits for anything now.
    found.sorterChanged();
    await pass(HOUR);
    expect([plan.questions.length, finding(found)]).toMatchObject([2, STANDS]);
  });

  it('is still asked when it had no room at first, also after a restart and when T3 is away for a moment', async () => {
    const first = await start(source(busy()));
    plan.now.answer(better);
    await pass();
    [plan.id, plan.full] = ['dana', FULL];
    first.sorterChanged();
    await pass();
    expect(finding(first)).toMatchObject({ state: 'failed', by: 'plan', plan: 'Studio Max', ...FULL });
    first.stop();
    const second = await start(source(busy()));
    expect(finding(second)).toMatchObject({ state: 'failed', by: 'plan', plan: 'Studio Max', ...FULL });
    plan.why = OFF;
    second.noticed();
    await pass(MINUTE);
    expect([plan.questions.length, finding(second)]).toMatchObject([1, { state: 'failed', ...OFF }]);
    [plan.why, plan.full] = [null, null];
    second.noticed();
    await pass(15 * MINUTE);
    expect([plan.questions.length, finding(second)]).toMatchObject([2, { state: 'asking', plan: 'Dana Pro' }]);
  });

  it('is asked nothing when it may sort again what it has sorted', async () => {
    const found = await start(source(busy()));
    plan.now.answer(better);
    await pass(2 * HOUR);
    for (const why of [OFF, null]) {
      plan.why = why;
      found.sorterChanged();
      await pass(2 * HOUR);
      expect([plan.questions.length, finding(found), names(found)]).toMatchObject([1, STANDS, BETTER]);
    }
  });

  it('is stopped when the person takes back that it may sort, and its answer changes nothing', async () => {
    const found = await start(source(busy()));
    plan.why = OFF;
    found.sorterChanged();
    expect([plan.now.signal.aborted, finding(found)]).toMatchObject([true, { state: 'done', by: 'rules', ...OFF }]);
    plan.now.answer(better);
    await pass(HOUR);
    expect([plan.questions.length, names(found)]).toEqual([1, BY_RULES]);
    plan.why = null;
    found.sorterChanged();
    await pass();
    expect([plan.questions.length, finding(found).state]).toEqual([2, 'asking']);
  });
});

describe('without an answer', () => {
  it.each([['a plan that has no room', FULL], ['one that stays silent', SILENT]])('says why at the first time, and the rules\' list stands: %s', async (_who, why) => {
    if (why === FULL) plan.full = why;
    const found = await start(source(busy()));
    if (why !== FULL) plan.now.fail(why);
    await pass();
    expect(finding(found)).toMatchObject({ state: 'done', by: 'rules', plan: null, ...why });
    expect(names(found)).toEqual(BY_RULES);
    found.stop();
    expect(finding(await start(source(busy())))).toMatchObject({ state: 'done', by: 'rules', ...why });
  });

  it('asks again later, and less and less often', async () => {
    await start(source(busy()));
    const times: number[] = [];
    let last = Date.now();
    for (let i = 0; i < 4; i++) {
      plan.now.fail(SILENT);
      const { length } = plan.questions;
      while (plan.questions.length === length) await pass(MINUTE);
      times.push(Math.round((Date.now() - last) / MINUTE));
      last = Date.now();
    }
    expect(times).toEqual([15, 30, 60, 120]);
  });

  it('looks for room every quarter of an hour, since that costs none, and nobody notices', async () => {
    plan.full = FULL;
    const states = new Set<string>();
    const found = await start(source(busy()), { announce: ({ state }) => states.add(state) });
    states.clear();
    for (let quarter = 0; quarter < 20; quarter++) await pass(15 * MINUTE);
    expect([[...states], finding(found)]).toMatchObject([['done'], { by: 'rules', ...FULL }]);
    plan.full = null;
    await pass(15 * MINUTE);
    expect(finding(found).state).toBe('asking');
  });

  it('keeps what the plan said before, and says why only to who asked', async () => {
    const from = source(busy());
    const found = await start(from);
    plan.now.answer(better);
    await pass(HOUR);
    add(from, thread('home', 'Garden shed', { made: 1 }));
    found.noticed();
    await pass(MINUTE);
    plan.now.fail(SILENT);
    await pass();
    const NOW = { ...BETTER, Personal: ['Garden shed', ...BY_RULES.Personal] };
    expect([plan.questions.length, finding(found), names(found), found.answer().unsorted]).toMatchObject([2, STANDS, NOW, 1]);
    plan.full = FULL;
    found.find();
    await pass();
    expect(finding(found)).toMatchObject({ state: 'failed', by: 'plan', plan: 'Studio Max', ...FULL });
    expect(names(found)).toEqual(NOW);
    // It is asked again without another press, and then all is well.
    plan.full = null;
    await pass(15 * MINUTE);
    plan.now.answer(same);
    await pass();
    expect([finding(found), found.answer().unsorted]).toMatchObject([STANDS, 0]);
  });

  it('asks nobody when the person has let no plan sort, and says so', async () => {
    plan.why = OFF;
    const from = source(busy());
    const found = await start(from);
    expect(finding(found)).toMatchObject({ state: 'done', by: 'rules', plan: null, ...OFF });
    plan.why = null;
    found.find();
    await pass();
    plan.now.answer(better);
    await pass();
    // What it sorted stands when they take that back. Nothing waits for a plan then.
    plan.why = OFF;
    add(from, thread('home', 'Garden shed', { made: 1 }));
    found.noticed();
    for (let hour = 0; hour < 3; hour++) await pass(HOUR);
    expect([plan.questions.length, found.answer().unsorted, finding(found)]).toMatchObject([1, 0, STANDS]);
    found.find();
    await pass();
    expect([plan.questions.length, finding(found)]).toMatchObject([1, { state: 'failed', by: 'plan', ...OFF }]);
    await pass(HOUR);
    expect(finding(found)).toMatchObject(STANDS);
  });

  it('does not forget a press when T3 is away for a moment at the next start', async () => {
    const first = await start(source(busy()));
    plan.now.answer(better);
    await pass();
    first.find();
    first.stop();
    plan.why = OFF;
    const from = source(busy());
    const second = await start(from);
    expect([plan.questions.length, finding(second)]).toMatchObject([1, { state: 'failed', by: 'plan', ...OFF }]);
    plan.why = null;
    second.noticed();
    await pass(MINUTE);
    expect([plan.questions.length, finding(second).state]).toEqual([2, 'asking']);
  });

  it('does not forget a press when T3 is away for a moment while the question is made', async () => {
    const found = await start(source(busy()));
    plan.now.answer(better);
    await pass(MINUTE);
    let isReady = () => undefined as void;
    [plan.alone, plan.ready] = [false, new Promise((resolve) => { isReady = resolve; })];
    found.find();
    await pass();
    plan.why = OFF;
    isReady();
    await pass();
    expect([plan.questions.length, finding(found)]).toMatchObject([1, { state: 'failed', by: 'plan', ...OFF }]);
    plan.why = null;
    found.noticed();
    await pass(MINUTE);
    expect([plan.questions.length, finding(found).state]).toEqual([2, 'asking']);
  });

  it('asks by itself as soon as the person no longer tidies by hand', async () => {
    plan.alone = false;
    const found = await start(source(busy()));
    await pass(HOUR);
    plan.alone = true;
    // Every save in Settings is news.
    found.noticed();
    await pass(MINUTE);
    expect(plan.questions).toHaveLength(1);
  });

  it('asks only with a press when the person tidies by hand', async () => {
    plan.alone = false;
    const found = await start(source(busy()));
    for (let hour = 0; hour < 3; hour++) await pass(HOUR);
    expect([plan.questions.length, finding(found)]).toMatchObject([0, { state: 'done', by: 'rules', reason: 'no_answer', note: 'Your plan has not sorted your work yet.' }]);
    found.find();
    await pass();
    plan.now.fail(SILENT);
    for (let hour = 0; hour < 3; hour++) await pass(HOUR);
    expect([plan.questions.length, finding(found)]).toMatchObject([1, { by: 'rules', ...SILENT }]);
  });

  it('asks nothing about an empty list or a hidden group', async () => {
    const from = source(facts({}));
    const found = await start(from);
    expect([plan.questions.length, finding(found)]).toMatchObject([0, { state: 'done', by: null, reason: null, note: null }]);
    from.now(busy());
    found.noticed();
    await pass(MINUTE);
    plan.now.answer(better);
    await pass();
    found.changeGroup(found.answer().groups.find(({ name }) => name === 'Personal')!.id, { hidden: true });
    add(from, thread('home', 'Kitchen', { made: 1 }));
    found.noticed();
    for (let hour = 0; hour < 3; hour++) await pass(HOUR);
    expect([plan.questions.length, found.answer().unsorted, names(found).Personal]).toEqual([1, 0, ['Kitchen', ...BY_RULES.Personal]]);
  });

  it('keeps a group out that the person hides while a question is made, and asks about it once they show it', async () => {
    let isReady = () => undefined as void;
    plan.ready = new Promise((resolve) => { isReady = resolve; });
    const sent = () => plan.questions.map(({ ids }) => ids.sent.groups.map(({ name }) => name));
    const found = await start(source(busy()));
    const { id } = found.answer().groups.find(({ name }) => name === 'Personal')!;
    found.changeGroup(id, { hidden: true });
    isReady();
    await pass();
    expect(plan.questions).toHaveLength(0);
    await pass(MINUTE);
    expect(sent()).toEqual([['Work', 'Contoso', 'Northwind']]);
    plan.now.answer(better);
    await pass(HOUR);
    expect([plan.questions.length, found.answer().unsorted]).toEqual([1, 0]);

    found.changeGroup(id, { hidden: false });
    await pass(MINUTE);
    expect([found.answer().unsorted, sent()[1]]).toEqual([BY_RULES.Personal.length, ['Work', 'Personal', 'Retail', 'Northwind']]);
    plan.now.answer(same);
    await pass();
    expect([found.answer().unsorted, names(found)]).toEqual([0, BETTER]);
  });

  it('counts a row of a group that was hidden as new also when its thread is closed since, and a thread that came to it', async () => {
    const from = source(busy());
    plan.why = OFF;
    const found = await start(from);
    const { id } = found.answer().groups.find(({ name }) => name === 'Personal')!;
    found.changeGroup(id, { hidden: true });
    plan.why = null;
    found.find();
    await pass();
    plan.now.answer(better);
    const { machines: [one] } = from.facts();
    from.now({ machines: [{ ...one, threads: [...one.threads.map((line) => (line.title === 'Lisbon trip' ? { ...line, settled: true } : line)), thread('home', 'Lisbon trip', { id: 'again', made: 1 })] }] });
    await pass(MINUTE);
    found.changeGroup(id, { hidden: false });
    await pass(MINUTE);
    expect([names(found).Personal, found.answer().unsorted]).toEqual([BY_RULES.Personal, 2]);
  });

  it('asks for a press once a group is out that the person hid while the question was made', async () => {
    const found = await start(source(busy()));
    plan.now.answer(better);
    await pass(MINUTE);
    let isReady = () => undefined as void;
    [plan.alone, plan.ready] = [false, new Promise((resolve) => { isReady = resolve; })];
    found.find();
    await pass();
    found.changeGroup(found.answer().groups.find(({ name }) => name === 'Personal')!.id, { hidden: true });
    isReady();
    await pass();
    expect([plan.questions.length, finding(found).state]).toEqual([1, 'reading']);
    await pass(MINUTE);
    expect([plan.questions.length, plan.now.ids.sent.groups.map(({ name }) => name)]).toEqual([2, ['Work', 'Retail', 'Northwind']]);
  });

  it('puts nothing into a hidden group that has nothing in it now, and gives its name to no other one', async () => {
    const from = source(busy());
    const { machines: [one] } = from.facts();
    from.now({ machines: [{ ...one, threads: [...one.threads, ...['Contract', 'Menu'].map((name) => thread('home', `Fabrikam / ${name}`, { made: 1 }))] }] });
    plan.why = OFF;
    const found = await start(from);
    found.changeGroup(found.answer().groups.find(({ name }) => name === 'Fabrikam')!.id, { hidden: true });
    from.now({ machines: [one] });
    plan.why = null;
    found.find();
    await pass();
    expect(plan.now.ids.sent.groups.map(({ name }) => name)).toEqual(['Work', 'Personal', 'Contoso', 'Northwind']);
    plan.now.answer((all) => but(all, [{ name: 'Online shop', group: 'N1', has: [all.row('Shop')] }], [{ id: 'N1', name: 'Fabrikam' }, { id: all.group('Northwind'), name: 'Fabrikam' }]));
    await pass();
    expect([finding(found), names(found)]).toMatchObject([STANDS, { ...BY_RULES, Contoso: ['Newsletter', 'Online shop'] }]);
  });

  it('says how much is new also while the next look is under way', async () => {
    const from = source(busy());
    const found = await start(from);
    plan.now.answer(better);
    await pass();
    add(from, thread('home', 'Garden shed', { made: 1 }));
    found.noticed();
    await pass(MINUTE);
    add(from, thread('home', 'Choir', { made: 1 }));
    found.noticed();
    // Others have their turn after each step of the look.
    let clock = 0;
    const now = vi.spyOn(performance, 'now').mockImplementation(() => (clock += 100));
    await vi.advanceTimersByTimeAsync(MINUTE);
    const counts = new Set<number>();
    for (let turn = 0; turn < 500; turn++) {
      counts.add(found.answer().unsorted);
      await new Promise((resolve) => setImmediate(resolve));
    }
    now.mockRestore();
    expect([...counts]).toEqual([1, 2]);
  });

  it('sends nothing a second time that the person hid since, and asks about the rest', async () => {
    const found = await start(source(busy()));
    found.changeGroup(found.answer().groups.find(({ name }) => name === 'Personal')!.id, { hidden: true });
    await pass(MINUTE);
    expect(plan.questions).toHaveLength(1);
    // The answer could not be read, and the question may not go out again.
    plan.now.fail(SILENT);
    await pass();
    expect([plan.questions.length, plan.now.ids.sent.groups.map(({ name }) => name)]).toEqual([2, ['Work', 'Contoso', 'Northwind']]);
  });

  it('goes on with the rules when an answer from before cannot be read any more, and asks anew with a press', async () => {
    store.db.exec(`CREATE TABLE IF NOT EXISTS work_plan (id INTEGER PRIMARY KEY CHECK (id = 1), planning TEXT NOT NULL)`);
    store.db.prepare('INSERT INTO work_plan VALUES (1, ?)').run(JSON.stringify({ version: 1, last: { groups: [], workstreams: [{ name: 'Billing' }], said: {}, unsent: [] }, plan: 'Studio Max', planId: 'studio', failure: null, isDue: false, askedAt: 0, fails: 0 }));
    const found = await start(source(busy()));
    expect([warn.mock.calls.length, names(found), finding(found)]).toMatchObject([1, BY_RULES, { state: 'done', by: 'rules', reason: 'no_answer', note: `Something went wrong while ${BRAND.name} sorted your work.` }]);
    // What stood in a group that the person hid could stand in another one now, and would go out.
    for (let hour = 0; hour < 25; hour++) await pass(HOUR);
    expect(plan.questions).toHaveLength(0);
    found.find();
    await pass();
    plan.now.answer(better);
    await pass();
    expect([finding(found), names(found)]).toMatchObject([STANDS, BETTER]);
  });
});
