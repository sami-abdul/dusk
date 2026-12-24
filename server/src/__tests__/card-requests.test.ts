import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { InboxCard } from '@dusk/shared/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CardReading, ReadCardWords } from '../requests/card-order.js';
import { CardOrders } from '../requests/orders.js';
import { CardRequests } from '../requests/service.js';
import { startIds } from '../t3-host/reply-ids.js';
import { accountsBench, type AccountsBench } from './fakes/bench.js';
import { make, slackTs } from './fakes/services.js';
import { ask as NEEDS_YOU, catalog, networks, row, standInT3, type StandIn } from './stand-in-t3.js';
import { LAUNCH, SHELL, type AgentStep } from './t3-contract.js';

/*
 * What a person types on a card that no thread waits behind, such as due tasks, goes to an agent. The T3 of each machine
 * and the tools are made up, and answer as the real ones do.
 */

const cleanup: (() => void | Promise<void>)[] = [];
let net: ReturnType<typeof networks>;
let bench: AccountsBench;
beforeEach(() => { net = networks(cleanup); });
afterEach(async () => {
  await bench?.close();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  for (const f of cleanup.splice(0).reverse()) await f();
});
const PATIENT = { timeout: 5000 };
const ORDER = 'Close the first one and move the rest to today.';

const address = (id: string) => `https://${id}.example.ts.net`;
/** A machine with a T3, called as its ID with a capital letter. Nobody waits for anything there. */
async function machine(id: string): Promise<StandIn> {
  const t3 = await standInT3(id, cleanup);
  t3.state.messages = [];
  t3.state.label = id[0].toUpperCase() + id.slice(1);
  await net.lead(address(id), t3);
  return t3;
}

const ask = async (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) => {
  const res = await bench.app.inject({ method, url, payload });
  return { status: res.statusCode, ...res.json() };
};
const online = (t3: StandIn) => vi.waitFor(async () => {
  await ask('POST', '/api/environments/probe-all');
  expect((await ask('GET', '/api/environments')).environments.find((one: { id: string }) => one.id === t3.id)?.status).toBe('online');
}, PATIENT);

/** Dusk on Laptop with this many due tasks of Linear on one card, connected to these machines. `readCardWords` is the picked plan. */
async function dusk(machines: StandIn[], due = 2, readCardWords?: ReadCardWords) {
  const data = mkdtempSync(path.join(os.tmpdir(), 'card-requests-'));
  cleanup.push(() => rmSync(data, { recursive: true, force: true }));
  writeFileSync(path.join(data, 'environment-id'), 'laptop');
  bench = await accountsBench({ readCardWords, configOverride: { t3EnvironmentId: 'laptop', t3DataDir: data } });
  for (let n = 1; n <= due; n++) bench.services.linear.mine.push(make.linearIssue(n));
  if (due) await bench.connect('linear');
  await bench.tick();
  for (const t3 of machines) {
    const here = t3.id === 'laptop';
    if (here) writeFileSync(path.join(data, 'server-runtime.json'), JSON.stringify({ port: t3.port }));
    // An address on this computer has to say that it is meant for it.
    const to = here ? { url: t3.origin, environmentId: t3.id } : { url: address(t3.id) };
    expect(await ask('POST', '/api/environments/pair', { mode: 'direct', ...to, code: t3.code })).toMatchObject({ status: 200 });
    await online(t3);
  }
}

/** The open cards, as a page gets them. */
const cards = () => bench.sync.buildSnapshot().cards.filter(({ status }) => status === 'open');
/** The card of due tasks. */
const card = (): InboxCard => cards().find(({ kind }) => kind === 'tracker_triage')!;
/**
 * What a person types on a card, as the page sends it: to what the agent of the card asks, if anything, and else to the
 * card. The same `press` is the same Send.
 */
