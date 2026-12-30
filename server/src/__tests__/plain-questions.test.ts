import { mkdirSync, rmdirSync } from 'node:fs';
import path from 'node:path';
import { readQuestions } from '@dusk/shared/t3-asks';
import { afterEach, describe, expect, it, vi } from 'vitest';
import webpush from 'web-push';
import { plan, TUESDAY } from './fixtures/answers.js';
import { READER_BOUNDS } from '../adapters/t3-history.js';
import { reconcileCards } from '../services/card-dedup.js';
import { Store } from '../db.js';
import { askAlias, askPushAlias, pushKey } from '../services/push.js';
import type { T3HostAdapter } from '../t3-host/adapter.js';
import { EnvironmentAggregator } from '../t3-host/aggregator.js';
import { closedIn, closureOf, emptyEvidence, EnvironmentAskStore, noteRead, noteWindow, openPlainAsk, withAsides } from '../t3-host/asks.js';
import { linkedSource } from '../t3-host/linked-source.js';
import { forAsk, replyIds } from '../t3-host/reply-ids.js';
import { questionOf } from '../t3-host/questions.js';
import type { Message, Projection, ShellThread } from '../t3-host/types.js';
import type { InboxCard, RuntimeConfig } from '../types.js';
import {
  anotherMachine, at, cleanup, cleanUp, database, DONE, dusk, FAILED, later, listed, NEEDS, ownHistory, pair, said, type Listed, type Machine, type Said,
} from './fixtures/linked-machine.js';

afterEach(cleanUp);

type Dusk = Awaited<ReturnType<typeof dusk>>;

const QUESTION = 'The new start page is ready and the tests pass.\n\nShould I publish it now, or wait until Monday?';
const OFFER = 'The total now includes the shipping cost, and all tests pass.\n\nWant me to add a note to the changelog as well?';

/** A thread whose agent stopped at this message. */
const stopped = (id: string, title: string, text = QUESTION, extra: Record<string, unknown> = {}): [Listed, Said[]] =>
  [listed(id, title, extra), [said(`${id}-start`, 'user', 'Please begin.', 0), said(`${id}-ask`, 'assistant', text, 1)]];
/** The same thread some minutes later, with more messages. */
const wentOn = ([row, messages]: [Listed, Said[]], minute: number, more: Said[], extra: Record<string, unknown> = {}): [Listed, Said[]] => {
  const byPerson = more.filter((m) => m.role === 'user').at(-1);
  return [{ ...row, updatedAt: at(minute), ...(byPerson && { latestUserMessageAt: byPerson.createdAt, latestUserAuthoredMessageAt: byPerson.createdAt }), ...extra },
    [...messages, ...more]];
};
/** Its next run, which works or is over. */
const run = (id: string, n: number, from: number, to: number | null = null) => ({
  latestRunId: `run:${id}:${n}`, latestRunStartedAt: at(from), latestRunCompletedAt: to && at(to), activeRunId: to ? null : `run:${id}:${n}`,
  status: to ? 'completed' : 'running',
});
/** Tells Dusk what T3 holds now, as a new connection does. */
const tell = (t3: Machine, ...[row, messages]: [Listed, Said[]]) => { t3.hold(row, messages); t3.drop(); };

/** Closing lines of an agent that goes on, or is done, and asks these all the same. */
const LINES = (word: 'RUNNING' | 'DONE', ...asks: string[]) =>
  `The links are checked.\n\n${word}\n${asks.map((ask) => `Needs operator: ${ask}\nDefault: wait`).join('\n')}`;
/** One run of a thread: who began it, when that was not the person, what its agent wrote in it, and how it went. */
type Run = { by?: Partial<Said>; says?: string[]; status?: string };
type Runs = Parameters<Machine['state']['runs']['set']>[1];
/** A thread as T3 holds it after these runs, with a minute between all that was said. Each message names its run. */
const ran = (id: string, title: string, ...runs: Run[]): [Listed, Said[], Runs] => {
  let minute = 0;
  const messages: Said[] = [];
  const list = runs.map(({ by = {}, says = [], status = 'completed' }, n) => {
    const [runId, startedAt] = [`run:${id}:${n + 1}`, at(minute)];
    messages.push({ ...said(`${id}-${n + 1}`, 'user', 'Please begin.', minute), runId, ...by });
    for (const [i, text] of says.entries()) messages.push({ ...said(`${id}-${n + 1}-${i + 1}`, 'assistant', text, ++minute), runId });
    return { id: runId, status, startedAt, completedAt: status === 'running' ? null : at(minute++) };
  });
  const last = list.at(-1)!;
  const sent = messages.filter((m) => m.role === 'user');
  const row = listed(id, title, {
    status: last.status, latestRunId: last.id, latestRunStartedAt: last.startedAt, latestRunCompletedAt: last.completedAt,
    activeRunId: last.status === 'running' ? last.id : null, updatedAt: at(minute), latestUserMessageAt: sent.at(-1)!.createdAt,
    latestUserAuthoredMessageAt: sent.findLast((m) => m.createdBy === 'user' && !m.scheduledTaskId)?.createdAt ?? null,
  });
  return [row, messages, list];
};
const hold = (t3: Machine, [row, messages, runs]: ReturnType<typeof ran>) => { t3.hold(row, messages); t3.state.runs.set(row.id, runs); };
/** The run in which the agent asked. */
const ASKED: Run = { says: [QUESTION] };
/** A form of T3 that waits for an answer, and the entry with its words. */
const FORM = { id: 'form', kind: 'user_input', status: 'pending', createdAt: at(4) };
const WORDS = { id: 'item', requestId: FORM.id, questions: readQuestions([
  { id: 'colour', header: 'Header', question: 'Which colour?', options: [{ label: 'Blue', description: '' }, { label: 'Green', description: '' }] }]) };
/** The words of each alert that went out, in order. */
const alertWords = () => vi.mocked(webpush.sendNotification).mock.calls.map(([, payload]) => JSON.parse(String(payload)) as { title: string; body: string; cardId: string });
/** A database for a Dusk that has gone by today's rule on DONE since that minute. */
const ruleSince = (minute: number) => {
  const dbPath = database();
  const store = new Store(dbPath);
  store.setMeta('done_rule_from', at(minute));
  store.close();
  return dbPath;
};
/** Puts a card away by hand, or opens it again. */
const move = (d: Dusk, { id }: InboxCard, status: 'done' | 'open') => d.call('POST', `/cards/${encodeURIComponent(id)}/status`, { status });
/** Waits until the threads with an open card are these. */
const open = (d: Dusk, ...threads: string[]) => vi.waitFor(async () => expect(await d.cards()).toEqual(threads.sort()), { timeout: 5000 });
const byThread = async (d: Dusk, title: string) => (await d.board())[title];

/** Dusk without a server and a connection. A test hands it what T3 sends, and `told` has the threads that each alert is about. */
function byHand(store = new Store(':memory:'), status = 'online', untold: readonly InboxCard[] = [], addedAt = at(0)) {
  const none = path.join(path.dirname(database()), 'none');
  const askStore = new EnvironmentAskStore(store.db);
  const machines = new EnvironmentAggregator({ t3EnvironmentId: 'this-device', workspaces: [], wattsonDir: none } as unknown as RuntimeConfig,
    askStore, store);
  cleanup.push(() => machines.stop());
  const threadOf = (card: InboxCard) => linkedSource(card)!.threadId;
  const told: [string, string[]][] = [];
  const held: string[] = [];
  machines.onReturned = (cards) => told.push([linkedSource(cards[0])!.environmentName, cards.map(threadOf).sort()]);
  machines.onHeld = (card) => held.push(threadOf(card));
  machines.onOpened = (card) => told.push(['one', [threadOf(card)]]);
  machines.untold = () => untold;
  machines.attach({ host: { id: 'studio', name: 'Studio', kind: 'desktop', enabled: true, addedAt }, status } as unknown as T3HostAdapter);
  const list = (...rows: Listed[]) => machines.update('studio', { type: 'snapshot', threads: rows as unknown as ShellThread[] });
  const row = (thread: Listed) => machines.update('studio', { type: 'thread.updated', thread: thread as unknown as ShellThread });
  /** T3 sends a thread whole, with what it asks itself and the words of that. */
  const read = ([{ id }, messages, runs]: ReturnType<typeof ran>, runtimeRequests: object[] = [], questions: object[] = []) =>
    machines.update('studio', { type: 'projection', threadId: id,
      projection: { messages, runs, runtimeRequests, turnItems: { questions, wrong: [] } } as unknown as Projection });
  const asks = () => Object.fromEntries((store.db.prepare(
    "SELECT native_thread_id || '/' || ask_id AS ask, coalesce(resolution_note, status) AS how FROM environment_asks ORDER BY ask_id",
  ).all() as { ask: string; how: string }[]).map(({ ask, how }) => [ask, how]));
  return { store, askStore, machines, told, held, list, row, read, asks, threadOf };
}

