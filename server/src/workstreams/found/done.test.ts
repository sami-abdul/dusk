import { foundWorkstreamDetailSchema, workstreamsAnswerSchema, workstreamsChangedSchema } from '@dusk/shared/schemas';
import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { finishedRun, minute, ORDER, REPORT, wrote } from '../../__tests__/finished-run.js';
import { ask, busy, NOW, source, thread } from '../../__tests__/made-up-work.js';
import { STARTING_WORKSPACES } from '../../config.js';
import { Store } from '../../db.js';
import type { LastWords, MachineWords } from '../../t3-host/aggregator.js';
import type { WorkstreamsChanged } from '../../types.js';
import { Finished } from '../finished/finished.js';
import { registerFoundWorkstreamsRoutes } from './routes.js';
import { FoundWorkstreams } from './service.js';
import type { OpenAsk } from './standing.js';

/*
 * A workstream whose agent has finished something: how its row stands, "Looks good" with Undo, and the number for the sidebar.
 * In `finished/finished.test.ts` is what counts as finished.
 */

let store: Store;
let stops: (() => unknown)[];
beforeEach(() => {
  // One that is in the past, so that the reports of `finished-run.ts` are.
  vi.useFakeTimers({ toFake: ['Date'], now: NOW + 3_600_000 });
  store = new Store(':memory:');
  stops = [];
});
afterEach(async () => {
  vi.useRealTimers();
  for (const stop of stops.reverse()) await stop();
});

/** A thread whose agent said that it is done, ten minutes after it was asked to. */
const done = (id: string, at = 10): LastWords => ({
  id, title: 'Whatever it is called', said: { id: 'report', at: minute(at), isDone: true }, wroteAt: Date.parse(minute(0)), undone: { after: Infinity, until: -Infinity }, isSnoozed: false, isRunning: false,
});
const WHAT = 'The start page loads twice as fast now.';
/** What T3 answers for each of them. */
const endings = (machines: () => MachineWords[]) => async (_machine: string, id: string) => {
  const { said } = machines().flatMap(({ threads }) => threads).find((one) => one.id === id)!;
  return finishedRun({ messages: [ORDER, { ...wrote('report', 'assistant', REPORT, 0), createdAt: said!.at, updatedAt: said!.at }] });
};

async function start(threads: LastWords[], { from = source(busy()) } = {}) {
  const studio: MachineWords = { environmentId: 'Studio', label: 'Studio', state: 'read', arrived: true, threads };
  const events = { told: 0, counted: [] as number[] };
  const finished = new Finished({
    store, here: () => 'Laptop', changed: () => {}, threads: { lastWords: () => [studio], openAsks: () => [], ending: endings(() => [studio]) },
  });
  const found: FoundWorkstreams = new FoundWorkstreams({
    store, config: { workspaces: STARTING_WORKSPACES }, machines: () => [], source: from, finished,
    tools: { held: () => ({ configured: [], unavailable: [], workstreams: [], syncedAt: null }), read: async () => undefined },
    announce: () => { events.told++; }, counted: () => { events.counted.push(found.done); },
  });
  const app = Fastify();
  registerFoundWorkstreamsRoutes(app, found);
  stops.push(() => found.stop(), () => app.close());
  /** Looks for finished work and for workstreams, as on any news of a machine. */
  const look = async () => {
    finished.look();
    await new Promise((resolve) => setImmediate(resolve));
    found.find();
    await vi.waitFor(() => expect(found.answer().finding.state).toMatch(/done|failed/));
  };
  await look();
  const row = (name: string) => found.answer().workstreams.find((one) => one.name === name)!;
  const send = async (url: string, payload: object = {}, status = 200) => {
    const res = await app.inject({ method: 'POST', url: `/api/workstreams${url}`, payload });
    expect(res.statusCode).toBe(status);
    return status === 200 ? workstreamsChangedSchema.strict().parse(res.json()) : res.json();
  };
  const seen = (id: string): Promise<WorkstreamsChanged> => send(`/finished/${id}/seen`);
  return { app, events, finished, found, look, row, seen, send, studio };
}