const send = (message = ORDER, { press = randomUUID() as string, on = card(), ...more }: { press?: string; on?: InboxCard; [field: string]: unknown } = {}) => {
  const { id, askMessageId } = on.request?.ask ?? on;
  return ask('POST', `/api/cards/${encodeURIComponent(id)}/reply`, {
    message, clientRequestId: press, expectedAskMessageId: askMessageId, tasks: on.metadata.trackerItemIds, ...(on.start && { start: on.start }), ...more,
  });
};
/** What the agent of a press will do with the words that it starts with. */
const script = (t3: StandIn, press: string, steps: AgentStep[], words = ORDER) => t3.script(startIds(t3.id, 'project-1', press, words).threadId, steps);
const launches = (t3: StandIn) => t3.state.calls.filter((tag) => tag === LAUNCH).length;
const firstWords = (t3: StandIn, at = 0): string => t3.state.started[at].initialMessage.text;
const said = (t3: StandIn) => t3.state.sent.map((one) => one.text);
/** Waits until the card says that its agent stands like this. */
const stands = (state: string) => vi.waitFor(() => expect(card().request?.state).toBe(state), PATIENT);

describe('Words on a card of due tasks', () => {
  it('start an agent with them, and the card is the one of its thread from then on', async () => {
    const laptop = await machine('laptop');
    await dusk([laptop]);
    expect(card()).toMatchObject({ threadId: null, start: { environmentId: 'laptop', projectId: 'project-1' } });
    const { snapshot, ...sent } = await send();
    const [made] = laptop.state.started;
    expect(sent).toMatchObject({ status: 200, ok: true, keptOpen: true, dispatchedMessage: ORDER, messageId: made.initialMessage.messageId });
    expect(made).toMatchObject({ projectId: 'project-1', title: ORDER, modelSelection: { instanceId: 'provider', model: 'model-1' },
      runtimeMode: 'full-access', workspaceStrategy: { type: 'root' } });
    expect(firstWords(laptop).startsWith(`${ORDER}\n\n---\n`)).toBe(true);
    for (const n of [1, 2]) expect(firstWords(laptop)).toContain(`{"key":"NOR-${n}","title":"Issue ${n}","state":"Todo","due":"2020-01-01","overdue":true`);
    const shown = (snapshot.cards as InboxCard[]).find(({ kind }) => kind === 'tracker_triage')!;
    expect(shown.request).toMatchObject({ words: ORDER, machine: 'Laptop', project: 'website', messageId: made.initialMessage.messageId });
    await stands('working');
    expect(card()).toMatchObject({ status: 'open', threadLink: `t3-thread://v2/laptop/${made.threadId}`, threadId: `@laptop/${made.threadId}`, askMessageId: null });
    expect(card().start).toBeUndefined();
    // The card in the store keeps no thread, so nothing that closes asks closes a list of tasks.
    expect(bench.store.getCardById(card().id)).toMatchObject({ status: 'open', threadId: null });
    expect(bench.store.listRecentAudit().filter(({ action }) => action === 'start_workstream').map(({ summary, detail }) => [summary, detail]))
      .toEqual([['Started a thread in website on Laptop', ORDER]]);
  });

  it('go to the first linked machine that starts threads when this computer does not', async () => {
    const [laptop, studio] = [await machine('laptop'), await machine('studio')];
    await dusk([studio]);
    expect(card().start).toEqual({ environmentId: 'studio', projectId: 'project-1' });
    expect((await send()).status).toBe(200);
    await stands('working');
    expect([launches(laptop), launches(studio)]).toEqual([0, 1]);
    expect(card()).toMatchObject({ threadId: `@studio/${studio.state.started[0].threadId}`, request: { machine: 'Studio' },
      metadata: { environment: { environmentId: 'studio', environmentName: 'Studio' } } });
  });

  it('start with the plan that the person picked, in the project that they picked', async () => {
    const studio = await machine('studio');
    studio.state.plans = [catalog, { ...catalog, instanceId: 'work', models: [{ slug: 'big', name: 'Big', isCustom: false }] }];
    studio.project({ id: 'garden', title: 'Garden shop', workspaceRoot: '/work/garden' });
    await dusk([studio]);
    // Two projects and no thread that says which one.
    expect(card().start).toEqual({ environmentId: 'studio', projectId: null });
    expect((await send(ORDER, { start: { environmentId: 'studio', projectId: 'garden', plan: { provider: 'work', model: 'big' } } })).status).toBe(200);
    expect(studio.state.started[0]).toMatchObject({ projectId: 'garden', modelSelection: { instanceId: 'work', model: 'big' } });
    expect(card().request?.project).toBe('Garden shop');
  });

  it('start with the plan picked for tidying where that can start a thread, with no more rights than T3 gives', async () => {
    const [laptop, studio] = [await machine('laptop'), await machine('studio')];
    const effort = { id: 'effort', label: 'Effort', type: 'select', options: [{ id: 'low', label: 'Low' }, { id: 'medium', label: 'Medium', isDefault: true }] };
    const tidy = { ...catalog, instanceId: 'tidy', driver: 'claudeAgent', displayName: 'Tidy',
      models: [{ slug: 'big', name: 'Big', isCustom: false, capabilities: { optionDescriptors: [effort] } }] };
    laptop.state.plans = [catalog, tidy];
    studio.state.plans = [catalog, { ...tidy, enabled: false }];
    laptop.set({ defaultRuntimeMode: 'auto-accept-edits' });
    await dusk([laptop, studio]);
    // Nobody picked one yet, so T3 picks as for any new thread.
    expect(bench.sync.buildSnapshot().cardPlans).toEqual({});
    expect((await ask('PATCH', '/api/automation/settings', { provider: 'tidy', model: 'big', effort: 'low', profile: 'laptop' })).status).toBe(200);
    const { cardPlans } = bench.sync.buildSnapshot();
    expect(cardPlans).toEqual({ laptop: { provider: 'tidy', model: 'big', options: { effort: 'low' } } });
    expect((await send(ORDER, { start: { ...card().start, plan: cardPlans!.laptop } })).status).toBe(200);
    expect(laptop.state.started[0]).toMatchObject({ runtimeMode: 'auto-accept-edits',
      modelSelection: { instanceId: 'tidy', model: 'big', options: [{ id: 'effort', value: 'low' }] } });
  });

  it('say so where no machine starts threads, and nothing goes out', async () => {
    await dusk([]);
    expect(card().start).toBeNull();
    expect(await send()).toMatchObject({ status: 409, dispatchFailedBeforeDelivery: true });
    expect(card().request).toBeUndefined();
  });

  it('have the tasks read again when the agent stops, and the card closes by itself once none is due', async () => {
    const studio = await machine('studio');
    await dusk([studio]);
    const press = randomUUID();
    script(studio, press, [{ command: 'linear' }, { wait: 300 }, { say: 'NOR-1: Todo to Done.\nNOR-2: due 1 January 2020 to today.' }]);
    await send(ORDER, { press });
    await stands('working');
    const { id } = card();
    // The agent closes one at the tool. The other stays due.
    bench.services.linear.mine.shift();
    await vi.waitFor(() => expect(bench.store.getCardById(id)?.metadata.trackerItemIds).toEqual(['linear:linear-issue-2']), PATIENT);
    await stands('answered');
    bench.services.linear.mine.length = 0;
    studio.script(studio.state.started[0].threadId, [{ wait: 100 }, { say: 'NOR-2: Todo to Done.' }]);
    expect((await send('Close that one too.')).status).toBe(200);
    await vi.waitFor(() => expect(bench.store.getCardById(id)).toMatchObject({ status: 'done', resolutionNote: 'all_due_items_cleared' }), PATIENT);
    expect(bench.sync.buildSnapshot().cards.find((one) => one.id === id)).toMatchObject({ status: 'done', request: { words: ORDER, state: 'answered' } });
  });

  it('are answered in the card, and more words go to the same thread', async () => {
    const laptop = await machine('laptop');
    await dusk([laptop]);
    const press = randomUUID();
    script(laptop, press, [{ say: 'Which one is the first?' }]);
    await send(ORDER, { press });
    await stands('answered');
    expect(await send('NOR-1.')).toMatchObject({ status: 200, keptOpen: true, dispatchedMessage: 'NOR-1.' });
    expect(said(laptop)).toEqual(['NOR-1.']);
    expect(laptop.state.sent[0].threadId).toBe(laptop.state.started[0].threadId);
    await stands('working');
    expect(launches(laptop)).toBe(1);
    expect(card().request).toMatchObject({ words: ORDER });
  });

  it('go with the tasks that came to the card since, once', async () => {
    const laptop = await machine('laptop');
    await dusk([laptop]);
    const press = randomUUID();
    script(laptop, press, [{ say: 'Done.' }]);
    await send(ORDER, { press });
    await stands('answered');
    bench.services.linear.mine.push(make.linearIssue(3, { title: 'Late one' }));
    await bench.tick();
    // Its page was open before the third came, so the person means the two that they saw.
    await send('Thanks.', { tasks: ['linear:linear-issue-1', 'linear:linear-issue-2'] });
    await send('That one too.');
    await send('Good.');
    expect(said(laptop)).toEqual(['Thanks.', expect.stringMatching(/^That one too\.\n\n---\n[\s\S]*"key":"NOR-3","title":"Late one"/), 'Good.']);
  });
});