describe('A question an agent asks in plain words', () => {
  it('is a card with the question on top, alerts once, and is answered in its thread like any other', async () => {
    const t3 = await anotherMachine();
    t3.hold(...stopped('page', 'New start page'));
    const d = await dusk(t3);
    await open(d, 'page');
    const card = await byThread(d, 'New start page');
    expect(card).toMatchObject({
      status: 'open', kind: 'decision', priority: 'normal', askMessageId: 'page-ask', askCreatedAt: at(1), body: QUESTION,
      title: 'New start page: Should I publish it now, or wait until Monday?', summary: 'Should I publish it now, or wait until Monday?',
      recommendedDefault: null, reversibleDefault: false, environmentName: 'Studio', threadId: '@studio/page',
    });
    expect(card.items).toHaveLength(1);
    await vi.waitFor(() => expect(d.alerts).toEqual([card.id]));
    expect((await d.call('GET', '/snapshot')).body.counts.needsYou).toBe(1);
    expect(d.environments.liveThreads(() => true)).toMatchObject([{ title: 'New start page', status: 'needs_you' }]);

    expect(await d.answer('page', 'Publish it now.')).toEqual([200, undefined]);
    expect(t3.state.answers).toEqual(['page: Publish it now.']);
    expect(await d.cards()).toEqual([]);
    expect(await byThread(d, 'New start page')).toMatchObject({ id: card.id, status: 'done', resolutionNote: 'Publish it now.' });
  });

  it('is quiet and never alerts when the agent is done and only offers more', async () => {
    const t3 = await anotherMachine();
    t3.hold(...stopped('total', 'Shipping cost', OFFER));
    t3.hold(...stopped('photos', 'Sort the photos', 'All 40 photos are sorted by date. Let me know if you want them by place too.'));
    const d = await dusk(t3);
    await open(d, 'total');
    expect(await byThread(d, 'Shipping cost')).toMatchObject({ priority: 'low', summary: 'Want me to add a note to the changelog as well?' });
    await later();
    expect(d.alerts).toEqual([]);
  });

  it('closes when the person answers in T3', async () => {
    const t3 = await anotherMachine();
    const thread = stopped('page', 'New start page');
    t3.hold(...thread);
    const d = await dusk(t3);
    await open(d, 'page');
    tell(t3, ...wentOn(thread, 2, [said('page-yes', 'user', 'Publish it now.', 2)], run('page', 2, 2)));
    await open(d);
    expect(await byThread(d, 'New start page')).toMatchObject({ status: 'done', resolutionNote: 'answered_in_t3' });
  });

  it('gives way to a newer question of its thread, which alerts anew', async () => {
    const t3 = await anotherMachine();
    const thread = stopped('page', 'New start page');
    t3.hold(...thread);
    const d = await dusk(t3);
    await open(d, 'page');
    await vi.waitFor(() => expect(d.alerts).toHaveLength(1));
    const next = 'It is online.\n\nI could not reach the old address. Should I remove the redirect?';
    tell(t3, ...wentOn(thread, 4, [said('page-yes', 'user', 'Publish it now.', 2), said('page-next', 'assistant', next, 4)], run('page', 2, 2, 4)));
    await vi.waitFor(async () => expect(await byThread(d, 'New start page')).toMatchObject({ status: 'open', askMessageId: 'page-next' }), { timeout: 5000 });
    expect(await d.cards()).toEqual(['page']);
    await vi.waitFor(() => expect(d.alerts).toHaveLength(2));
  });

  it('is never a second card next to what T3 itself asks, or next to closing lines', async () => {
    const t3 = await anotherMachine();
    const thread = stopped('page', 'New start page');
    const pending = { id: 'request-1', kind: 'permission', status: 'pending', createdAt: at(2) };
    t3.hold({ ...thread[0], pendingRuntimeRequest: pending }, thread[1], [pending]);
    // Closing lines wait too while T3 asks itself.
    const [lamp, lampSaid] = stopped('lamp', 'Lamp', NEEDS('Choose the lamp'));
    t3.hold({ ...lamp, pendingRuntimeRequest: pending }, lampSaid, [pending]);
    // The agent asked with its closing lines, and then wrote on in plain words. That ask stands.
    t3.hold(...wentOn(stopped('logo', 'Logo', NEEDS('Choose the logo')), 3, [said('logo-more', 'assistant', 'The two logos are in the folder. Which one do you like?', 3)]));
    const d = await dusk(t3);
    await open(d, 'lamp', 'logo', 'page');
    await vi.waitFor(() => expect(d.environments.threadLists()).toMatchObject([{ unread: 0 }]));
    const cards = d.store.listCards().filter((card) => card.threadId);
    expect(cards.map((card) => card.threadTitle).sort()).toEqual(['Lamp', 'Logo', 'New start page']);
    expect(d.asks()).toEqual({ 'lamp/request-1': 'open', 'logo/logo-ask': 'open', 'logo/logo-more': 'behind_another_ask',
      'page/request-1': 'open', 'page/page-ask': 'behind_another_ask' });
    // The person let the agent run its command, which says nothing to its question.
    tell(t3, ...thread);
    await vi.waitFor(() => expect(d.asks()).toMatchObject({ 'page/request-1': 't3_request_completed', 'page/page-ask': 'open' }), { timeout: 5000 });
    expect(await d.cards()).toEqual(['lamp', 'logo', 'page']);
  });

  it.each(['started again', 'saw its thread settled'])('comes back as soon as an approval in front of it is decided, also when T3 does not send its message any more (Dusk %s)', async (since) => {
    const t3 = await anotherMachine();
    hold(t3, ran('page', 'New start page', ASKED));
    const before = await dusk(t3);
    await open(before, 'page');
    if (since !== 'started again') {
      t3.send({ kind: 'thread.removed', sequence: ++t3.state.sequence, location: 'active', threadId: 'page' });
      await open(before);
    }
    await before.close();
    // The agent works again by itself, so long that a read holds nothing from before, and wants to run a command.
    const [row, messages, runs] = ran('page', 'New start page', ASKED, { by: BY_ITSELF[0][1], status: 'running' });
    const request = { id: 'request-1', kind: 'permission', status: 'pending', createdAt: at(4) };
    t3.hold({ ...row, pendingRuntimeRequest: request }, messages.slice(-1), [request]);
    t3.state.runs.set('page', runs.slice(1));
    const d = await dusk(t3, before.dbPath);
    await vi.waitFor(() => expect(d.asks()).toEqual({ 'page/request-1': 'open', 'page/page-1-1': 'behind_another_ask' }), { timeout: 5000 });
    await vi.waitFor(() => expect(t3.state.subscribed).toContain('page'));
    t3.live('page', 'runtime-request.updated', { ...request, status: 'resolved', resolvedAt: at(5) });
    await vi.waitFor(() => expect(d.asks()).toEqual({ 'page/request-1': 't3_request_completed', 'page/page-1-1': 'open' }));
    expect(await d.cards()).toEqual(['page']);
  });

  it('has its turn when the person puts away the card of an approval that T3 still waits for', async () => {
    const t3 = await anotherMachine();
    const [row, messages, runs] = ran('page', 'New start page', ASKED, { by: BY_ITSELF[0][1], status: 'running' });
    const approval = { id: 'request-1', kind: 'permission', status: 'pending', createdAt: at(4) };
    t3.hold({ ...row, pendingRuntimeRequest: approval }, messages, [approval]);
    t3.state.runs.set('page', runs);
    const d = await dusk(t3);
    await open(d, 'page');
    await vi.waitFor(() => expect(d.environments.threadLists()).toMatchObject([{ unread: 0 }]));
    await vi.waitFor(() => expect(d.alerts).toHaveLength(1));
    expect(d.asks()).toEqual({ 'page/request-1': 'open', 'page/page-1-1': 'behind_another_ask' });
    await move(d, await byThread(d, 'New start page'), 'done');
    expect(d.asks()).toEqual({ 'page/request-1': 'open', 'page/page-1-1': 'open' });
    expect(await byThread(d, 'New start page')).toMatchObject({ status: 'open', askMessageId: 'page-1-1' });
    await vi.waitFor(() => expect(d.alerts).toHaveLength(2));
  });

  it('leaves its place to closing lines when the person puts away the card of an approval, and so does a failed run', async () => {
    const t3 = await anotherMachine();
    const approval = { id: 'request-1', kind: 'permission', status: 'pending', createdAt: at(1) };
    const asksAgain: Run = { by: BY_ITSELF[0][1], says: [NEEDS('Choose the logo')] };
    for (const [row, messages, runs] of [ran('page', 'New start page', ASKED, asksAgain), ran('build', 'Build the app', { says: ['I build it now.'], status: 'failed' })]) {
      hold(t3, [row, messages, runs]);
      t3.hold({ ...row, pendingRuntimeRequest: approval }, messages, [approval]);
    }
    const d = await dusk(t3);
    await open(d, 'build', 'page');
    await vi.waitFor(() => expect(d.environments.threadLists()).toMatchObject([{ unread: 0 }]));
    await vi.waitFor(() => expect(d.alerts).toHaveLength(1));
    expect(d.asks()).toEqual({ 'build/request-1': 'open', 'page/request-1': 'open' });
    for (const title of ['New start page', 'Build the app']) await move(d, await byThread(d, title), 'done');
    expect(d.asks()).toEqual({ 'build/request-1': 'open', 'build/failed:run:build:1': 'open', 'page/request-1': 'open', 'page/page-2-1': 'open' });
    expect(await d.cards()).toEqual(['build', 'page']);
    await vi.waitFor(() => expect(d.alerts).toHaveLength(3));
  });

  it('has its turn when the person puts away the card of its own run, which failed after it, but an offer has not', async () => {
    const t3 = await anotherMachine();
    hold(t3, ran('page', 'New start page', { says: [QUESTION], status: 'failed' }));
    hold(t3, ran('total', 'Shipping cost', { says: [OFFER] }, { by: BY_ITSELF[0][1], says: ['I look at the links.'], status: 'failed' }));
    const d = await dusk(t3);
    await open(d, 'page', 'total');
    const failed = { 'page/failed:run:page:1': 'open', 'total/failed:run:total:2': 'open' };
    await vi.waitFor(() => expect(d.asks()).toEqual({ ...failed, 'page/page-1-1': 'behind_another_ask', 'total/total-1-1': 'behind_another_ask' }));
    const card = await byThread(d, 'New start page');
    for (const one of [card, await byThread(d, 'Shipping cost')]) await move(d, one, 'done');
    expect(d.asks()).toEqual({ ...failed, 'page/page-1-1': 'open', 'total/total-1-1': 'behind_another_ask' });
    expect(await d.cards()).toEqual(['page']);
    expect(await byThread(d, 'New start page')).toMatchObject({ kind: 'decision', askMessageId: 'page-1-1' });
    // Both stay when the person wants the first one back.
    await move(d, card, 'open');
    t3.drop();
    await vi.waitFor(() => expect(t3.state.sockets).toBe(2), { timeout: 5000 });
    await later();
    expect(await d.cards()).toEqual(['page', 'page']);
  });

  it('has its turn after an approval only once T3 says what the agent wrote since', async () => {
    const t3 = await anotherMachine();
    const [by, approval] = [BY_ITSELF[0][1], { id: 'request-1', kind: 'permission', status: 'pending', createdAt: at(4) }];
    const [row, messages, runs] = ran('page', 'New start page', ASKED, { by, status: 'running' });
    hold(t3, [row, messages, runs]);
    t3.hold({ ...row, pendingRuntimeRequest: approval }, messages, [approval]);
    const d = await dusk(t3);
    await vi.waitFor(() => expect(d.asks()).toEqual({ 'page/request-1': 'open', 'page/page-1-1': 'behind_another_ask' }), { timeout: 5000 });
    await vi.waitFor(() => expect(d.alerts).toHaveLength(1));
    // The person lets the agent go on there, and it ends with something else that it needs.
    const now = ran('page', 'New start page', ASKED, { by, says: [NEEDS('Choose the logo')] });
    hold(t3, now);
    t3.state.readPieces = 2;
    t3.send(t3.updated(now[0]));
    await open(d);
    await later();
    expect([await d.cards(), d.asks()]).toEqual([[], { 'page/request-1': 't3_request_completed', 'page/page-1-1': 'behind_another_ask' }]);
    t3.piece();
    t3.piece();
    await open(d, 'page');
    expect(d.asks()).toEqual({ 'page/request-1': 't3_request_completed', 'page/page-1-1': 'superseded_in_t3', 'page/page-2-1': 'open' });
    await vi.waitFor(() => expect(d.alerts).toHaveLength(2));
  });

  it('comes back with its thread only once T3 says what that holds, when the agent works there', async () => {
    const t3 = await anotherMachine();
    const [by, approval] = [BY_ITSELF[0][1], { id: 'request-1', kind: 'permission', status: 'pending', createdAt: at(4) }];
    hold(t3, ran('page', 'New start page', ASKED));
    const d = await dusk(t3);
    await open(d, 'page');
    const [row, messages, runs] = ran('page', 'New start page', ASKED, { by, status: 'running' });
    hold(t3, [row, messages, runs]);
    t3.hold({ ...row, pendingRuntimeRequest: approval }, messages, [approval]);
    t3.send(t3.updated({ ...row, pendingRuntimeRequest: approval }));
    await vi.waitFor(() => expect(d.asks()).toEqual({ 'page/request-1': 'open', 'page/page-1-1': 'behind_another_ask' }));
    t3.send({ kind: 'thread.removed', sequence: ++t3.state.sequence, location: 'active', threadId: 'page' });
    await open(d);
    // The agent has asked something else meanwhile, and works again.
    const now = ran('page', 'New start page', ASKED, { by, says: [NEEDS('Choose the logo')] }, { by, status: 'running' });
    hold(t3, now);
    t3.state.slowToTell = true;
    const { length } = t3.state.subscribed;
    t3.send(t3.updated(now[0]));
    await vi.waitFor(() => expect(t3.state.subscribed.length).toBeGreaterThan(length));
    await later();
    expect([await d.cards(), d.asks()]).toEqual([[], { 'page/request-1': 't3_request_completed', 'page/page-1-1': 'behind_another_ask' }]);
    t3.state.slowToTell = false;
    t3.drop();
    await open(d, 'page');
    expect(d.asks()).toMatchObject({ 'page/page-1-1': 'superseded_in_t3', 'page/page-2-1': 'open' });
  });

  it.each([['resolved', 'answered_in_t3', 't3_request_completed'], ['expired', 'open', 't3_request_expired']])('is over with the form in which T3 asked the same once that is answered, and only then (%s)', async (status, left, ended) => {
    const t3 = await anotherMachine();
    const form = { id: 'form', kind: 'user_input', createdAt: at(4) };
    const day = 'Monday or Tuesday? Tell me which day you want.';
    /** Two threads, of which one asked in its text before this run. */
    const goOn = (request: object, last: Run) => {
      for (const [row, messages, runs] of [ran('page', 'New start page', { ...last, says: [day, ...last.says ?? []] }), ran('logo', 'Logo', ASKED, { by: BY_ITSELF[0][1], ...last })]) {
        const now = { ...row, pendingRuntimeRequest: last.status === 'running' ? form : null };
        t3.hold(now, messages, [request]);
        t3.state.runs.set(row.id, runs);
        t3.send(t3.updated(now));
      }
    };
    hold(t3, ran('logo', 'Logo', ASKED));
    const d = await dusk(t3);
    await open(d, 'logo');
    goOn({ ...form, status: 'pending' }, { status: 'running' });
    await vi.waitFor(() => expect(d.asks()).toEqual({ 'logo/logo-1-1': 'behind_another_ask', 'logo/form': 'open', 'page/form': 'open' }), { timeout: 5000 });
    goOn({ ...form, status, resolvedAt: at(5) }, { says: ['I noted it.'] });
    await vi.waitFor(() => expect(d.asks()).toEqual({
      'logo/logo-1-1': left, 'logo/form': ended, 'page/form': ended, ...(left === 'open' && { 'page/page-1-1': left }),
    }), { timeout: 5000 });
  });

  it('waits on behind a form that was answered in the Inbox until T3 says that it has the answer, and so do closing lines', () => {
    const { store, machines, told, list, row, read, asks, threadOf } = byHand();
    const threads = [ASKED, { says: [NEEDS('Choose the logo')] }].map((asked, n) =>
      ran(`page-${n}`, `Page ${n}`, asked, { by: BY_ITSELF[0][1], status: 'running' }));
    const rows = threads.map(([row]) => ({ ...row, pendingRuntimeRequest: FORM, updatedAt: FORM.createdAt }));
    list(...rows);
    for (const thread of threads) read(thread, [FORM], [WORDS]);
    expect(asks()).toEqual({ 'page-0/form': 'open', 'page-0/page-0-1-1': 'behind_another_ask', 'page-1/form': 'open' });
    expect(told.splice(0)).toEqual([['Studio', ['page-0', 'page-1']]]);
    // T3 took both answers, and what it sends next is from before.
    for (const card of store.listCards('open')) {
      store.updateCardMetadata(card.id, { ...card.metadata, t3Question: { ...questionOf(card), told: [{ question: 'Which colour?', answer: ['Green'] }] } });
      store.updateCardStatus(card.id, 'done', { resolutionNote: 'Green' });
      machines.answered(`@studio/${threadOf(card)}/${FORM.id}`);
    }
    for (const one of rows) row({ ...one, updatedAt: at(5) });
    machines.check();
    expect([store.listCards('open'), told]).toEqual([[], []]);
    for (const [row, messages, runs] of threads) {
      const answer = { ...said('async-answer:form', 'user', 'Which colour?\nGreen', 6), runId: runs.at(-1)!.id };
      read([row, [...messages, answer], runs], [{ ...FORM, status: 'resolved', resolvedAt: at(6), answers: { colour: 'Green' } }]);
    }
    expect(asks()).toEqual({ 'page-0/form': 'answered_in_dusk', 'page-0/page-0-1-1': 'answered_in_t3', 'page-1/form': 'answered_in_dusk' });
    expect([store.listCards('open'), told]).toEqual([[], []]);
  });

  it('goes back behind an approval that T3 waits for once more, and has its turn again after that', () => {
    const { store, machines, told, list, read, asks } = byHand();
    const page = ran('page', 'New start page', ASKED, { by: BY_ITSELF[0][1], status: 'running' });
    const approval = { ...FORM, id: 'approval', kind: 'permission' };
    const says = (status: string) => machines.update('studio', { type: 'runtime-request.updated', threadId: 'page', request: { ...approval, status } });
    list({ ...page[0], pendingRuntimeRequest: approval, updatedAt: approval.createdAt });
    read(page, [approval]);
    for (const [status, how, question] of [['resolved', 't3_request_completed', 'open'], ['pending', 'open', 'behind_another_ask'], ['resolved', 't3_request_completed', 'open']]) {
      says(status);
      expect(asks()).toEqual({ 'page/approval': how, 'page/page-1-1': question });
      expect(store.listCards('open')).toHaveLength(1);
    }
    // One alert for each of the two.
    expect(told).toHaveLength(2);
  });

  it('stays next to an approval whose card the person opens again, like closing lines, and so does what the agent asks after that', () => {
    const { store, machines, told, list, row, read, asks } = byHand();
    const approval = { ...FORM, id: 'approval', kind: 'permission' };
    const threads = (...says: string[]) => [ASKED, { says: [NEEDS('Choose the logo')] }].map((asked, n) =>
      ran(`page-${n}`, `Page ${n}`, asked, { by: BY_ITSELF[0][1], says, status: 'running' }));
    const now = threads();
    const rows = now.map(([one]) => ({ ...one, pendingRuntimeRequest: approval, updatedAt: approval.createdAt }));
    /** Moves the cards of both approvals by hand. */
    const moveBoth = (from: InboxCard['status'], to: 'done' | 'open') => {
      for (const { id } of store.listCards(from).filter((card) => linkedSource(card)!.request)) {
        store.updateCardStatus(id, to);
        store.movedByHand([id]);
      }
      machines.check();
    };
    list(...rows);
    for (const thread of now) read(thread, [approval]);
    expect(asks()).toEqual({ 'page-0/approval': 'open', 'page-0/page-0-1-1': 'behind_another_ask', 'page-1/approval': 'open' });
    moveBoth('open', 'done');
    const both = { 'page-0/approval': 'open', 'page-0/page-0-1-1': 'open', 'page-1/approval': 'open', 'page-1/page-1-1-1': 'open' };
    expect([asks(), store.listCards('open').length, told.length]).toEqual([both, 2, 3]);
    moveBoth('done', 'open');
    expect([asks(), store.listCards('open').length]).toEqual([both, 4]);
    for (const one of rows) row({ ...one, updatedAt: at(5) });
    expect([asks(), store.listCards('open').length, told.length]).toEqual([both, 4, 3]);
    // So it is after a start.
    const next = byHand(store);
    next.list(...rows);
    for (const thread of now) next.read(thread, [approval]);
    expect([asks(), store.listCards('open').length, next.told]).toEqual([both, 4, []]);
    for (const thread of threads(NEEDS('Choose the colour'))) next.read(thread, [approval]);
    expect(asks()).toEqual({ 'page-0/approval': 'open', 'page-0/page-0-1-1': 'superseded_in_t3', 'page-0/page-0-2-1': 'open',
      'page-1/approval': 'open', 'page-1/page-1-1-1': 'asked_again_later', 'page-1/page-1-2-1': 'open' });
    expect([store.listCards('open').length, next.told]).toEqual([4, [['one', ['page-0']], ['one', ['page-1']]]]);
  });

  it('stays next to a card that the person opened again also when the thread was archived, until T3 asks for the same approval once more', () => {
    const { store, machines, list, row, read, asks } = byHand();
    const approval = { ...FORM, id: 'approval', kind: 'permission' };
    const page = ran('page', 'New start page', { says: [NEEDS('Choose the logo')] }, { by: BY_ITSELF[0][1], says: [QUESTION] });
    const shop = ran('shop', 'New shop', ASKED, { by: BY_ITSELF[0][1], status: 'running' });
    const waits = { ...shop[0], pendingRuntimeRequest: approval, updatedAt: approval.createdAt };
    const arrive = () => {
      list(page[0], waits);
      read(page);
      read(shop, [approval]);
    };
    arrive();
    expect(asks()).toEqual({ 'page/page-1-1': 'open', 'page/page-2-1': 'behind_another_ask', 'shop/approval': 'open', 'shop/shop-1-1': 'behind_another_ask' });
    const ids = store.listCards('open').map(({ id }) => id);
    for (const status of ['done', 'open'] as const) {
      for (const id of ids) store.updateCardStatus(id, status);
      store.movedByHand(ids);
      machines.check();
    }
    const all = { 'page/page-1-1': 'open', 'page/page-2-1': 'open', 'shop/approval': 'open', 'shop/shop-1-1': 'open' };
    expect([asks(), store.listCards('open').length]).toEqual([all, 4]);
    list();
    expect(store.listCards('open')).toEqual([]);
    arrive();
    expect([asks(), store.listCards('open').length]).toEqual([all, 4]);
    // The approval is given, and the agent needs it for its next step too.
    row({ ...shop[0], updatedAt: at(5) });
    read(shop);
    expect([asks()['shop/shop-1-1'], store.listCards('open').length]).toEqual(['open', 3]);
    const next = { ...approval, createdAt: at(6) };
    row({ ...waits, pendingRuntimeRequest: next, updatedAt: at(6) });
    read(shop, [next]);
    expect([asks(), store.listCards('open').length]).toEqual([{ ...all, 'shop/shop-1-1': 'behind_another_ask' }, 3]);
  });

  it.each(['the list', 'a read of the thread'])('goes behind an approval that %s names under the ID of one that was over, unless that is older news', (by) => {
    const { store, machines, told, list, row, read, asks } = byHand();
    const page = ran('page', 'New start page', ASKED, { by: BY_ITSELF[0][1], status: 'running' });
    const first = { ...FORM, id: 'approval', kind: 'permission' };
    const names = (request: object, minute: number) => (by === 'the list'
      ? row({ ...page[0], pendingRuntimeRequest: request, updatedAt: at(minute) }) : read(page, [request]));
    list({ ...page[0], pendingRuntimeRequest: first, updatedAt: first.createdAt });
    read(page, [first]);
    machines.update('studio', { type: 'runtime-request.updated', threadId: 'page', request: { ...first, status: 'resolved', resolvedAt: at(5) } });
    names(first, 5);
    expect([asks(), told.length]).toEqual([{ 'page/approval': 't3_request_completed', 'page/page-1-1': 'open' }, 2]);
    names({ ...first, createdAt: at(6) }, 6);
    expect([asks(), told.length]).toEqual([{ 'page/approval': 'open', 'page/page-1-1': 'behind_another_ask' }, 3]);
    expect(store.listCards('open').map((card) => linkedSource(card)!.askId)).toEqual(['approval']);
  });

  /** T3 uses the ID of an approval once more for the agent's next step, and gives it a new time. */
  describe('goes behind an approval that T3 asks for once more, which has its card again', () => {
    const shop = ran('shop', 'New shop', ASKED, { by: BY_ITSELF[0][1], status: 'running' });
    const first = { ...FORM, id: 'approval', kind: 'permission' };
    const again = { ...first, createdAt: at(7) };
    type Hand = ReturnType<typeof byHand>;
    const arrives = ({ list, read }: Hand, request: object | null, minute: number) => {
      list({ ...shop[0], pendingRuntimeRequest: request, updatedAt: at(minute) });
      read(shop, request ? [request] : []);
    };
    const byPerson = ({ store, machines }: Hand, ...moves: ('done' | 'open')[]) => {
      const [{ id }] = store.listCards('open');
      for (const status of moves) {
        store.updateCardStatus(id, status);
        store.movedByHand([id]);
        machines.check();
      }
    };

    it.each<[string, boolean, (d: Hand) => Hand]>([
      ['after the person gave the first one in T3', true, (d) => { arrives(d, null, 5); return d; }],
      ['while Dusk heard nothing of the first one', false, (d) => d],
      ['and Dusk was off meanwhile', false, ({ store }) => byHand(store)],
    ])('%s', (_when, isOver, between) => {
      for (const moves of [[], ['done'], ['done', 'open']] as const) {
        const before = byHand();
        arrives(before, first, 4);
        byPerson(before, ...moves);
        const d = between(before);
        const { length } = d.told;
        arrives(d, again, 8);
        const last = (moves as readonly string[]).at(-1);
        // One card for one stop, unless both cards are on the list already and nothing said that the first one was over.
        const isNextToIt = !isOver && last === 'open';
        expect([moves, d.asks()]).toEqual([moves, { 'shop/approval': 'open', 'shop/shop-1-1': isNextToIt ? 'open' : 'behind_another_ask' }]);
        expect(d.store.listCards('open').map((card) => linkedSource(card)!.askId).sort()).toEqual(['approval', ...(isNextToIt ? ['shop-1-1'] : [])]);
        // A card that never left the list does not ring again.
        expect([moves, d.told.length - length]).toEqual([moves, isOver || last === 'done' ? 1 : 0]);
        // It is the same one from then on.
        byPerson(d, 'done');
        arrives(d, again, 9);
        expect([moves, d.asks()]).toEqual([moves, { 'shop/approval': 'open', 'shop/shop-1-1': 'open' }]);
      }
    });

    it('also from Later, unless nothing said that the first one was over', () => {
      for (const isOver of [true, false]) {
        const d = byHand();
        arrives(d, first, 4);
        const [{ id }] = d.store.listCards('open');
        d.store.updateCardStatus(id, 'snoozed', { snoozedUntil: new Date(Date.now() + 3_600_000).toISOString() });
        if (isOver) arrives(d, null, 5);
        const { length } = d.told;
        arrives(d, again, 8);
        expect([isOver, d.store.getCardById(id)!.status]).toEqual([isOver, isOver ? 'open' : 'snoozed']);
        expect([isOver, d.told.length - length]).toEqual([isOver, isOver ? 1 : 0]);
      }
    });

    it('but not for the same one, which stays put away when its machine was taken out of Connections and is back', () => {
      const before = byHand();
      arrives(before, first, 4);
      byPerson(before, 'done');
      before.machines.remove('studio');
      const d = byHand(before.store, 'online', [], at(9));
      arrives(d, first, 9);
      d.machines.check();
      expect(d.asks()).toEqual({ 'shop/approval': 'open', 'shop/shop-1-1': 'open' });
      expect(d.store.listCards('open').map((card) => linkedSource(card)!.askId)).toEqual(['shop-1-1']);
      // The next one is news there too.
      arrives(d, again, 10);
      expect(d.store.listCards('open').map((card) => linkedSource(card)!.askId)).toEqual(['approval']);
    });

    it('also when T3 asked for it while its machine was taken out of Connections', () => {
      const before = byHand();
      arrives(before, first, 4);
      byPerson(before, 'done');
      before.machines.remove('studio');
      // Pairing again sets addedAt after `again` (at(7)); the confirmed later asking on a known card still alerts.
      const d = byHand(before.store, 'online', [], at(9));
      arrives(d, again, 9);
      d.machines.check();
      expect(d.asks()).toEqual({ 'shop/approval': 'open', 'shop/shop-1-1': 'behind_another_ask' });
      const opened = d.store.listCards('open');
      expect(opened.map((card) => linkedSource(card)!.askId)).toEqual(['approval']);
      expect(d.told.length).toBe(1);
      expect(d.store.hasPushBeenSent(askPushAlias(opened[0], 'this-device')!)).toBe(false);
    });

    it('and stays put away after re-pairing when a later asking replaced an open one before it was put away', () => {
      const before = byHand();
      arrives(before, first, 4);
      const { length } = before.told;
      arrives(before, again, 7);
      // Card stayed open: keeps first.createdAt for alert dedup, no second alert, remembers again.createdAt.
      expect(before.told.length - length).toBe(0);
      expect(before.store.listCards('open')[0].askCreatedAt).toBe(first.createdAt);
      expect(linkedSource(before.store.listCards('open')[0])?.askAt).toBe(again.createdAt);
      byPerson(before, 'done');
      before.machines.remove('studio');
      const d = byHand(before.store, 'online', [], at(9));
      arrives(d, again, 9);
      d.machines.check();
      expect(d.store.listCards('open').map((card) => linkedSource(card)!.askId)).toEqual(['shop-1-1']);
      expect(d.told).toEqual([]);
      // A third asking after that is news again.
      const third = { ...first, createdAt: at(10) };
      arrives(d, third, 10);
      expect(d.store.listCards('open').map((card) => linkedSource(card)!.askId)).toEqual(['approval']);
      expect(d.told.length).toBe(1);
    });

    it('and gets a new card and alert when the earlier put-away card was pruned after 30 days', () => {
      const d = byHand();
      arrives(d, first, 4);
      const [{ id: oldCardId }] = d.store.listCards('open');
      const alias = askAlias('studio', 'shop', first.id);
      d.store.markPushSent(alias, oldCardId);
      byPerson(d, 'done');
      const longAgo = new Date(Date.now() - 31 * DAY).toISOString();
      d.store.db.prepare('UPDATE cards SET updated_at = ? WHERE id = ?').run(longAgo, oldCardId);
      expect(d.store.pruneOldResolvedCards(30)).toBe(1);
      expect(d.askStore.prune(30)).toBe(0);
      expect(d.store.getCardById(oldCardId)).toBeNull();
      // The old occurrence stays ignored with no replacement card or alert.
      const beforeSecond = d.told.length;
      arrives(d, first, 5);
      expect(d.store.listCards('open').map((card) => linkedSource(card)!.askId)).toEqual(['shop-1-1']);
      expect(d.told.length - beforeSecond).toBe(0);
      // A genuinely newer asking clears the dangling card ID, files a fresh card, and releases the old push alias.
      arrives(d, again, 8);
      expect(d.asks()).toEqual({ 'shop/approval': 'open', 'shop/shop-1-1': 'behind_another_ask' });
      expect(d.store.listCards('open').map((card) => linkedSource(card)!.askId)).toEqual(['approval']);
      expect(d.told.length - beforeSecond).toBe(1);
      expect(d.store.hasPushBeenSent(alias)).toBe(false);
    });

    it('whatever a read from before it says of the first one', () => {
      const d = byHand();
      arrives(d, first, 4);
      d.machines.update('studio', { type: 'runtime-request.updated', threadId: 'shop', request: { ...first, status: 'resolved', resolvedAt: at(5) } });
      d.machines.update('studio', { type: 'runtime-request.updated', threadId: 'shop', request: again });
      expect(d.asks()).toEqual({ 'shop/approval': 'open', 'shop/shop-1-1': 'behind_another_ask' });
      const { length } = d.told;
      for (const status of ['resolved', 'pending']) d.read(shop, [{ ...first, status, resolvedAt: status === 'resolved' ? at(5) : null }]);
      expect([d.asks(), d.told.length - length]).toEqual([{ 'shop/approval': 'open', 'shop/shop-1-1': 'behind_another_ask' }, 0]);
    });

    it('with an alert and without the words of the first one, which the history reader had put on its card', () => {
      const d = byHand();
      d.store.upsertCard({
        fingerprint: 'the-readers', kind: 'decision', workspace: 'general', priority: 'high', basePriority: 'high', score: 50, status: 'open',
        title: 'New shop', summary: 'Run make old', body: 'Run make old', recommendedDefault: null, defaultDeadlinePkt: null, reversibleDefault: false,
        items: [], threadId: '@studio/shop', threadTitle: 'New shop', threadLink: null, askMessageId: null, sourceRef: 't3:shop', sender: null,
        channel: 'T3 Thread', buriedTurns: 0, askCreatedAt: first.createdAt, snoozedUntil: null, resolvedAt: null, resolutionNote: null, appliedRuleIds: [],
        metadata: { t3RuntimeRequest: { type: 'approval_request', requestId: first.id, status: 'waiting' } },
      });
      arrives(d, first, 4);
      expect(d.store.listCards('open').map(({ body }) => body)).toEqual(['Run make old']);
      byPerson(d, 'done');
      arrives(d, null, 5);
      const { length } = d.told;
      arrives(d, again, 8);
      expect(d.store.listCards('open')).toMatchObject([{ body: expect.not.stringContaining('make old'), askCreatedAt: again.createdAt }]);
      expect(d.told.length - length).toBe(1);
      expect(d.store.hasPushBeenSent(pushKey(d.store.listCards('open')[0]))).toBe(false);
    });

    it('with its own words when it is a form, for which its card waits', () => {
      const words = (question: string) => ({ ...WORDS, questions: readQuestions([{ id: 'colour', header: 'Header', question, options: [{ label: 'Blue', description: '' }] }]) });
      for (const isOff of [true, false]) {
        const before = byHand();
        before.list({ ...shop[0], pendingRuntimeRequest: FORM, updatedAt: at(4) });
        before.read(shop, [FORM], [words('Which colour?')]);
        byPerson(before, 'done');
        const d = isOff ? byHand(before.store) : before;
        const later = { ...FORM, createdAt: at(7) };
        d.list({ ...shop[0], pendingRuntimeRequest: later, updatedAt: at(7) });
        const said = () => d.store.listCards('open').filter((card) => linkedSource(card)!.askId === FORM.id).map(({ body }) => body);
        expect([isOff, said().filter((body) => body.includes('Which colour?'))]).toEqual([isOff, []]);
        d.read(shop, [later], [words('Which font?')]);
        expect([isOff, said()]).toEqual([isOff, [expect.stringContaining('Which font?')]]);
        // A read from before the later one brings the words of the first one again.
        d.read(shop, [FORM], [words('Which colour?')]);
        expect([isOff, said()]).toEqual([isOff, [expect.stringContaining('Which font?')]]);
      }
    });

    it('without inheriting a put-away form\'s words or alerting with them after an empty row or a wordless read', () => {
      vi.useFakeTimers();
      try {
        const words = (question: string, id = WORDS.id) => ({
          ...WORDS, id, questions: readQuestions([{ id: 'colour', header: 'Header', question, options: [{ label: 'Blue', description: '' }] }]),
        });
        for (const via of ['empty-row', 'wordless-read'] as const) {
          const d = byHand();
          const said = () => d.store.listCards('open').filter((card) => linkedSource(card)!.askId === FORM.id).map(({ body }) => body);
          d.list({ ...shop[0], pendingRuntimeRequest: FORM, updatedAt: at(4) });
          d.read(shop, [FORM], [words('Which colour?', 'item-a')]);
          expect(said()).toEqual([expect.stringContaining('Which colour?')]);
          byPerson(d, 'done');
          const { length } = d.told;
          const laterForm = { ...FORM, createdAt: at(7) };
          if (via === 'empty-row') {
            d.row({ ...shop[0], pendingRuntimeRequest: null, updatedAt: at(5) });
            d.row({ ...shop[0], pendingRuntimeRequest: laterForm, updatedAt: at(7) });
          } else {
            d.read(shop, [laterForm], []);
          }
          // Must wait for B's words rather than reopening or alerting with A's wording.
          expect([via, said(), d.told.length - length]).toEqual([via, [], 0]);
          d.read(shop, [laterForm], [words('Which font?', 'item-b')]);
          expect([via, said(), d.told.length - length]).toEqual([via, [expect.stringContaining('Which font?')], 1]);
        }
      } finally {
        vi.useRealTimers();
      }
    });

    it('without keeping the first form\'s words over a live update, or dropping new words heard just before it', () => {
      const words = (question: string, status = 'waiting', id = WORDS.id) => ({
        ...WORDS, id, status, answers: status === 'completed' ? { colour: 'Blue' } : null,
        questions: readQuestions([{ id: 'colour', header: 'Header', question, options: [{ label: 'Blue', description: '' }] }]),
      });
      const d = byHand();
      const said = () => d.store.listCards('open').filter((card) => linkedSource(card)!.askId === FORM.id).map(({ body }) => body);
      d.list({ ...shop[0], pendingRuntimeRequest: FORM, updatedAt: at(4) });
      d.read(shop, [FORM], [words('Which colour?')]);
      expect(said()).toEqual([expect.stringContaining('Which colour?')]);
      // Dusk never heard that the first one ended; T3 sends the next form live under the same ID.
      const second = { ...FORM, createdAt: at(7) };
      d.machines.update('studio', { type: 'runtime-request.updated', threadId: 'shop', request: second });
      expect(said().filter((body) => body.includes('Which colour?'))).toEqual([]);
      d.machines.update('studio', { type: 'question.updated', threadId: 'shop', item: words('Which font?') as never });
      expect(said()).toEqual([expect.stringContaining('Which font?')]);
      // Once that one ends, trailing words of it stay dropped, while new words heard just before the third one stay.
      d.machines.update('studio', { type: 'runtime-request.updated', threadId: 'shop', request: { ...second, status: 'resolved', resolvedAt: at(8) } });
      d.machines.update('studio', { type: 'question.updated', threadId: 'shop', item: words('Which font?', 'completed') as never });
      d.machines.update('studio', { type: 'question.updated', threadId: 'shop', item: words('Which size?') as never });
      const third = { ...FORM, createdAt: at(9) };
      d.machines.update('studio', { type: 'runtime-request.updated', threadId: 'shop', request: third });
      expect(said()).toEqual([expect.stringContaining('Which size?')]);
    });

    it('keeps a newer form\'s words when its question arrives before its pending request without an end event', () => {
      const words = (question: string, id: string) => ({
        ...WORDS, id, status: 'waiting', answers: null,
        questions: readQuestions([{ id: 'colour', header: 'Header', question, options: [{ label: 'Blue', description: '' }] }]),
      });
      for (const nextId of ['item-b', 'item-a'] as const) {
        const d = byHand();
        const said = () => d.store.listCards('open').filter((card) => linkedSource(card)!.askId === FORM.id).map(({ body }) => body);
        d.list({ ...shop[0], pendingRuntimeRequest: FORM, updatedAt: at(4) });
        d.read(shop, [FORM], [words('Which colour?', 'item-a')]);
        expect(said()).toEqual([expect.stringContaining('Which colour?')]);
        // Without an end event for A, B's question.updated arrives before B's pending runtime-request.updated.
        d.machines.update('studio', { type: 'question.updated', threadId: 'shop', item: words('Which font?', nextId) as never });
        if (nextId !== 'item-a') expect(said()).toEqual([expect.stringContaining('Which colour?')]);
        const second = { ...FORM, createdAt: at(7) };
        d.machines.update('studio', { type: 'runtime-request.updated', threadId: 'shop', request: second });
        expect([nextId, said()]).toEqual([nextId, [expect.stringContaining('Which font?')]]);
      }
      // Ambiguous case: A had no confirmed words yet when live words arrived before B's pending update -> drops and rereads.
      const amb = byHand();
      const reread: string[] = [];
      amb.machines.onReread = (_env, threadId) => reread.push(threadId);
      amb.list({ ...shop[0], pendingRuntimeRequest: FORM, updatedAt: at(4) });
      amb.machines.update('studio', { type: 'question.updated', threadId: 'shop', item: words('Which font?', 'item-b') as never });
      amb.machines.update('studio', { type: 'runtime-request.updated', threadId: 'shop', request: { ...FORM, createdAt: at(7) } });
      expect(reread).toEqual(['shop']);
    });

    it('and stays over or open despite late rows and late reads of the earlier one', () => {
      // 1. Both approvals are over; a late read of the first must not let a stale row reopen the second.
      const a = byHand();
      arrives(a, first, 4);
      a.machines.update('studio', { type: 'runtime-request.updated', threadId: 'shop', request: { ...first, status: 'resolved', resolvedAt: at(5) } });
      a.machines.update('studio', { type: 'runtime-request.updated', threadId: 'shop', request: again });
      a.machines.update('studio', { type: 'runtime-request.updated', threadId: 'shop', request: { ...again, status: 'resolved', resolvedAt: at(8) } });
      const { length } = a.told;
      a.read(shop, [{ ...first, status: 'resolved', resolvedAt: at(5) }]);
      a.row({ ...shop[0], pendingRuntimeRequest: again, updatedAt: at(7) });
      expect([a.asks(), a.told.length - length]).toEqual([{ 'shop/approval': 't3_request_completed', 'shop/shop-1-1': 'open' }, 0]);

      // 2. A stale row naming the earlier approval must not overwrite the pending later one so a late read closes it.
      const b = byHand();
      arrives(b, again, 7);
      b.row({ ...shop[0], pendingRuntimeRequest: first, updatedAt: at(4) });
      b.read(shop, [{ ...first, status: 'resolved', resolvedAt: at(5) }]);
      expect(b.asks()).toEqual({ 'shop/approval': 'open', 'shop/shop-1-1': 'behind_another_ask' });

      // 3. After a restart with another request on the list row, a late read of the earlier approval must not close the stored later one.
      const c = byHand(b.store);
      const other = { id: 'other', kind: 'permission', status: 'pending', createdAt: at(9) };
      c.list({ ...shop[0], latestVisibleMessage: shop[1][1], pendingRuntimeRequest: other, updatedAt: at(9) });
      c.machines.update('studio', { type: 'projection', threadId: 'shop', projection: {
        messages: shop[1].slice(0, 1), runs: shop[2], runtimeRequests: [{ ...first, status: 'resolved', resolvedAt: at(5) }], turnItems: { questions: [], wrong: [] },
      } as unknown as Projection });
      expect(c.asks()).toMatchObject({ 'shop/approval': 'open', 'shop/other': 'open' });
    });

    it('and stands in front again even when the earlier ask had been marked reopened', () => {
      const d = byHand();
      arrives(d, first, 4);
      d.store.db.prepare('UPDATE environment_asks SET reopened_at = ? WHERE ask_id = ?').run(at(5), first.id);
      arrives(d, null, 5);
      arrives(d, again, 8);
      expect(d.asks()).toEqual({ 'shop/approval': 'open', 'shop/shop-1-1': 'behind_another_ask' });
      expect(d.store.listCards('open').map((card) => linkedSource(card)!.askId)).toEqual(['approval']);
    });
  });

  it('comes up when a sign-in in front of it is put away or over, whatever time T3 gives that one afterwards', () => {
    const page = ran('page', 'New start page', ASKED, { by: BY_ITSELF[0][1], status: 'running' });
    const names = (minute: number) => ({ ...page[0], updatedAt: at(minute),
      pendingRuntimeRequest: { id: 'key', kind: 'user_input', userOnly: true, blocking: true, createdAt: at(minute) } });
    for (const isPutAway of [true, false]) {
      const { store, list, row, read, machines, asks, told } = byHand();
      const signIn = (state: string, endedAt: string | null = null, to = machines) => to.update('studio', { type: 'sign-in.updated', threadId: 'page', item: {
        id: 'key', kind: 'secret', label: 'Shop', words: { reason: 'To read the orders.', url: null, code: null, fields: [], isWhole: true }, askedAt: at(4), state, endedAt, runId: 'run:page:2',
      } } as never);
      list(names(4));
      read(page);
      signIn('pending');
      expect(asks()).toMatchObject({ 'page/key': 'open', 'page/page-1-1': 'behind_another_ask' });
      if (isPutAway) {
        const [{ id }] = store.listCards('open');
        store.updateCardStatus(id, 'done');
        store.movedByHand([id]);
        machines.check();
      } else signIn('cancelled', at(5));
      const { length } = told;
      row(names(6));
      expect([isPutAway, store.listCards('open').map((card) => linkedSource(card)!.askId), told.length - length]).toEqual([isPutAway, ['page-1-1'], 0]);
      if (!isPutAway) continue;
      // Nor does it hold the question back when its machine was taken out of Connections and is back.
      machines.remove('studio');
      const back = byHand(store);
      back.list(names(7));
      back.read(page);
      signIn('pending', null, back.machines);
      back.machines.check();
      expect(store.listCards('open').map((card) => linkedSource(card)!.askId)).toEqual(['page-1-1']);
    }
    // A read that ends the sign-in with an earlier time than the list row still closes it.
    for (const status of ['cancelled', 'resolved'] as const) {
      const ended = byHand();
      ended.list(names(6));
      ended.read(page, [{ id: 'key', kind: 'user_input', userOnly: true, createdAt: at(4), status, resolvedAt: at(5) }]);
      expect(ended.asks()['page/key']).toBe(status === 'cancelled' ? 't3_request_withdrawn' : 't3_request_completed');
      expect(ended.store.listCards('open').map((card) => linkedSource(card)!.askId)).toEqual(status === 'cancelled' ? ['page-1-1'] : []);
    }
  });

  it('gives way to an approval that T3 asks for once more, and the person hears of that one too', async () => {
    const t3 = await anotherMachine();
    const titles = { page: 'New start page', shop: 'New shop' };
    const threads = Object.entries(titles).map(([id, title]) => ran(id, title, ASKED, { by: BY_ITSELF[0][1], status: 'running' }));
    const waits = (minute: number) => {
      const approval = { id: 'approval', kind: 'permission', status: 'pending', createdAt: at(minute) };
      for (const [row, messages, runs] of threads) {
        t3.hold({ ...row, pendingRuntimeRequest: approval, updatedAt: at(minute) }, messages, [approval]);
        t3.state.runs.set(row.id, runs);
      }
      return approval;
    };
    const first = waits(4);
    const d = await dusk(t3);
    await open(d, 'page', 'shop');
    await vi.waitFor(() => expect(d.alerts).toHaveLength(1));
    // The person puts one card away, and gives both in T3.
    await move(d, await byThread(d, titles.page), 'done');
    for (const [row] of threads) t3.live(row.id, 'runtime-request.updated', { ...first, status: 'resolved', resolvedAt: at(5) });
    await vi.waitFor(() => expect(d.asks()).toMatchObject({ 'page/page-1-1': 'open', 'shop/shop-1-1': 'open' }), { timeout: 5000 });
    await vi.waitFor(() => expect(d.alerts).toHaveLength(3));
    waits(6);
    for (const [row] of threads) t3.send(t3.updated(t3.rows.get(row.id)!));
    await vi.waitFor(() => expect(d.asks()).toMatchObject({ 'page/page-1-1': 'behind_another_ask', 'shop/shop-1-1': 'behind_another_ask' }), { timeout: 5000 });
    await open(d, 'page', 'shop');
    await vi.waitFor(() => expect(d.alerts).toHaveLength(5), { timeout: 5000 });
  });

  it('ignores an in-flight end lookup for an earlier approval once a newer one opens under the same ID', async () => {
    const t3 = await anotherMachine();
    const [row, messages, runs] = ran('shop', 'New shop', ASKED, { by: BY_ITSELF[0][1], status: 'running' });
    const first = { id: 'approval', kind: 'permission', status: 'pending', createdAt: at(4) };
    const second = { id: 'approval', kind: 'permission', status: 'pending', createdAt: at(7) };
    t3.hold({ ...row, pendingRuntimeRequest: first, updatedAt: at(4) }, messages, [first]);
    t3.state.runs.set('shop', runs);
    const d = await dusk(t3);
    await open(d, 'shop');
    await vi.waitFor(() => expect(d.asks()).toMatchObject({ 'shop/approval': 'open' }));

    // A disappears from the list, starting onUnclear's lookup while its resolved result is held in flight.
    let releaseLookup!: () => void;
    t3.state.holdReads = new Promise<void>((resolve) => { releaseLookup = resolve; });
    const readsBefore = t3.state.reads.length;
    t3.hold({ ...row, pendingRuntimeRequest: null, updatedAt: at(5) }, messages, [{ ...first, status: 'resolved', resolvedAt: at(5) }]);
    t3.send(t3.updated(t3.rows.get('shop')!));
    await vi.waitFor(() => expect(t3.state.reads.length).toBeGreaterThan(readsBefore), { timeout: 5000 });

    // While A's lookup is still in flight, B opens under the same ID.
    t3.hold({ ...row, pendingRuntimeRequest: second, updatedAt: at(7) }, messages, [second]);
    t3.live('shop', 'runtime-request.updated', second);
    await vi.waitFor(() => expect(d.asks()).toMatchObject({ 'shop/approval': 'open', 'shop/shop-1-1': 'behind_another_ask' }), { timeout: 5000 });

    // Now A's resolved lookup arrives: it must be discarded and must not close B or mark B finished.
    releaseLookup();
    t3.state.holdReads = null;
    await later();
    expect(d.asks()).toMatchObject({ 'shop/approval': 'open', 'shop/shop-1-1': 'behind_another_ask' });
    expect((await byThread(d, 'New shop')).status).toBe('open');
    // Ordinary rows still keep B open, and a genuine live cancellation still closes B.
    t3.send(t3.updated(t3.rows.get('shop')!));
    await later();
    expect(d.asks()).toMatchObject({ 'shop/approval': 'open' });
    t3.live('shop', 'runtime-request.updated', { ...second, status: 'cancelled', resolvedAt: at(8) });
    await vi.waitFor(() => expect(d.asks()).toMatchObject({ 'shop/approval': 't3_request_cancelled', 'shop/shop-1-1': 'open' }), { timeout: 5000 });
  });

  it('leaves it to the closing lines where a message has them, whatever else it asks', async () => {
    const t3 = await anotherMachine();
    t3.hold(...stopped('done', 'Done', `Should the page have a footer? I added one.\n\n${DONE}`));
    t3.hold(...stopped('needs', 'Needs', `Which header do you like?\n\n${NEEDS('Choose the header')}`));
    const d = await dusk(t3);
    await open(d, 'needs');
    expect(await byThread(d, 'Needs')).toMatchObject({ summary: 'Choose the header' });
    expect(d.asks()).toEqual({ 'needs/needs-ask': 'open' });
  });

  it.each(['failed', 'interrupted', 'cancelled'])('stands when its run was %s after it, unless the agent only spoke to itself', async (status) => {
    const t3 = await anotherMachine();
    hold(t3, ran('page', 'New start page', { says: [QUESTION], status }));
    hold(t3, ran('log', 'Read the log', { says: ['The log is long. How far is the build?'], status }));
    hold(t3, ran('back', 'Taken back', { says: [QUESTION], status: 'rolled_back' }));
    hold(t3, ran('other', 'Other', ASKED));
    const d = await dusk(t3);
    // A run that failed has a card of its own, and one card says both.
    const failed = status === 'failed';
    await open(d, 'other', 'page', ...(failed ? ['log'] : []));
    expect(d.asks()).toEqual({ 'other/other-1-1': 'open',
      ...(failed ? { 'page/failed:run:page:1': 'open', 'page/page-1-1': 'behind_another_ask', 'log/failed:run:log:1': 'open' } : { 'page/page-1-1': 'open' }) });
  });

  it('stays the same card over a restart, and one the person put away stays away', async () => {
    const t3 = await anotherMachine();
    t3.hold(...stopped('page', 'New start page'));
    t3.hold(...stopped('done', 'Dealt with'));
    const d = await dusk(t3);
    await open(d, 'done', 'page');
    await vi.waitFor(() => expect(d.alerts).toHaveLength(1));
    const { id } = await byThread(d, 'New start page');
    await d.call('POST', `/cards/${encodeURIComponent((await byThread(d, 'Dealt with')).id)}/status`, { status: 'done' });
    await d.close();
    const next = await dusk(t3, d.dbPath);
    await next.shows('New start page');
    await open(next, 'page');
    await later();
    expect(await next.board()).toMatchObject({ 'New start page': { id, status: 'open' }, 'Dealt with': { status: 'done' } });
    expect(next.alerts).toEqual([]);
  });

  it('counts for its machine in setup, and says how many threads have yet to be read', async () => {
    const t3 = await anotherMachine();
    t3.hold(...stopped('page', 'New start page'));
    t3.hold(...stopped('total', 'Shipping cost', OFFER));
    t3.hold(...stopped('photos', 'Sort the photos', 'All 40 photos are sorted by date.'));
    const d = await dusk(t3);
    await open(d, 'page', 'total');
    await vi.waitFor(() => expect(d.environments.threadLists()).toMatchObject([{ environmentId: 'studio', waiting: 2, unread: 0 }]));
  });
});

