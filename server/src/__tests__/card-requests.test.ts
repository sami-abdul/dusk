import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { InboxCard, T3Project, WorkspaceDefinition } from '@dusk/shared/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Reading } from '../maintenance/question.js';
import { CardRequests, HIDDEN_CARD, TASKS_CHANGED, type RequestDeps } from '../requests/service.js';
import type { KeptRequest } from '../requests/store.js';
import { requestWords } from '../requests/words.js';
import type { StartedThread } from '../t3-host/aggregator.js';
import { askOfReply, startIds } from '../t3-host/reply-ids.js';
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

const workspace = (id: string, extra: Partial<WorkspaceDefinition> = {}): WorkspaceDefinition =>
  ({ id, label: id, threadTitlePatterns: [], commsFilePatterns: [], trackerSources: [], ...extra });
/** Due tasks in one group, and all that has a garden in its name in another one. */
const TWO_GROUPS = [workspace('work', { trackerSources: ['linear'] }), workspace('garden', { threadTitlePatterns: ['garden'] })];
const hide = (contextId: string) => ask('PATCH', '/api/settings/contexts', { contextId, hidden: true });

/** Dusk on Laptop with this many due tasks of Linear on one card, connected to these machines. */
async function dusk(machines: StandIn[], due = 2, workspaces?: WorkspaceDefinition[], more?: Parameters<typeof accountsBench>[0]) {
  const data = mkdtempSync(path.join(os.tmpdir(), 'card-requests-'));
  cleanup.push(() => rmSync(data, { recursive: true, force: true }));
  writeFileSync(path.join(data, 'environment-id'), 'laptop');
  bench = await accountsBench({ ...more, configOverride: { t3EnvironmentId: 'laptop', t3DataDir: data, ...(workspaces && { workspaces }), ...more?.configOverride } });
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
/** What the ID of each message to an agent says of the ask that it answers. */
const namedIn = (t3: StandIn) => t3.state.sent.map((one) => askOfReply(String(one.messageId), asked()));
/** What T3 calls the message of every ask that Dusk knows. */
const asked = () => (bench.store.db.prepare('SELECT ask_message_id AS id FROM cards WHERE ask_message_id IS NOT NULL').all() as { id: string }[]).map(({ id }) => id);
/** Waits until the card says that its agent stands like this. */
const stands = (state: string) => vi.waitFor(() => expect(card().request?.state).toBe(state), PATIENT);
/** Waits until Dusk has noted that the last run of the agent stands like this, which it does a moment after the news. */
const noted = (run: StartedThread['run']) =>
  vi.waitFor(() => expect(bench.store.db.prepare('SELECT run FROM agent_requests').get()).toEqual({ run }), PATIENT);
/** The requests of the app on made-up machines, as `more` says. They start wherever they are told to. */
const requestsWith = (more: Partial<Omit<RequestDeps, 'machines'>> & { machines?: Partial<RequestDeps['machines']> } = {}) => new CardRequests({
  store: bench.store, config: { t3EnvironmentId: 'laptop' }, hiddenGroups: () => new Set(), threadsFor: () => [], plansFor: () => ({}), readsHistory: () => false,
  readsWords: () => false, readAgain: async () => {}, asShown: (one) => one, ...more,
  machines: { starters: () => [], startsIn: () => ({ machine: 'Laptop', project: { id: 'project-1', title: 'website' } as T3Project }), startedThread: () => null, workLists: () => [], ...more.machines },
});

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
    // Nothing is asked there, so they count as what a person types in T3 itself.
    expect(namedIn(laptop)).toEqual([undefined]);
    await stands('working');
    expect(launches(laptop)).toBe(1);
    expect(card().request).toMatchObject({ words: ORDER });
  });

  it('are never about tasks that came later, when all that the person saw are gone', async () => {
    const studio = await machine('studio');
    await dusk([studio]);
    const before = card();
    // They waited for the network. By now somebody closed both tasks, and another one is due today.
    bench.services.linear.mine.splice(0, 2, make.linearIssue(3));
    await vi.waitFor(async () => {
      await bench.tick();
      expect(card()).toMatchObject({ id: before.id, metadata: { trackerItemIds: ['linear:linear-issue-3'] } });
    }, PATIENT);
    const refused = { status: 409, dispatchFailedBeforeDelivery: true, mayHaveArrived: false, needsEdit: true,
      error: 'The tasks on this card changed meanwhile. Look at them, then edit your words and send them again.' };
    expect(await send('Close them all.', { on: before })).toMatchObject(refused);
    expect(card().request).toBeUndefined();
    expect(launches(studio)).toBe(0);
    expect((await send('Close it.')).status).toBe(200);
    expect(firstWords(studio)).toContain('"key":"NOR-3"');
  });

  it('are about those that are left, when some that the person saw are gone', async () => {
    const studio = await machine('studio');
    await dusk([studio]);
    const before = card();
    bench.services.linear.mine.splice(0, 1, make.linearIssue(3));
    await vi.waitFor(async () => {
      await bench.tick();
      expect([...card().metadata.trackerItemIds as string[]].sort()).toEqual(['linear:linear-issue-2', 'linear:linear-issue-3']);
    }, PATIENT);
    expect((await send('Close them all.', { on: before })).status).toBe(200);
    expect(firstWords(studio).match(/"key":"NOR-\d"/g)).toEqual(['"key":"NOR-2"']);
  });

  it('start nothing in a hidden group, also when the thread before was there', async () => {
    const studio = await machine('studio');
    studio.project({ id: 'garden', title: 'Garden shop', workspaceRoot: '/work/garden' });
    await dusk([studio], 2, TWO_GROUPS);
    const start = { environmentId: 'studio', projectId: 'garden' };
    expect((await send(ORDER, { start })).status).toBe(200);
    await stands('working');
    await noted('works');
    const working = card();
    studio.update(SHELL, { kind: 'thread.removed', threadId: studio.state.started[0].threadId });
    await vi.waitFor(() => expect(card().request).toBeUndefined(), PATIENT);
    expect((await hide('garden')).status).toBe(200);
    // One page has not heard of it yet. The other one names no place, so the one of the thread before counts.
    for (const where of [start, undefined]) {
      expect(await send('Do it all the same.', { on: working, start: where }))
        .toMatchObject({ status: 409, dispatchFailedBeforeDelivery: true, needsEdit: true, error: 'That project is no longer there. Edit your words and pick another one.' });
    }
    expect(launches(studio)).toBe(1);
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
    const { request } = card();
    expect(request?.ask).toMatchObject({ status: 'open', kind: 'decision', items: [{ ask: expect.stringContaining('Pick a colour') }] });
    // It has a card of its own in the store, whose buttons work.
    expect(bench.store.getCardById(request!.ask!.id)).toMatchObject({ status: 'open' });
  });

  it('leaves the buttons of that card working', async () => {
    await asks();
    await stands('asks');
    /** As the page sends it: the card as the person saw it. */
    const seen = () => { const { status, updatedAt, askMessageId } = card(); return { status, updatedAt, askMessageId }; };
    const url = `/api/cards/${card().id}`;
    const { status: expectedStatus, updatedAt: expectedUpdatedAt, askMessageId: expectedAskMessageId } = seen();
    expect(await ask('POST', `${url}/priority`, { priority: 'high', remember: false, expectedStatus, expectedUpdatedAt, expectedAskMessageId })).toMatchObject({ status: 200 });
    const { id } = card();
    expect(await ask('POST', '/api/cards/batch-status', { ids: [id], status: 'snoozed', snoozedUntil: '2999-01-01T00:00:00.000Z', expectedCardStates: { [id]: seen() } }))
      .toMatchObject({ status: 200 });
    expect(bench.store.getCardById(id)?.status).toBe('snoozed');
  });

  it('stands there also when T3 snoozed the thread, so the list has no card for it', async () => {
    const studio = await asks('I look at them now.');
    await stands('answered');
    const updatedAt = '2026-01-02T00:00:00.000Z';
    studio.update(SHELL, { kind: 'thread.updated', thread: { ...row, id: studio.state.started[0].threadId, title: ORDER, latestRunId: 'next-run', updatedAt,
      snoozedUntil: '2999-01-01T00:00:00.000Z', latestVisibleMessage: { id: 'next-ask', role: 'assistant', updatedAt, text: 'NEEDS YOU\nNeeds operator: Pick a size\nDefault: wait' } } });
    await vi.waitFor(() => expect(card().request).toMatchObject({ state: 'asks', ask: { askMessageId: 'next-ask', metadata: { environment: { environmentName: 'Studio' } } } }), PATIENT);
    expect(cards()).toHaveLength(1);
    expect((await send('Large.')).status).toBe(200);
    expect(said(studio)).toEqual(['Large.']);
  });

  it('stands there also when its thread is in a hidden group', async () => {
    const studio = await machine('studio');
    await dusk([studio], 2, TWO_GROUPS);
    const press = randomUUID();
    // T3 calls the thread by these words.
    const words = 'Close the garden ones.';
    script(studio, press, [{ say: NEEDS_YOU.text }], words);
    await send(words, { press });
    await stands('asks');
    expect((await hide('garden')).status).toBe(200);
    expect(card().request).toMatchObject({ state: 'asks', ask: { status: 'open', kind: 'decision' } });
    expect(cards()).toHaveLength(1);
    expect((await send('Blue.')).status).toBe(200);
    expect(said(studio)).toEqual(['Blue.']);
  });

  it('carries a plan-closed ask on request.closedAsk when hidden or pushed past the 60 closed cards', async () => {
    const studio = await machine('studio');
    await dusk([studio], 2, TWO_GROUPS);
    const press = randomUUID();
    const words = 'Close the garden ones.';
    script(studio, press, [{ say: NEEDS_YOU.text }], words);
    await send(words, { press });
    await stands('asks');
    const askId = card().request!.ask!.id;
    expect((await hide('garden')).status).toBe(200);
    const storedAsk = bench.store.getCardById(askId)!;
    const at = '2026-12-24T10:00:05.000Z';
    bench.store.updateCardStatus(askId, 'done', { resolutionNote: 'Blue.', resolvedAt: at });
    bench.store.updateCardMetadata(askId, { ...storedAsk.metadata, closedByWords: { at, words: 'Blue.' } });
    const hiddenSnap = bench.sync.buildSnapshot();
    expect(hiddenSnap.cards.find(({ id }) => id === askId)).toBeUndefined();
    expect(hiddenSnap.cards.find(({ kind }) => kind === 'tracker_triage')?.request?.closedAsk).toMatchObject({ id: askId, status: 'done' });

    // Unhiding puts it in snapshot.cards (no duplicate closedAsk), then 65 newer closed cards push it out of the 60-card cap.
    expect((await ask('PATCH', '/api/settings/contexts', { contextId: 'garden', hidden: false })).status).toBe(200);
    const visibleSnap = bench.sync.buildSnapshot();
    expect(visibleSnap.cards.find(({ id }) => id === askId)?.status).toBe('done');
    expect(visibleSnap.cards.find(({ kind }) => kind === 'tracker_triage')?.request?.closedAsk).toBeUndefined();
    for (let i = 0; i < 65; i += 1) {
      const closedAt = new Date(Date.parse('2026-12-24T11:00:00.000Z') + i * 1000).toISOString();
      const { card: extra } = bench.store.upsertCard({
        ...storedAsk, id: undefined, fingerprint: `evict-${i}`, threadId: `other-${i}`, askMessageId: `evict-${i}`, groupId: 'work',
        askCreatedAt: closedAt, metadata: {},
      });
      bench.store.updateCardStatus(extra.id, 'done', { resolutionNote: 'marked_done_in_inbox', resolvedAt: closedAt });
    }
    const cappedSnap = bench.sync.buildSnapshot();
    expect(cappedSnap.cards.find(({ id }) => id === askId)).toBeUndefined();
    expect(cappedSnap.cards.find(({ kind }) => kind === 'tracker_triage')?.request?.closedAsk).toMatchObject({ id: askId, status: 'done' });
  });

  it('is the newest of several there, and each older one has the card of its own until then', async () => {
    await asks();
    await stands('asks');
    const { id, ...newest } = bench.store.getCardById(card().request!.ask!.id)!;
    const environment = { ...newest.metadata.environment as object, askId: 'older-ask' };
    bench.store.upsertCard({ ...newest, fingerprint: 'older-ask', askMessageId: 'older-ask', askCreatedAt: '2025-12-31T00:00:00.000Z', metadata: { ...newest.metadata, environment } });
    const older = bench.store.getCardByFingerprint('older-ask')!;
    expect(cards().map((one) => [one.id, one.request?.ask?.id])).toEqual(expect.arrayContaining([[card().id, id], [older.id, undefined]]));
    expect(bench.sync.buildSnapshot().counts.needsYou).toBe(2);
    bench.store.updateCardStatus(id, 'done');
    expect(cards().map((one) => [one.id, one.request?.ask?.id])).toEqual([[card().id, older.id]]);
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
    // Dusk on another computer knows by this which ask they are for.
    expect(namedIn(studio)).toEqual([on.request!.ask!.askMessageId]);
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

  it('also when T3 made the thread and failed on the words, which count as sent only once it has them', async () => {
    const studio = await machine('studio');
    await dusk([studio]);
    const press = randomUUID();
    const on = card();
    studio.state.loses = 'words';
    expect(await send(ORDER, { press, on })).toMatchObject({ mayHaveArrived: true });
    await vi.waitFor(() => expect(card().threadTitle).toBe(studio.state.started[0].title), PATIENT);
    // The app looks at what it sends to the pages a moment later.
    await bench.tick();
    await new Promise((done) => setTimeout(done, 600));
    expect(card().request?.state).toBe('starting');
    expect(await send('Leave the first one.')).toMatchObject({ status: 503, dispatchFailedBeforeDelivery: true });
    expect((await send(ORDER, { press, on })).status).toBe(200);
    await stands('working');
    expect([launches(studio), studio.state.started.length]).toEqual([2, 1]);
  });

  it('also when another one was started on the card since, which hears nothing of the first words', async () => {
    const studio = await machine('studio');
    await dusk([studio]);
    const press = randomUUID();
    const on = card();
    // The page never heard that T3 has them. The person deleted that thread in T3, and another window started the next one.
    const { messageId } = await send(ORDER, { press });
    await noted('works');
    studio.update(SHELL, { kind: 'thread.removed', threadId: studio.state.started[0].threadId });
    await vi.waitFor(() => expect(card().request).toBeUndefined(), PATIENT);
    expect((await send('Close both.')).status).toBe(200);
    expect(await send(ORDER, { press, on })).toMatchObject({ status: 200, messageId });
    expect([studio.state.started.length, said(studio)]).toEqual([2, []]);
    expect(card().request?.words).toBe('Close both.');
  });

  it('and words that may be in T3 go to no other agent by themselves', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 23, 12) });
    const studio = await machine('studio');
    await dusk([studio]);
    const press = randomUUID();
    const on = card();
    studio.state.loses = 'command';
    await send(ORDER, { press });
    await online(studio);
    expect(card().request).toMatchObject({ words: ORDER, state: 'starting' });
    // T3 lists a thread long before that.
    vi.setSystemTime(new Date(2026, 11, 23, 12, 4));
    expect(card()).toMatchObject({ start: { environmentId: 'studio' } });
    expect((await send('Close both.')).status).toBe(200);
    expect(await send(ORDER, { press, on })).toMatchObject({ status: 409, mayHaveArrived: true, needsEdit: true,
      error: 'Another agent works on this card by now. Edit your words to send them to that one.' });
    expect([studio.state.started.length, said(studio)]).toEqual([1, []]);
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
    await noted('works');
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

  it('hears once of a task that came to the card, also when T3 has the words and its answer got lost', async () => {
    const studio = await machine('studio');
    await dusk([studio]);
    await send();
    await stands('working');
    bench.services.linear.mine.push(make.linearIssue(3));
    await bench.tick();
    await vi.waitFor(() => expect(card().metadata.trackerItemIds).toHaveLength(3), PATIENT);
    const press = randomUUID();
    const on = card();
    studio.state.loses = 'answer';
    expect(await send('That one too.', { press, on })).toMatchObject({ mayHaveArrived: true });
    await online(studio);
    expect((await send('That one too.', { press, on })).status).toBe(200);
    expect((await send('Thanks.')).status).toBe(200);
    expect(said(studio)).toEqual([expect.stringMatching(/^That one too\.\n\n---\n[^]*NOR-3/), 'Thanks.']);
  });

  it('has its tools read again at each end of a run, once for each tool, and no more once the card is closed', async () => {
    await dusk([]);
    const { store } = bench;
    const { id: cardId } = card();
    const now = { machine: {}, title: 'Tasks', there: true, run: 'works', runId: 'run-1' } as unknown as StartedThread;
    const read: string[] = [];
    /** What Dusk reads as it starts, with its first looks at what became of the agents. */
    const starts = () => {
      const requests = requestsWith({ readAgain: async (id) => void read.push(id), machines: { startedThread: () => now } });
      if (!requests.kept.all().length) requests.begin(store.getCardById(cardId)!, 'press', { words: ORDER, all: ORDER }, { environmentId: 'laptop', projectId: 'project-1' });
      requests.look();
      requests.look();
      return read.splice(0);
    };
    expect(starts()).toEqual([]);
    now.run = 'over';
    expect(starts()).toEqual(['linear']);
    // Nothing happened since, whatever else a restart forgets.
    expect(starts()).toEqual([]);
    Object.assign(now, { run: 'works', runId: 'run-2' });
    expect(starts()).toEqual([]);
    now.run = 'failed';
    expect(starts()).toEqual(['linear']);
    store.updateCardStatus(cardId, 'done');
    Object.assign(now, { run: 'over', runId: 'run-3' });
    expect(starts()).toEqual([]);
  });

  it('is forgotten together with the card, while the app runs', async () => {
    await dusk([]);
    const { store } = bench;
    const requests = requestsWith();
    requests.begin(store.getCardById(card().id)!, 'press', { words: ORDER, all: ORDER }, { environmentId: 'laptop', projectId: 'project-1' });
    store.updateCardStatus(card().id, 'done');
    requests.look();
    expect(requests.kept.all()).toHaveLength(1);
    expect(store.pruneOldResolvedCards(-1)).toBeGreaterThan(0);
    requests.look();
    expect(requests.kept.all()).toEqual([]);
  });

  it('goes along with its tasks to another card, and stays there with what it said', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 23, 12) });
    await dusk([]);
    const { store } = bench;
    const now = { machine: {}, title: 'Tasks', there: true, run: 'over', runId: 'run-1' } as unknown as StartedThread;
    const requests = requestsWith({ machines: { startedThread: () => now } });
    const first = store.getCardById(card().id)!;
    const began = requests.begin(first, 'press', { words: ORDER, all: ORDER }, { environmentId: 'laptop', projectId: 'project-1' }) as KeptRequest;
    const tasks = first.metadata.trackerItemIds as string[];
    const { id: _id, ...fields } = first;
    const other = (fingerprint: string, trackerItemIds: string[]) => {
      store.upsertCard({ ...fields, fingerprint, metadata: { trackerItemIds } });
      return () => requests.agentOf(store.getCardByFingerprint(fingerprint)!)?.press ?? null;
    };
    const [one, both, none] = [other('one', tasks.slice(1)), other('both', tasks), other('none', ['linear:another'])];
    const later = () => vi.setSystemTime(Date.now() + 1000);
    // It is through with all that anybody told it.
    requests.look();
    expect([one(), both(), none()]).toEqual([null, null, null]);
    // Words that went out make another run, also before T3 shows it. An answer to what it asked is kept in the same way.
    for (const threadId of [began.threadId, `@laptop/${began.threadId}`]) {
      later();
      store.recordDispatchedReply(threadId, 'the card of an ask', 'hash');
      expect([one(), both(), none()]).toEqual(['press', 'press', null]);
      later();
      now.runId = `after ${threadId}`;
      expect([one(), both()]).toEqual([null, null]);
      requests.look();
      expect([one(), both()]).toEqual([null, null]);
    }
    // Somebody goes on with it in T3 itself, and then nobody can ask its machine.
    Object.assign(now, { run: 'works', runId: 'run-2' });
    expect([one(), both(), none()]).toEqual(['press', 'press', null]);
    requests.look();
    Object.assign(now, { there: null });
    expect(other('late', tasks)()).toBe('press');
    Object.assign(now, { there: true, run: 'over' });
    requests.look();
    expect([one(), both(), none(), requests.agentOf(first)?.press]).toEqual(['press', 'press', null, 'press']);
    // T3 has it no more.
    now.there = false;
    expect([one(), both(), requests.agentOf(first)]).toEqual([null, null, null]);
  });

  it.each(['works', 'starts', 'asks', 'is on a machine that went away'])('that %s at midnight goes on with the card of the next day, and nobody sees that one without it', async (how) => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 23, 23, 59, 30) });
    const studio = await machine('studio');
    await dusk([studio]);
    const press = randomUUID();
    if (how === 'starts') studio.state.loses = 'command';
    if (how === 'asks') script(studio, press, [{ say: NEEDS_YOU.text }]);
    const state = how === 'asks' ? 'asks' : 'working';
    await send(ORDER, { press });
    if (how !== 'starts') await stands(state);
    if (how === 'asks') await noted('over');
    if (how === 'is on a machine that went away') {
      studio.state.hangsUp = true;
      studio.drop();
      await stands('away');
    }
    const before = card();
    vi.setSystemTime(new Date(2026, 11, 24, 0, 0, 30));
    /** What the card of the next day said of an agent in each state that a page was told of. */
    const told: (string | undefined)[] = [];
    cleanup.push(bench.sync.subscribe(() => {
      const now = card();
      if (now && now.id !== before.id) told.push(now.request?.words);
    }));
    await bench.tick();
    await vi.waitFor(() => expect(told.length).toBeGreaterThan(0), PATIENT);
    expect(new Set(told)).toEqual(new Set([ORDER]));
    // The one that closed is still the card of its agent.
    expect(bench.sync.buildSnapshot().cards.find(({ id }) => id === before.id)).toMatchObject({ status: 'done', request: { words: ORDER } });
    studio.state.hangsUp = false;
    await online(studio);
    // A page that was open since then tries the same press again, which began on a card without an agent.
    expect((await send(ORDER, { press, on: { ...before, request: undefined } })).status).toBe(200);
    await stands(state);
    expect(studio.state.started).toHaveLength(1);
  });

  it('that is at work goes along with the tasks of the tool that answers first on the next day', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 23, 23, 59, 30) });
    const studio = await machine('studio');
    await dusk([studio], 1, [workspace('work', { trackerSources: ['linear', 'plane'] })]);
    bench.services.plane.projects.push(make.planeProject(1, [make.planeIssue(1)]));
    await bench.connect('plane');
    const lists = () => cards().filter(({ kind }) => kind === 'tracker_triage');
    await vi.waitFor(async () => {
      await bench.tick();
      expect(lists().map(({ sender }) => sender).sort()).toEqual(['Linear', 'Plane']);
    }, PATIENT);
    const before = lists().find(({ sender }) => sender === 'Linear')!;
    await send(ORDER, { on: before });
    await vi.waitFor(() => expect(lists().find(({ id }) => id === before.id)?.request?.state).toBe('working'), PATIENT);
    vi.setSystemTime(new Date(2026, 11, 24, 0, 0, 30));
    const plane = Promise.withResolvers<undefined>();
    bench.services.services.plane.instead = () => plane.promise;
    const read = bench.tick();
    await vi.waitFor(() => expect(lists().find(({ sender }) => sender === 'Linear')?.id).not.toBe(before.id), PATIENT);
    const today = lists().find(({ sender }) => sender === 'Linear')!;
    expect(today.metadata.trackerItemIds).toEqual(['linear:linear-issue-1']);
    expect(today.request?.words).toBe(ORDER);
    expect(lists().find(({ sender }) => sender === 'Plane')?.request).toBeUndefined();
    expect((await send('And tell me when.', { on: today })).status).toBe(200);
    plane.resolve(undefined);
    await read;
    await vi.waitFor(() => expect(lists().map(({ sender, request }) => [sender, request?.words ?? null]).sort()).toEqual([['Linear', ORDER], ['Plane', null]]), PATIENT);
    expect([studio.state.started.length, said(studio)]).toEqual([1, ['And tell me when.']]);
  });

  it('that got more words right before its machine went away counts as at work on the next day', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 23, 23, 59, 30) });
    const studio = await machine('studio');
    await dusk([studio]);
    const press = randomUUID();
    script(studio, press, [{ say: 'Which one is the first?' }]);
    await send(ORDER, { press });
    await stands('answered');
    await noted('over');
    const before = card();
    Object.assign(studio.state, { loses: 'answer', hangsUp: true });
    expect(await send('NOR-1.')).toMatchObject({ mayHaveArrived: true });
    vi.setSystemTime(new Date(2026, 11, 24, 0, 0, 30));
    await vi.waitFor(async () => {
      await bench.tick();
      expect(card().id).not.toBe(before.id);
    }, PATIENT);
    expect(card().request).toMatchObject({ words: ORDER, state: 'away' });
  });

  it('that had finished before midnight stays where it was, also when nobody can ask its machine', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 23, 23, 59, 30) });
    const studio = await machine('studio');
    await dusk([studio]);
    const press = randomUUID();
    script(studio, press, [{ say: 'Both are closed.' }]);
    await send(ORDER, { press });
    await stands('answered');
    await noted('over');
    const before = card();
    net.shut(address('studio'));
    await bench.restart();
    vi.setSystemTime(new Date(2026, 11, 24, 0, 0, 30));
    await vi.waitFor(async () => {
      await bench.tick();
      expect(card().id).not.toBe(before.id);
    }, PATIENT);
    expect(card().request).toBeUndefined();
    expect(bench.sync.buildSnapshot().cards.find(({ id }) => id === before.id)?.request).toMatchObject({ words: ORDER });
  });

  it('tells it nothing of the tasks in a hidden group', async () => {
    await dusk([]);
    const requests = requestsWith({ hiddenGroups: () => new Set(['home']) });
    const ids = ['linear:linear-issue-1', 'linear:linear-issue-2'];
    bench.store.db.prepare('UPDATE tracker_items SET group_id = ? WHERE id = ?').run('northwind', ids[0]);
    bench.store.db.prepare('UPDATE tracker_items SET group_id = ? WHERE id = ?').run('home', ids[1]);
    const one = bench.store.getCardById(card().id)!;
    expect(requests.tasksOn(one).map(({ id }) => id)).toEqual([ids[0]]);
    // Also when the person saw both, in a window that was open before they hid that group.
    expect(requests.tasksOn(one, [...ids, 'linear:of-another-card']).map(({ id }) => id)).toEqual([ids[0]]);
    expect(requests.tasksOn({ ...one, groupId: 'home' })).toEqual([]);
  });

  it('gets the data without what nobody can see in it, and no long field in place of other tasks', async () => {
    await dusk([]);
    const [first, second] = bench.store.listTrackerItems();
    const long = 'x'.repeat(200_000);
    const text = requestWords(ORDER, card(), [
      { ...first, title: 'Pay\u202e the \u2066bill\u200b\u{e0041}', stateName: long, assigneeName: long, projectName: long, url: `https://linear.app/${long}` }, second,
    ]);
    expect(text).toContain('"title":"Pay  the  bill "');
    expect(text).not.toMatch(/[\u200b\u202a-\u202e\u2066-\u2069]|[\u{e0000}-\u{e007f}]/u);
    for (const n of [1, 2]) expect(text).toContain(`"key":"NOR-${n}"`);
    expect(text.length).toBeLessThan(6_000);
    // The longest order and a review whose every character takes six still fit into what T3 takes as a first message.
    expect(requestWords('y'.repeat(62_000), { ...card(), body: '\u0001'.repeat(100_000) }, []).length).toBeLessThan(120_000);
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

  it('start nothing once the person hid their group', async () => {
    const laptop = await machine('laptop');
    await dusk([laptop], 0, [workspace('work', { threadTitlePatterns: ['website'] }), workspace('others')]);
    bench.services.github.review.push(make.githubPull(7));
    await bench.connect('github');
    await bench.tick();
    const [review] = cards();
    expect(review).toMatchObject({ groupId: 'others', start: { projectId: 'project-1' } });
    expect((await hide('others')).status).toBe(200);
    expect(cards()).toEqual([]);
    expect(await send('Read it.', { on: review, tasks: undefined }))
      .toMatchObject({ status: 409, dispatchFailedBeforeDelivery: true, error: 'This card is in a hidden group now. Show that group first.' });
    expect(launches(laptop)).toBe(0);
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

const blankReading = (more: Partial<Reading> = {}): Reading => ({
  say: '', changes: [], look: [], options: [], agent: '', opens: [], ...more,
});

describe('Words about the card itself', () => {
  it('snooze, close, hide, or prioritize the card through the maintenance reader with Undo and no agent', async () => {
    const laptop = await machine('laptop');
    const future = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 16);
    let answer: Reading = blankReading({
      changes: [{ do: 'put_off', ids: ['c1'], to: '', text: '', at: future, because: 'defer this' }],
    });
    const readMaintenance = vi.fn(async () => ({ data: answer }));
    await dusk([laptop], 2, undefined, { readMaintenance });
    expect(bench.sync.buildSnapshot().readsCardWords).toBe(true);

    const press = randomUUID();
    const res = await send('defer this until later', { press });
    expect(res).toMatchObject({ status: 200, ok: true, messageId: null, keptOpen: false, moved: { priority: null, back: { id: card()?.id ?? res.moved.back.id, status: 'open', expectedStatus: 'snoozed' } } });
    expect(launches(laptop)).toBe(0);
    expect(bench.store.listRecentAudit().find(({ action }) => action === 'card_snoozed')?.summary).toMatch(/^You asked to snooze:/);

    // Undo restores the card, and a retry of the same press after Undo never moves it again.
    expect((await ask('POST', '/api/cards/batch-restore', { entries: [res.moved.back] })).status).toBe(200);
    expect(card().status).toBe('open');
    const retry = await send('defer this until later', { press, on: card() });
    expect(retry).toMatchObject({ status: 200, ok: true, keptOpen: true, moved: res.moved });
    expect(card().status).toBe('open');
    expect(readMaintenance).toHaveBeenCalledTimes(1);

    // Priority change works without moving the card or starting an agent.
    answer = blankReading({ changes: [{ do: 'priority', ids: ['c1'], to: '', text: 'urgent', at: '', because: 'urgent' }] });
    const ranked = await send('make this urgent');
    expect(ranked).toMatchObject({ status: 200, ok: true, messageId: null, keptOpen: true, moved: { back: null, priority: 'urgent' } });
    expect(card().priority).toBe('urgent');
    expect(launches(laptop)).toBe(0);
  });

  it('starts an agent with only the person\'s own words when both card move and agent work are requested', async () => {
    const laptop = await machine('laptop');
    const readMaintenance = vi.fn(async () => ({
      data: blankReading({
        changes: [{ do: 'hide', ids: ['c1'], to: '', text: '', at: '', because: 'hide this' }],
        agent: 'SECRET_PLAN_INVENTED_PROMPT_TEXT',
      }),
    }));
    await dusk([laptop], 0, undefined, { readMaintenance });
    bench.services.github.review.push(make.githubPull(7));
    await bench.connect('github');
    await bench.tick();
    const [review] = cards();

    const res = await send('Approve it, then hide this', { on: review, tasks: undefined });
    expect(res).toMatchObject({ status: 200, ok: true, keptOpen: false, moved: { back: { id: review.id, expectedStatus: 'hidden' }, priority: null } });
    expect(res.messageId).toBeTruthy();
    expect(launches(laptop)).toBe(1);
    const sentText = firstWords(laptop);
    expect(sentText.startsWith('Approve it, then hide this\n\n---\n\n')).toBe(true);
    expect(sentText).toContain('itself does what the order says of the card');
    expect(sentText).not.toContain('SECRET_PLAN_INVENTED_PROMPT_TEXT');
  });

  it('falls back to T3 when the maintenance plan cannot answer, and allows card-only orders with no computer connected', async () => {
    const laptop = await machine('laptop');
    const readMaintenance = vi.fn(async () => ({ none: 'no-room' as const, why: 'No room.' }));
    await dusk([laptop], 2, undefined, { readMaintenance });

    const fallback = await send(ORDER);
    expect(fallback).toMatchObject({ status: 200, ok: true, keptOpen: true });
    expect(fallback.moved).toBeUndefined();
    expect(launches(laptop)).toBe(1);
    expect(firstWords(laptop).startsWith(`${ORDER}\n\n---\n\n`)).toBe(true);

    // With no connected computer, a card-only order still moves the card while an agent order refuses cleanly.
    await bench.close();
    const readOffline = vi.fn(async (prompt: string) => ({
      data: prompt.includes('not mine')
        ? blankReading({ changes: [{ do: 'hide', ids: ['c1'], to: '', text: '', at: '', because: 'not mine' }] })
        : blankReading({ agent: 'Close the tasks' }),
    }));
    await dusk([], 2, undefined, { readMaintenance: readOffline });
    const needsAgent = await send('close the tasks', { start: undefined });
    expect(needsAgent).toMatchObject({ status: 409, needsEdit: true, error: 'This needs an agent, and no computer can start one now.' });
    expect(card().status).toBe('open');
    const hideOnly = await send('not mine', { start: undefined });
    expect(hideOnly).toMatchObject({ status: 200, ok: true, messageId: null, keptOpen: false, moved: { back: { expectedStatus: 'hidden' } } });
    expect(cards()).toEqual([]);
  });

  it('leaves later tasks on a card of their own when snoozing due tasks, and refuses when seen tasks are gone', async () => {
    const laptop = await machine('laptop');
    const future = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 16);
    const readMaintenance = vi.fn(async () => ({
      data: blankReading({ changes: [{ do: 'put_off', ids: ['c1'], to: '', text: '', at: future, because: 'defer' }] }),
    }));
    await dusk([laptop], 2, undefined, { readMaintenance });
    const before = card();
    bench.services.linear.mine.push(make.linearIssue(3, { title: 'Arrived later' }));
    await bench.tick();
    expect(card().metadata.trackerItemIds).toHaveLength(3);

    // Snoozing with only the two seen tasks keeps them on the snoozed card; the third gets its own open card on the next tick.
    const res = await send('defer these', { on: before });
    expect(res).toMatchObject({ status: 200, ok: true, keptOpen: false });
    await bench.tick();
    expect(cards()).toHaveLength(1);
    expect(card().metadata.trackerItemIds).toEqual(['linear:linear-issue-3']);

    // When all seen tasks are gone, card-only words are refused cleanly.
    const gone = await send('defer these', { on: card(), tasks: ['linear:nonexistent'] });
    expect(gone).toMatchObject({ status: 409, needsEdit: true, error: TASKS_CHANGED });
  });

  it('never reads or moves a card in a hidden group, and blocks retry via outOfSight when hidden meanwhile', async () => {
    const studio = await machine('studio');
    studio.project({ id: 'garden', title: 'Garden shop', workspaceRoot: '/work/garden' });
    const readMaintenance = vi.fn(async () => ({
      data: blankReading({ changes: [{ do: 'hide', ids: ['c1'], to: '', text: '', at: '', because: 'hide' }] }),
    }));
    await dusk([studio], 2, TWO_GROUPS, { readMaintenance });

    // Card in hidden group is refused before the maintenance plan is called.
    const workCard = card();
    expect((await hide('work')).status).toBe(200);
    expect(await send('hide this', { on: workCard, start: undefined })).toMatchObject({ status: 409, error: HIDDEN_CARD });
    expect(readMaintenance).not.toHaveBeenCalled();

    // Retry guard (`outOfSight`): first try loses the command on garden project, user hides garden group, retry refuses without starting an agent.
    expect((await ask('PATCH', '/api/settings/contexts', { contextId: 'work', hidden: false })).status).toBe(200);
    readMaintenance.mockResolvedValue({ data: blankReading({ agent: 'Work on it' }) });
    const press = randomUUID();
    const firstCard = card();
    const start = { environmentId: 'studio', projectId: 'garden' };
    studio.state.loses = 'command';
    expect(await send(ORDER, { press, on: firstCard, start })).toMatchObject({ status: 503, repeat: true, mayHaveArrived: true });
    await online(studio);
    expect((await hide('garden')).status).toBe(200);
    expect(await send(ORDER, { press, on: firstCard, start }))
      .toMatchObject({ status: 409, needsEdit: true, error: 'That project is no longer there. Edit your words and pick another one.' });
    expect(studio.state.started).toHaveLength(0);

    // When T3 already has the thread (lost answer), outOfSight returns null so the retry only discovers it.
    const foundReqs = requestsWith({
      hiddenGroups: () => new Set(['garden']),
      machines: {
        startsIn: () => ({ machine: 'Studio', project: { id: 'garden', title: 'Garden shop', groupId: 'garden', workspace: 'garden' } as T3Project }),
        startedThread: () => ({
          there: true, run: 'works', runId: 'r-1', title: null,
          machine: { environmentId: 'studio', environmentName: 'Studio', environmentKind: 'desktop', activeRoute: 'tailscale', stale: false, linkOut: 'app' },
        }),
      },
    });
    const keptReq = {
      cardIds: [firstCard.id], press, words: ORDER, text: ORDER, environmentId: 'studio', machine: 'Studio', projectId: 'garden',
      project: 'Garden shop', plan: null, worktree: false, threadId: 't-retry', messageId: 'm-retry', told: ['linear:linear-issue-1'],
      askedAt: new Date().toISOString(), startedAt: null, run: null, runId: null, runAt: null,
    } satisfies KeptRequest;
    expect(foundReqs.outOfSight(firstCard, keptReq)).toBeNull();
  });

  it('isolates card_orders by card_id when a clientRequestId is reused across cards (Finding 4)', async () => {
    const readMaintenance = vi.fn(async () => ({
      data: blankReading({ changes: [{ do: 'hide', ids: ['c1'], to: '', text: '', at: '', because: 'hide this' }] }),
    }));
    await dusk([], 0, undefined, { readMaintenance });
    bench.services.github.review.push(make.githubPull(7), make.githubPull(8));
    await bench.connect('github');
    await bench.tick();
    const [cardA, cardB] = cards();
    expect(cardA.id).not.toBe(cardB.id);

    const sharedPress = randomUUID();
    const first = await send('hide this', { press: sharedPress, on: cardA, tasks: undefined, start: undefined });
    expect(first).toMatchObject({ status: 200, ok: true, moved: { back: { id: cardA.id, expectedStatus: 'hidden' } } });

    // Reusing the same press on cardB must hide cardB and return cardB's Undo state, not cardA's.
    const second = await send('hide this', { press: sharedPress, on: cardB, tasks: undefined, start: undefined });
    expect(second).toMatchObject({ status: 200, ok: true, moved: { back: { id: cardB.id, expectedStatus: 'hidden' } } });
    expect(bench.store.getCardById(cardB.id)?.status).toBe('hidden');
  });

  it('tags card-box audit entries with group:<groupId> so they stay hidden after card deletion (Finding 5)', async () => {
    const readMaintenance = vi.fn(async () => ({
      data: blankReading({ changes: [{ do: 'hide', ids: ['c1'], to: '', text: '', at: '', because: 'not mine' }] }),
    }));
    await dusk([], 2, TWO_GROUPS, { readMaintenance });
    const workCard = card();
    expect(workCard.groupId).toBe('work');

    const res = await send('not mine, private harbor detail', { on: workCard, start: undefined });
    expect(res).toMatchObject({ status: 200, ok: true });
    // Simulate due-card merge (`deleteDueCard`) or 30-day card pruning deleting the card row.
    bench.store.db.prepare('DELETE FROM cards WHERE id = ?').run(workCard.id);
    expect((await hide('work')).status).toBe(200);

    const audit = bench.sync.buildSnapshot().recentAudit;
    expect(audit.some((entry) => entry.targetId === workCard.id || (entry.detail ?? '').includes('private harbor detail'))).toBe(false);
  });

  it('returns a retryable error without needsEdit when no computer can start and the tidying plan is unavailable (Finding 8)', async () => {
    const readMaintenance = vi.fn(async () => ({ none: 'no-room' as const, why: 'No room.' }));
    await dusk([], 2, undefined, { readMaintenance });
    const res = await send('defer until Monday', { start: undefined });
    expect(res).toMatchObject({ status: 503, dispatchFailedBeforeDelivery: true });
    expect(res.needsEdit).toBeUndefined();
    expect(String(res.error)).toMatch(/tidying plan/i);
  });
});