describe('What the agent of a card asks', () => {
  /** An agent on Studio that asks for something once it has read the words. */
  async function asks(text = NEEDS_YOU.text) {
    const studio = await machine('studio');
    await dusk([studio]);
    const press = randomUUID();
    script(studio, press, [{ say: text }]);
    await send(ORDER, { press });
    return studio;
  }

  it('stands in that card and nowhere else', async () => {
    await asks();
    await stands('asks');
    const { counts } = bench.sync.buildSnapshot();
    expect(cards()).toHaveLength(1);
    expect(counts.needsYou).toBe(1);
    const { request, askMessageId } = card();
    expect(request?.ask).toMatchObject({ status: 'open', kind: 'decision', askMessageId, items: [{ ask: expect.stringContaining('Pick a colour') }] });
    // It has a card of its own in the store, whose buttons work.
    expect(bench.store.getCardById(request!.ask!.id)).toMatchObject({ status: 'open' });
  });

  it('is answered with words on the card, once', async () => {
    const studio = await asks();
    await stands('asks');
    const on = card();
    const press = randomUUID();
    expect((await send('Blue.', { press, on })).status).toBe(200);
    // The first answer got lost, so the page tries again, and T3 lists the agent at work by now.
    expect((await send('Blue.', { press, on })).status).toBe(200);
    expect(said(studio)).toEqual(['Blue.']);
    expect(bench.store.getCardById(on.request!.ask!.id)).toMatchObject({ status: 'done', resolutionNote: 'Blue.' });
    expect(card().request?.ask).toBeUndefined();
    await stands('working');
  });

  it('is not answered with words for another ask', async () => {
    const studio = await asks();
    await stands('asks');
    const before = card();
    // This page has not heard yet that the agent asks something.
    expect(await send('Leave the first one.', { on: { ...before, askMessageId: null, request: undefined } }))
      .toMatchObject({ status: 409, dispatchFailedBeforeDelivery: true });
    const updatedAt = '2026-01-02T00:00:00.000Z';
    studio.update(SHELL, { kind: 'thread.updated', thread: { ...row, id: studio.state.started[0].threadId, title: ORDER, latestRunId: 'next-run', updatedAt,
      latestVisibleMessage: { id: 'next-ask', role: 'assistant', updatedAt, text: 'NEEDS YOU\nNeeds operator: Pick a size\nDefault: wait' } } });
    await vi.waitFor(() => expect(card().request?.ask?.askMessageId).toBe('next-ask'), PATIENT);
    expect(await send('Blue.', { on: before })).toMatchObject({ status: 409, dispatchFailedBeforeDelivery: true });
    expect(said(studio)).toEqual([]);
    expect((await send('Large.')).status).toBe(200);
    expect(said(studio)).toEqual(['Large.']);
  });

  it('keeps a card of its own when words do not answer it', async () => {
    await asks('NEEDS YOU\nNeeds operator: Sign in to Linear here: https://linear.app/login\nDefault: wait');
    await vi.waitFor(() => expect(cards().map(({ kind }) => kind).sort()).toEqual(['auth_grant', 'tracker_triage']), PATIENT);
    expect(card().request?.ask).toBeUndefined();
  });
});