/** What T3 puts into a thread that the person did not write. All of it starts a run. */
const BY_ITSELF: [string, Partial<Said>][] = [
  ['a test in the background ended', { createdBy: 'agent', text: 'The command in the background has ended.' }],
  ['a helper of the agent sent its result', { createdBy: 'agent', text: 'The helper is done: all links work.' }],
  ['T3 made room in the conversation', { createdBy: 'system', text: 'The conversation was made shorter.' }],
  ['a schedule of the person began', { createdBy: 'user', scheduledTaskId: 'task-1', text: 'Check the links every morning.' }],
  ['another agent wrote', { createdBy: 'agent', senderThreadId: 'lead', text: 'Tell me how far you are.' }],
  ['an agent on another machine wrote', { createdBy: 'agent', linkedSender: { environmentId: 'laptop', threadId: 'lead' }, text: 'Tell me how far you are.' }],
];

describe('What a report repeats', () => {
  const list = '\n- Choose the lamp.\n- Book the hall for Friday.';
  const changed = list.replace('Friday', 'Monday');
  it.each([
    ['Waiting on you:', changed, false],
    ['What I need from you:', changed, false],
    ['Waiting on you:', list, true],
    ['What I need from you:', list, true],
    ['Which of these do you want?', '', true],
  ] as const)('compares the list after a reminder of %s with %s', (label, below, same) => {
    const d = byHand();
    const runs = [{ says: [label + list] }, { by: BY_ITSELF[4][1], says: ['## Still open\n\n' + label + list] }];
    const before = ran('page', 'Page', ...runs);
    d.list(before[0]);
    d.read(before);
    expect(d.asks()['page/page-2-1']).toBe('repeated_question');
    const after = ran('page', 'Page', ...runs, { by: BY_ITSELF[3][1], says: [label + below] });
    d.list(after[0]);
    d.read(after);
    expect(d.store.listCards('open').map((c) => c.askMessageId).sort()).toEqual(same ? ['page-3-1'] : ['page-1-1', 'page-3-1']);
  });

  const chairs = 'Should I order the oak chairs or the pine ones?';
  const lead = 'I have checked ' + Array.from({ length: 36 }, (_, i) => 'order ' + (i + 1)).join(', ') + ' and ';
  it.each([
    [lead + 'the bill. Shall I send it?', lead + 'the offer. Shall I send it?', false],
    [lead + 'the bill. Should I remove the redirect?', 'Still open: should I remove the redirect?', true],
    ['Should I remove the redirect?', 'The prices are here. Should I remove the redirect?', false],
    ['I looked at the page. Should I remove the redirect?', 'The prices are here. Still open: should I remove the redirect?', true],
    [chairs, 'Still open: should I order the oak chairs or the pine ones?', true],
    [chairs, 'Still open: should I order the OAK chairs, or the pine ones?', true],
    [chairs, 'Please sign in to the till.\n\nStill open: ' + chairs, false],
    [chairs, 'I need the password for the till from you.\n\nStill open: ' + chairs, false],
    ['The invoice for Harbour is ready. Should I send it today?', 'The invoice for Mill is ready. Same question for this one: should I send it today?', false],
    ['Which colour should the menu have?\n\nGreen or blue.', 'Still open: which colour should the menu have?\n\nBlue is sold out, so it is green or red.', false],
    [chairs, 'Should I order the oak chairs or the pine ones? Which lamp do you want?', false],
    ['The offer is ready. Should I send it today, or wait until Monday?', 'The invoice is ready. Should I send it today, or wait until Monday?', false],
  ] as const)('%s followed by %s', (one, two, same) => {
    const d = byHand();
    const thread = ran('page', 'Page', { says: [one] }, { by: BY_ITSELF[4][1], says: [two] });
    d.list(thread[0]);
    d.read(thread);
    expect(d.store.listCards('open').map((c) => c.askMessageId).sort()).toEqual(same ? ['page-1-1'] : ['page-1-1', 'page-2-1']);
  });
});