describe('a workstream with finished work', () => {
  it('stands as Done with what is finished, behind what needs the person and before all that moves', async () => {
    const { found, row } = await start([done('shop'), done('billing', 20), done('elsewhere')], {
      from: source(busy(), { asks: () => [ask('card-1', 'Studio:billing', 'Which tax rate?')] }),
    });
    const all = workstreamsAnswerSchema.strict().parse(found.answer()).workstreams;
    expect(all.map(({ name, standing }) => [name, standing]).slice(0, 3)).toEqual([['Billing', 'needs_you'], ['Shop', 'done'], [expect.any(String), 'moving']]);
    // The dot in the sidebar leads to the tab "Done", and Billing stands under another one.
    expect(found.done).toBe(1);
    expect(row('Shop')).toMatchObject({ status: WHAT, waitsOn: [], finished: [{ threadId: '@Studio/shop', machine: 'Studio', at: minute(10), by: 'rule' }] });
    // What it asks comes first, and what is finished stands behind it.
    expect(row('Billing')).toMatchObject({ status: 'One question waits for you.', finished: [{ at: minute(20) }] });
    expect(row('Patient app')).toMatchObject({ standing: 'moving', finished: [] });
  });

  it('is Done beside a question for a later day, and counts as that', async () => {
    let day = '2026-12-26';
    const { found, row } = await start([done('shop')], { from: source(busy(), { asks: () => [ask('card-1', 'Studio:shop', 'Which colour?', { day })] }) });
    expect(row('Shop')).toMatchObject({ standing: 'done', apart: 'done', status: WHAT, asks: 1, nextNeeded: { what: 'Which colour?', day } });
    expect(found.done).toBe(1);
    day = '2026-12-24';
    found.noticed();
    expect(row('Shop')).toMatchObject({ standing: 'needs_you', apart: 'done', status: 'One question waits for you.', finished: [{ what: WHAT }] });
    expect(found.done).toBe(0);
  });

  it('is Done while other agents are at work there, and the newest piece says of what', async () => {
    const life = busy();
    const [studio, laptop] = life.machines;
    const busyShop = [...studio.threads, thread('sa', 'Checkout step z', { by: 'agent', from: 'Studio:shop', running: true }), thread('sw', 'Contoso / Shop', { id: 'shop-2' })];
    const { found, row } = await start([done('shop'), done('shop-2', 30)], { from: source({ ...life, machines: [{ ...studio, threads: busyShop }, laptop] }) });
    expect(row('Shop')).toMatchObject({ standing: 'done', finished: [{ threadId: '@Studio/shop-2', at: minute(30) }, { threadId: '@Studio/shop', at: minute(10) }] });
    expect(found.done).toBe(1);
  });

  it('has the whole report in the detail, and what was finished before', async () => {
    const { finished, look, row, app, seen, studio } = await start([done('shop')]);
    const detail = async () => foundWorkstreamDetailSchema.strict().parse((await app.inject(`/api/workstreams/${row('Shop').id}`)).json());
    expect(await detail()).toMatchObject({ standing: 'done', finished: [{ what: WHAT, report: REPORT }], finishedBefore: [] });
    await seen(finished.standing()[0].piece.id);
    expect(await detail()).toMatchObject({ finished: [], finishedBefore: [{ what: WHAT, at: minute(10) }] });
    studio.threads = [];
    await look();
    expect(await detail()).toMatchObject({ standing: 'moving', finished: [], finishedBefore: [{ what: WHAT }] });
  });

  /** Dusk begins anew with what it stored, before any machine answered. */
  const restart = (asks: OpenAsk[] = []) => {
    const words: MachineWords = { environmentId: 'Studio', label: 'Studio', state: 'sending', arrived: false, threads: [] };
    const finished = new Finished({ store, here: () => 'Laptop', changed: () => {}, threads: { lastWords: () => [words], openAsks: () => [], ending: endings(() => [words]) } });
    const found = new FoundWorkstreams({
      store, config: { workspaces: STARTING_WORKSPACES }, machines: () => [], source: source({}, { isRead: () => false, asks: () => asks }), finished,
      tools: { held: () => ({ configured: [], unavailable: [], workstreams: [], syncedAt: null }), read: async () => undefined },
    });
    stops.push(() => found.stop());
    return { found, finished };
  };

  it('is there again right after a restart, before any machine answered', async () => {
    await start([done('shop')]);
    const { found, finished } = restart();
    expect(found.look().workstreams.find(({ name }) => name === 'Shop')).toMatchObject({ standing: 'done', status: WHAT });
    finished.see(finished.standing()[0].piece.id);
    // The row was kept as it stands without that, so nothing of it is left behind.
    expect(found.answer().workstreams.find(({ name }) => name === 'Shop')).toMatchObject({ standing: 'moving', status: 'Three tasks are open.', finished: [] });
  });

  it('goes behind a question that came just before a restart', async () => {
    await start([done('shop')]);
    expect(restart([ask('card-1', 'Studio:shop', 'Which colour?')]).found.look().workstreams.find(({ name }) => name === 'Shop')).toMatchObject({
      standing: 'needs_you', status: 'One question waits for you.', asks: 1, askCards: ['card-1'], next: { text: 'Answer: Which colour?' }, counts: { tasks: 3 }, finished: [{ what: WHAT }],
    });
  });
});