describe('One press on a card starts one agent', () => {
  it.each(['answer', 'command'] as const)('when the %s gets lost and the page tries again, with the words of the first try', async (loses) => {
    const studio = await machine('studio');
    await dusk([studio]);
    const press = randomUUID();
    const before = card();
    studio.state.loses = loses;
    const lost = await send(ORDER, { press });
    expect(lost).toMatchObject({ status: 503, repeat: true, mayHaveArrived: true });
    expect(lost.dispatchFailedBeforeDelivery).toBeUndefined();
    // Nobody knows yet, so the card stays with this request and says that it starts.
    expect(card()).toMatchObject({ request: { words: ORDER } });
    bench.services.linear.mine.push(make.linearIssue(3));
    await bench.tick();
    await online(studio);
    expect(await send(ORDER, { press, on: before })).toMatchObject({ status: 200, messageId: studio.state.started[0].initialMessage.messageId });
    // And once more, as a second window would.
    expect((await send(ORDER, { press, on: before })).status).toBe(200);
    expect(studio.state.started).toHaveLength(1);
    expect(firstWords(studio)).not.toContain('NOR-3');
    await stands('working');
  });

  it('when it goes out twice at once', async () => {
    const studio = await machine('studio');
    await dusk([studio]);
    const press = randomUUID();
    const both = await Promise.all([send(ORDER, { press }), send(ORDER, { press })]);
    expect(both.map(({ status }) => status).sort()).toEqual([200, 409]);
    expect(both.find(({ status }) => status === 409)).toMatchObject({ repeat: true });
    expect((await send(ORDER, { press })).status).toBe(200);
    expect(launches(studio)).toBe(1);
  });

  it('also when Dusk was restarted in between', async () => {
    const studio = await machine('studio');
    await dusk([studio]);
    const press = randomUUID();
    const before = card();
    studio.state.loses = 'answer';
    expect((await send(ORDER, { press })).mayHaveArrived).toBe(true);
    await bench.restart();
    await online(studio);
    expect((await send(ORDER, { press, on: before })).status).toBe(200);
    expect(studio.state.started).toHaveLength(1);
    await bench.restart();
    await online(studio);
    // T3 has confirmed it, so nothing goes out for it any more.
    expect((await send(ORDER, { press, on: before })).status).toBe(200);
    expect(launches(studio)).toBe(2);
    await stands('working');
  });

  it('and none after a refusal, which leaves the card as it was and the press free', async () => {
    const studio = await machine('studio');
    await dusk([studio]);
    const press = randomUUID();
    const start = { ...card().start!, plan: { provider: 'gone', model: 'big' } };
    expect(await send(ORDER, { press, start })).toMatchObject({ status: 400, dispatchFailedBeforeDelivery: true,
      error: 'Studio no longer has the plan or the model you picked. Pick another one.' });
    expect(card()).toMatchObject({ threadId: null, start: { environmentId: 'studio' } });
    expect((await send(ORDER, { press })).status).toBe(200);
    expect(studio.state.started).toHaveLength(1);
  });

  it('and other words wait until it is known whether the first ones arrived', async () => {
    const studio = await machine('studio');
    await dusk([studio]);
    const before = card();
    studio.state.loses = 'answer';
    await send();
    net.shut(address('studio'));
    expect(await send('Leave the first one.', { on: before })).toMatchObject({ status: 503, repeat: true, dispatchFailedBeforeDelivery: true });
    net.open(address('studio'));
    await online(studio);
    await stands('working');
    // T3 lists the thread now, so they are the next words in it.
    expect((await send('Leave the first one.')).status).toBe(200);
    expect([studio.state.started.length, said(studio)]).toEqual([1, ['Leave the first one.']]);
  });

  it('and other words from a second window go to the agent that the first ones started', async () => {
    const studio = await machine('studio');
    await dusk([studio]);
    const before = card();
    await send();
    expect((await send('And tell me which.', { on: before })).status).toBe(200);
    expect([studio.state.started.length, said(studio)]).toEqual([1, ['And tell me which.']]);
  });
});