describe.each(['link alone', 'local first', 'link first'])('Two questions on one thread, %s', (first) => {
  const original = 'Should I remove the redirect?';
  const different = 'Should I order the oak chairs or the pine ones?';
  const third = 'Which colour should the page have?';

  async function inbox(initial: Run, status = 'open') {
    const { askWaitMs } = READER_BOUNDS;
    Object.assign(READER_BOUNDS, { askWaitMs: 200 });
    cleanup.push(() => { Object.assign(READER_BOUNDS, { askWaitMs }); });
    const t3 = await anotherMachine('studio');
    const history = first === 'link alone' ? null : ownHistory();
    const dbPath = ruleSince(0);
    const seed = new Store(dbPath);
    for (const key of ['answers_read_since', 'agent_turns_quiet_before', 'plain_questions_quiet_before', 'discovery_start']) seed.setMeta(key, at(0));
    seed.close();
    const reads = plan();
    const runs = initial.by ? [{ says: [status === 'closing' ? NEEDS('Choose the logo') : 'The page is ready.'] }, initial] : [initial];
    let pending = status === 'approval';
    let write = 0;
    const save = (linkWindow = Infinity) => {
      const thread = ran('page', 'Page', ...runs);
      thread[2].forEach((run, i) => { run.userMessageId = runs[i].by?.id ?? 'page-' + (i + 1); });
      hold(t3, [thread[0], thread[1].slice(-linkWindow), thread[2]]);
      if (pending) {
        const request = { id: 'permission', kind: 'permission', status: 'pending', createdAt: at(2) };
        t3.hold({ ...thread[0], pendingRuntimeRequest: request }, thread[1], [request]);
      }
      history?.hold(...thread);
      history?.stores(++write * 5000);
      return thread[0];
    };
    save();
    const boot = async () => {
      const d = await dusk(t3, dbPath, history?.config ?? { t3EnvironmentId: 'studio' }, undefined,
        status === 'another day' ? { readAnswer: reads.readAnswer } : {});
      await d.environments.checkLocal();
      await d.shows('Page');
      return d;
    };
    let d = await boot();
    const cards = () => [...d.store.listCards('open'), ...d.store.listCards('snoozed')].filter((c) => c.threadTitle === 'Page');
    await vi.waitFor(() => expect(cards()).toHaveLength(1));
    const check = async () => {
      history?.stores(++write * 5000);
      await d.sync.syncNow(true);
      reconcileCards(d.store);
    };
    const say = async (run: Run) => {
      runs.push(run);
      const row = save();
      if (first === 'local first') await d.sync.syncNow(true);
      t3.send(t3.updated(row));
    };
    const report = async (text: string, by = BY_ITSELF[4][1]) => {
      await say({ by, says: [text] });
      const id = `page-${runs.length}-1`;
      await vi.waitFor(() => expect(d.asks()['page/' + id]).toBeDefined());
      if (d.asks()['page/' + id] === 'open') await vi.waitFor(() => expect(cards().some((c) => c.askMessageId === id)).toBe(true));
      await check();
      return id;
    };
    const approve = () => { pending = false; save(); t3.drop(); };
    const restart = async () => { await d.close(); d = await boot(); await check(); };
    const offline = async (more: Run[], linkWindow?: number) => {
      await d.close();
      runs.push(...more);
      save(linkWindow);
      d = await boot();
      await check();
    };
    return { get d() { return d; }, cards, report, restart, say, reads, approve, offline };
  }

  type Box = Awaited<ReturnType<typeof inbox>>;
  const moveToTuesday = async (box: Box) => {
    const [card] = box.cards();
    const id = forAsk(replyIds('reply', 'move'), card.askMessageId!).messageId;
    await box.say({ by: { text: 'Move it to Tuesday next week.', id }, says: ['I noted the date.'] });
    await vi.waitFor(() => expect(box.reads.asked).toHaveLength(1));
    box.reads.says({}, { moved: { 1: { words: 'Move it to Tuesday next week', day: TUESDAY } } });
    await vi.waitFor(() => expect(box.cards()[0]?.items[0].needed?.day).toBe(TUESDAY));
  };
  const messages = (box: Box) => box.cards().map((card) => card.askMessageId).sort();
  const reminder = 'The prices are here. Still open: ' + original;
  const heading = 'The paint is here.\n\n## Still open\n\n' + original;

  it('keeps Tuesday beside a long report missing its start and a scheduled question', async () => {
    const box = await inbox({ says: [original] }, 'another day');
    const [card] = box.cards();
    await moveToTuesday(box);
    // The link sends only its last page. Local history still has the start of the report.
    const progress = Array.from({ length: 75 }, (_, i) => `Checked link ${i + 1}.`);
    await box.offline([
      { by: BY_ITSELF[4][1], says: [...progress, original] },
      { by: BY_ITSELF[3][1], says: ['Which lamp do you want?'] },
    ], 75);
    const check = async () => {
      await vi.waitFor(() => expect(messages(box)).toEqual(['page-1-1', 'page-3-76', 'page-4-1']));
      expect(box.d.store.getCardById(card.id)).toMatchObject({ status: 'open', items: [{ needed: { day: TUESDAY } }] });
    };
    await check();
    const lamp = box.cards().find((one) => one.askMessageId === 'page-4-1')!;
    // With local history the lamp alert can wait until the next start.
    const alerts = box.d.alerts;
    await box.restart();
    await check();
    await vi.waitFor(() => expect([...alerts, ...box.d.alerts]).toEqual([lamp.id]));
  });

  describe('After a reminder', () => {
    const lamp = 'The hall is painted. Which lamp do you want?';
    const schedule = BY_ITSELF[3][1];
    const reply = async (box: Box, id: string) => {
      const card = box.cards().find((c) => c.askMessageId === id)!;
      const sent = await box.d.call('POST', `/cards/${encodeURIComponent(card.id)}/reply`,
        { message: 'Yes please.', clientRequestId: 'answer', expectedAskMessageId: id });
      expect(sent.status).toBe(200);
    };

    it.each(['reply to redirect', 'reply to lamp', 'same question', 'closing lines'])('keeps the original beside a scheduled question until %s', async (then) => {
      const box = await inbox({ says: [original] });
      const chairs = then === 'reply to lamp' ? [await box.report(different)] : [];
      await box.report(reminder);
      const newest = await box.report(lamp, schedule);
      const waiting = ['page-1-1', ...chairs, newest];
      expect(messages(box)).toEqual(waiting);
      await box.restart();
      await box.report(heading);
      expect(messages(box)).toEqual(waiting);
      expect(box.d.alerts).toEqual([]);
      if (then === 'same question' || then === 'closing lines') {
        const text = then === 'same question' ? 'The menu is done. ' + original : NEEDS('Choose the logo');
        const last = await box.report(text, schedule);
        expect(messages(box)).toEqual([last]);
      } else {
        const id = then === 'reply to lamp' ? newest : 'page-1-1';
        await reply(box, id);
        await vi.waitFor(() => expect(messages(box)).toEqual(waiting.filter((one) => one !== id)));
      }
    });

    it.each([
      ['plain question', original, 'The prices are here. Still open: '],
      ['list', 'What I need from you:\n- Remove the redirect.\n- Choose the paint.', '## Still open\n\n'],
    ])('keeps the newer copy of a %s beside the next scheduled question', async (_, text, lead) => {
      const box = await inbox({ says: [text] });
      await box.report(lead + text);
      const newer = await box.report(text, schedule);
      expect(messages(box)).toEqual([newer]);
      const next = await box.report(lamp, schedule);
      expect(messages(box)).toEqual([newer, next]);
      await box.restart();
      expect(messages(box)).toEqual([newer, next]);
    });

    it.each(['behind an approval', 'while offline'])('keeps both questions when the first came %s', async (when) => {
      const approval = when === 'behind an approval';
      const box = await inbox({ says: [approval ? original : third] }, approval ? 'approval' : 'open');
      if (approval) await box.report(reminder);
      else await box.offline([{ by: schedule, says: [original] }, { by: BY_ITSELF[4][1], says: [reminder] }]);
      const newest = await box.report(lamp, schedule);
      if (approval) {
        expect(box.cards().map((c) => linkedSource(c)?.askId)).toEqual(['permission']);
        box.approve();
      }
      const check = () => vi.waitFor(() => expect(messages(box)).toEqual([approval ? 'page-1-1' : 'page-2-1', newest]));
      await check();
      await box.restart();
      await check();
    });

    it.each([
      ['same list', ['page-2-1', 'page-4-1']],
      ['different question', ['page-1-1', 'page-2-1', 'page-4-1']],
      ['first question also offline', ['page-2-1', 'page-3-1', 'page-5-1']],
      ['answer in between', ['page-5-1']],
    ] as const)('checks a reminder and a scheduled turn that both arrived offline: %s', async (what, expected) => {
      const list = 'What I need from you:\n- Choose the paint.\n- Book the hall for Friday.';
      const together = what === 'first question also offline';
      const box = await inbox({ says: [together ? third : list] });
      await box.report(different);
      const runs: Run[] = [{ by: BY_ITSELF[4][1], says: ['## Still open\n\n' + list] }];
      if (together) runs.unshift({ by: schedule, says: [list] });
      if (what === 'answer in between') runs.push({ by: { text: 'Yes, go ahead.' }, says: ['I am on it.'] });
      runs.push({ by: schedule, says: [what === 'same list' ? list : lamp] });
      await box.offline(runs);
      const check = () => vi.waitFor(() => expect(messages(box)).toEqual(expected));
      await check();
      await box.restart();
      await check();
    });

    // Only the link reads the same reply against every waiting question.
    if (first === 'link alone') it.each(['redirect', 'lamp'])('accepts a reply to a restored card after a plan settles the %s', async (answered) => {
      const box = await inbox({ says: [original] }, 'another day');
      const chairs = await box.report(different);
      await box.report(reminder);
      const withLamp = answered === 'lamp';
      if (withLamp) await box.report(lamp, schedule);
      await box.say({ by: { text: 'Yes, that one.', id: 'typed-1' }, says: ['I am on it.'] });
      await vi.waitFor(() => expect(box.reads.asked).toHaveLength(withLamp ? 3 : 2));
      await vi.waitFor(() => expect(messages(box)).toEqual([]));
      box.reads.asked.forEach(({ question }, at) => {
        box.reads.says(question.items.some((item) => item.ask.includes(answered)) ? { 1: 'Yes, that one' } : {}, { at });
      });
      const restored = withLamp ? 'page-1-1' : chairs;
      await vi.waitFor(() => expect(messages(box)).toEqual(withLamp ? ['page-1-1', chairs] : [chairs]));
      await reply(box, restored);
    });

    it.each(['answered', 'not read'])('keeps a new request while a plan reads words without a day: %s', async (verdict) => {
      const box = await inbox({ says: [original] }, 'another day');
      await moveToTuesday(box);
      await box.say({ by: { text: 'Yes, remove it now.', id: 'typed-1' }, says: ['I am on it.'] });
      await vi.waitFor(() => expect(box.reads.asked).toHaveLength(2));
      const newest = await box.report(reminder);
      expect(messages(box)).toEqual(['page-1-1', newest]);
      if (verdict === 'answered') box.reads.says({ 1: 'Yes, remove it now' });
      else box.reads.asked[1].answer(null);
      const check = () => vi.waitFor(() => expect(messages(box)).toEqual(verdict === 'answered' ? [newest] : ['page-1-1', newest]));
      await check();
      await box.restart();
      await check();
    });
  });

  it('leaves another report open when a reminder repeats the original', async () => {
    const box = await inbox({ says: [original] });
    await box.report(different);
    await vi.waitFor(() => expect(box.d.alerts).toHaveLength(2));
    const cards = box.cards().map((c) => c.id).sort();
    await box.report(reminder);
    expect(box.cards().map((c) => c.id).sort()).toEqual(cards);
    expect(box.d.alerts).toHaveLength(2);
    await box.restart();
    expect(box.cards().map((c) => c.id).sort()).toEqual(cards);
    expect(box.d.alerts).toEqual([]);
    const chairs = box.cards().find((c) => c.askMessageId === 'page-2-1')!;
    const response = await box.d.call('POST', `/cards/${encodeURIComponent(chairs.id)}/reply`, { message: 'Oak.', clientRequestId: 'chairs' });
    expect(response.status).toBe(200);
    await vi.waitFor(() => expect(messages(box)).toEqual(['page-1-1']));
  });

  it.each([
    [false, [different, reminder], 'page-2-1', 1],
    [false, [different, reminder, heading, reminder], 'page-2-1', 1],
    [false, [different, reminder, 'Still open: ' + different], 'page-4-1', 1],
    [true, [third, 'Still open: ' + different], 'page-4-1', 0],
  ] as const)('keeps the latest report across reminders while offline, chairs already waiting: %s, reports: %s', async (waiting, reports, latest, alerts) => {
    const box = await inbox({ says: [original] });
    if (waiting) await box.report(different);
    await box.offline(reports.map((text) => ({ by: BY_ITSELF[4][1], says: [text] })));
    await vi.waitFor(() => expect(messages(box)).toEqual(['page-1-1', latest]));
    expect(box.d.alerts).toHaveLength(alerts);
    await box.restart();
    expect(messages(box)).toEqual(['page-1-1', latest]);
    expect(box.d.alerts).toEqual([]);
  });

  it.each([false, true])('keeps a reopened question through a reminder and a new report, first asked in a report: %s', async (worker) => {
    const box = await inbox({ says: [original], by: worker ? BY_ITSELF[4][1] : undefined });
    const [card] = box.cards();
    expect((await move(box.d, card, 'done')).status).toBe(200);
    expect((await move(box.d, card, 'open')).status).toBe(200);
    await box.report(reminder);
    expect(messages(box)).toEqual([card.askMessageId]);
    expect(box.d.alerts).toEqual([card.id]);
    const newest = await box.report(third);
    await box.restart();
    expect(messages(box)).toEqual([card.askMessageId, newest]);
    expect(box.d.alerts).toEqual([]);
  });

  it.each([false, true])('keeps Tuesday through reminders before and after another question, first asked in a report: %s', async (worker) => {
    const box = await inbox({ says: [original], by: worker ? BY_ITSELF[4][1] : undefined }, 'another day');
    const [card] = box.cards();
    await moveToTuesday(box);
    if (worker) await box.report(reminder);
    await box.report(heading);
    expect(box.d.alerts).toEqual([card.id]);
    await box.say({ by: BY_ITSELF[worker ? 4 : 3][1], says: [third] });
    await vi.waitFor(() => expect(box.cards().some((c) => c.body.includes(third))).toBe(true));
    const other = box.cards().find((c) => c.body.includes(third))!;
    await box.report(reminder);
    const check = () => {
      expect(messages(box)).toEqual([card.askMessageId, other.askMessageId]);
      expect(box.d.store.getCardById(card.id)?.items[0].needed?.day).toBe(TUESDAY);
    };
    check();
    expect(box.d.alerts).toEqual([card.id, other.id]);
    await box.restart();
    check();
    expect((await move(box.d, card, 'done')).status).toBe(200);
    await box.restart();
    expect(messages(box)).toEqual([other.askMessageId]);
    expect(box.d.alerts).toEqual([]);
  });

  it('keeps identical last messages about the footer and header apart', async () => {
    const box = await inbox({ says: ['The footer is ready.', 'Should I merge it?'] });
    await box.say({ by: BY_ITSELF[4][1], says: ['The header is ready.', 'Should I merge it?'] });
    const check = () => vi.waitFor(() => expect(messages(box)).toEqual(['page-1-2', 'page-2-2']));
    await check();
    await box.restart();
    await check();
  });

  it.each([['the same', original], ['a different', different]])('keeps the original when a report asks %s question', async (_, words) => {
    const box = await inbox({ says: [original] });
    const [card] = box.cards();
    await box.report(words);
    const stillOpen = () => expect(box.d.store.getCardById(card.id)).toMatchObject({ status: 'open', resolutionNote: null });
    stillOpen();
    await box.restart();
    stillOpen();
    await box.report(third);
    stillOpen();
    expect(box.cards().map((c) => c.askMessageId).sort()).toEqual(['page-1-1', 'page-3-1']);
  });

  it('restores the turn on a card saved by an earlier Dusk', async () => {
    const box = await inbox({ says: [original] });
    await box.report(different);
    const card = box.cards().find((c) => c.askMessageId === 'page-2-1')!;
    box.d.store.updateCardMetadata(card.id, { ...card.metadata, agentTurn: undefined });
    expect(box.d.store.getCardById(card.id)?.metadata.agentTurn).toBeUndefined();
    await box.restart();
    expect(box.d.store.getCardById(card.id)?.metadata.agentTurn).toBe(true);
    expect(box.cards()).toHaveLength(2);
  });

  it.each(['open', 'Later', 'another day'].flatMap((status) => [false, true].map((worker) => ({ status, worker }))))(
    'keeps one card and alert, $status, first asked in a report: $worker', async ({ status, worker }) => {
      const box = await inbox({ says: [original], by: worker ? BY_ITSELF[4][1] : undefined }, status);
      const [card] = box.cards();
      await vi.waitFor(() => expect(box.d.alerts).toEqual([card.id]));
      if (status === 'Later') {
        const result = await box.d.call('POST', `/cards/${encodeURIComponent(card.id)}/status`, { status: 'snoozed', snoozedUntil: '2099-01-01T00:00:00.000Z' });
        expect(result.status).toBe(200);
      } else if (status === 'another day') {
        await moveToTuesday(box);
      }
      const [before] = box.cards();
      const newest = await box.report('The prices are here. Still open: ' + original);
      const check = () => {
        expect(box.cards()).toMatchObject([{ id: card.id, askMessageId: worker && status !== 'another day' ? newest : card.askMessageId,
          status: before.status, snoozedUntil: before.snoozedUntil }]);
        if (status === 'another day') expect(box.cards()[0].items[0].needed?.day).toBe(TUESDAY);
      };
      check();
      expect(box.d.alerts).toEqual([card.id]);
      await box.restart();
      check();
      expect(box.d.alerts).toEqual([]);
      if (!worker || status === 'another day') {
        const another = await box.report(third);
        expect(box.cards().map((c) => c.askMessageId).sort()).toEqual([card.askMessageId, another]);
        const kept = box.d.store.getCardById(card.id)!;
        expect([kept.status, kept.snoozedUntil, kept.items[0].needed]).toEqual([before.status, before.snoozedUntil, before.items[0].needed]);
      }
    });

  it.each(['another day', 'reopened'].flatMap((status) => [false, true].map((worker) => ({ status, worker }))))(
    'alerts again after Close, previous state: $status, first asked in a report: $worker', async ({ status, worker }) => {
      const box = await inbox({ says: [original], by: worker ? BY_ITSELF[4][1] : undefined }, status);
      const [card] = box.cards();
      if (status === 'another day') await moveToTuesday(box);
      else {
        expect((await move(box.d, card, 'done')).status).toBe(200);
        expect((await move(box.d, card, 'open')).status).toBe(200);
      }
      expect((await move(box.d, card, 'done')).status).toBe(200);
      expect(box.cards()).toHaveLength(0);
      const newest = await box.report(reminder);
      expect(messages(box)).toEqual([newest]);
      const [next] = box.cards();
      expect(next.id).not.toBe(card.id);
      await vi.waitFor(() => expect(box.d.alerts).toEqual([card.id, next.id]));
      await box.restart();
      expect(messages(box)).toEqual([newest]);
      expect(box.d.alerts).toEqual([]);
    });

  it.each(['answered', 'not read'])('keeps a reminder that arrives while a plan reads an earlier answer: %s', async (verdict) => {
    const box = await inbox({ says: [original] }, 'another day');
    await box.say({ by: { text: 'Not on Tuesday next week, please remove it today.', id: 'typed-1' }, says: ['I am on it.'] });
    await vi.waitFor(() => expect(box.reads.asked).toHaveLength(1));
    const newest = await box.report(reminder);
    expect(messages(box)).toEqual(['page-1-1', newest]);
    if (verdict === 'answered') box.reads.says({ 1: 'please remove it today' });
    else box.reads.asked[0].answer(null);
    const check = () => vi.waitFor(() => expect(messages(box)).toEqual([newest]));
    await check();
    await box.restart();
    await check();
    expect(box.d.alerts).toEqual([]);
  });

  it.each(['Close', 'Dusk', 'T3'])('covers only the repeats seen before an answer or Close, %s', async (how) => {
    const box = await inbox({ says: [original] });
    const [card] = box.cards();
    await box.report(reminder);
    await box.report('Still open: should I remove the redirect?');
    if (how === 'Close') expect((await move(box.d, card, 'done')).status).toBe(200);
    else if (how === 'Dusk') expect(await box.d.answer('page', 'Yes, remove it.')).toEqual([200, undefined]);
    else await box.say({ by: { text: 'Yes, remove it.' }, says: ['I removed it.'] });
    await vi.waitFor(() => expect(box.cards().map((c) => c.id)).toEqual([]));
    await box.restart();
    expect(box.cards()).toHaveLength(0);
    expect(box.d.alerts).toEqual([]);
    const newest = await box.report(original);
    expect(box.cards()).toMatchObject([{ askMessageId: newest }]);
    await vi.waitFor(() => expect(box.d.alerts).toEqual([box.cards()[0].id]));
  });

  it('keeps a repeat behind the same approval until it is decided', async () => {
    const box = await inbox({ says: [original] }, 'approval');
    expect(box.d.asks()['page/page-1-1']).toBe('behind_another_ask');
    await box.report(reminder);
    await box.restart();
    expect(box.cards().map((c) => linkedSource(c)?.askId)).toEqual(['permission']);
    expect(box.d.alerts).toEqual([]);
    box.approve();
    await vi.waitFor(() => expect(box.cards().map((c) => c.askMessageId)).toEqual(['page-1-1']));
  });

  it('keeps a repeat behind closing lines until the person closes their card', async () => {
    const box = await inbox({ by: BY_ITSELF[0][1], says: [original] }, 'closing');
    expect(box.d.asks()['page/page-2-1']).toBe('behind_another_ask');
    await box.report(reminder);
    await box.restart();
    expect(box.cards().map((c) => c.askMessageId)).toEqual(['page-1-1']);
    expect(box.d.alerts).toEqual([]);
    await move(box.d, box.cards()[0], 'done');
    await vi.waitFor(() => expect(box.cards().map((c) => c.askMessageId)).toEqual(['page-2-1']));
  });

  it('leaves one card when NEEDS YOU takes the place of both questions', async () => {
    const box = await inbox({ says: [original] });
    await box.report(different);
    await box.report(NEEDS(original));
    await box.restart();
    expect(box.cards().map((c) => c.askMessageId)).toEqual(['page-3-1']);
  });

  it('shows the same question with a different message when the agent does not say it is a repeat', async () => {
    const box = await inbox({ says: [original] });
    await box.report('The prices are here. ' + original);
    await vi.waitFor(() => expect(box.d.alerts).toHaveLength(2));
    await box.restart();
    expect(box.cards().map((c) => c.askMessageId).sort()).toEqual(['page-1-1', 'page-2-1']);
  });

  it.each([false, true])('adds a card when the report also asks about the lamp, chairs first asked in a report: %s', async (worker) => {
    const box = await inbox({ says: [worker ? original : different] });
    if (worker) await box.report(different);
    const newest = await box.report('Should I order the oak chairs or the pine ones, and which lamp do you want?');
    await box.restart();
    expect(box.cards().map((c) => c.askMessageId).sort()).toEqual(['page-1-1', newest]);
  });
});

