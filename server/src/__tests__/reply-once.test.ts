import { randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import { hashReplyText, matchDispatchedReplies } from '../collectors/t3.js';
import { Store } from '../db.js';
import { createApp } from '../index.js';
import { replyIds } from '../t3-host/reply-ids.js';
import { EnvironmentStore } from '../t3-host/store.js';
import type { Environment } from '../t3-host/types.js';
import type { InboxCard } from '../types.js';

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const f of cleanup.splice(0).reverse()) await f();
});

const start = Date.parse('2026-12-01T09:00:00.000Z');
const at = (minute: number) => new Date(start + minute * 60_000).toISOString();
const NEEDS = (ask: string) => `Ready for you.\n\nNEEDS YOU\nNeeds operator: ${ask}\nDefault: wait`;

type Said = { id: string; role: 'user' | 'assistant'; text: string; createdBy: string; createdAt: string; updatedAt: string; streaming: boolean };
type Command = { type: string; commandId: string; messageId: string; threadId: string; text: string };

/**
 * One thread of a T3, as far as a reply goes. It does what T3 0.1.17 and 0.1.18 were seen to do: a
 * command ID is taken once, whatever it says the second time and also on a new connection. A message
 * starts a run, which names it, and a read holds the newest messages only.
 */
async function fakeT3(id: string, ask: string) {
  const token = randomUUID();
  const messages: Said[] = [];
  const runs: { id: string; status: string; startedAt: string; userMessageId: string | null }[] = [];
  const taken = new Map<string, number>();
  let finish = () => {};
  let minute = 0;
  const state = {
    /**
     * What becomes of the next command. `answer lost`: T3 takes it, and the connection breaks before
     * it says so. `no answer`: T3 takes it and says nothing. `command lost`: the connection breaks
     * before T3 has it. `slow`: the connection breaks while T3 works on it, and `finish()` writes it.
     */
    next: 'taken' as 'taken' | 'answer lost' | 'no answer' | 'command lost' | 'refused' | 'slow',
    /** T3 does not show the thread any more. */
    gone: false,
    /** Every command that reached T3, also the ones it knew already. */
    commands: [] as Command[],
    /** How many of the newest messages a read holds. */
    window: 40,
    title: 'Header colour', updatedAt: at(0),
    /** What the session may do, as the code it was paired with allows. */
    scopes: ['orchestration:read', 'orchestration:operate'],
  };
  const say = (role: Said['role'], text: string, messageId: string = randomUUID()) => {
    const now = at(++minute);
    messages.push({ id: messageId, role, text, createdBy: role === 'user' ? 'user' : 'agent', createdAt: now, updatedAt: now, streaming: false });
    if (role === 'user') runs.push({ id: 'run-' + minute, status: 'completed', startedAt: now, userMessageId: messageId });
    state.updatedAt = now;
    return messageId;
  };
  say('user', 'Pick a colour for the header');
  const askId = say('assistant', NEEDS(ask));
  const thread = () => ({
    createdBy: 'user', creationSource: 'web', id: 'thread-1', projectId: 'project-1', title: state.title, providerInstanceId: 'claudeAgent',
    modelSelection: { instanceId: 'claudeAgent', model: 'model-1' }, lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: 'thread-1' },
    forkedFrom: null, latestRunId: runs.at(-1)!.id, activeRunId: null, status: 'completed', pendingRuntimeRequest: null, latestVisibleMessage: null,
    createdAt: at(0), updatedAt: state.updatedAt, archivedAt: null, settledAt: null, snoozedUntil: null, deletedAt: null,
  });

  const server = createServer((req, res) => {
    const respond = (data: unknown, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    if (req.url === '/.well-known/t3/environment') {
      return respond({ environmentId: id, label: id, platform: { machine: 'desktop' }, orchestrationProtocolVersion: 2 });
    }
    if (req.headers.authorization !== 'Bearer ' + token) return respond({}, 401);
    if (req.url === '/api/auth/session') return respond({ authenticated: true, scopes: state.scopes });
    if (req.url === '/api/auth/websocket-ticket/rpc') return respond({ ticket: 'ticket-1', expiresAt: new Date(Date.now() + 60_000).toISOString() });
    respond({}, 404);
  });
  const sockets = new WebSocketServer({ server, path: '/ws' });
  let list: { socket: WebSocket; requestId: string } | undefined;
  const update = () => list?.socket.send(JSON.stringify({ _tag: 'Chunk', requestId: list.requestId,
    values: [{ kind: 'thread.updated', location: 'active', thread: thread() }] }));
  sockets.on('connection', (socket) => {
    socket.on('message', (data) => {
      const { _tag, tag, payload, id: requestId } = JSON.parse(data.toString());
      if (_tag === 'Ping') return void socket.send(JSON.stringify({ _tag: 'Pong' }));
      if (_tag !== 'Request') return;
      const chunk = (value: object) => socket.send(JSON.stringify({ _tag: 'Chunk', requestId, values: [value] }));
      const exit = (value: object) => socket.send(JSON.stringify({ _tag: 'Exit', requestId, exit: value }));
      if (tag === 'orchestration.subscribeShell') {
        list = { socket, requestId };
        return chunk({ kind: 'snapshot', snapshot: { threads: [thread()] } });
      }
      if (tag === 'subscribeServerConfig') return chunk({ type: 'snapshot', config: { environment: { environmentId: id }, providers: [] } });
      if (tag === 'orchestration.getThreadProjection') {
        if (state.gone) return exit({ _tag: 'Failure', cause: { _tag: 'Fail', error: { _tag: 'OrchestrationV2ThreadNotFoundError' } } });
        return exit({ _tag: 'Success', value: { thread: thread(), messages: messages.slice(-state.window), runs, runtimeRequests: [] } });
      }
      if (tag !== 'orchestration.dispatchCommand') return exit({ _tag: 'Success', value: {} });
      const what = state.next;
      state.next = 'taken';
      if (what === 'command lost') return socket.terminate();
      state.commands.push(payload);
      if (what === 'refused') return exit({ _tag: 'Failure', cause: { _tag: 'Fail', error: { _tag: 'OrchestrationV2CommandError' } } });
      const write = () => {
        if (taken.has(payload.commandId)) return;
        say('user', payload.text, payload.messageId);
        taken.set(payload.commandId, taken.size + 1);
      };
      if (what === 'slow') { finish = write; return socket.terminate(); }
      write();
      if (what === 'answer lost') return socket.terminate();
      if (what === 'no answer') return;
      exit({ _tag: 'Success', value: { sequence: taken.get(payload.commandId) } });
      update();
    });
  });
  const listen = (port = 0) => new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  await listen();
  const { port } = server.address() as AddressInfo;
  const stop = async () => {
    for (const socket of sockets.clients) socket.terminate();
    if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  cleanup.push(async () => { sockets.close(); await stop(); });
  return {
    id, askId, state, stop, start: () => listen(port), finish: () => finish(), origin: 'http://127.0.0.1:' + port,
    session: { token, scopes: state.scopes, expiresAt: Date.now() + 3_600_000 },
    /** The agent writes, and the thread list says that the thread changed. */
    agent(text: string) { const messageId = say('assistant', text); update(); return messageId; },
    /** What the person's messages say, after the one that started the thread. */
    answers: () => messages.filter((m) => m.role === 'user').slice(1).map((m) => m.text),
    answerIds: () => messages.filter((m) => m.role === 'user').slice(1).map((m) => m.id),
    person(text: string) { const messageId = say('user', text); update(); return messageId; },
  };
}
type FakeT3 = Awaited<ReturnType<typeof fakeT3>>;

/** A folder of a test's own. */
function folder() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'reply-once-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A `t3` command that notes what it is given and then does what the script says. */
function command(script: string) {
  const dir = folder();
  const cli = path.join(dir, 't3');
  const log = path.join(dir, 'log');
  writeFileSync(cli, `#!/bin/sh\ncat >> '${log}'; echo >> '${log}'\n${script}\n`, { mode: 0o755 });
  return { cli, sent: () => (existsSync(log) ? readFileSync(log, 'utf8').trimEnd().split('\n') : []) };
}

/** Pairs with a T3, or pairs again. `history`: it is this device's own. `scopes`: what the code allows. */
function pair(t3: FakeT3, dbPath: string, { history = false, scopes = t3.session.scopes } = {}) {
  const seed = new Store(dbPath);
  const machine: Environment = {
    id: t3.id, name: t3.id, kind: 'desktop', preferredRoute: null, activeRoute: null, enabled: true, localFallback: history,
    linkOut: 'app', addedAt: at(0), t3Version: null, switchedAt: 0,
    routes: [{ kind: 'local', origin: t3.origin, latencyMs: null, mode: 'rpc', health: 'unknown', successes: 0, checkedAt: null, lastSuccessAt: null }],
  };
  new EnvironmentStore(seed.db, dbPath).pair(machine, 'local', { ...t3.session, scopes });
  t3.state.scopes = scopes;
  seed.close();
}

/**
 * Dusk, paired with one T3. `own`: that is the T3 of this device, and not of another machine.
 * `history`: this device also reads T3's history, which it goes on doing while the connection is away.
 * `scopes`: what the code it was paired with allows. With `dbPath` it starts again on what it had.
 */
async function startInbox(t3: FakeT3, { own = false, history = false, dbPath = '', cli = 'missing-cli', scopes = t3.session.scopes } = {}) {
  if (!dbPath) {
    dbPath = path.join(folder(), 'inbox.sqlite');
    pair(t3, dbPath, { history, scopes });
  }
  const none = path.join(path.dirname(dbPath), 'none');
  // The reader of this device's history, which finds no question that waits in T3.
  const reader = path.join(path.dirname(dbPath), 'reader');
  writeFileSync(reader, `#!/bin/sh
for last; do :; done
case "$last" in
  *"'ok' AS reader"*) echo '[{"reader":"ok","threads":0,"messages":0,"runs":0,"json":1}]' ;;
  *) echo '[]'; exit 1 ;;
esac
`, { mode: 0o755 });
  const data = path.join(path.dirname(dbPath), 'userdata');
  if (history) {
    mkdirSync(data, { recursive: true });
    writeFileSync(path.join(data, 'environment-id'), t3.id);
    writeFileSync(path.join(data, 'statev2.sqlite'), '');
  }
  const { app, store } = await createApp({ dbPath, disableTimer: true, configOverride: {
    t3EnvironmentId: own ? t3.id : 'this-device', t3DataDir: history ? data : path.join(none, 'userdata'), t3CliBin: cli, t3HistoryBin: reader, apiToken: null,
    vaultDir: none, wattsonDir: none, linearEnvFile: none, planeEnvFile: none, excludeThreadTitlePatterns: [],
  } });
  let open = true;
  const close = async () => { if (open) { open = false; await app.close(); } };
  cleanup.push(close);
  const post = async (url: string, payload: object) => {
    const res = await app.inject({ method: 'POST', url, payload });
    const { error, repeat, mayHaveArrived, ok, keptOpen, askSuperseded, dispatchFailedBeforeDelivery } = res.json();
    return { status: res.statusCode, error, repeat, mayHaveArrived, ok, keptOpen, askSuperseded, dispatchFailedBeforeDelivery };
  };
  const online = () => vi.waitFor(async () => {
    await app.inject({ method: 'POST', url: '/api/environments/probe-all' });
    expect((await app.inject('/api/environments')).json().environments).toMatchObject([{ status: 'online' }]);
  }, { timeout: 5000 });
  const status = async () => (await app.inject('/api/environments')).json().environments[0].status as string;
  const linked = async () => (await app.inject('/api/environments/feed')).json().cards.map((c: InboxCard) => c.summary) as string[];
  await online();
  return { app, store, post, online, status, linked, close, dbPath };
}
type Inbox = Awaited<ReturnType<typeof startInbox>>;

/** An answer to the card of another machine's thread. The same `requestId` is the same answer. */
const answer = (t3: FakeT3, inbox: Inbox, text: string, requestId: string, askId = t3.askId) => inbox.post(`/api/environments/${t3.id}/reply`, {
  environmentId: t3.id, threadId: 'thread-1', cardId: `@${t3.id}/thread-1/${askId}`, requestId, text, confirmed: true });

describe('An answer to another machine is one message in its T3', () => {
  async function studio() {
    const t3 = await fakeT3('studio', 'Pick a colour');
    const inbox = await startInbox(t3);
    await vi.waitFor(async () => expect(await inbox.linked()).toEqual(['Pick a colour']), { timeout: 5000 });
    return { t3, inbox };
  }

  it('sends the same answer again when T3 took it and the connection broke before it said so, and T3 has it once', async () => {
    const { t3, inbox } = await studio();
    const requestId = randomUUID();
    t3.state.next = 'answer lost';
    expect(await answer(t3, inbox, 'Use blue', requestId)).toMatchObject({ status: 503, repeat: true, mayHaveArrived: true });
    await inbox.online();
    expect(await answer(t3, inbox, 'Use blue', requestId)).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toEqual(['Use blue']);
    // Once more, as a second window would.
    expect(await answer(t3, inbox, 'Use blue', requestId)).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toEqual(['Use blue']);
  });

  it('says that the answer arrived when the agent has asked something new since', async () => {
    const { t3, inbox } = await studio();
    const requestId = randomUUID();
    t3.state.next = 'answer lost';
    await answer(t3, inbox, 'Use blue', requestId);
    await inbox.online();
    const next = t3.agent(NEEDS('Pick a size'));
    await vi.waitFor(async () => expect(await inbox.linked()).toEqual(['Pick a size']), { timeout: 5000 });
    expect(await answer(t3, inbox, 'Use blue', requestId)).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toEqual(['Use blue']);
    expect(await inbox.linked()).toEqual(['Pick a size']);
    // The new question takes an answer of its own.
    expect(await answer(t3, inbox, 'Large', randomUUID(), next)).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toEqual(['Use blue', 'Large']);
  });

  it('finds the answer by the run it started when the thread has gone on far past it', async () => {
    const { t3, inbox } = await studio();
    const requestId = randomUUID();
    t3.state.next = 'answer lost';
    await answer(t3, inbox, 'Use blue', requestId);
    t3.state.window = 3;
    for (let i = 0; i < 5; i++) t3.agent('Still at it, step ' + i);
    await inbox.online();
    expect(await answer(t3, inbox, 'Use blue', requestId)).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toEqual(['Use blue']);
  });

  it('sends it when T3 never got it, and says that it may have arrived when the ask moved on before that', async () => {
    const { t3, inbox } = await studio();
    const requestId = randomUUID();
    t3.state.next = 'command lost';
    expect(await answer(t3, inbox, 'Use blue', requestId)).toMatchObject({ status: 503, repeat: true, mayHaveArrived: true });
    await inbox.online();
    expect(await answer(t3, inbox, 'Use blue', requestId)).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toEqual(['Use blue']);

    const next = t3.agent(NEEDS('Pick a size'));
    await vi.waitFor(async () => expect(await inbox.linked()).toEqual(['Pick a size']), { timeout: 5000 });
    const second = randomUUID();
    t3.state.next = 'command lost';
    await answer(t3, inbox, 'Large', second, next);
    await inbox.online();
    t3.agent(NEEDS('Pick a font'));
    await vi.waitFor(async () => expect(await inbox.linked()).toEqual(['Pick a font']), { timeout: 5000 });
    const moved = await answer(t3, inbox, 'Large', second, next);
    expect(moved).toMatchObject({ status: 409, mayHaveArrived: true });
    expect(moved.repeat).toBeUndefined();
    expect(t3.answers()).toEqual(['Use blue']);
  });

  it('is left to the person once the machine is turned off in Connections, until it is turned on again', async () => {
    const { t3, inbox } = await studio();
    const requestId = randomUUID();
    t3.state.next = 'answer lost';
    await answer(t3, inbox, 'Use blue', requestId);
    const turn = (enabled: boolean) => inbox.app.inject({ method: 'PATCH', url: '/api/environments/studio', payload: { enabled } });
    expect((await turn(false)).statusCode).toBe(200);
    const left = await answer(t3, inbox, 'Use blue', requestId);
    expect(left).toMatchObject({ status: 409, mayHaveArrived: true });
    expect(left.repeat).toBeUndefined();
    await turn(true);
    await inbox.online();
    expect(await answer(t3, inbox, 'Use blue', requestId)).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toEqual(['Use blue']);
  });

  it('still knows the answer after Dusk was restarted', async () => {
    const { t3, inbox } = await studio();
    const requestId = randomUUID();
    t3.state.next = 'answer lost';
    await answer(t3, inbox, 'Use blue', requestId);
    await inbox.close();
    const again = await startInbox(t3, { dbPath: inbox.dbPath });
    expect(await answer(t3, again, 'Use blue', requestId)).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toEqual(['Use blue']);
  });

  it('asks for the same answer again while the machine is off, and says that nothing went out', async () => {
    const { t3, inbox } = await studio();
    const requestId = randomUUID();
    await t3.stop();
    const off = await answer(t3, inbox, 'Use blue', requestId);
    expect(off).toMatchObject({ status: 503, repeat: true });
    expect(off.mayHaveArrived).toBeUndefined();
    await t3.start();
    await inbox.online();
    expect(await answer(t3, inbox, 'Use blue', requestId)).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toEqual(['Use blue']);
  });

  it('never says that other words were sent because they came under a known ID', async () => {
    const { t3, inbox } = await studio();
    const requestId = randomUUID();
    expect(await answer(t3, inbox, 'Use blue', requestId)).toMatchObject({ status: 200 });
    expect(await answer(t3, inbox, 'Use green', requestId)).toMatchObject({ status: 409 });
    expect(t3.answers()).toEqual(['Use blue']);
  });

  it('stops on what T3 refuses', async () => {
    const { t3, inbox } = await studio();
    t3.state.next = 'refused';
    const refused = await answer(t3, inbox, 'Use blue', randomUUID());
    expect(refused).toMatchObject({ status: 502 });
    expect([refused.repeat, refused.mayHaveArrived]).toEqual([undefined, undefined]);
  });

  it('says that nobody can tell when T3 does not show the thread any more, and does not ask again and again', async () => {
    const { t3, inbox } = await studio();
    const requestId = randomUUID();
    t3.state.next = 'answer lost';
    await answer(t3, inbox, 'Use blue', requestId);
    await t3.stop();
    // Until T3 can be asked, it may change.
    expect(await answer(t3, inbox, 'Use blue', requestId)).toMatchObject({ status: 503, repeat: true, mayHaveArrived: true });
    await t3.start();
    await inbox.online();
    t3.state.gone = true;
    const gone = await answer(t3, inbox, 'Use blue', requestId);
    expect(gone).toMatchObject({ status: 502, mayHaveArrived: true });
    expect(gone.repeat).toBeUndefined();
  });
});

/** The card this device's reader files for the thread's ask. */
const filed = (t3: FakeT3, over: Partial<InboxCard> = {}): never => ({
  fingerprint: 'ask-' + (over.askMessageId ?? t3.askId), kind: 'decision', workspace: 'general', priority: 'normal', basePriority: 'normal', score: 50,
  status: 'open', title: 'Header colour', summary: 'Pick a colour', body: NEEDS('Pick a colour'), recommendedDefault: null, defaultDeadlinePkt: null,
  reversibleDefault: false, items: [], threadId: 'thread-1', threadTitle: 'Header colour', threadLink: null, sourceRef: 't3:thread-1', sender: null,
  channel: 'T3 Thread', buriedTurns: 0, askCreatedAt: at(2), snoozedUntil: null, resolvedAt: null, resolutionNote: null, appliedRuleIds: [],
  askMessageId: t3.askId, metadata: {}, ...over,
}) as never;
const item = (ask: string, defaultAction: string) => ({ ask, defaultAction, hasDefault: true, reversible: true, deadlinePkt: null });

describe('An answer to a card of this device is one message in T3', () => {
  async function laptop(over: Partial<InboxCard> = {}, options: { history?: boolean; cli?: string; scopes?: string[] } = {}) {
    const t3 = await fakeT3('laptop', 'Pick a colour');
    const inbox = await startInbox(t3, { own: true, ...options });
    const { card } = inbox.store.upsertCard(filed(t3, over));
    const reply = (message: string, clientRequestId?: string, more: object = {}) =>
      inbox.post(`/api/cards/${card.id}/reply`, { message, clientRequestId, expectedAskMessageId: card.askMessageId, ...more });
    const decide = (index: number, clientRequestId: string) => inbox.post(`/api/cards/${card.id}/decide`, {
      decisions: [{ index, choice: 'default', expectedAsk: card.items[index].ask }], clientRequestId, expectedAskMessageId: card.askMessageId });
    const status = () => inbox.store.getCardById(card.id)?.status;
    return { t3, inbox, card, reply, decide, status };
  }

  it('sends the same answer again when the connection broke, has it once in T3, and closes the card', async () => {
    const { t3, inbox, reply, status } = await laptop();
    inbox.store.replaceWorkstreams([{
      id: 'thread-1', workspace: 'general', threadId: 'thread-1', threadLink: '', title: 'Header colour', status: 'needs_you',
      activeProvider: 'claudeAgent', activeModel: 'model-1', lane: 'unknown', blockedOnMeCount: 1, blockedOnMeSummary: ['Pick a colour'],
      waitingOnOthersCount: 0, waitingOnOthersSummary: [], runningWorkersCount: 0, runningSummary: [], openPrs: [], compactionRisk: false,
      lastActivityAt: at(2), itemCount: 1,
    }]);
    t3.state.next = 'answer lost';
    expect(await reply('Use blue', 'r-1')).toMatchObject({ status: 503, repeat: true, mayHaveArrived: true });
    expect(status()).toBe('open');
    await inbox.online();
    expect(await reply('Use blue', 'r-1')).toMatchObject({ status: 200, ok: true, askSuperseded: false });
    expect(t3.answers()).toEqual(['Use blue']);
    expect(status()).toBe('done');
    expect(inbox.store.listWorkstreams()).toMatchObject([{ status: 'idle', blockedOnMeCount: 0 }]);
    // The answer to that got lost too.
    expect(await reply('Use blue', 'r-1')).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toEqual(['Use blue']);
    expect(inbox.store.listRecentAudit().filter((entry) => entry.action === 't3_reply').map((entry) => entry.detail)).toEqual(['Use blue']);
  });

  it('closes the card for an answer that T3 took while Dusk was killed', async () => {
    const { t3, inbox, card, reply } = await laptop();
    t3.state.next = 'no answer';
    const lost = reply('Use blue', 'r-1');
    await vi.waitFor(() => expect(t3.answers()).toEqual(['Use blue']), { timeout: 5000 });
    // The disk as it is at that moment: the answer is on its way, and nothing says that it arrived.
    const dir = folder();
    cpSync(path.dirname(inbox.dbPath), dir, { recursive: true });
    const later = await startInbox(t3, { own: true, dbPath: path.join(dir, path.basename(inbox.dbPath)) });
    const same = { message: 'Use blue', clientRequestId: 'r-1', expectedAskMessageId: card.askMessageId };
    expect(await later.post(`/api/cards/${card.id}/reply`, same)).toMatchObject({ status: 200, ok: true, keptOpen: false });
    expect(later.store.getCardById(card.id)?.status).toBe('done');
    expect(t3.answers()).toEqual(['Use blue']);
    await inbox.close();
    await lost;
  });

  it('waits for the connection to come back, and never sends the same answer another way', async () => {
    const { cli, sent } = command('echo \'{"messageId":"named-by-t3"}\'');
    const { t3, inbox, reply } = await laptop({}, { history: true, cli });
    t3.state.next = 'answer lost';
    expect(await reply('Use blue', 'r-1', { markDone: false })).toMatchObject({ status: 503, repeat: true, mayHaveArrived: true });
    await t3.stop();
    await vi.waitFor(async () => expect(await inbox.status()).toBe('compatibility'), { timeout: 5000 });
    expect(await reply('Use blue', 'r-1', { markDone: false })).toMatchObject({ status: 503, repeat: true, mayHaveArrived: true });
    // One that never went out waits too, while the connection may be back in a moment.
    const other = await reply('Use green', 'r-2', { markDone: false });
    expect(other).toMatchObject({ status: 503, repeat: true });
    expect(other.mayHaveArrived).toBeUndefined();
    expect(sent()).toEqual([]);
    // After a minute the command takes what never went out. What did is still looked for in T3.
    vi.spyOn(Date, 'now').mockImplementation(() => new Date().getTime() + 61_000);
    expect(await reply('Use green', 'r-2', { markDone: false })).toMatchObject({ status: 200, ok: true });
    expect(await reply('Use blue', 'r-1', { markDone: false })).toMatchObject({ status: 503, repeat: true, mayHaveArrived: true });
    expect(sent()).toEqual(['Use green']);
    await t3.start();
    await inbox.online();
    expect(await reply('Use blue', 'r-1', { markDone: false })).toMatchObject({ status: 200, ok: true });
    expect(await reply('Use green', 'r-2', { markDone: false })).toMatchObject({ status: 200, ok: true });
    expect([t3.answers(), sent()]).toEqual([['Use blue'], ['Use green']]);
  });

  it('is left to the person once this device is turned off in Connections, who can send it again through the command', async () => {
    const { cli, sent } = command('echo \'{"messageId":"named-by-t3"}\'');
    const { t3, inbox, reply } = await laptop({}, { cli });
    t3.state.next = 'command lost';
    await reply('Use blue', 'r-1');
    const turn = (enabled: boolean) => inbox.app.inject({ method: 'PATCH', url: '/api/environments/laptop', payload: { enabled } });
    expect((await turn(false)).statusCode).toBe(200);
    const left = await reply('Use blue', 'r-1');
    expect(left).toMatchObject({ status: 409, mayHaveArrived: true });
    expect(left.repeat).toBeUndefined();
    expect(await reply('Use blue', 'r-1', { confirmNotDelivered: true })).toMatchObject({ status: 200, ok: true });
    expect(sent()).toEqual(['Use blue']);
    // Back on the connection, it is known which way the answer went.
    await turn(true);
    await inbox.online();
    expect(await reply('Use blue', 'r-1')).toMatchObject({ status: 200, ok: true });
    expect([t3.answers(), sent()]).toEqual([[], ['Use blue']]);
  });

  it('goes through the t3 command when this device was paired with a code that only reads', async () => {
    const { cli, sent } = command('echo \'{"messageId":"named-by-t3"}\'');
    const { t3, reply, decide, status } = await laptop({ items: [item('Pick a colour', 'use blue')] }, { cli, scopes: ['orchestration:read'] });
    expect(await reply('Why blue?', 'r-1', { markDone: false })).toMatchObject({ status: 200, ok: true });
    expect(await decide(0, 'd-1')).toMatchObject({ status: 200, ok: true });
    expect(sent()).toHaveLength(2);
    expect([t3.answers(), status()]).toEqual([[], 'done']);
  });

  it('never goes out another way by itself after a try over the connection, only when the person has looked in the thread', async () => {
    const { cli, sent } = command('echo \'{"messageId":"named-by-t3"}\'');
    const { t3, inbox, card, reply, decide } = await laptop({ items: [item('Pick a colour', 'use blue'), item('Pick a size', 'use large')] }, { cli });
    for (const send of [() => reply('Use blue', 'r-1'), () => decide(0, 'd-1')]) {
      t3.state.next = 'command lost';
      await send();
      await inbox.online();
    }
    // The device is paired again with a code that only reads, so new replies go through the command.
    await inbox.close();
    pair(t3, inbox.dbPath, { scopes: ['orchestration:read'] });
    const later = await startInbox(t3, { own: true, dbPath: inbox.dbPath, cli });
    const seen = { expectedAskMessageId: card.askMessageId };
    const same = { ...seen, message: 'Use blue', clientRequestId: 'r-1', markDone: false };
    const decision = { ...seen, decisions: [{ index: 0, choice: 'default', expectedAsk: 'Pick a colour' }], clientRequestId: 'd-1' };
    for (const [route, body] of [['reply', same], ['decide', decision]] as const) {
      const refused = await later.post(`/api/cards/${card.id}/${route}`, body);
      expect(refused).toMatchObject({ status: 502, mayHaveArrived: true });
      expect(refused.repeat).toBeUndefined();
    }
    expect(sent()).toEqual([]);
    expect(await later.post(`/api/cards/${card.id}/reply`, { ...same, confirmNotDelivered: true })).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toEqual([]);
    expect(sent().filter((line) => line === 'Use blue')).toHaveLength(1);
  });

  it('goes through the t3 command when the person has looked in the thread and the connection stays away', async () => {
    const { cli, sent } = command('echo \'{"messageId":"named-by-t3"}\'');
    const { t3, inbox, reply } = await laptop({}, { cli });
    t3.state.next = 'command lost';
    await reply('Use blue', 'r-1');
    await t3.stop();
    await vi.waitFor(async () => expect(await inbox.status()).not.toBe('online'), { timeout: 5000 });
    vi.spyOn(Date, 'now').mockImplementation(() => new Date().getTime() + 61_000);
    expect(await reply('Use blue', 'r-1')).toMatchObject({ status: 503, repeat: true, mayHaveArrived: true });
    expect(sent()).toEqual([]);
    expect(await reply('Use blue', 'r-1', { confirmNotDelivered: true })).toMatchObject({ status: 200, ok: true });
    expect(sent()).toEqual(['Use blue']);
  });

  it('closes the card that the disk refused to close, when the same answer comes again, and T3 has it once', async () => {
    const { t3, inbox, reply, status } = await laptop();
    vi.spyOn(inbox.store, 'updateCardStatus').mockImplementationOnce(() => { throw new Error('database or disk is full'); });
    expect(await reply('Use blue', 'r-1')).toMatchObject({ status: 500, mayHaveArrived: true });
    expect(status()).toBe('open');
    expect(await reply('Use blue', 'r-1')).toMatchObject({ status: 200, ok: true, keptOpen: false });
    expect(status()).toBe('done');
    expect(t3.answers()).toHaveLength(1);
  });

  it('closes a draft\'s card for words about the draft that T3 has from the first try, as it does when nothing breaks', async () => {
    const { t3, inbox, reply, status } = await laptop({ kind: 'outbound_draft' });
    t3.state.next = 'answer lost';
    await reply('Make it shorter', 'r-1');
    expect(status()).toBe('open');
    await inbox.online();
    expect(await reply('Make it shorter', 'r-1')).toMatchObject({ status: 200, ok: true, keptOpen: false });
    expect([t3.answers(), status()]).toEqual([['Make it shorter'], 'done']);
  });

  it('leaves the card open when the same ask shows other items than the ones that were answered', async () => {
    const seen = item('Pick a colour', 'use blue');
    const changed = [seen, item('Pick a size', 'use large')];
    const first = await laptop({ items: [seen] });
    const answered = { expectedItems: [{ ask: seen.ask, defaultAction: seen.defaultAction }] };
    first.t3.state.next = 'answer lost';
    await first.reply('Use blue', 'r-1', answered);
    await first.inbox.online();
    first.inbox.store.upsertCard(filed(first.t3, { items: changed }));
    expect(await first.reply('Use blue', 'r-1', answered)).toMatchObject({ status: 200, ok: true, keptOpen: true, askSuperseded: true });
    // The reader finds the answer in T3 a little later. That does not close the card either.
    const [receipt] = first.inbox.store.getRecentDispatchedReplies(null, 'thread-1').get('thread-1')!;
    first.inbox.store.resolveDispatchedReply(receipt.id);
    expect(first.status()).toBe('open');

    // A decision is for the item it was made on.
    const second = await laptop({ items: [seen] });
    second.t3.state.next = 'answer lost';
    await second.decide(0, 'd-1');
    await second.inbox.online();
    second.inbox.store.upsertCard(filed(second.t3, { items: [item('Pick a font', 'use sans')] }));
    expect(await second.decide(0, 'd-1')).toMatchObject({ status: 200, ok: true, keptOpen: true });
    expect(second.status()).toBe('open');
    expect([first.t3.answers(), second.t3.answers()].map((said) => said.length)).toEqual([1, 1]);
  });

  it('looks for the first try of a decision when T3 has asked something of its own since', async () => {
    const { t3, inbox, card, decide } = await laptop({ items: [item('Pick a colour', 'use blue')] });
    t3.state.next = 'answer lost';
    await decide(0, 'd-1');
    await inbox.online();
    const now = inbox.store.getCardById(card.id)!;
    inbox.store.updateCardMetadata(card.id, { ...now.metadata, t3RuntimeRequest: { turnItemId: 'item-1', type: 'approval_request', label: 'Run it', status: 'waiting' } });
    expect(await decide(0, 'd-1')).toMatchObject({ status: 200, ok: true });
    const fresh = await decide(0, 'd-2');
    expect(fresh).toMatchObject({ status: 409, dispatchFailedBeforeDelivery: true });
    expect(fresh.mayHaveArrived).toBeUndefined();
    expect(t3.answers()).toHaveLength(1);
  });

  it('writes down what a confirmed draft is called in T3 before it goes out, and leaves it to the person when no answer comes', async () => {
    const { t3, inbox, reply } = await laptop();
    t3.state.next = 'answer lost';
    const unclear = await reply('Confirmed sent.', 'c-1', { confirmSent: true });
    expect(unclear).toMatchObject({ status: 504, mayHaveArrived: true });
    expect(unclear.repeat).toBeUndefined();
    const [receipt] = inbox.store.getRecentDispatchedReplies(null, 'thread-1').get('thread-1')!;
    expect([receipt.messageId]).toEqual(t3.answerIds());
  });

  it('says that the answer arrived when the card has closed or shows another ask since', async () => {
    const { t3, inbox, card, reply } = await laptop();
    t3.state.next = 'answer lost';
    await reply('Use blue', 'r-1');
    await inbox.online();
    // The agent asks the same again in a new message, so the card stays the same one.
    const again = t3.agent(NEEDS('Pick a colour'));
    inbox.store.upsertCard(filed(t3, { askMessageId: again, fingerprint: card.fingerprint, askCreatedAt: at(9) }));
    expect(await reply('Use blue', 'r-1')).toMatchObject({ status: 200, ok: true, askSuperseded: true });
    expect(inbox.store.getCardById(card.id)).toMatchObject({ status: 'open', askMessageId: again });
    expect(t3.answers()).toEqual(['Use blue']);
  });

  it('sends it when T3 never got it, also after Dusk was restarted', async () => {
    const { t3, inbox, card, reply } = await laptop();
    t3.state.next = 'command lost';
    expect(await reply('Use blue', 'r-1')).toMatchObject({ status: 503, repeat: true, mayHaveArrived: true });
    await inbox.close();
    const later = await startInbox(t3, { own: true, dbPath: inbox.dbPath });
    const same = { message: 'Use blue', clientRequestId: 'r-1', expectedAskMessageId: card.askMessageId };
    expect(await later.post(`/api/cards/${card.id}/reply`, same)).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toEqual(['Use blue']);
    expect(later.store.getCardById(card.id)?.status).toBe('done');
  });

  it('says that it may have arrived when the ask moved on before it could go out again, because a slow T3 can still write it', async () => {
    const { t3, inbox, card, reply } = await laptop();
    t3.state.next = 'slow';
    await reply('Use blue', 'r-1');
    await inbox.online();
    const again = t3.agent(NEEDS('Pick a colour'));
    inbox.store.upsertCard(filed(t3, { askMessageId: again, fingerprint: card.fingerprint, askCreatedAt: at(9) }));
    const moved = await reply('Use blue', 'r-1');
    expect(moved).toMatchObject({ status: 409, mayHaveArrived: true });
    expect(moved.repeat).toBeUndefined();
    expect(t3.answers()).toEqual([]);
    t3.finish();
    expect(t3.answers()).toEqual(['Use blue']);
  });

  it('says that it may have arrived when T3 refuses it the second time, because a slow T3 can still write the first', async () => {
    const { t3, inbox, reply, decide } = await laptop({ items: [item('Pick a colour', 'use blue')] });
    for (const send of [() => reply('Use blue', 'r-1'), () => decide(0, 'd-1')]) {
      t3.state.next = 'slow';
      await send();
      await inbox.online();
      t3.state.next = 'refused';
      const refused = await send();
      expect(refused).toMatchObject({ status: 502, mayHaveArrived: true, dispatchFailedBeforeDelivery: false });
      expect(refused.repeat).toBeUndefined();
    }
  });

  it('asks for the same answer again while T3 is off, and does not know yet whether an earlier try arrived', async () => {
    const { t3, inbox, reply } = await laptop();
    t3.state.next = 'answer lost';
    await reply('Use blue', 'r-1');
    await t3.stop();
    await vi.waitFor(async () => expect((await inbox.app.inject('/api/environments')).json().environments[0].status).not.toBe('online'), { timeout: 5000 });
    expect(await reply('Use blue', 'r-1')).toMatchObject({ status: 503, repeat: true, mayHaveArrived: true });
    // One that never went out.
    const other = await reply('Use green', 'r-2');
    expect(other).toMatchObject({ status: 503, repeat: true, dispatchFailedBeforeDelivery: true, error: 'T3 is not answering right now.' });
    expect(other.mayHaveArrived).toBeUndefined();
    await t3.start();
    await inbox.online();
    expect(await reply('Use blue', 'r-1')).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toEqual(['Use blue']);
  });

  it('marks what was answered when the connection broke during one of two decisions, and sends neither twice', async () => {
    const { t3, inbox, decide, status } = await laptop({ items: [item('Pick a colour', 'use blue'), item('Pick a size', 'use large')] });
    t3.state.next = 'answer lost';
    expect(await decide(0, 'd-1')).toMatchObject({ status: 503, repeat: true, mayHaveArrived: true });
    await inbox.online();
    expect(await decide(0, 'd-1')).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toHaveLength(1);
    expect(status()).toBe('open');
    // The person answers the second one. The first is marked, so this closes the card.
    expect(await decide(1, 'd-2')).toMatchObject({ status: 200, ok: true });
    expect(status()).toBe('done');
    expect(await decide(1, 'd-2')).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toHaveLength(2);
  });

  it('never says that other words were sent because they came under a known ID', async () => {
    const { t3, inbox, card, reply } = await laptop();
    expect(await reply('Use blue', 'r-1', { markDone: false })).toMatchObject({ status: 200, keptOpen: true });
    const other = await reply('Use green', 'r-1', { markDone: false });
    expect(other).toMatchObject({ status: 409 });
    expect(other.repeat).toBeUndefined();
    expect(t3.answers()).toEqual(['Use blue']);
    expect(inbox.store.getCardById(card.id)?.status).toBe('open');
  });

  it('answers a second window that sends to the same card at the same moment with: again in a moment', async () => {
    const { t3, reply } = await laptop();
    const [first, second] = await Promise.all([reply('Use blue', 'r-1'), reply('Use blue', 'r-1')]);
    expect(first).toMatchObject({ status: 200 });
    expect(second).toMatchObject({ status: 409, repeat: true });
    expect(second.mayHaveArrived).toBeUndefined();
    expect(await reply('Use blue', 'r-1')).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toEqual(['Use blue']);
  });
});

describe('An answer through the t3 command', () => {
  /** A device that is not paired with its T3, whose `t3` command does what the script says. */
  async function unpaired(script: string) {
    const t3 = await fakeT3('studio', 'Pick a colour');
    const { cli, sent } = command(script);
    const inbox = await startInbox(t3, { cli });
    const { card } = inbox.store.upsertCard(filed(t3));
    const reply = (message: string, clientRequestId: string, more: object = {}) =>
      inbox.post(`/api/cards/${card.id}/reply`, { message, clientRequestId, expectedAskMessageId: card.askMessageId, ...more });
    return { reply, sent };
  }

  it('goes out once, and never passes for other words that come under its ID', async () => {
    const { reply, sent } = await unpaired('echo \'{"messageId":"named-by-t3"}\'');
    expect(await reply('Use blue', 'r-1', { markDone: false })).toMatchObject({ status: 200, ok: true });
    expect(await reply('Use blue', 'r-1', { markDone: false })).toMatchObject({ status: 200, ok: true });
    expect(await reply('Use green', 'r-1', { markDone: false })).toMatchObject({ status: 409 });
    expect(sent()).toEqual(['Use blue']);
  });

  it('goes out again by itself while T3 is not running', async () => {
    const { reply } = await unpaired('echo "failed to connect: ECONNREFUSED" >&2; exit 1');
    const off = await reply('Use blue', 'r-1');
    expect(off).toMatchObject({ status: 503, repeat: true, dispatchFailedBeforeDelivery: true });
    expect(off.mayHaveArrived).toBeUndefined();
  });

  it('is left to the person when T3 may have it, because the command names no message', async () => {
    const { reply } = await unpaired('echo "socket hang up" >&2; exit 1');
    const unclear = await reply('Use blue', 'r-1');
    expect(unclear).toMatchObject({ status: 502, mayHaveArrived: true });
    expect(unclear.repeat).toBeUndefined();
    const again = await reply('Use blue', 'r-1');
    expect(again).toMatchObject({ status: 409, mayHaveArrived: true });
    expect(again.repeat).toBeUndefined();
  });
});

describe('Which message in T3 is ours', () => {
  const receipt = (messageId: string | null) => ({
    id: 'dr-1', cardId: 'card-1', askMessageId: 'ask-1', clientRequestId: 'r-1', resolveOnEcho: true,
    messageHash: '', messageId, createdAtMs: start,
  });
  const turn = (message_id: string, created_by: string) => ({ message_id, role: 'user', created_by, created_at: at(1), text: 'OK' });

  it('gives every try of a reply the same IDs, and other words, another card or another request other ones', () => {
    const ids = replyIds('reply', 'card-1', 'r-1', 'OK', '');
    expect(replyIds('reply', 'card-1', 'r-1', 'OK', '')).toEqual(ids);
    const others = [replyIds('reply', 'card-1', 'r-1', 'No', ''), replyIds('reply', 'card-2', 'r-1', 'OK', ''),
      replyIds('reply', 'card-1', 'r-2', 'OK', ''), replyIds('decide', 'card-1', 'r-1', 'OK', '')];
    const all = [ids, ...others].flatMap(({ commandId, messageId }) => [commandId, messageId]);
    expect(new Set(all).size).toBe(all.length);
  });

  it('never takes words the person typed in T3 for a reply of ours that says the same', () => {
    const unnamed = { ...receipt(null), messageHash: hashReplyText('OK') };
    // The `t3` command writes as an agent. What a person types in T3 is theirs.
    expect(matchDispatchedReplies([turn('typed', 'user')], [unnamed], false).size).toBe(0);
    expect(matchDispatchedReplies([turn('sent', 'agent')], [unnamed], false).get(0)?.id).toBe('dr-1');
    // Over the connection the reply has an ID of ours, and only that counts.
    const named = { ...receipt('ours'), messageHash: hashReplyText('OK') };
    expect(matchDispatchedReplies([turn('typed', 'user'), turn('ours', 'user')], [named], false).get(1)?.id).toBe('dr-1');
    expect(matchDispatchedReplies([turn('typed', 'user')], [named], false).size).toBe(0);
  });
});