describe('A card with an agent', () => {
  it('is free again once T3 has no such thread any more, and starts the next one in the same place', async () => {
    const studio = await machine('studio');
    studio.project({ id: 'garden', title: 'Garden shop', workspaceRoot: '/work/garden' });
    await dusk([studio]);
    await send(ORDER, { start: { environmentId: 'studio', projectId: 'garden' } });
    await stands('working');
    const working = card();
    studio.update(SHELL, { kind: 'thread.removed', threadId: studio.state.started[0].threadId });
    await vi.waitFor(() => expect(card()).toMatchObject({ threadId: null, start: { environmentId: 'studio' } }), PATIENT);
    expect(card().request).toBeUndefined();
    // This page still shows the old thread and names no place.
    expect((await send('Do it all the same.', { on: working })).status).toBe(200);
    expect(studio.state.started.map(({ projectId }) => projectId)).toEqual(['garden', 'garden']);
    expect(card().request?.words).toBe('Do it all the same.');
  });

  it('says that its machine is away, and what is typed waits', async () => {
    const studio = await machine('studio');
    await dusk([studio]);
    await send();
    await stands('working');
    studio.state.hangsUp = true;
    studio.drop();
    await stands('away');
    expect(await send('How far are you?')).toMatchObject({ status: 503, repeat: true, dispatchFailedBeforeDelivery: true });
    studio.state.hangsUp = false;
    await online(studio);
    expect((await send('How far are you?')).status).toBe(200);
    expect(said(studio)).toEqual(['How far are you?']);
  });

  it('that works past midnight goes on with the card of the next day', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 23, 23, 40) });
    const studio = await machine('studio');
    await dusk([studio]);
    const press = randomUUID();
    await send(ORDER, { press });
    await stands('working');
    const before = card();
    vi.setSystemTime(new Date(2026, 11, 24, 0, 20));
    await bench.tick();
    await vi.waitFor(() => expect(card()).toMatchObject({ request: { words: ORDER } }), PATIENT);
    expect(card().id).not.toBe(before.id);
    expect(bench.store.getCardById(before.id)?.status).toBe('done');
    // A page that was open since then tries the same press again.
    expect((await send(ORDER, { press, on: before })).status).toBe(200);
    expect(launches(studio)).toBe(1);
  });

  it('tells it nothing of the tasks in a hidden group', async () => {
    await dusk([]);
    const { store } = bench;
    const requests = new CardRequests({ store, config: { t3EnvironmentId: 'laptop' }, hiddenGroups: () => new Set(['home']), threadsFor: () => [],
      plansFor: () => ({}), readsWords: () => false, readsHistory: () => false, checkAgain: async () => {}, machines: { starters: () => [], startsIn: () => null, startedThread: () => null, workLists: () => [] } });
    const ids = ['linear:linear-issue-1', 'linear:linear-issue-2'];
    const one = { ...store.getCardById(card().id)!, taskGroups: { [ids[0]]: 'northwind', [ids[1]]: 'home' } };
    expect(requests.tasksOn(one).map(({ id }) => id)).toEqual([ids[0]]);
    // The person saw both, such as in a window that was open before.
    expect(requests.tasksOn(one, [...ids, 'linear:of-another-card']).map(({ id }) => id)).toEqual(ids);
  });
});