describe('What an agent does after its question', () => {
  it.each(BY_ITSELF)('leaves the card as it is when %s', async (_, by) => {
    const t3 = await anotherMachine();
    hold(t3, ran('page', 'New start page', ASKED));
    const d = await dusk(t3);
    await open(d, 'page');
    await vi.waitFor(() => expect(d.alerts).toHaveLength(1));
    const { id } = await byThread(d, 'New start page');
    const states: unknown[] = [];
    // The run begins, writes on, ends with a report, and another one ends without a word.
    const report = 'I checked the links in the meantime. They all work.';
    for (const runs of [[{ by, status: 'running' }], [{ by, says: [report], status: 'running' }], [{ by, says: [report] }], [{ by, says: [report] }, { by }]]) {
      const now = ran('page', 'New start page', ASKED, ...runs);
      hold(t3, now);
      t3.send(t3.updated(now[0]));
      await later();
      states.push([await d.cards(), d.asks()]);
      const read = t3.state.reads.length + t3.state.subscribed.length;
      t3.drop();
      await vi.waitFor(() => expect(t3.state.reads.length + t3.state.subscribed.length).toBeGreaterThan(read), { timeout: 5000 });
      await later();
      states.push([await d.cards(), d.asks()]);
    }
    expect(states).toEqual(states.map(() => [['page'], { 'page/page-1-1': 'open' }]));
    expect(await byThread(d, 'New start page')).toMatchObject({ id, status: 'open' });
    expect(d.alerts).toHaveLength(1);
    expect(await d.answer('page', 'Publish it now.')).toEqual([200, undefined]);
    expect(t3.state.answers).toHaveLength(1);
    expect(await d.cards()).toEqual([]);
  });

  it('stays next to a later run that failed, which has its own card and alert, also over a restart, until the person writes', async () => {
    const t3 = await anotherMachine();
    hold(t3, ran('page', 'New start page', ASKED));
    const d = await dusk(t3);
    await open(d, 'page');
    await vi.waitFor(() => expect(d.alerts).toHaveLength(1));
    const { id } = await byThread(d, 'New start page');
    const failed: Run = { by: BY_ITSELF[0][1], says: ['I looked at the links.'], status: 'failed' };
    const now = ran('page', 'New start page', ASKED, failed);
    hold(t3, now);
    t3.send(t3.updated(now[0]));
    const both = { 'page/page-1-1': 'open', 'page/failed:run:page:2': 'open' };
    await vi.waitFor(() => expect(d.asks()).toEqual(both));
    await vi.waitFor(() => expect(d.alerts).toHaveLength(2));
    expect(alertWords()[1].title).toBe('[Urgent] New start page: The run stopped');
    expect(d.store.getCardById(id)).toMatchObject({ status: 'open', resolutionNote: null });
    await d.close();
    // T3's list names the failed run before any message is read, and the question is no news after it.
    const next = await dusk(t3, d.dbPath);
    const reads = t3.state.reads.length;
    await vi.waitFor(() => expect(t3.state.reads.length).toBeGreaterThan(reads - 1));
    await next.shows('New start page');
    await later();
    expect([next.asks(), await next.cards(), next.alerts]).toEqual([both, ['page', 'page'], []]);
    hold(t3, ran('page', 'New start page', ASKED, failed, { says: ['It is online.'] }));
    t3.drop();
    await vi.waitFor(async () => expect(await next.cards()).toEqual([]), { timeout: 5000 });
  });

  it('comes with a later run that failed when its machine is first connected, in one alert, but an offer does not', async () => {
    const t3 = await anotherMachine();
    const failed: Run = { by: BY_ITSELF[0][1], says: ['I looked at the links.'], status: 'failed' };
    hold(t3, ran('page', 'New start page', ASKED, failed));
    hold(t3, ran('total', 'Shipping cost', { says: [OFFER] }, failed));
    const d = await dusk(t3);
    await open(d, 'page', 'page', 'total');
    expect(d.asks()).toEqual({ 'page/page-1-1': 'open', 'page/failed:run:page:2': 'open', 'total/total-1-1': 'behind_another_ask', 'total/failed:run:total:2': 'open' });
    await vi.waitFor(() => expect(alertWords().map(({ title }) => title)).toEqual(['[Urgent] Studio: 3 cards need you']));
  });

  it('leaves it on the list also when a read of T3 does not hold it any more, until the person goes back to before it', async () => {
    const t3 = await anotherMachine();
    hold(t3, ran('page', 'New start page', ASKED));
    const d = await dusk(t3);
    await open(d, 'page');
    // T3 looks at the newest steps of a thread only, and does not say what it left out.
    const [row, messages, runs] = ran('page', 'New start page', ASKED, { by: BY_ITSELF[0][1], says: ['All links work.'] });
    const tellOf = async (now: Runs, reads = t3.state.reads.length) => {
      hold(t3, [row, messages.slice(-1), now]);
      t3.send(t3.updated(row));
      await vi.waitFor(() => expect(t3.state.reads.length).toBeGreaterThan(reads));
      await later();
    };
    await tellOf(runs.slice(1));
    t3.drop();
    await vi.waitFor(() => expect(t3.state.sockets).toBe(2), { timeout: 5000 });
    await later();
    expect([await d.cards(), d.asks()]).toEqual([['page'], { 'page/page-1-1': 'open' }]);
    // It deletes nothing either. The runs that are undone end at that moment, and it names the newest of them.
    await tellOf([{ ...runs[1], status: 'rolled_back', completedAt: at(9) }]);
    expect([await d.cards(), d.asks()]).toEqual([[], { 'page/page-1-1': 'superseded_in_t3' }]);
  });

  it('leaves a question on the list that the agent wrote on after in the same run', async () => {
    const t3 = await anotherMachine();
    hold(t3, ran('page', 'New start page', { says: ['Monday or Tuesday? Tell me which day you want.', 'I noted the open point.'] }));
    // What it only says to itself on the way is no question to the person.
    hold(t3, ran('log', 'Read the log', { says: ['I need the log first.', 'Is the build through?', 'The build is through, and all tests pass.'] }));
    const d = await dusk(t3);
    await open(d, 'page');
    await later();
    expect(d.asks()).toEqual({ 'page/page-1-1': 'open' });
  });

  it('takes a question in the middle of a run for no ask when T3 calls the run over before it sends its last message', async () => {
    const t3 = await anotherMachine();
    const asks = 'The log is long. How far is the build?';
    hold(t3, ran('log', 'Read the log', { says: [asks], status: 'running' }));
    const d = await dusk(t3);
    await vi.waitFor(() => expect(t3.state.subscribed).toEqual(['log']));
    const now = ran('log', 'Read the log', { says: [asks, 'The build is through, and all tests pass.'] });
    hold(t3, now);
    t3.state.readPieces = 2;
    t3.send(t3.updated(now[0]));
    await vi.waitFor(() => expect(t3.state.reads).toEqual(['log']));
    await later();
    expect([await d.cards(), d.asks()]).toEqual([[], {}]);
    t3.piece();
    t3.piece();
    await later();
    expect([await d.cards(), d.asks(), d.alerts]).toEqual([[], {}, []]);
  });

  it('takes it for none either when the next run has begun before T3 sends that last message', async () => {
    const t3 = await anotherMachine();
    const asks = 'The log is long. How far is the build?';
    hold(t3, ran('log', 'Read the log', { says: [asks], status: 'running' }));
    const d = await dusk(t3);
    await vi.waitFor(() => expect(t3.state.subscribed).toEqual(['log']));
    await later();
    t3.state.slowToTell = true;
    const says = [asks, 'The build is through, and all tests pass.'];
    for (const runs of [[{ says }], [{ says }, { by: BY_ITSELF[0][1], status: 'running' }]]) {
      const now = ran('log', 'Read the log', ...runs);
      hold(t3, now);
      t3.state.readPieces = 2;
      t3.send(t3.updated(now[0]));
    }
    await vi.waitFor(() => expect(t3.state.subscribed).toEqual(['log', 'log']));
    await later();
    expect([await d.cards(), d.asks(), d.alerts]).toEqual([[], {}, []]);
  });

  it('counts after a run that was at work when the connection broke, also when T3 does not name that one any more', async () => {
    const t3 = await anotherMachine();
    hold(t3, ran('page', 'New start page', { status: 'running' }));
    const d = await dusk(t3);
    await vi.waitFor(() => expect(t3.state.subscribed).toEqual(['page']));
    await later();
    // That run ends meanwhile, and the next one takes so many steps that a read holds nothing from before it.
    const [row, messages, runs] = ran('page', 'New start page', { says: ['The page is built.'] }, ASKED);
    hold(t3, [row, messages.slice(-2), runs.slice(-1)]);
    t3.drop();
    await open(d, 'page');
    await vi.waitFor(() => expect(d.alerts).toHaveLength(1));
  });

  it('replaces it with a newer question, which alerts anew, but never with an offer', async () => {
    const t3 = await anotherMachine();
    const [by] = [BY_ITSELF[0][1]];
    hold(t3, ran('page', 'New start page', ASKED));
    hold(t3, ran('total', 'Shipping cost', ASKED));
    hold(t3, ran('photos', 'Sort the photos', { says: [OFFER] }));
    const d = await dusk(t3);
    await open(d, 'page', 'photos', 'total');
    await vi.waitFor(() => expect(d.alerts).toHaveLength(1));
    const next = 'The old address still works. Should I remove it?';
    for (const now of [ran('page', 'New start page', ASKED, { by, says: [next] }), ran('total', 'Shipping cost', ASKED, { by, says: [OFFER] }),
      ran('photos', 'Sort the photos', { says: [OFFER] }, { by, says: [next] })]) {
      hold(t3, now);
      t3.send(t3.updated(now[0]));
    }
    t3.drop();
    await vi.waitFor(() => expect(d.asks()).toEqual({
      'page/page-1-1': 'superseded_in_t3', 'page/page-2-1': 'open', 'total/total-1-1': 'open',
      'photos/photos-1-1': 'superseded_in_t3', 'photos/photos-2-1': 'open',
    }), { timeout: 5000 });
    expect(await d.cards()).toEqual(['page', 'photos', 'total']);
    await vi.waitFor(() => expect(d.alerts).toHaveLength(2));
  });

  it.each([
    ['RUNNING, without a word to the person', 'It goes on.\n\nRUNNING\nNeeds operator: none\nDefault: none', 'open', false],
    ['RUNNING, and ask for something', LINES('RUNNING', 'Look at the draft'), 'superseded_in_t3', true],
    ['DONE', DONE, 'open', false],
    ['DONE, and ask for something', LINES('DONE', 'Look at the draft'), 'open', true],
    ['DONE, from before Dusk had this rule', DONE, 'superseded_in_t3', false],
    ['FAILED, and ask for nothing', FAILED('none'), 'open', true],
    // It comes back once the failure is over.
    ['FAILED, and ask for nothing new', FAILED('Nothing new, the question above still waits'), 'behind_another_ask', true],
    ['FAILED, and ask for something', FAILED('Look at the log'), 'superseded_in_t3', true],
    ['NEEDS YOU', NEEDS('Choose the logo'), 'superseded_in_t3', true],
  ])('keeps it or gives way when closing lines of a later run say %s', async (says, text, becomes, hasCard) => {
    const t3 = await anotherMachine();
    hold(t3, ran('page', 'New start page', ASKED));
    const d = await dusk(t3, ruleSince(says.includes('before') ? 9 : 0));
    await open(d, 'page');
    hold(t3, ran('page', 'New start page', ASKED, { by: BY_ITSELF[0][1], says: [text] }));
    t3.drop();
    await vi.waitFor(() => expect(t3.state.sockets).toBe(2), { timeout: 5000 });
    await vi.waitFor(() => expect(d.asks()).toEqual({ 'page/page-1-1': becomes, ...(hasCard && { 'page/page-2-1': 'open' }) }), { timeout: 5000 });
    await later();
    expect(await d.cards()).toEqual([...(becomes === 'open' ? ['page'] : []), ...(hasCard ? ['page'] : [])]);
  });

  it.each(['completed', 'failed'])('stands next to a report of a later run that something failed, and after it (T3 calls that run %s)', async (status) => {
    const t3 = await anotherMachine();
    const [by, broke] = [BY_ITSELF[0][1], FAILED('none')];
    const failed: Run = { by, says: [broke], status };
    hold(t3, ran('page', 'New start page', ASKED, failed));
    // Its own run said so, and one card says both.
    hold(t3, ran('log', 'Read the log', { says: ['Monday or Tuesday? Tell me which day you want.', broke], status }));
    // The agent asks after it.
    hold(t3, ran('late', 'Late', { says: [broke] }, { by, says: [QUESTION] }));
    const d = await dusk(t3, ruleSince(0));
    const waiting = () => Object.entries(d.asks()).flatMap(([id, state]) => (state === 'open' ? [id] : [])).sort();
    await open(d, 'late', 'late', 'log', 'page', 'page');
    expect(waiting()).toEqual(['late/late-1-1', 'late/late-2-1', 'log/log-1-2', 'page/page-1-1', 'page/page-2-1']);
    // The agent gets over it by itself. Nobody has said yet whether to publish the page.
    hold(t3, ran('page', 'New start page', ASKED, failed, { by, says: [DONE] }));
    t3.drop();
    await open(d, 'late', 'late', 'log', 'page');
    expect(waiting()).toEqual(['late/late-1-1', 'late/late-2-1', 'log/log-1-2', 'page/page-1-1']);
  });

  it('stays next to an older report of another run also when the agent works on for so long that T3 sends neither any more', () => {
    const { store, list, read, asks } = byHand();
    const [[, by]] = BY_ITSELF;
    const before: Run[] = [{ says: [FAILED('none')] }, { by, says: [QUESTION] }];
    const page = ran('page', 'New start page', ...before);
    list(page[0]);
    read(page);
    const both = { 'page/page-1-1': 'open', 'page/page-2-1': 'open' };
    expect(asks()).toEqual(both);
    // Dusk starts again.
    const [row, messages, runs] = ran('page', 'New start page', ...before, { by, says: ['I look at the links.'], status: 'running' });
    const next = byHand(store);
    next.list(row);
    next.read([row, messages.slice(-2), runs.slice(-1)]);
    expect([asks(), store.listCards('open').length, next.told]).toEqual([both, 2, []]);
  });

  it.each([
    ['first', undefined, []],
    ['again, after T3 had signed Dusk out', 0, ['page']],
  ])('is over with a DONE that came before a person connected its machine for the first time, and only then (connected %s)', async (_, first, cards) => {
    const t3 = await anotherMachine();
    hold(t3, ran('page', 'New start page', ASKED, { by: BY_ITSELF[3][1], says: [DONE] }));
    hold(t3, ran('other', 'Other', ASKED));
    const dbPath = ruleSince(0);
    pair(dbPath, { local: t3 }, at(9), first === undefined ? undefined : at(first));
    const d = await dusk(null, dbPath);
    await open(d, 'other', ...cards);
    await later();
    expect(await d.cards()).toEqual(['other', ...cards]);
    expect(d.alerts).toEqual([]);
  });

  it('stays when the person answers the card of a later run that failed', async () => {
    const t3 = await anotherMachine();
    const failed: Run = { by: BY_ITSELF[0][1], says: ['I looked at the links.'], status: 'failed' };
    hold(t3, ran('page', 'New start page', ASKED, failed));
    const d = await dusk(t3, ruleSince(0));
    await open(d, 'page', 'page');
    await vi.waitFor(() => expect(d.alerts).toHaveLength(1));
    const card = (await d.feed()).cards.find(({ kind }) => kind === 'failed_run')!;
    expect(await d.call('POST', `/cards/${encodeURIComponent(card.id)}/reply`, { message: 'Try again.', clientRequestId: 'try-again' })).toMatchObject({ status: 200 });
    expect(await d.cards()).toEqual(['page']);
    const [{ messageId, text }] = t3.state.commands;
    for (const run of [{ status: 'running' }, { says: ['All links work.'] }, { says: [DONE] }]) {
      hold(t3, ran('page', 'New start page', ASKED, failed, { by: { id: messageId, text }, ...run }));
      const { sockets } = t3.state;
      t3.drop();
      await vi.waitFor(() => expect(t3.state.sockets).toBeGreaterThan(sockets), { timeout: 5000 });
      await later();
      expect([await d.cards(), d.asks()]).toEqual([['page'], { 'page/page-1-1': 'open', 'page/failed:run:page:2': 'answered_in_dusk' }]);
    }
    expect(d.alerts).toHaveLength(1);
    // Words written in T3 are for all that waits there.
    hold(t3, ran('page', 'New start page', ASKED, failed, { says: ['It is online.'] }));
    t3.drop();
    await open(d);
  });

  it('stays next to all that the agent asks later when the person put its card away and opened it again', async () => {
    const t3 = await anotherMachine();
    const [by, next] = [BY_ITSELF[0][1], 'The old address still works. Should I remove it?'];
    hold(t3, ran('page', 'New start page', ASKED));
    const d = await dusk(t3, ruleSince(0));
    await open(d, 'page');
    const card = await byThread(d, 'New start page');
    await move(d, card, 'done');
    expect(await d.cards()).toEqual([]);
    await move(d, card, 'open');
    const goesOn = async (last: Run, request?: object) => {
      const now = ran('page', 'New start page', ASKED, { by, says: [next] }, last);
      hold(t3, now);
      if (request) t3.hold({ ...now[0], pendingRuntimeRequest: request }, now[1], [request]);
      const { sockets } = t3.state;
      t3.drop();
      await vi.waitFor(() => expect(t3.state.sockets).toBeGreaterThan(sockets), { timeout: 5000 });
      await later();
      return d.asks();
    };
    expect(await goesOn({ by })).toEqual({ 'page/page-1-1': 'open', 'page/page-2-1': 'open' });
    expect(await d.cards()).toEqual(['page', 'page']);
    expect(await goesOn({ by, status: 'running' }, { id: 'request-1', kind: 'permission', status: 'pending', createdAt: at(9) }))
      .toEqual({ 'page/page-1-1': 'open', 'page/page-2-1': 'behind_another_ask', 'page/request-1': 'open' });
    expect(await goesOn({ by, says: [NEEDS('Choose the logo')] }))
      .toEqual({ 'page/page-1-1': 'open', 'page/page-2-1': 'superseded_in_t3', 'page/request-1': 't3_request_completed', 'page/page-3-1': 'open' });
    expect(await d.cards()).toEqual(['page', 'page']);
    hold(t3, ran('page', 'New start page', ASKED, { by, says: [next] }, { by, says: [NEEDS('Choose the logo')] }, { says: ['It is online.'] }));
    t3.drop();
    await open(d);
  });

  it('waits behind the card of older closing lines, also when T3 does not send those any more, but not once that card is put away', async () => {
    const t3 = await anotherMachine();
    const next = 'The old address still works. Should I remove it?';
    const [row, messages, runs] = ran('page', 'New start page', { says: [NEEDS('Choose the logo')] }, { by: BY_ITSELF[0][1], says: [next] });
    hold(t3, [row, messages, runs]);
    const before = await dusk(t3, ruleSince(0));
    await open(before, 'page');
    await vi.waitFor(() => expect(before.alerts).toHaveLength(1));
    await before.close();
    hold(t3, [row, messages.slice(-2), runs.slice(-1)]);
    const d = await dusk(t3, before.dbPath);
    await d.shows('New start page');
    await vi.waitFor(() => expect(d.environments.threadLists()).toMatchObject([{ unread: 0 }]));
    await later();
    const waiting = [['page'], { 'page/page-1-1': 'open', 'page/page-2-1': 'behind_another_ask' }];
    expect([await d.cards(), d.asks()]).toEqual(waiting);
    // So it is when its thread was archived meanwhile.
    t3.send({ kind: 'thread.removed', sequence: ++t3.state.sequence, location: 'active', threadId: 'page' });
    await open(d);
    t3.send(t3.updated(row));
    await open(d, 'page');
    await vi.waitFor(() => expect(d.environments.threadLists()).toMatchObject([{ unread: 0 }]));
    await later();
    expect([await d.cards(), d.asks()]).toEqual(waiting);
    // The person has dealt with the logo elsewhere. Nobody told them yet that the agent asks something else.
    const logo = await byThread(d, 'New start page');
    await move(d, logo, 'done');
    expect(await byThread(d, 'New start page')).toMatchObject({ status: 'open', askMessageId: 'page-2-1' });
    await vi.waitFor(() => expect(d.alerts).toEqual([expect.stringContaining('page-2-1')]));
    // They want the first one back, and the second one stays.
    await move(d, logo, 'open');
    t3.drop();
    await vi.waitFor(() => expect(t3.state.sockets).toBe(3), { timeout: 5000 });
    await later();
    expect([await d.cards(), d.asks()]).toEqual([['page', 'page'], { 'page/page-1-1': 'open', 'page/page-2-1': 'open' }]);
  });

  it('is kept while it waits there, and has its turn also when T3 does not send it any more by then', async () => {
    const t3 = await anotherMachine();
    const by = BY_ITSELF[0][1];
    const asked: Run[] = [{ says: [NEEDS('Choose the logo')] }, { by, says: [QUESTION] }];
    hold(t3, ran('page', 'New start page', ...asked));
    const before = await dusk(t3, ruleSince(0));
    await vi.waitFor(() => expect(before.asks()).toEqual({ 'page/page-1-1': 'open', 'page/page-2-1': 'behind_another_ask' }), { timeout: 5000 });
    await before.close();
    // The agent goes on by itself for so long that a read holds neither of the two, and offers more at the end.
    const [row, messages, runs] = ran('page', 'New start page', ...asked, { by, says: [OFFER] });
    hold(t3, [row, messages.slice(-2), runs.slice(-1)]);
    const d = await dusk(t3, before.dbPath);
    await d.shows('New start page');
    await vi.waitFor(() => expect(d.environments.threadLists()).toMatchObject([{ unread: 0 }]));
    await move(d, await byThread(d, 'New start page'), 'done');
    expect(await byThread(d, 'New start page')).toMatchObject({ status: 'open', askMessageId: 'page-2-1', body: QUESTION });
    await vi.waitFor(() => expect(d.alerts).toEqual([expect.stringContaining('page-2-1')]));
  });

  it('is dealt with by the answer to the card of older closing lines, also while T3 has yet to show that answer', async () => {
    const t3 = await anotherMachine();
    const asked: Run[] = [{ says: [NEEDS('Choose the logo')] }, { by: BY_ITSELF[0][1], says: ['The old address still works. Should I remove it?'] }];
    const now = ran('page', 'New start page', ...asked);
    hold(t3, now);
    const d = await dusk(t3, ruleSince(0));
    await open(d, 'page');
    await vi.waitFor(() => expect(d.alerts).toHaveLength(1));
    expect(await d.answer('page', 'The round one.')).toEqual([200, undefined]);
    t3.send(t3.updated(now[0]));
    d.environments.cardsMoved();
    await later();
    expect([await d.cards(), d.asks(), d.alerts.length]).toEqual([[], { 'page/page-1-1': 'answered_in_dusk', 'page/page-2-1': 'behind_another_ask' }, 1]);
    const [{ messageId, text }] = t3.state.commands;
    hold(t3, ran('page', 'New start page', ...asked, { by: { id: messageId, text }, says: ['It is the round one now.'] }));
    t3.drop();
    await vi.waitFor(() => expect(t3.state.sockets).toBe(2), { timeout: 5000 });
    await later();
    expect([await d.cards(), d.asks(), d.alerts.length]).toEqual([[], { 'page/page-1-1': 'answered_in_dusk', 'page/page-2-1': 'answered_in_t3' }, 1]);
  });

  it('comes at once when the agent asks it after the person put the card of older closing lines away', async () => {
    const t3 = await anotherMachine();
    const logo: Run = { says: [NEEDS('Choose the logo')] };
    hold(t3, ran('page', 'New start page', logo));
    const d = await dusk(t3, ruleSince(0));
    await open(d, 'page');
    await vi.waitFor(() => expect(d.alerts).toHaveLength(1));
    const card = await byThread(d, 'New start page');
    await move(d, card, 'done');
    const now = ran('page', 'New start page', logo, { by: BY_ITSELF[0][1], says: [QUESTION] });
    hold(t3, now);
    t3.send(t3.updated(now[0]));
    await vi.waitFor(async () => expect(await byThread(d, 'New start page')).toMatchObject({ status: 'open', askMessageId: 'page-2-1' }), { timeout: 5000 });
    await vi.waitFor(() => expect(d.alerts).toHaveLength(2));
    // It stays when they open the first card again, and also when they answer that one, which T3 has yet to show.
    await move(d, card, 'open');
    t3.drop();
    await vi.waitFor(() => expect(t3.state.sockets).toBe(2), { timeout: 5000 });
    await later();
    expect([await d.cards(), d.asks()]).toEqual([['page', 'page'], { 'page/page-1-1': 'open', 'page/page-2-1': 'open' }]);
    expect(await d.call('POST', `/cards/${encodeURIComponent(card.id)}/reply`, { message: 'The round one.', clientRequestId: 'round' })).toMatchObject({ status: 200 });
    t3.send(t3.updated(now[0]));
    d.environments.cardsMoved();
    await later();
    expect([await d.cards(), d.asks()]).toEqual([['page'], { 'page/page-1-1': 'answered_in_dusk', 'page/page-2-1': 'open' }]);
  });

  it('leaves a later offer its quiet card when the person has answered it and opened its card again', async () => {
    const t3 = await anotherMachine();
    const answered: Run = { says: ['It is online.'] };
    hold(t3, ran('page', 'New start page', ASKED));
    const d = await dusk(t3);
    await open(d, 'page');
    const card = await byThread(d, 'New start page');
    hold(t3, ran('page', 'New start page', ASKED, answered));
    t3.drop();
    await open(d);
    await move(d, card, 'open');
    hold(t3, ran('page', 'New start page', ASKED, answered, { by: BY_ITSELF[0][1], says: [OFFER] }));
    t3.drop();
    await open(d, 'page', 'page');
    expect((await d.feed()).cards.map(({ priority }) => priority).sort()).toEqual(['low', 'normal']);
  });

  it('has a card when another agent began the run in a thread of the person', async () => {
    const t3 = await anotherMachine();
    for (const [n, by] of [BY_ITSELF[4][1], BY_ITSELF[5][1]].entries()) {
      hold(t3, ran(`asked-${n}`, `Asked by an agent ${n}`, { says: ['The page is ready.'] }, { by, says: ['Which branch do you mean?'] }));
      // The same question when the person also wrote in this run.
      const both = ran(`both-${n}`, `Asked by both ${n}`, { says: ['The page is ready.'] }, { by, says: ['Which branch do you mean?'] });
      both[1].splice(-1, 0, { ...said(`both-${n}-word`, 'user', 'Look at the header too.', 2), runId: `run:both-${n}:2` });
      hold(t3, both);
    }
    // An agent that goes on after its thread moved names its own thread as the sender.
    hold(t3, ran('moved', 'Moved', { says: ['The page is ready.'] }, { by: { createdBy: 'agent', senderThreadId: 'moved' }, says: [QUESTION] }));
    const d = await dusk(t3);
    await open(d, 'asked-0', 'asked-1', 'both-0', 'both-1', 'moved');
    await later();
    expect(await d.cards()).toEqual(['asked-0', 'asked-1', 'both-0', 'both-1', 'moved']);
  });

  const report = (ask: string): Run => ({ by: BY_ITSELF[4][1], says: [ask] });
  const workerAsk = report('Should I remove the redirect?');
  const ordered = (d: ReturnType<typeof byHand>) => d.store.listCards('open').map((card) => linkedSource(card)!.askId).sort();

  it.each(['live', 'while off'])('keeps the ordinary question beside the newest of ten reports, %s and after a restart', (when) => {
    const store = new Store(':memory:');
    const turns = [ASKED];
    const show = (d: ReturnType<typeof byHand>) => {
      const thread = ran('page', 'New start page', ...turns);
      d.list(thread[0]);
      d.read(thread);
    };
    const d = byHand(store);
    show(d);
    expect(d.told).toHaveLength(1);
    if (when === 'while off') d.machines.stop();
    for (let i = 1; i <= 10; i++) {
      turns.push(report(`Should I order box ${i} today?`));
      if (when === 'while off') continue;
      show(d);
      expect(ordered(d)).toEqual(['page-1-1', `page-${i + 1}-1`]);
      expect(d.told).toHaveLength(i + 1);
      if (i > 1) expect(d.asks()[`page/page-${i}-1`]).toBe('superseded_in_t3');
    }
    if (when === 'live') d.machines.stop();
    for (let i = 0; i < 2; i++) {
      const next = byHand(store);
      show(next);
      expect(ordered(next)).toEqual(['page-1-1', 'page-11-1']);
      expect(next.told).toHaveLength(when === 'while off' && !i ? 1 : 0);
      next.machines.stop();
    }
  });

  it.each(['plain', 'closing', 'Later', 'done'])('leaves the first card as it was after a report, %s', (how) => {
    for (const off of [false, true]) {
      const d = byHand();
      const first = how === 'closing' ? { says: [NEEDS('Choose the logo')] } : ASKED;
      const start = ran('page', 'Page', first);
      d.list(start[0]);
      d.read(start);
      const [card] = d.store.listCards('open');
      if (how === 'Later') d.store.updateCardStatus(card.id, 'snoozed', { snoozedUntil: '2099-01-01T00:00:00.000Z' });
      if (how === 'done') {
        d.store.updateCardStatus(card.id, 'done');
        d.store.movedByHand([card.id]);
        d.machines.check();
      }
      const before = d.store.getCardById(card.id)!;
      const both = ran('page', 'Page', first, workerAsk);
      if (off) d.machines.stop();
      for (const restart of [false, true]) {
        const next = restart || off ? byHand(d.store) : d;
        const sent = next.told.length;
        next.list(both[0]);
        next.read(both);
        expect(next.told.length - sent).toBe(restart ? 0 : 1);
        expect(ordered(next)).toEqual([...(before.status === 'open' ? ['page-1-1'] : []), 'page-2-1']);
        const after = next.store.getCardById(card.id)!;
        expect([after.status, after.snoozedUntil, after.metadata.answeredDecisions]).toEqual([before.status, before.snoozedUntil, before.metadata.answeredDecisions]);
        next.machines.stop();
      }
    }
  });

  it.each([false, true])('keeps the day of the ordinary question when a report comes, offline: %s', async (off) => {
    const t3 = await anotherMachine();
    const dbPath = ruleSince(0);
    const seed = new Store(dbPath);
    seed.setMeta('answers_read_since', at(0));
    seed.close();
    const reads = plan();
    const start = () => dusk(t3, dbPath, {}, undefined, { readAnswer: reads.readAnswer });
    hold(t3, ran('page', 'Page', ASKED));
    let d = await start();
    await open(d, 'page');
    const card = await byThread(d, 'Page');
    const move = { by: { text: 'Move it to Tuesday next week.' }, says: ['I noted the date.'] };
    hold(t3, ran('page', 'Page', ASKED, move));
    t3.drop();
    await vi.waitFor(() => expect(reads.asked).toHaveLength(1));
    reads.says({}, { moved: { 1: { words: 'Move it to Tuesday next week', day: TUESDAY } } });
    const day = () => d.store.getCardById(card.id)?.items[0].needed?.day;
    await vi.waitFor(() => expect(day()).toBe(TUESDAY));
    if (off) await d.close();
    hold(t3, ran('page', 'Page', ASKED, move, workerAsk));
    if (off) d = await start();
    else t3.drop();
    await open(d, 'page', 'page');
    expect(day()).toBe(TUESDAY);
    await d.close();
    d = await start();
    await d.shows('Page');
    await open(d, 'page', 'page');
    expect(day()).toBe(TUESDAY);
    expect(d.alerts).toEqual([]);
  });

  it.each(['form', 'approval'])('shows the worker question beside a pending %s', (how) => {
    const thread = ran('page', 'Page', workerAsk, { by: BY_ITSELF[0][1], status: 'running' });
    const request = how === 'form' ? FORM : { ...FORM, kind: 'permission' };
    const store = new Store(':memory:');
    for (const restart of [false, true]) {
      const d = byHand(store);
      d.list({ ...thread[0], pendingRuntimeRequest: request, updatedAt: at(4) });
      d.read(thread, [request], how === 'form' ? [WORDS] : []);
      expect(ordered(d)).toEqual(['form', 'page-1-1']);
      expect(d.told).toEqual(restart ? [] : [['Studio', ['page', 'page']]]);
      d.machines.stop();
    }
  });

  it.each(['first', 'second', 'T3'])('answers only the selected card after a report, %s', async (where) => {
    const t3 = await anotherMachine();
    const both = ran('page', 'Page', ASKED, workerAsk);
    hold(t3, both);
    let d = await dusk(t3, ruleSince(0));
    await open(d, 'page', 'page');
    const cards = (await d.feed()).cards.sort((a, b) => a.askMessageId!.localeCompare(b.askMessageId!));
    await vi.waitFor(() => expect(d.alerts).toHaveLength(1));
    const expected = where === 'T3' ? [] : [cards[where === 'first' ? 1 : 0].id];
    let by: Run['by'];
    if (where !== 'T3') {
      const card = cards[where === 'first' ? 0 : 1];
      const response = await d.call('POST', `/cards/${encodeURIComponent(card.id)}/reply`, { message: 'Go ahead.', clientRequestId: 'answer' });
      expect(response.status).toBe(200);
      const [{ messageId, text }] = t3.state.commands;
      by = { id: messageId, text };
    }
    hold(t3, ran('page', 'Page', ASKED, workerAsk, { by, says: ['I did that.'] }));
    t3.drop();
    for (const restart of [false, true]) {
      if (restart) d = await dusk(t3, d.dbPath);
      await d.shows('Page');
      await vi.waitFor(async () => expect((await d.feed()).cards.map((card) => card.id)).toEqual(expected), { timeout: 5000 });
      expect(d.alerts).toHaveLength(restart ? 0 : 1);
      await d.close();
    }
  });

  it('keeps just the ordinary question when both reports say it still waits', () => {
    const d = byHand();
    const reminder = report('Still open: should I publish it now, or wait until Monday?');
    const both = ran('page', 'Page', ASKED, reminder);
    d.list(both[0]);
    d.read(both);
    expect(ordered(d)).toEqual(['page-1-1']);
    const again = ran('page', 'Page', ASKED, reminder, reminder);
    d.list(again[0]);
    d.read(again);
    expect(ordered(d)).toEqual(['page-1-1']);
    expect(d.told).toHaveLength(1);
    expect(d.asks()).toEqual({ 'page/page-1-1': 'open', 'page/page-2-1': 'repeated_question', 'page/page-3-1': 'repeated_question' });
  });

  it('keeps the worker question when its message drops out, and chooses a question over a later offer', () => {
    const store = new Store(':memory:');
    const both = ran('page', 'Page', ASKED, workerAsk, report(OFFER));
    const d = byHand(store);
    d.list(both[0]);
    d.read(both);
    expect(ordered(d)).toEqual(['page-1-1', 'page-2-1']);
    d.machines.stop();
    const next = byHand(store);
    next.list(both[0]);
    next.read([both[0], both[1].slice(-2), both[2]]);
    expect(ordered(next)).toEqual(['page-1-1', 'page-2-1']);
    expect(next.told).toEqual([]);
  });

  const lastPage = (thread: ReturnType<typeof ran>, count = 75): ReturnType<typeof ran> =>
    [thread[0], thread[1].slice(-count), thread[2]];
  const progress = (n: number) => Array.from({ length: n }, (_, i) => `Checked box ${i + 1}.`);

  it.each(['answered', 'replaced', 'Later', 'closed'])('keeps the first card when a long report loses its start after being %s', (how) => {
    const store = new Store(':memory:');
    const first = byHand(store);
    const thread = ran('page', 'Page', ASKED, workerAsk);
    first.list(thread[0]);
    first.read(thread);
    const card = store.listCards('open').find((c) => c.askMessageId === 'page-2-1')!;
    if (how === 'answered') first.askStore.resolve(card.id, 'answered_in_dusk');
    if (how === 'Later') store.updateCardStatus(card.id, 'snoozed', { snoozedUntil: '2099-01-01T00:00:00.000Z' });
    if (how === 'closed') {
      store.updateCardStatus(card.id, 'done');
      store.movedByHand([card.id]);
    }
    first.machines.check();
    const tail = { by: BY_ITSELF[4][1], says: progress(198) };
    if (how === 'replaced') {
      tail.says[0] = 'Should I order the lamps?';
      const next = ran('page', 'Page', ASKED, workerAsk, report(tail.says[0]));
      first.list(next[0]);
      first.read(next);
    }
    const long = ran('page', 'Page', ASKED, workerAsk, tail);
    for (const restart of [false, true]) {
      const d = restart ? byHand(store) : first;
      const before = d.told.length;
      d.list(long[0]);
      d.read(restart ? lastPage(long, 200) : long);
      expect(ordered(d)).toEqual(how === 'replaced' ? ['page-1-1', 'page-3-1'] : ['page-1-1']);
      if (how === 'Later') expect(store.getCardById(card.id)?.status).toBe('snoozed');
      expect(d.told).toHaveLength(before);
      d.machines.stop();
    }
  });

  it.each(['worker', 'helper', 'command', 'person'])('classifies a missing turn start from the waiting question and the last personal message, %s', (who) => {
    const first = byHand();
    const own = ran('page', 'Page', ASKED);
    first.list(own[0]);
    first.read(own);
    const by = who === 'worker' ? BY_ITSELF[4][1] : who === 'helper' ? BY_ITSELF[1][1] : who === 'command' ? BY_ITSELF[0][1] : undefined;
    const thread = ran('page', 'Page', ASKED, { by, says: [...progress(76), 'Should I order the lamps?'] });
    first.machines.stop();
    for (const [i, read] of [lastPage(thread), thread].entries()) {
      const d = byHand(first.store);
      d.list(read[0]);
      d.read(read);
      expect(ordered(d)).toEqual(who === 'person' ? ['page-2-77'] : ['page-1-1', 'page-2-77']);
      expect(d.told).toHaveLength(i ? 0 : 1);
      d.machines.stop();
    }
  });

  const typed = '48fb0001-4522-4664-87cf-7f573b8eb916';
  const askedBack = 'message:mcp:client:reply';
  const otherAgent = 'message:mcp:worker:thread-send:' + typed;

  it.each([
    ['asked back', askedBack], ['Later', typed], ['reopened', typed], ['run update', typed], ['report', otherAgent], ['unknown', undefined],
  ] as const)('keeps the right question after a second report when the starting message is missing, %s', (how, id) => {
    const first = byHand();
    const { store } = first;
    const original = ran('page', 'Page', ASKED);
    first.list(original[0]);
    first.read(original);
    const [card] = store.listCards('open');
    const own = id === typed || id === askedBack;
    const by = own ? { id, text: 'What does it cost?' } : { ...BY_ITSELF[4][1], id };
    if (how === 'asked back') {
      const reply = store.recordDispatchedReply(card.threadId!, card.id, 'hash', at(2), id, card.askMessageId);
      store.leavesAskOpen(reply, card.askMessageId!);
      store.noteReplyWritten(id, at(2));
    }
    if (how === 'Later') store.updateCardStatus(card.id, 'snoozed', { snoozedUntil: '2099-01-01T00:00:00.000Z' });
    if (how === 'reopened' || how === 'run update') {
      const started = ran('page', 'Page', ASKED, { by, says: progress(1), status: 'running' });
      first.row(started[0]);
      first.read(started);
      expect(store.getCardById(card.id)?.status).toBe('done');
      store.updateCardStatus(card.id, 'open');
      store.movedByHand([card.id]);
      first.machines.check();
      expect(store.getCardById(card.id)?.status).toBe('open');
    }
    first.machines.stop();

    const d = byHand(store);
    const turn = { by, says: [...progress(80), 'Should I order the lamps?'] };
    const show = (...more: Run[]) => {
      const thread = lastPage(ran('page', 'Page', ASKED, turn, ...more));
      thread[2][1].userMessageId = id;
      d.list(thread[0]);
      d.read(thread);
    };
    if (how === 'run update') {
      const running = lastPage(ran('page', 'Page', ASKED, { ...turn, status: 'running' }));
      d.list(running[0]);
      d.read(running);
      d.machines.update('studio', { type: 'run.updated', threadId: 'page',
        run: { id: 'run:page:2', userMessageId: id, status: 'completed', startedAt: at(2), completedAt: at(83) } });
    } else show();
    expect(ordered(d)).toContain('page-2-81');
    show(workerAsk);
    expect(ordered(d)).toContain('page-3-1');
    if (own) expect(ordered(d)).toContain('page-2-81');
    else expect(ordered(d)).toEqual(['page-1-1', 'page-3-1']);
  });

  it.each([
    [true, 'worker', 'helper', 'page-1-1'],
    [true, 'person', 'worker', 'page-2-81'],
    [false, 'person', 'worker', 'page-2-81'],
    [false, 'helper', 'worker', 'page-2-81'],
    [true, 'worker', 'person', 'page-2-81'],
  ] as const)('question waiting: %s, %s starts the turn and a %s writes midway', (waits, start, midway, kept) => {
    const senders = {
      worker: { ...BY_ITSELF[4][1], id: otherAgent },
      helper: { ...BY_ITSELF[1][1], id: 'message:thread:page:helper-1' },
      person: { id: typed, text: 'Please set up the shop.' },
    };
    const first = waits ? ASKED : { says: ['All is ready.'] };
    const before = byHand();
    const { store } = before;
    const original = ran('page', 'Page', first);
    before.list(original[0]);
    before.read(original);
    if (waits && start === 'person') {
      const [card] = store.listCards('open');
      const reply = store.recordDispatchedReply(card.threadId!, card.id, 'hash', at(2), typed, card.askMessageId);
      store.leavesAskOpen(reply, card.askMessageId!);
      store.noteReplyWritten(typed, at(2));
    }
    before.machines.stop();

    const turn = { by: senders[start], says: [...progress(80), 'Should I order the lamps?'] };
    const show = (d: ReturnType<typeof byHand>, ...more: Run[]) => {
      const thread = ran('page', 'Page', first, turn, ...more);
      const [row, messages, runs] = thread;
      runs[1].userMessageId = senders[start].id;
      const i = messages.findIndex((m) => m.id === 'page-2-60');
      messages[i] = { ...said('midway', 'user', 'Here is an update.', 62), runId: runs[1].id, ...senders[midway] };
      if (midway === 'person') row.latestUserAuthoredMessageAt = messages[i].createdAt;
      d.list(row);
      // Keep the worker's start in view when a person writes, so their words have to take precedence.
      d.read(midway === 'person' ? thread : lastPage(thread));
    };
    const d = byHand(store);
    show(d);
    expect(ordered(d)).toEqual(kept === 'page-1-1' ? [kept, 'page-2-81'] : ['page-2-81']);
    show(d, workerAsk);
    expect(ordered(d)).toEqual([kept, 'page-3-1']);
    d.machines.stop();
    const again = byHand(store);
    show(again, workerAsk);
    expect(ordered(again)).toEqual([kept, 'page-3-1']);
    expect(again.told).toEqual([]);
  });

  it('keeps only the new question after the person starts a long turn, live and on restart', () => {
    const d = byHand();
    const own = ran('page', 'Page', ASKED);
    d.list(own[0]);
    d.read(own);
    const long = ran('page', 'Page', ASKED, { says: [...progress(201), 'Should I order the lamps?'] });
    d.row(long[0]);
    d.read(long);
    expect(ordered(d)).toEqual(['page-2-202']);
    expect(d.askStore.get('@studio/page/page-2-202')?.content.agentTurn).toBeUndefined();
    expect(d.told).toHaveLength(2);
    d.machines.stop();
    const again = byHand(d.store);
    again.list(long[0]);
    again.read(lastPage(long));
    expect(ordered(again)).toEqual(['page-2-202']);
    expect(again.told).toHaveLength(0);
  });

  it('keeps both questions quiet when the first read has only the last 75 messages of ten reports', () => {
    const d = byHand(new Store(':memory:'), 'online', [], at(100));
    const reports = Array.from({ length: 10 }, (_, i) => ({ by: BY_ITSELF[4][1], says: [...progress(6), `Should I order box ${i} today?`] }));
    const thread = ran('page', 'Page', ASKED, ...reports);
    d.list(thread[0]);
    d.read(lastPage(thread));
    expect(ordered(d)).toEqual(['page-11-7', 'page-2-7']);
    expect(d.told).toHaveLength(0);
  });

  it('keeps the ordinary kind when a short history first showed only the end of a report', () => {
    const d = byHand();
    const both = ran('page', 'Page', ASKED, workerAsk);
    d.list(both[0]);
    d.read(lastPage(both, 1));
    expect(ordered(d)).toEqual(['page-2-1']);
    d.read(both);
    expect(ordered(d)).toEqual(['page-2-1']);
    expect(d.told).toHaveLength(1);
  });

  it('lets old versions recognise the extra card without changing how its successor replaces it', () => {
    const d = byHand();
    const both = ran('page', 'Page', ASKED, workerAsk);
    d.list(both[0]);
    d.read(both);
    expect(d.askStore.get('@studio/page/page-2-1')?.content).toMatchObject({ agentTurn: true, handed: true });
    const next = ran('page', 'Page', ASKED, workerAsk, report('Should I order the lamps?'));
    d.list(next[0]);
    d.read(next);
    expect(ordered(d)).toEqual(['page-1-1', 'page-3-1']);
    expect(d.asks()['page/page-2-1']).toBe('superseded_in_t3');
  });

  it.each(['reports', 'answered report'])('sends an answer to the original card with only the last 75 messages, %s', async (how) => {
    const t3 = await anotherMachine();
    const answered = how === 'answered report';
    const turns = [ASKED];
    if (answered) turns.push(workerAsk);
    hold(t3, ran('page', 'Page', ...turns));
    const first = await dusk(t3, ruleSince(0));
    await open(first, ...turns.map(() => 'page'));
    const cards = (await first.feed()).cards;
    const original = cards.find((card) => card.askMessageId === 'page-1-1')!;
    const reply = (d: Dusk, card: InboxCard, message: string) =>
      d.call('POST', `/cards/${encodeURIComponent(card.id)}/reply`, { message, clientRequestId: card.askMessageId });
    if (answered) {
      expect((await reply(first, cards.find((card) => card !== original)!, 'Remove the redirect.')).status).toBe(200);
      const [{ messageId, text }] = t3.state.commands;
      turns.push({ by: { id: messageId, text }, says: ['I did that.'] });
      hold(t3, ran('page', 'Page', ...turns));
      t3.drop();
      await vi.waitFor(() => expect(t3.state.sockets).toBeGreaterThan(1));
      await later();
    }
    await first.close();
    for (let n = 0; n < 10; n++) turns.push({ by: BY_ITSELF[4][1], says: [...progress(6),
      answered ? 'I checked.' : `Should I order box ${n} today?`] });
    hold(t3, lastPage(ran('page', 'Page', ...turns)));
    const d = await dusk(t3, first.dbPath);
    await d.shows('Page');
    await later();
    expect((await d.feed()).cards.map((card) => card.askMessageId).sort()).toEqual(answered ? ['page-1-1'] : ['page-1-1', 'page-11-7']);
    expect(d.alerts).toHaveLength(answered ? 0 : 1);
    expect((await reply(d, original, 'Publish the page on Monday.')).status).toBe(200);
    expect(t3.state.commands.at(-1)?.text).toContain('Publish the page on Monday.');
  });

  it('remembers a worker question without its sender and checks both cards again before sending', () => {
    const both = ran('page', 'Page', ASKED, workerAsk);
    const d = byHand();
    d.list(both[0]);
    d.read(both);
    d.machines.stop();
    const next = byHand(d.store);
    next.list(both[0]);
    const cut = both[1].slice(-1);
    next.read([both[0], cut, both[2]]);
    expect(ordered(next)).toEqual(['page-1-1', 'page-2-1']);
    const checks = next.store.listCards('open').map((card) => linkedSource(card)!).sort((a, b) => a.askId.localeCompare(b.askId))
      .map((source) => next.machines.closedBy(source, 'my-reply', false));
    const status = ([, messages, runs]: ReturnType<typeof ran>) => checks.map((check) => check({ messages, runs } as unknown as Projection));
    expect(status(both)).toEqual([null, null]);
    expect(status(ran('page', 'Page', ASKED, workerAsk, report('Should I order more paint?')))).toEqual([null, 'superseded_in_t3']);
    const stop = ran('page', 'Page', ASKED, workerAsk, report(NEEDS('Choose the logo')));
    next.list(stop[0]);
    next.read(stop);
    expect(ordered(next)).toEqual(['page-3-1']);
  });

  it('keeps the newest worker offer only while no worker question waits', () => {
    const d = byHand();
    const offers = ran('page', 'Page', ASKED, report(OFFER), report(OFFER));
    d.list(offers[0]);
    d.read(offers);
    expect(ordered(d)).toEqual(['page-1-1', 'page-3-1']);
    const later = ran('page', 'Page', ASKED, report(OFFER), report(OFFER), workerAsk);
    d.list(later[0]);
    d.read(later);
    expect(ordered(d)).toEqual(['page-1-1', 'page-4-1']);
  });

  it('keeps a helper question when the first word is out of view and only approval feedback remains', () => {
    const [row, messages, runs] = ran('worker', 'Worker', ASKED, { by: BY_ITSELF[3][1], says: [QUESTION] }, report('I saw the prices.'));
    const answer = { ...said('approval-feedback:request', 'user', 'Use the previous build.', 4.5), runId: runs[2].id };
    messages.splice(-1, 0, answer);
    const store = new Store(':memory:');
    store.setMeta('done_rule_from', at(0));
    const d = byHand(store);
    d.list({ ...row, createdBy: 'agent', creationSource: 'mcp', latestUserAuthoredMessageAt: answer.createdAt });
    d.read([row, messages.slice(2), runs], [{ id: 'request', kind: 'command', status: 'resolved', createdAt: at(4), resolvedAt: answer.createdAt }]);
    expect(ordered(d)).toEqual(['worker-2-1']);
  });

  it('shows only questions after the first word of the person in a thread an agent opened', async () => {
    const t3 = await anotherMachine();
    const by = BY_ITSELF[4][1];
    const worker = (...more: Run[]) => {
      const thread = ran('worker', 'Worker', { by, says: [QUESTION] }, ...more);
      Object.assign(thread[0], { createdBy: 'agent', creationSource: 'mcp' });
      hold(t3, thread);
    };
    worker();
    hold(t3, ran('other', 'Other', ASKED));
    const d = await dusk(t3);
    await open(d, 'other');
    expect(await d.threads()).toEqual(['other']);
    const wrote = { says: ['I checked the links.'] };
    worker(wrote);
    t3.drop();
    await d.shows('Worker');
    await later();
    expect(await d.cards()).toEqual(['other']);
    worker(wrote, { by, says: ['Should I merge it?'] }, { by, says: ['Noted.'] });
    t3.drop();
    await open(d, 'other', 'worker');
    expect(await byThread(d, 'Worker')).toMatchObject({ askMessageId: 'worker-3-1', summary: 'Should I merge it?' });
  });

  it.each(['a form in Dusk', 'a form in T3', 'an approval with feedback'])('alerts once when the agent asks again in the same run after %s, even when the answer drops out of view', async (how) => {
    const t3 = await anotherMachine();
    const id = 'worker';
    const runId = 'run:worker:1';
    const start = { ...said('start', 'user', 'Check the page.', 0), ...BY_ITSELF[4][1], runId };
    const row = listed(id, 'Worker', { createdBy: 'agent', creationSource: 'mcp', latestUserAuthoredMessageAt: null, latestRunCompletedAt: null });
    t3.state.runs.set(id, [{ id: runId, status: 'running', startedAt: at(0), completedAt: null }]);
    if (how === 'an approval with feedback') t3.asksLeave(row, undefined, { id: 'request' }, [start]);
    else t3.asks(row, WORDS.questions!, { id: 'request' }, [start]);
    const d = await dusk(t3, ruleSince(0));
    await open(d, id);
    const card = await byThread(d, 'Worker');
    if (how === 'a form in Dusk') {
      const { requestId, mark } = questionOf(card)!;
      const sent = await d.call('POST', `/cards/${encodeURIComponent(card.id)}/answer`, {
        requestId, mark, answers: { colour: { picks: [0], own: null } },
      });
      expect(sent.status).toBe(200);
    } else if (how === 'a form in T3') t3.closes(id, 'request', { status: 'resolved', answers: { colour: 'Blue' } });
    else t3.closes(id, 'request', { status: 'resolved', decision: 'decline', feedback: 'Use the last build.' });

    const answer = t3.messages.get(id)!.at(-1)!;
    expect(answer.id).toBe(how === 'an approval with feedback' ? 'approval-feedback:request' : 'async-answer:request');
    const end = new Date(Date.parse(answer.createdAt) + 1000).toISOString();
    const ask = { ...said('follow-up', 'assistant', QUESTION, 2), runId, createdAt: end, updatedAt: end };
    const done = { ...t3.rows.get(id)!, status: 'completed', activeRunId: null, latestRunCompletedAt: end, updatedAt: end };
    t3.state.runs.set(id, [{ id: runId, status: 'completed', startedAt: at(0), completedAt: end }]);
    t3.hold(done, [start, answer, ask]);
    t3.drop();
    await vi.waitFor(async () => expect(await byThread(d, 'Worker')).toMatchObject({ askMessageId: ask.id, status: 'open' }), { timeout: 5000 });
    const followUp = await byThread(d, 'Worker');
    await vi.waitFor(() => expect(d.alerts.filter((one) => one === followUp.id)).toHaveLength(1));
    await d.close();

    const offline = await dusk(t3, ruleSince(0));
    await open(offline, id);
    await vi.waitFor(() => expect(offline.alerts).toEqual([followUp.id]));
    await offline.close();
    t3.hold(done, [start, ask]);
    const next = await dusk(t3, d.dbPath);
    await next.shows('Worker');
    await open(next, id);
    await later();
    expect(await byThread(next, 'Worker')).toMatchObject({ id: followUp.id, status: 'open' });
    expect(next.alerts).toEqual([]);
  });

  it.each(['approval-feedback', 'async-answer'])('keeps a question from before the first %s out of the inbox', async (kind) => {
    const t3 = await anotherMachine();
    const by = BY_ITSELF[4][1];
    const [row, messages, runs] = ran('worker', 'Worker', { by, says: [QUESTION] }, { by, says: ['I saw the prices.'] });
    const answer = { ...said(`${kind}:request`, 'user', 'I prefer Blue.', 2.5), runId: runs[1].id };
    messages.splice(-1, 0, answer);
    t3.hold({ ...row, createdBy: 'agent', creationSource: 'mcp', latestUserAuthoredMessageAt: answer.createdAt, latestUserMessageAt: answer.createdAt },
      messages, [{ id: 'request', kind: kind === 'approval-feedback' ? 'command' : 'user_input', status: 'resolved', createdAt: at(2), resolvedAt: answer.createdAt }]);
    t3.state.runs.set('worker', runs);
    const d = await dusk(t3, ruleSince(0));
    await d.shows('Worker');
    await later();
    expect(await d.cards()).toEqual([]);
  });

  it('waits until the agent has heard what the person wrote before the question was asked', async () => {
    const t3 = await anotherMachine();
    const early = (status: string, ...says: string[]): ReturnType<typeof ran> => {
      const [row, messages, runs] = ran('page', 'New start page', ASKED);
      // T3 keeps the message until the run is over, and lists it after what that run wrote.
      const word = { ...said('page-2', 'user', 'Wait until Monday, please.', 0.5), runId: 'run:page:2' };
      const more = says.map((text, i) => ({ ...said(`page-2-${i + 1}`, 'assistant', text, 3 + i), runId: 'run:page:2' }));
      return [{ ...row, latestUserMessageAt: at(0.5), latestUserAuthoredMessageAt: at(0.5), updatedAt: at(3) }, [...messages, word, ...more],
        [...runs, { id: 'run:page:2', status, userMessageId: 'page-2', startedAt: status === 'queued' ? null : at(2), completedAt: null }]];
    };
    hold(t3, early('queued'));
    hold(t3, ran('other', 'Other', ASKED));
    const d = await dusk(t3);
    await open(d, 'other');
    await later();
    expect(d.asks()).toEqual({ 'other/other-1-1': 'open' });
    // It heard it, and said nothing about its question.
    hold(t3, early('completed', 'All right.'));
    t3.drop();
    await open(d, 'other', 'page');
  });

  it('keeps a question that the person asked back about in the Inbox, also once the agent has replied, until it is answered', async () => {
    const t3 = await anotherMachine();
    hold(t3, ran('page', 'New start page', ASKED));
    const d = await dusk(t3);
    await open(d, 'page');
    await vi.waitFor(() => expect(d.alerts).toHaveLength(1));
    const { id } = await byThread(d, 'New start page');
    expect(await d.answer('page', 'What does it cost?')).toEqual([200, undefined]);
    expect(await d.cards()).toEqual(['page']);
    const [{ messageId, text }] = t3.state.commands;
    const by = { id: messageId, text };
    const goesOn = (run: Run) => {
      const now = ran('page', 'New start page', ASKED, { by, ...run });
      hold(t3, now);
      t3.send(t3.updated(now[0]));
    };
    goesOn({ status: 'running' });
    await vi.waitFor(() => expect(t3.state.subscribed).toContain('page'));
    await later();
    expect(await d.cards()).toEqual(['page']);
    // Whether to publish it is as open as before, and the person knows of it.
    const reads = t3.state.reads.length;
    goesOn({ says: ['Five euros a month.'] });
    await vi.waitFor(() => expect(t3.state.reads.length).toBeGreaterThan(reads));
    await later();
    expect(await byThread(d, 'New start page')).toMatchObject({ id, status: 'open' });
    expect(d.alerts).toHaveLength(1);
    expect(await d.answer('page', 'Then publish it.')).toEqual([200, undefined]);
    expect([await d.cards(), t3.state.answers.length]).toEqual([[], 2]);
  });

  it.each([['T3', 'answered_in_t3'], ['the Inbox', 'answered_in_dusk']])('stays when they ask back about it, although older closing lines that they answered in %s look open again until T3 shows that', async (_, answered) => {
    const t3 = await anotherMachine();
    const runs: Run[] = [{ says: [NEEDS('Choose the logo')] }, { says: ['It is the round one now.'] }, { by: BY_ITSELF[0][1], says: [QUESTION] }];
    /** The thread after these runs, of which T3 sends the newest ones only. */
    const goOn = (sent: number, ...all: Run[]) => {
      const [row, messages, list] = ran('page', 'New start page', ...all);
      const kept = list.slice(-sent);
      hold(t3, [row, messages.filter(({ runId }) => kept.some(({ id }) => id === runId)), kept]);
      t3.send(t3.updated(row));
    };
    hold(t3, ran('page', 'New start page', runs[0]));
    const d = await dusk(t3, ruleSince(0));
    await open(d, 'page');
    if (answered === 'answered_in_dusk') expect(await d.answer('page', 'The round one.')).toEqual([200, undefined]);
    // When Dusk hears of the thread again, a read holds nothing of that answer.
    goOn(1, ...runs);
    const asks = { 'page/page-1-1': answered, 'page/page-3-1': 'open' };
    await vi.waitFor(() => expect(d.asks()).toEqual(asks), { timeout: 5000 });
    expect(await d.answer('page', 'What does it cost?')).toEqual([200, undefined]);
    d.environments.cardsMoved();
    const { messageId, text } = t3.state.commands.at(-1)!;
    t3.state.slowToTell = true;
    goOn(2, ...runs, { by: { id: messageId, text }, status: 'running' });
    await later();
    expect([await d.cards(), d.asks()]).toEqual([['page'], asks]);
    t3.state.slowToTell = false;
    t3.drop();
    await vi.waitFor(() => expect(t3.state.sockets).toBe(2), { timeout: 5000 });
    await later();
    expect([await d.cards(), d.asks()]).toEqual([['page'], asks]);
  });

  it('puts what the agent asks in its reply in the place of that question', async () => {
    const t3 = await anotherMachine();
    hold(t3, ran('page', 'New start page', ASKED));
    const d = await dusk(t3);
    await open(d, 'page');
    await d.answer('page', 'What does it cost?');
    const [{ messageId, text }] = t3.state.commands;
    hold(t3, ran('page', 'New start page', ASKED, { by: { id: messageId, text }, says: ['Five euros a month. Which plan do you want, the small or the large one?'] }));
    t3.drop();
    await vi.waitFor(() => expect(d.asks()).toEqual({ 'page/page-1-1': 'superseded_in_t3', 'page/page-2-1': 'open' }), { timeout: 5000 });
    await vi.waitFor(() => expect(d.alerts).toHaveLength(2));
  });
});