describe('"Looks good"', () => {
  it('takes the piece off the row, tells every window, and Undo brings it back', async () => {
    const { events, finished, row, seen, send } = await start([done('shop')]);
    const [{ piece: { id } }] = finished.standing();
    const before = events.told;
    const answer = await seen(id);
    expect(answer.workstreams.find(({ name }) => name === 'Shop')).toMatchObject({ standing: 'moving', finished: [] });
    expect([answer.undo, events.told > before]).toEqual([expect.any(String), true]);
    // The answer got lost, so the page sends the same again.
    expect(await seen(id)).toMatchObject({ undo: answer.undo });
    const back = await send('/undo', { undo: answer.undo });
    expect(back.workstreams.find(({ name }: { name: string }) => name === 'Shop')).toMatchObject({ standing: 'done', status: WHAT });
    await send('/undo', { undo: answer.undo }, 404);
    expect((await seen(id)).undo).not.toBe(answer.undo);
    expect(row('Shop').standing).toBe('moving');
  });

  it('answers with the list for a piece that is over or that nobody knows, and leaves the last change to be taken back', async () => {
    const { finished, row, seen, send } = await start([done('shop'), done('billing')]);
    const idOf = (ref: string) => finished.standing().find((one) => one.ref === ref)!.piece.id;
    const [shop, billing] = [idOf('Studio:shop'), idOf('Studio:billing')];
    finished.end(billing);
    const { undo } = await seen(shop);
    for (const id of [billing, 'done_unknown']) expect(await seen(id)).not.toHaveProperty('undo');
    await send('/undo', { undo });
    expect([row('Shop').standing, row('Billing').finished]).toEqual(['done', []]);
  });

  it('brings nothing back that is over by the time it is taken back', async () => {
    const { finished, row, seen, send, studio } = await start([done('shop')]);
    const { undo } = await seen(finished.standing()[0].piece.id);
    studio.threads = [{ ...done('shop'), wroteAt: Date.parse(minute(20)) }];
    await send('/undo', { undo });
    expect(row('Shop')).toMatchObject({ standing: 'moving', finished: [] });
  });
});

describe('the number for the sidebar', () => {
  it('counts workstreams, not pieces, and none in a group that the person hid', async () => {
    const { events, finished, found, row, seen, send } = await start([done('shop'), done('billing')]);
    expect([found.done, events.counted]).toEqual([2, [2]]);
    const { groupId } = row('Shop');
    found.changeGroup(groupId, { hidden: true });
    expect(events.counted).toEqual([2, 1]);
    found.changeGroup(groupId, { hidden: false });
    const { undo } = await seen(finished.standing()[0].piece.id);
    expect(events.counted).toEqual([2, 1, 2, 1]);
    await send('/undo', { undo });
    expect([found.done, events.counted]).toEqual([2, [2, 1, 2, 1, 2]]);
  });

  it('does not count one that is in no workstream', async () => {
    const { events, finished, found } = await start([done('elsewhere')]);
    expect([finished.standing().length, found.done, events.counted]).toEqual([1, 0, []]);
  });
});