describe('Other cards without a thread', () => {
  it('give an agent what they are about', async () => {
    const laptop = await machine('laptop');
    await dusk([laptop], 0);
    bench.services.github.review.push(make.githubPull(7));
    await bench.connect('github');
    await bench.tick();
    const [review] = cards();
    expect(review).toMatchObject({ kind: 'linked_item', threadId: null, start: { environmentId: 'laptop' } });
    expect((await send('Read it and tell me what to look at.', { on: review, tasks: undefined })).status).toBe(200);
    expect(firstWords(laptop)).toContain('"link":"https://github.com/northwind/shop/pull/7"');
    expect(firstWords(laptop)).toMatch(/^Read it and tell me what to look at\.\n\n---\n/);
  });

  it('take no words for an agent when they hold somebody\'s message, or an alert', async () => {
    const laptop = await machine('laptop');
    await dusk([laptop], 0);
    bench.services.slack.channels.push({ id: 'D1', is_im: true, messages: [{ ts: slackTs(5), user: 'U0DANA', text: 'Can you check the offer?' }] });
    await bench.connect('slack');
    await bench.connect('gitlab');
    bench.services.services.gitlab.instead = () => ({ status: 401, body: { message: '401 Unauthorized' } });
    await bench.tick();
    const shown = cards();
    expect(shown.map(({ kind }) => kind).sort()).toEqual(['auth_grant', 'linked_item']);
    for (const one of shown) {
      expect(one).not.toHaveProperty('start');
      const refused = await send('Yes, I will.', { on: one, tasks: undefined, start: { environmentId: 'laptop', projectId: 'project-1' } });
      expect(refused).toMatchObject({ dispatchFailedBeforeDelivery: true });
      expect(refused.status).toBeGreaterThanOrEqual(400);
    }
    expect(launches(laptop)).toBe(0);
  });

  it('take files only for an agent on this computer', async () => {
    const [laptop, studio] = [await machine('laptop'), await machine('studio')];
    await dusk([laptop, studio]);
    const file = { name: 'plan.txt', path: path.join(bench.root, 'uploads', 'plan.txt') };
    expect(await send(ORDER, { attachments: [file], start: { environmentId: 'studio', projectId: 'project-1' } }))
      .toMatchObject({ status: 409, error: 'Files stay on this computer. Send your words without them.', dispatchFailedBeforeDelivery: true });
    expect([launches(laptop), launches(studio)]).toEqual([0, 0]);
  });
});