describe('A question in plain words and what the agent asks without stopping for it', () => {
  const [, by] = BY_ITSELF[0];
  const [SAME, LOGO] = ['Publish it now, or wait until Monday?', 'Choose the logo for the footer'];
  /** The question as its card has it. */
  const SUMMARY = 'Should I publish it now, or wait until Monday?';

  it('goes on in the report that asks the same, on its card, as the person left it, and without another alert', async () => {
    const t3 = await anotherMachine();
    hold(t3, ran('page', 'New start page', ASKED));
    hold(t3, ran('total', 'Shipping cost', ASKED));
    const d = await dusk(t3);
    await open(d, 'page', 'total');
    await vi.waitFor(() => expect(d.alerts).toHaveLength(1));
    const [page, total] = [await byThread(d, 'New start page'), await byThread(d, 'Shipping cost')];
    const snoozedUntil = new Date(Date.now() + 86_400_000).toISOString();
    d.store.updateCardStatus(total.id, 'snoozed', { snoozedUntil });
    hold(t3, ran('page', 'New start page', ASKED, { by, says: [LINES('RUNNING', SAME, LOGO)] }));
    hold(t3, ran('total', 'Shipping cost', ASKED, { by, says: [LINES('RUNNING', SAME)] }));
    t3.drop();
    await vi.waitFor(() => expect(d.asks()).toEqual({ 'page/page-1-1': 'superseded_in_t3', 'page/page-2-1': 'open',
      'total/total-1-1': 'superseded_in_t3', 'total/total-2-1': 'open' }), { timeout: 5000 });
    await later();
    expect(await byThread(d, 'New start page')).toMatchObject({ id: page.id, status: 'open', askMessageId: 'page-2-1', items: [{ ask: SAME }, { ask: LOGO }] });
    expect(await byThread(d, 'Shipping cost')).toMatchObject({ id: total.id, status: 'snoozed', snoozedUntil, askMessageId: 'total-2-1' });
    expect(d.alerts).toHaveLength(1);
  });

  it('is one card with what its own run asks once it is done', async () => {
    const t3 = await anotherMachine();
    hold(t3, ran('page', 'New start page', { says: [QUESTION, LINES('DONE', SAME)] }));
    const d = await dusk(t3, ruleSince(0));
    await open(d, 'page');
    expect(d.asks()).toEqual({ 'page/page-1-2': 'open' });
  });

  it.each<[string, string, string[]]>([
    ['a question', QUESTION, ['New start page: Should I publish it now, or wait until Monday?']],
    ['an offer', OFFER, []],
  ])('as %s stands next to an older report, also over a restart, and takes the yes that the person types in T3', async (_, asks, alerts) => {
    const t3 = await anotherMachine();
    const report: Run = { says: [LINES('RUNNING', LOGO)] };
    hold(t3, ran('page', 'New start page', report));
    const first = await dusk(t3, ruleSince(0));
    await open(first, 'page');
    hold(t3, ran('page', 'New start page', report, { by, says: [asks] }));
    t3.drop();
    await open(first, 'page', 'page');
    await later();
    // The report alerts nobody, so the question does not wait for its card either.
    expect(alertWords().map(({ title }) => title)).toEqual(alerts);
    await first.close();
    const d = await dusk(t3, first.dbPath);
    await d.shows('New start page');
    await later();
    expect([d.asks(), d.alerts]).toEqual([{ 'page/page-1-1': 'open', 'page/page-2-1': 'open' }, []]);
    hold(t3, ran('page', 'New start page', report, { by, says: [asks] }, { by: { text: 'Yes, please.' }, says: ['It is online.'] }));
    t3.drop();
    await vi.waitFor(() => expect(d.asks()).toEqual({ 'page/page-1-1': 'open', 'page/page-2-1': 'answered_in_t3' }), { timeout: 5000 });
    expect(await d.cards()).toEqual(['page']);
  });

  it('takes the card of a wish in the same words and alerts, and a report about something else takes the place of both', async () => {
    const t3 = await anotherMachine();
    const [wish, asks]: Run[] = [{ says: [LINES('DONE', SUMMARY)] }, { by, says: [QUESTION] }];
    hold(t3, ran('page', 'New start page', wish));
    const d = await dusk(t3, ruleSince(0));
    await open(d, 'page');
    const { id, priority } = await byThread(d, 'New start page');
    expect(priority).toBe('low');
    for (const minutes of [0, 1]) {
      const now = ran('page', 'New start page', wish, asks);
      hold(t3, [{ ...now[0], updatedAt: at(9 + minutes) }, now[1], now[2]]);
      t3.drop();
      await vi.waitFor(() => expect(d.alerts).toEqual([id]), { timeout: 5000 });
      await later();
      expect([await d.cards(), await byThread(d, 'New start page')]).toMatchObject([['page'], { id, priority: 'normal', askMessageId: 'page-2-1' }]);
    }
    hold(t3, ran('page', 'New start page', wish, asks, { by, says: [LINES('RUNNING', LOGO)] }));
    t3.drop();
    await vi.waitFor(async () =>
      expect((await d.feed()).cards.map(({ items, priority: now }) => [items[0].ask, now])).toEqual([[LOGO, 'normal']]), { timeout: 5000 });
  });

  it('has a card beside a report that asks it and more, so that nothing of the report goes', async () => {
    const t3 = await anotherMachine();
    const report: Run = { says: [LINES('RUNNING', SUMMARY, LOGO)] };
    hold(t3, ran('page', 'New start page', report));
    const d = await dusk(t3, ruleSince(0));
    await open(d, 'page');
    hold(t3, ran('page', 'New start page', report, { by, says: [QUESTION] }));
    t3.drop();
    await open(d, 'page', 'page');
    await later();
    expect(d.asks()).toEqual({ 'page/page-1-1': 'open', 'page/page-2-1': 'open' });
    expect((await d.feed()).cards.map(({ items }) => items.map((item) => item.ask)).sort((a, b) => a.length - b.length)).toEqual([[SUMMARY], [SUMMARY, LOGO]]);
    // The next report says what is open now.
    hold(t3, ran('page', 'New start page', report, { by, says: [QUESTION] }, { by, says: [LINES('RUNNING', SUMMARY, LOGO)] }));
    t3.drop();
    await open(d, 'page');
  });

  it.each<[string, Run[], (string | null)[]]>([
    ['after it', [ASKED, { by, says: [LINES('DONE', SUMMARY)] }], []],
    ['before it', [{ says: [LINES('DONE', SUMMARY)] }, { by, says: [QUESTION] }], ['page-1-1']],
  ])('is one card once the form is over that it waits behind, when a wish asked the same %s', (_when, runs, beside) => {
    const store = new Store(':memory:');
    store.setMeta('done_rule_from', at(0));
    const { list, read } = byHand(store);
    const shown = () => store.listCards('open').map(({ askMessageId, priority }) => [askMessageId, priority]);
    const first = ran('page', 'New start page', runs[0]);
    list(first[0]);
    read(first);
    expect(shown()).toHaveLength(1);
    const both = ran('page', 'New start page', ...runs);
    read(both, [FORM], [WORDS]);
    expect(shown().map(([message]) => message).sort()).toEqual([...beside, null].sort());
    read(both, [{ ...FORM, status: 'expired', resolvedAt: at(6) }]);
    expect(shown()).toEqual([[both[1].find(({ text }) => text === QUESTION)!.id, 'normal']]);
  });

  it('is all that the alert of a machine counts which is back', async () => {
    const t3 = await anotherMachine();
    hold(t3, ran('page', 'New start page', ASKED));
    hold(t3, ran('total', 'Shipping cost', ASKED));
    hold(t3, ran('report', 'Report', { says: [LINES('RUNNING', LOGO)] }));
    hold(t3, ran('wish', 'Wish', { says: [LINES('DONE', LOGO)] }));
    const d = await dusk(t3, ruleSince(0));
    await open(d, 'page', 'report', 'total', 'wish');
    await vi.waitFor(() => expect(alertWords().map(({ title }) => title)).toEqual(['Studio: 2 cards need you']));
  });
});

describe('What the messages of a thread say of a question in plain words', () => {
  type Who = 'agent' | 'schedule' | 'another agent' | 'person' | 'question back';
  /** Who wrote it, in which run, and what. The first one asks. */
  type Step = [who: Who, run: number, text?: string];
  const [NEXT, RUNNING] = ['The old address still works. Should I remove it?', 'It goes on.\n\nRUNNING\nNeeds operator: none\nDefault: none'];
  const messages = (steps: Step[], named: boolean): Message[] => steps.map(([who, run, text = 'Go on.'], i) => ({
    id: who === 'question back' ? `back-${i}` : `m${i}`, role: who === 'agent' ? 'assistant' : 'user', text,
    createdBy: who === 'agent' || who === 'another agent' ? 'agent' : 'user', createdAt: at(i), updatedAt: at(i), ...(named && { runId: `run-${run}` }),
    ...(who === 'schedule' && { scheduledTaskId: 'task-1' }), ...(who === 'another agent' && { senderThreadId: 'lead' }),
  }));
  /** Whether the question stands, as Dusk finds it in the thread, as it weighs a card, and as an answer that sets out reads it. */
  const stands = (sent: Message[], { doneRuleFrom = 0, reopenedAt = null as string | null } = {}) => {
    const ask = { kind: 'plain' as const, askId: 'm0', askAt: at(0), reopenedAt };
    const asides = sent.filter(({ id }) => id.startsWith('back-')).map(({ id, updatedAt }) => ({ id, at: Date.parse(updatedAt) }));
    const evidence = { ...emptyEvidence(), doneRuleFrom };
    noteWindow(evidence, sent);
    const held = withAsides(evidence, asides);
    return { finds: openPlainAsk(held)?.id === 'm0', weighs: closureOf(ask, held) === null,
      answers: closedIn(ask, sent, [], { ...emptyEvidence(), doneRuleFrom }, asides) === null };
  };
  it('keeps the starting message ID only while a run has messages in view', () => {
    const evidence = emptyEvidence();
    const sent = messages([ASKS, ['agent', 2, NEXT]], true);
    const runs = sent.map(({ runId }, i) => ({ id: runId!, status: 'completed', userMessageId: 'start-' + i }));
    noteRead(evidence, { messages: sent, runs }, 1);
    expect(evidence.begunBy).toEqual(new Map([['run-2', 'start-1']]));
    noteRead(evidence, { messages: sent.slice(1), runs: [] }, 1);
    expect(evidence.begunBy).toEqual(new Map([['run-2', 'start-1']]));
    noteRead(evidence, { messages: [{ ...sent[1], id: 'new', runId: 'run-3', createdAt: at(3), updatedAt: at(3) }], runs: [] }, 1);
    expect(evidence.begunBy?.size).toBe(0);
  });

  it.each([
    ['sent by Dusk', 'message:mcp:client:reply', true],
    ['typed in T3', '48fb0001-4522-4664-87cf-7f573b8eb916', true],
    ['another agent', 'message:mcp:worker:thread-send:48fb0001-4522-4664-87cf-7f573b8eb916', false],
  ] as const)('uses the starting message ID from the fresh read before a reply, %s', (who, userMessageId, own) => {
    const sent = messages([ASKS, ['agent', 2, NEXT]], true);
    const known = { ...emptyEvidence(), waitingPlain: true, sent: new Map([['message:mcp:client:reply', 'm0']]) };
    const runs = [{ id: 'run-2', status: 'completed', userMessageId }];
    expect(closedIn({ kind: 'plain', askId: 'm0', askAt: at(0) }, sent, runs, known)).toBe(own ? 'superseded_in_t3' : null);
  });

  const all = (stand: boolean) => ({ finds: stand, weighs: stand, answers: stand });
  const ASKS: Step = ['agent', 1, QUESTION];

  it.each<[string, boolean, Step[]]>([
    ['a DONE to a schedule', true, [ASKS, ['schedule', 2], ['agent', 2, DONE]]],
    ['a DONE to each of two others', true, [ASKS, ['another agent', 2], ['agent', 2, DONE], ['schedule', 3], ['agent', 3, DONE]]],
    ['a DONE in one go with it', false, [ASKS, ['agent', 1, DONE]]],
    ['a DONE after some work in one go with it', false, [ASKS, ['agent', 1, RUNNING], ['agent', 1, DONE]]],
    ['a DONE to a message that came in while it was asked', true, [ASKS, ['another agent', 1], ['agent', 1, DONE]]],
    ['a DONE to a question back', true, [ASKS, ['question back', 2], ['agent', 2, DONE]]],
    ['the work going on, in its run and in the next', true, [ASKS, ['agent', 1, RUNNING], ['schedule', 2], ['agent', 2, RUNNING]]],
    ['something else that the agent asks while it goes on', false, [ASKS, ['schedule', 2], ['agent', 2, LINES('RUNNING', 'Choose the logo')]]],
    ['a DONE to a schedule that asks for something', true, [ASKS, ['schedule', 2], ['agent', 2, LINES('DONE', 'Choose the logo')]]],
    ['a DONE in one go with it that asks for something', false, [ASKS, ['agent', 1, LINES('DONE', 'Choose the logo')]]],
    ['a failure that the agent got over', true, [ASKS, ['schedule', 2], ['agent', 2, FAILED('none')], ['schedule', 3], ['agent', 3, DONE]]],
    ['a failure that asks for something', false, [ASKS, ['schedule', 2], ['agent', 2, FAILED('Look at the log')]]],
    ['closing lines that ask', false, [ASKS, ['schedule', 2], ['agent', 2, NEEDS('Choose the logo')]]],
    ['closing lines that ask for nothing', true, [ASKS, ['schedule', 2], ['agent', 2, NEEDS('none')]]],
    ['a newer question', false, [ASKS, ['schedule', 2], ['agent', 2, NEXT]]],
    ['a newer question that was done in one go', true, [ASKS, ['schedule', 2], ['agent', 2, NEXT], ['agent', 2, DONE]]],
    ['an offer', true, [ASKS, ['schedule', 2], ['agent', 2, OFFER]]],
    ['words of a person after a DONE', false, [ASKS, ['schedule', 2], ['agent', 2, DONE], ['person', 3, 'Publish it now.']]],
  ])('weighs %s the same everywhere, whether T3 names the runs or not', (_, stand, steps) => {
    for (const named of [true, false]) {
      expect(stands(messages(steps, named))).toEqual(all(stand));
      // The agent went on so far that Dusk does not hold the question any more.
      const onAndOn = Array.from({ length: 250 }, (): Step => ['agent', steps.at(-1)![1], 'Still at it.']);
      if (stand) expect(stands(messages([...steps, ...onAndOn], named))).toEqual({ finds: false, weighs: true, answers: true });
    }
  });

  it('reads a DONE from before the rule by the old one, and RUNNING never ended anything', () => {
    expect(stands(messages([ASKS, ['schedule', 2], ['agent', 2, RUNNING]], true), { doneRuleFrom: Infinity })).toEqual(all(true));
    const read = messages([ASKS, ['schedule', 2], ['agent', 2, DONE]], true);
    expect(stands(read, { doneRuleFrom: Date.parse(at(2)) })).toEqual(all(true));
    expect(stands(read, { doneRuleFrom: Date.parse(at(2)) + 1 })).toEqual(all(false));
    expect(stands(read, { doneRuleFrom: Infinity })).toEqual(all(false));
  });

  it('closes one that was opened again only with what a person writes after that', () => {
    const steps: Step[] = [ASKS, ['person', 2, 'Publish it now.'], ['agent', 2, DONE], ['schedule', 3], ['agent', 3, NEEDS('Choose the logo')], ['schedule', 4], ['agent', 4, NEXT]];
    expect(stands(messages(steps, true), { reopenedAt: at(2) })).toMatchObject({ weighs: true, answers: true });
    expect(stands(messages(steps, true), { reopenedAt: at(0) })).toMatchObject({ weighs: false, answers: false });
    expect(stands(messages([...steps, ['person', 5, 'Wait.']], true), { reopenedAt: at(2) })).toMatchObject({ weighs: false, answers: false });
  });
});