describe('Words that want something done with the card itself', () => {
  const MONDAY = '2026-12-28T04:00:00.000Z';
  /** What the picked plan reads in the words, by the person's clock. */
  const plan = (reading: Partial<CardReading>) => vi.fn<ReadCardWords>(async () => ({ card: 'stays', until: '', priority: 'same', agent: false, words: '', ...reading }));
  const DEFER = 'Defer these until Monday';
  const deferred = () => plan({ card: 'put_off', until: '2026-12-28T09:00', words: 'until Monday' });
  const stored = (id: string) => bench.store.getCardById(id)!;
  const activity = () => bench.store.listRecentAudit().map(({ action, summary, detail }) => [action, summary, detail]);
  beforeEach(() => {
    vi.stubEnv('TZ', 'Asia/Karachi');
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-24T07:00:00Z') });
  });

  it('put it off, close it or hide it as a press does, and no agent starts', async () => {
    const laptop = await machine('laptop');
    const read = deferred();
    await dusk([laptop], 2, read);
    const [on, press] = [card(), randomUUID()];
    expect(bench.sync.buildSnapshot().readsCardWords).toBe(true);
    const { snapshot, ...answer } = await send(DEFER, { press });
    expect(answer).toMatchObject({ status: 200, ok: true, keptOpen: false, messageId: null, moved: { priority: null, back: { id: on.id, status: 'open', expectedStatus: 'snoozed' } } });
    expect(read.mock.calls[0][0]).toMatchObject({ words: DEFER, tasks: ['NOR-1 Issue 1', 'NOR-2 Issue 2'], now: 'Thursday 2026-12-24 12:00' });
    expect(stored(on.id)).toMatchObject({ status: 'snoozed', snoozedUntil: MONDAY });
    expect((snapshot.cards as InboxCard[]).find(({ id }) => id === on.id)?.request).toBeUndefined();
    expect(activity()[0]).toEqual(['card_snoozed', `You asked to snooze: ${on.title}`, MONDAY]);

    // The page never got that answer. Meanwhile the person took it back in another window.
    expect(await send(DEFER, { press, on })).toMatchObject({ status: 200, moved: answer.moved });
    await ask('POST', '/api/cards/batch-restore', { entries: [answer.moved.back] });
    expect(await send(DEFER, { press, on })).toMatchObject({ status: 200, keptOpen: true, moved: answer.moved });
    expect(stored(on.id).status).toBe('open');
    expect(read).toHaveBeenCalledTimes(1);

    read.mockResolvedValueOnce({ card: 'close', until: '', priority: 'same', agent: false, words: 'Close this' });
    expect(await send('Close this card for today')).toMatchObject({ status: 200, keptOpen: false });
    expect(stored(on.id)).toMatchObject({ status: 'done', resolutionNote: 'marked_done_in_inbox' });
    expect(activity()[0]).toEqual(['card_done', `You asked to close: ${on.title}`, 'Close this card for today']);
    expect(launches(laptop)).toBe(0);
    // The tasks are as they were in their tracker.
    expect(bench.store.listTrackerItems().map(({ stateName }) => stateName)).toEqual(['Todo', 'Todo']);
  });

  it('change its priority, for this card alone', async () => {
    await dusk([], 2, plan({ priority: 'high', words: 'more urgent' }));
    expect(await send('This is more urgent than it looks')).toMatchObject({ status: 200, keptOpen: true, moved: { back: null, priority: 'high' } });
    expect(card()).toMatchObject({ priority: 'high', manualPriorityOverride: true });
    expect(activity()[0]).toEqual(['priority_change', `You asked for high priority: ${card().title}`, 'This is more urgent than it looks']);
    expect(bench.store.listRules().filter(({ reason }) => !reason)).toEqual([]);
  });

  it('come after the part that an agent gets, which hears that the app does it', async () => {
    const laptop = await machine('laptop');
    await dusk([laptop], 2, plan({ card: 'hide', words: 'then hide this', agent: true }));
    const on = card();
    const { id } = on;
    const words = 'Move the first one to Friday, then hide this';
    const press = randomUUID();
    // Without the agent nothing of it is done.
    const start = { ...on.start!, plan: { provider: 'gone', model: 'big' } };
    expect((await send(words, { press, start })).status).toBe(400);
    expect(stored(id).status).toBe('open');
    expect(await send(words, { press })).toMatchObject({ status: 200, keptOpen: false, messageId: startIds('laptop', 'project-1', press, words).messageId, moved: { back: { status: 'open' } } });
    expect(stored(id)).toMatchObject({ status: 'hidden', resolutionNote: 'hidden_by_operator' });
    expect(firstWords(laptop)).toContain('5. Dusk itself does what the order says of the card');
    expect((await send(words, { press, on })).status).toBe(200);
    expect(launches(laptop)).toBe(1);
  });

  it('can come while an agent works on the card, which hears nothing of them', async () => {
    const laptop = await machine('laptop');
    const read = plan({ agent: true });
    await dusk([laptop], 2, read);
    await send();
    await stands('working');
    read.mockResolvedValueOnce((await deferred()(null!, null!, null!))!);
    const { id } = card();
    expect(await send(DEFER)).toMatchObject({ status: 200, moved: { back: { id } } });
    expect(stored(id)).toMatchObject({ status: 'snoozed', snoozedUntil: MONDAY });
    expect(said(laptop)).toEqual([]);
    // What only it can do goes to it as before.
    await ask('POST', `/api/cards/${encodeURIComponent(id)}/status`, { status: 'open' });
    await send('Move the second one too');
    expect(said(laptop)).toEqual(['Move the second one too']);
  });

  it('go to an agent as they are when no plan can read them, or what it reads does not hold', async () => {
    const laptop = await machine('laptop');
    const read = plan({ card: 'hide', words: 'never show this again' });
    await dusk([laptop], 2, read);
    expect(await send(DEFER)).toMatchObject({ status: 200, keptOpen: true });
    expect(firstWords(laptop)).toMatch(new RegExp(`^${DEFER}\n\n---\n`));
    expect(firstWords(laptop)).not.toContain('Dusk itself');
    read.mockRejectedValueOnce(new Error('no plan'));
    expect(await send('Hide this')).toMatchObject({ status: 200, keptOpen: true });
    expect(said(laptop)).toEqual(['Hide this']);
  });

  it('need no computer that starts agents. Other words say that they do, and nothing happens', async () => {
    const read = deferred();
    await dusk([], 2, read);
    expect(card().start).toBeNull();
    read.mockResolvedValueOnce({ card: 'hide', until: '', priority: 'same', agent: true, words: 'hide this' });
    expect(await send('Close both in Linear and hide this', { start: undefined })).toMatchObject({ status: 409, error: 'Nothing was sent. This needs an agent, and no computer can start one now.' });
    expect(card().status).toBe('open');
    expect((await send(DEFER, { start: undefined })).status).toBe(200);
    expect(cards()).toEqual([]);
  });

  it('mean the day they were written on, and a time that is over by now leaves the card where it is', async () => {
    const read = deferred();
    await dusk([], 2, read);
    // Written on Sunday, on a phone without a connection until Monday noon.
    vi.setSystemTime(new Date('2026-12-28T07:00:00Z'));
    const waited = { start: undefined, waitedMs: 20 * 3_600_000 };
    expect(await send(DEFER, waited)).toMatchObject({ status: 200, keptOpen: true, moved: { back: null, priority: null } });
    expect(read.mock.calls[0][0].now).toBe('Sunday 2026-12-27 16:00');
    vi.setSystemTime(new Date('2026-12-28T03:30:00Z'));
    expect(await send(DEFER, waited)).toMatchObject({ status: 200, keptOpen: false });
  });

  it('wait eight seconds for the plan at most', async () => {
    await dusk([], 1);
    const slow = vi.fn<ReadCardWords>(() => new Promise(() => {}));
    const orders = new CardOrders({ store: bench.store, read: slow, move: () => ({ back: null, priority: null }), waitMs: 20 });
    expect(await orders.read('press', DEFER, { card: card(), tasks: [], groupId: null, writtenAt: Date.now() })).toBeNull();
    expect(slow.mock.calls[0][2].aborted).toBe(true);
    expect(orders.of('press', DEFER)).toBeNull();
  });
});