describe('A machine that was away for a week', () => {
  const asked = (t3: Machine, n: number) => { for (let i = 0; i < n; i++) hold(t3, ran(`page-${i}`, `Page ${i}`, { says: [QUESTION] })); };

  it('brings all its questions and one alert, which says how many there are', async () => {
    const t3 = await anotherMachine();
    asked(t3, 20);
    const d = await dusk(t3);
    await vi.waitFor(async () => expect(await d.cards()).toHaveLength(20), { timeout: 5000 });
    await vi.waitFor(() => expect(d.alerts).toHaveLength(1), { timeout: 5000 });
    expect(alertWords()[0]).toMatchObject({ title: 'Studio: 20 cards need you', body: expect.stringContaining('Should I publish it now, or wait until Monday?') });
    // None of them rings later, neither by itself nor over a restart.
    await d.sync.syncNow();
    await later();
    expect(d.alerts).toHaveLength(1);
    // The next one rings as always.
    const next = ran('next', 'Next page', { says: ['Which colour do you want for the header?'] });
    hold(t3, next);
    t3.send(t3.updated(next[0]));
    await vi.waitFor(() => expect(d.alerts).toHaveLength(2), { timeout: 5000 });
    expect(alertWords()[1].title).toBe('Next page: Which colour do you want for the header?');
  });

  it('keeps them for one alert that waits for the end of the quiet hours, whatever happens to one of them, also over a restart', async () => {
    const t3 = await anotherMachine();
    asked(t3, 3);
    const quiet = { enabled: true, start: at(60).slice(11, 16), end: at(240).slice(11, 16), timezone: 'UTC' };
    const d = await dusk(t3, undefined, { quietHours: quiet });
    await open(d, 'page-0', 'page-1', 'page-2');
    await later();
    // One is off the list for an approval when the machine comes back with one more, and has its card again after that.
    const [row, messages, runs] = ran('page-1', 'Page 1', ASKED, { by: BY_ITSELF[0][1], status: 'running' });
    const approval = { id: 'request-1', kind: 'permission', status: 'pending', createdAt: at(4) };
    t3.hold({ ...row, pendingRuntimeRequest: approval }, messages, [approval]);
    t3.state.runs.set('page-1', runs);
    hold(t3, ran('page-3', 'Page 3', ASKED));
    t3.drop();
    await open(d, 'page-0', 'page-1', 'page-2', 'page-3');
    expect(d.asks()).toMatchObject({ 'page-1/page-1-1-1': 'behind_another_ask', 'page-1/request-1': 'open' });
    hold(t3, ran('page-1', 'Page 1', ASKED, { by: BY_ITSELF[0][1] }));
    t3.drop();
    await vi.waitFor(() => expect(d.asks()).toMatchObject({ 'page-1/page-1-1-1': 'open', 'page-1/request-1': 't3_request_completed' }), { timeout: 5000 });
    // The person answers the newest, and Dusk starts again.
    await move(d, await byThread(d, 'Page 2'), 'done');
    await d.sync.syncNow();
    await d.close();
    expect(d.alerts).toEqual([]);
    const next = await dusk(t3, d.dbPath, { quietHours: { ...quiet, enabled: false } });
    await open(next, 'page-0', 'page-1', 'page-3');
    await next.sync.syncNow();
    await vi.waitFor(() => expect(alertWords().map(({ title }) => title)).toEqual(['Studio: 3 cards need you']));
    await next.sync.syncNow();
    await later();
    expect(next.alerts).toHaveLength(1);
  });

  it('makes one alert of them also when Dusk starts again before all of its threads are read', async () => {
    const t3 = await anotherMachine();
    asked(t3, 4);
    // T3 takes its time for the last one.
    t3.state.afterRead = () => { if (t3.state.reads.length === 3) t3.state.readPieces = 2; };
    const d = await dusk(t3);
    await vi.waitFor(async () => expect(await d.cards()).toHaveLength(3), { timeout: 5000 });
    await d.sync.syncNow();
    await later();
    await d.close();
    expect(d.alerts).toEqual([]);
    t3.state.readPieces = 0;
    // The one that is new after the start does not alert by itself, and the others wait for it.
    const next = await dusk(t3, d.dbPath);
    await next.sync.syncNow();
    await vi.waitFor(() => expect(alertWords().map(({ title }) => title)).toEqual(['Studio: 4 cards need you']));
    await later();
    await next.sync.syncNow();
    await later();
    expect(next.alerts).toHaveLength(1);
  });

  it('alerts with the words of the card when it brings only one', async () => {
    const t3 = await anotherMachine();
    asked(t3, 1);
    hold(t3, ran('photos', 'Sort the photos', { says: [OFFER] }));
    const d = await dusk(t3);
    await open(d, 'page-0', 'photos');
    await vi.waitFor(() => expect(d.alerts).toHaveLength(1));
    expect(alertWords()[0].title).toBe('Page 0: Should I publish it now, or wait until Monday?');
  });

  it('lets nobody wait longer than half a minute for threads that T3 is slow to read', () => {
    vi.useFakeTimers();
    const { store, machines, told, held, list, read, threadOf } = byHand();
    const threads = [0, 1, 2, 3, 4].map((n) => ran(`page-${n}`, `Page ${n}`, ASKED));
    const awaits = (from = machines) => new Set(store.listCards('open').map((card) => from.awaits(card)));
    list(...threads.map(([row]) => row));
    read(threads[0]);
    read(threads[1]);
    expect(awaits()).toEqual(new Set([true]));
    // Dusk can stop before it tells of them, so what belongs together is known at once.
    expect([told, held]).toEqual([[], ['page-0', 'page-1']]);
    // What an agent asks from now on is news by itself.
    const now: ReturnType<typeof ran> = [{ ...threads[2][0], updatedAt: at(9) }, threads[2][1].map((m) => ({ ...m, createdAt: at(9), updatedAt: at(9) })), threads[2][2]];
    read(now);
    expect(told.splice(0)).toEqual([['one', ['page-2']]]);
    vi.advanceTimersByTime(29_000);
    expect(told).toEqual([]);
    vi.advanceTimersByTime(1_000);
    expect(told.splice(0)).toEqual([['Studio', ['page-0', 'page-1']]]);
    // The rest makes one alert too, once all is read.
    read(threads[3]);
    vi.advanceTimersByTime(5_000);
    expect(told).toEqual([]);
    read(threads[4]);
    expect(told.splice(0)).toEqual([['Studio', ['page-3', 'page-4']]]);
    expect(awaits()).toEqual(new Set([false]));
    vi.advanceTimersByTime(60_000);
    expect(told).toEqual([]);
    machines.stop();
    // After a start its cards wait for a machine that is not here yet as long, and then for nothing.
    const noted = store.listCards('open').filter((card) => ['page-3', 'page-4'].includes(threadOf(card)));
    const next = byHand(store, 'connecting', noted);
    vi.advanceTimersByTime(29_000);
    expect([next.told, noted.map((card) => next.machines.holds(card))]).toEqual([[], [true, true]]);
    vi.advanceTimersByTime(1_000);
    expect([next.told, noted.map((card) => next.machines.holds(card))]).toEqual([[['Studio', ['page-3', 'page-4']]], [false, false]]);
    // It has still said nothing, and neither has one of which nothing is left to tell.
    expect([next, byHand(store, 'connecting')].map((one) => awaits(one.machines))).toEqual([new Set([true]), new Set([true])]);
    vi.useRealTimers();
  });

  it('waits a moment for the words of a form, and tells of that and of the rest in one alert', () => {
    vi.useFakeTimers();
    const { store, told, list, read } = byHand();
    const [page, logo] = [ran('page', 'New start page', ASKED), ran('logo', 'Logo', { status: 'running' })];
    list(page[0], { ...logo[0], pendingRuntimeRequest: FORM, updatedAt: FORM.createdAt });
    read(page);
    // No card can show the words of this one, which comes without them in the end.
    read(logo, [FORM], [{ ...WORDS, questions: null }]);
    vi.advanceTimersByTime(4_900);
    expect([told, store.listCards('open').length]).toEqual([[], 1]);
    vi.advanceTimersByTime(200);
    expect(told).toEqual([['Studio', ['logo', 'page']]]);
    vi.useRealTimers();
  });

  it('keeps what its agents asked while T3 had signed Dusk out, when it is connected again', async () => {
    const t3 = await anotherMachine();
    const daysAgo = (days: number) => new Date(Date.now() - days * DAY).toISOString();
    t3.hold(...ended(1, 4, QUESTION));
    t3.hold(...ended(2, 14, QUESTION));
    const dbPath = database();
    // First connected ten days ago, and again just now.
    pair(dbPath, { local: t3 }, new Date().toISOString(), daysAgo(10));
    const d = await dusk(null, dbPath);
    await open(d, 'old-1');
    await later();
    expect(await d.cards()).toEqual(['old-1']);
    // It was asked before this connection, so it is no news.
    expect(d.alerts).toEqual([]);
  });
});

const DAY = 86_400_000;
/** A thread that ended so many days ago. */
const ended = (n: number, daysAgo: number, text: string): [Listed, Said[]] => {
  const [begun, over] = [daysAgo * DAY + 60_000, daysAgo * DAY].map((ago) => new Date(Date.now() - ago).toISOString());
  const id = `old-${n}`;
  return [
    listed(id, `Old thread ${n}`, { createdAt: begun, latestRunStartedAt: begun, latestRunCompletedAt: over, latestUserMessageAt: begun,
      latestUserAuthoredMessageAt: begun, updatedAt: over }),
    [{ ...said(`${id}-start`, 'user', 'Please begin.', 0), createdAt: begun, updatedAt: begun },
      { ...said(`${id}-end`, 'assistant', text, 0), createdAt: over, updatedAt: over }],
  ];
};

describe('A T3 with 300 finished threads', () => {
  const ENDS = [QUESTION, OFFER, 'All 40 photos are sorted by date.'];
  /** Three threads a day over the last hundred days: a question, an offer and a report. */
  const full = async () => {
    const t3 = await anotherMachine();
    for (let n = 0; n < 300; n++) t3.hold(...ended(n, Math.floor(n / 3) + 0.5, ENDS[n % 3]));
    return t3;
  };

  it.each([4, 1])('keeps the ordinary question on both starts when the age of the report in days is %i', async (days) => {
    const t3 = await anotherMachine();
    const dbPath = database();
    const paired = new Date(Date.now() - 10 * DAY).toISOString();
    pair(dbPath, { local: t3 }, paired);
    const phone = new Store(dbPath);
    phone.db.prepare('UPDATE push_subscriptions SET created_at = ?').run(paired);
    phone.close();
    const [row, messages] = ended(1, 6, QUESTION);
    t3.hold(row, messages);
    const before = await dusk(null, dbPath);
    await open(before, row.id);
    const card = await byThread(before, row.title);
    await vi.waitFor(() => expect(before.alerts).toEqual([card.id]));
    await before.close();
    const db = new Store(dbPath);
    db.db.prepare('DELETE FROM kv_meta WHERE key = ?').run('agent_turns_quiet_before');
    db.close();
    const [laterRow, [start, ask]] = ended(2, days, 'Should I remove the redirect?');
    t3.hold({ ...laterRow, id: row.id, title: row.title, createdAt: row.createdAt, latestUserAuthoredMessageAt: row.latestUserAuthoredMessageAt },
      [...messages, { ...start, ...BY_ITSELF[4][1] }, ask]);
    for (let n = 0; n < 2; n++) {
      const d = await dusk(null, dbPath);
      await d.shows(row.title);
      await later();
      expect((await d.feed()).cards.map((one) => one.askMessageId).sort()).toEqual(days === 4 ? ['old-1-end'] : ['old-1-end', 'old-2-end']);
      expect(d.store.getCardById(card.id)?.status).toBe('open');
      expect(d.alerts).toEqual([]);
      await d.close();
    }
  });

  it('quietly adds only the last three days of questions from turns another agent began on update', async () => {
    const t3 = await anotherMachine();
    const dbPath = database();
    const paired = new Date(Date.now() - 10 * DAY).toISOString();
    pair(dbPath, { local: t3 }, paired);
    const before = await dusk(null, dbPath);
    await before.close();
    // The previous version knew plain questions but had no first start for the new rule.
    const db = new Store(dbPath);
    db.db.prepare('DELETE FROM kv_meta WHERE key = ?').run('agent_turns_quiet_before');
    db.db.prepare('UPDATE push_subscriptions SET created_at = ?').run(paired);
    db.close();
    for (const days of [1, 4]) {
      const [row, [start, ask]] = ended(days, days, QUESTION);
      t3.hold({ ...row, latestUserAuthoredMessageAt: null }, [{ ...start, ...BY_ITSELF[4][1] }, ask]);
    }
    // A long disconnection must not hide an ordinary question asked while this machine was away.
    t3.hold(...ended(5, 5, QUESTION));
    const d = await dusk(null, dbPath);
    await open(d, 'old-1', 'old-5');
    await vi.waitFor(() => expect(d.alerts).toEqual([expect.stringContaining('old-5')]));
    await later();
    expect(await d.cards()).toEqual(['old-1', 'old-5']);
    const [row, [start, ask]] = ended(6, -0.001, QUESTION);
    t3.hold({ ...row, latestUserAuthoredMessageAt: null }, [{ ...start, ...BY_ITSELF[4][1] }, ask]);
    t3.send(t3.updated(t3.rows.get(row.id)!));
    await open(d, 'old-1', 'old-5', 'old-6');
    await vi.waitFor(() => expect(d.alerts).toEqual([expect.stringContaining('old-5'), expect.stringContaining('old-6')]));
  });

  it('brings the questions of the last three days into a new Inbox, and rings for none of them', async () => {
    const t3 = await full();
    const dbPath = database();
    pair(dbPath, { local: t3 }, new Date().toISOString());
    const d = await dusk(null, dbPath);
    const recent = ['old-0', 'old-1', 'old-3', 'old-4', 'old-6', 'old-7'];
    await open(d, ...recent);
    await vi.waitFor(() => expect(t3.state.reads.length + t3.state.subscribed.length).toBeGreaterThanOrEqual(300), { timeout: 5000 });
    await later();
    expect(await d.cards()).toEqual(recent);
    expect((await d.call('GET', '/snapshot')).body.counts.needsYou).toBe(6);
    expect(d.alerts).toEqual([]);
    // What is asked from now on rings.
    const now = new Date(Date.now() + 1_000).toISOString();
    const [row, [start, ask]] = stopped('new', 'New start page');
    t3.hold({ ...row, updatedAt: now, latestRunCompletedAt: now }, [start, { ...ask, createdAt: now, updatedAt: now }]);
    t3.send(t3.updated(t3.rows.get('new')!));
    await open(d, ...recent, 'new');
    await vi.waitFor(() => expect(d.alerts).toEqual([expect.stringContaining('new')]));
  });

  it('brings in as many when a Dusk that did not know such questions is updated, and rings for none of them', async () => {
    const t3 = await full();
    const dbPath = database();
    const before = await dusk(t3, dbPath);
    await before.close();
    // As that version left it: no card for them, and no note since when Dusk knows them.
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(dbPath);
    db.exec("DELETE FROM environment_asks; DELETE FROM cards; DELETE FROM kv_meta WHERE key = 'plain_questions_quiet_before'");
    db.close();
    const d = await dusk(null, dbPath);
    await open(d, 'old-0', 'old-1', 'old-3', 'old-4', 'old-6', 'old-7');
    await later();
    expect(d.alerts).toEqual([]);
  });
});

describe('Where the session kit is installed', () => {
  it('nothing changes: only closing lines make a card, as before', async () => {
    const dbPath = database();
    const kit = path.join(path.dirname(dbPath), 'kit');
    mkdirSync(kit);
    const t3 = await anotherMachine();
    const page = stopped('page', 'New start page');
    for (const thread of [page, stopped('total', 'Shipping cost', OFFER), stopped('logo', 'Logo', NEEDS('Choose the logo'))]) t3.hold(...thread);
    const d = await dusk(t3, dbPath, { wattsonDir: kit });
    await open(d, 'logo');
    await vi.waitFor(() => expect(d.environments.threadLists()).toMatchObject([{ waiting: 1, unread: 0 }]));
    expect(d.asks()).toEqual({ 'logo/logo-ask': 'open' });
    expect(d.store.listCards().map((card: InboxCard) => card.threadTitle)).toEqual(['Logo']);
    const threads = () => Object.fromEntries(d.environments.liveThreads(() => true).map((t) => [t.title, t]));
    expect(Object.values(threads()).filter((t) => t.status === 'needs_you').map((t) => t.title)).toEqual(['Logo']);
    // Nor does one of them open when the thread goes on and stops at a question again.
    const next = said('page-next', 'assistant', 'It is online. Should I remove the old address?', 4);
    tell(t3, ...wentOn(page, 4, [said('page-yes', 'user', 'Publish it now.', 2), next], run('page', 2, 2, 4)));
    await vi.waitFor(() => expect(threads()['New start page'].lastActivityAt).toBe(at(4)));
    await later();
    expect(d.asks()).toEqual({ 'logo/logo-ask': 'open' });
    expect(d.alerts).toHaveLength(1);
  });

  /** Dusk next to the kit and a thread that ended with a question, on a clock that `wait` puts forward. */
  async function withKit() {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    const dbPath = database();
    const kit = path.join(path.dirname(dbPath), 'kit');
    mkdirSync(kit);
    const t3 = await anotherMachine();
    hold(t3, ran('page', 'New start page', ASKED));
    /** Whether T3 was asked for its threads once more. */
    const readAgain = async (act: () => unknown) => {
      const { length } = t3.state.reads;
      const done = await act();
      await vi.waitFor(() => expect(t3.state.reads.length).toBeGreaterThan(length), { timeout: 5000 });
      return done;
    };
    const inbox = { d: undefined as unknown as Dusk };
    await readAgain(async () => { inbox.d = await dusk(t3, dbPath, { wattsonDir: kit }); });
    /** Lets time pass, and Dusk look at its machines as it does four times a minute. Each thread is read again too. */
    const wait = async (minutes: number) => {
      vi.setSystemTime(Date.now() + minutes * 60_000);
      await readAgain(() => t3.drop());
      await inbox.d.call('POST', '/environments/probe-all');
      await later();
      return Object.keys(inbox.d.asks());
    };
    const restart = () => readAgain(async () => {
      await inbox.d.close();
      inbox.d = await dusk(null, dbPath, { wattsonDir: kit });
    });
    return { t3, kit, inbox, wait, restart };
  }

  it('brings no old questions when its folder is gone for a moment', async () => {
    const { kit, wait } = await withKit();
    rmdirSync(kit);
    expect(await wait(1)).toEqual([]);
    mkdirSync(kit);
    expect(await wait(20)).toEqual([]);
    rmdirSync(kit);
    expect(await wait(1)).toEqual([]);
    vi.useRealTimers();
  });

  it('brings none either when it is gone for good, but each question asked from then on, which stays when the folder is back', async () => {
    const { t3, kit, inbox, wait, restart } = await withKit();
    rmdirSync(kit);
    await wait(11);
    expect(await wait(11)).toEqual([]);
    await restart();
    const now = new Date().toISOString();
    const [row, messages, runs] = ran('next', 'Next page', ASKED);
    hold(t3, [{ ...row, updatedAt: now }, messages.map((m) => ({ ...m, createdAt: now, updatedAt: now })), runs]);
    expect(await wait(0)).toEqual(['next/next-1-1']);
    await vi.waitFor(() => expect(inbox.d.alerts).toHaveLength(1));
    mkdirSync(kit);
    hold(t3, ran('later', 'Later page', ASKED));
    expect(await wait(1)).toEqual(['next/next-1-1']);
    expect(await inbox.d.cards()).toEqual(['next']);
    // Its agent asks something else later. That makes no card, and takes none away.
    const soon = new Date(Date.now() + 1_000).toISOString();
    const [again, all, both] = ran('next', 'Next page', ASKED, { by: BY_ITSELF[0][1], says: ['The old address still works. Should I remove it?'] });
    hold(t3, [{ ...again, updatedAt: soon }, all.map((m, i) => ({ ...m, createdAt: i < 2 ? now : soon, updatedAt: i < 2 ? now : soon })), both]);
    await wait(1);
    expect(inbox.d.asks()).toEqual({ 'next/next-1-1': 'open' });
    expect(await inbox.d.answer('next', 'Yes')).toEqual([200, undefined]);
    // The answer says which question it is for, since the agent has asked another one.
    expect(t3.state.answers).toEqual([expect.stringMatching(/Should I publish it now, or wait until Monday\?[\s\S]*Yes$/)]);
    vi.useRealTimers();
  });
});
