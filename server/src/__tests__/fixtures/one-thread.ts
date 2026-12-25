import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { expect, vi } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import type { ReadAnswer } from '../../answers/question.js';
import { Store } from '../../db.js';
import { createApp } from '../../index.js';
import { EnvironmentStore } from '../../t3-host/store.js';
import type { Environment } from '../../t3-host/types.js';
import type { InboxCard } from '../../types.js';
import { inSight } from '../stand-in-t3.js';
import { UNDONE } from '../t3-contract.js';

const cleanup: (() => void | Promise<void>)[] = [];
/** Closes what a test opened, the last first. Each test file calls it after every test. */
export async function cleanUp() {
  vi.restoreAllMocks();
  for (const f of cleanup.splice(0).reverse()) await f();
}

const HOUR = 3_600_000;
/** The last 09:00 UTC that is two hours past: a question can name an hour, and drafts are read for two weeks. */
export const start = Math.floor((Date.now() - 11 * HOUR) / (24 * HOUR)) * 24 * HOUR + 9 * HOUR;
export const at = (minute: number) => new Date(start + minute * 60_000).toISOString();
export const NEEDS = (ask: string) => `Ready for you.\n\nNEEDS YOU\nNeeds operator: ${ask}\nDefault: wait`;

type Said = { id: string; role: 'user' | 'assistant'; text: string; createdBy: string; createdAt: string; updatedAt: string; streaming: boolean; runId: string };
type Command = { type: string; commandId: string; messageId: string; threadId: string; text: string };

/**
 * One thread of a T3, as far as a reply goes. It does what T3 0.1.17 and 0.1.18 were seen to do: a
 * command ID is taken once, whatever it says the second time and also on a new connection. A message
 * starts a run, which names it. A read leaves out what the agent said long before the end of a run.
 * Only the list says when a person last wrote.
 */
export async function fakeT3(id: string, ask: string, text = NEEDS(ask)) {
  const token = randomUUID();
  const messages: Said[] = [];
  const runs: { id: string; status: string; startedAt: string | null; completedAt: string | null; userMessageId: string | null }[] = [];
  const tools = new Map<string, number>();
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
    /** Whether the list tells of a message before the one who sent it goes on. T3 tells of it a moment later. */
    tellsAtOnce: false,
    /** T3 does not show the thread any more. */
    gone: false,
    /** Every command that reached T3, also the ones it knew already. */
    commands: [] as Command[],
    /** T3's list speaks of the newest message already, and a read does not hold it yet. */
    hidesNewest: false,
    /** T3's list tells nothing of what happens in the thread, so only a read of it does. */
    silent: false,
    /** The agent works on what it is sent until it writes something. */
    works: false,
    /** The agent is in the middle of a run, whatever it writes. What it is sent waits until that is over. */
    busy: false,
    title: 'Header colour', updatedAt: at(0), archivedAt: null as string | null,
    /** What the session may do, as the code it was paired with allows. */
    scopes: ['orchestration:read', 'orchestration:operate'],
    /** The question or approval that T3 waits on. */
    pending: null as object | null,
    /** The row of the list has a shape that this Dusk does not know. */
    unreadable: false,
  };
  const say = (role: Said['role'], text: string, { id: messageId = randomUUID() as string, by = role === 'user' ? 'user' : 'agent', to = '' } = {}) => {
    const now = at(++minute);
    if (role === 'user') runs.push({ id: 'run-' + minute, status: state.busy ? 'queued' : 'running', startedAt: state.busy ? null : now, completedAt: null, userMessageId: messageId });
    const run = role === 'user' ? runs.at(-1)! : runs.find((one) => one.userMessageId === to) ?? runs.findLast((one) => one.startedAt)!;
    messages.push({ id: messageId, role, text, createdBy: by, createdAt: now, updatedAt: now, streaming: false, runId: run.id });
    // What the agent writes can be the last of its run, which then ended with it.
    if (!state.busy && (role === 'assistant' || !state.works)) {
      for (const one of runs) if (one === run || (role === 'assistant' && !one.completedAt)) Object.assign(one, { status: 'completed', completedAt: now });
    }
    state.updatedAt = now;
    return messageId;
  };
  say('user', 'Pick a colour for the header');
  const askId = say('assistant', text);
  const thread = () => ({
    createdBy: 'user', creationSource: 'web', id: 'thread-1', projectId: 'project-1', title: state.title, providerInstanceId: 'claudeAgent',
    modelSelection: { instanceId: 'claudeAgent', model: 'model-1' }, lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: 'thread-1' },
    forkedFrom: null, latestRunId: runs.at(-1)!.id, activeRunId: null, pendingRuntimeRequest: state.pending,
    status: state.pending ? 'waiting' : ['failed', UNDONE].find((status) => runs.at(-1)!.status === status) ?? 'completed',
    latestVisibleMessage: null, createdAt: at(0), updatedAt: state.updatedAt, archivedAt: state.archivedAt, settledAt: null, snoozedUntil: null, deletedAt: null,
  });
  const SCHEDULED = 'scheduled-task-message:';
  const row = () => ({ ...thread(),
    latestUserAuthoredMessageAt: messages.findLast((m) => m.createdBy === 'user' && !m.id.startsWith(SCHEDULED))?.createdAt ?? null,
    ...(state.unreadable && { status: { of: 'a newer T3' } }) });
  const read = () => ({ thread: thread(), ...inSight(state.hidesNewest ? messages.slice(0, -1) : messages, runs, tools),
    runtimeRequests: state.pending ? [state.pending] : [] });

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
  const update = () => {
    if (!state.silent) list?.socket.send(JSON.stringify({ _tag: 'Chunk', requestId: list.requestId,
      values: [{ kind: 'thread.updated', location: 'active', thread: row() }] }));
  };
  sockets.on('connection', (socket) => {
    socket.on('message', (data) => {
      const { _tag, tag, payload, id: requestId } = JSON.parse(data.toString());
      if (_tag === 'Ping') return void socket.send(JSON.stringify({ _tag: 'Pong' }));
      if (_tag !== 'Request') return;
      const chunk = (value: object) => socket.send(JSON.stringify({ _tag: 'Chunk', requestId, values: [value] }));
      const exit = (value: object) => socket.send(JSON.stringify({ _tag: 'Exit', requestId, exit: value }));
      if (tag === 'orchestration.subscribeShell') {
        list = { socket, requestId };
        return chunk({ kind: 'snapshot', snapshot: { threads: [row()] } });
      }
      if (tag === 'subscribeServerConfig') return chunk({ type: 'snapshot', config: { environment: { environmentId: id }, providers: [] } });
      if (tag === 'orchestration.getThreadProjection') {
        if (state.gone) return exit({ _tag: 'Failure', cause: { _tag: 'Fail', error: { _tag: 'OrchestrationV2ThreadNotFoundError' } } });
        return exit({ _tag: 'Success', value: read() });
      }
      if (tag !== 'orchestration.dispatchCommand') return exit({ _tag: 'Success', value: {} });
      const what = state.next;
      state.next = 'taken';
      if (what === 'command lost') return socket.terminate();
      state.commands.push(payload);
      if (what === 'refused') return exit({ _tag: 'Failure', cause: { _tag: 'Fail', error: { _tag: 'OrchestrationV2CommandError' } } });
      const write = () => {
        if (taken.has(payload.commandId)) return;
        say('user', payload.text, { id: payload.messageId });
        taken.set(payload.commandId, taken.size + 1);
      };
      if (what === 'slow') { finish = write; return socket.terminate(); }
      write();
      if (what === 'answer lost') return socket.terminate();
      if (what === 'no answer') return;
      exit({ _tag: 'Success', value: { sequence: taken.get(payload.commandId) } });
      if (state.tellsAtOnce) update();
      else setTimeout(update, 40);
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
  const sent = () => messages.filter((m) => m.role === 'user').slice(1);
  return {
    id, askId, state, stop, start: () => listen(port), finish: () => finish(), origin: 'http://127.0.0.1:' + port,
    session: { token, scopes: state.scopes, expiresAt: Date.now() + 3_600_000 },
    /** The agent writes, and the thread list says that the thread changed. `to`: the message whose run it does so in. */
    agent(text: string, to?: string) { const messageId = say('assistant', text, { to }); update(); return messageId; },
    /** The agent of another thread writes to this one, as `t3 thread send` does. */
    otherAgent(text: string) { const messageId = say('user', text, { by: 'agent' }); update(); return messageId; },
    /** T3's scheduler sends the prompt of a schedule that a person made. Its list does not count that as their message. */
    scheduled(text: string) { const messageId = say('user', text, { id: SCHEDULED + randomUUID() }); update(); return messageId; },
    /** The run that the thread is on, or was on last, ends with an error and without a word. */
    fails() { const completedAt = state.updatedAt = at(++minute); Object.assign(runs.at(-1)!, { status: 'failed', completedAt }); update(); },
    /** The agent goes on for longer than a read goes back, and only then the list says that the thread changed. */
    goesOn(steps = 80) { for (let i = 1; i <= steps; i++) say('assistant', `Still at it, step ${i}.`); update(); },
    /** The agent uses tools for longer than a read goes back, without a word. */
    usesTools(count = 80) { tools.set(messages.at(-1)!.id, count); update(); },
    /** A message that was there already says something else from now on, under the same ID. */
    edits(messageId: string, text: string) {
      const said = messages.find((m) => m.id === messageId)!;
      state.updatedAt = said.updatedAt = at(++minute);
      said.text = text;
      update();
    },
    /** A person goes back to before the last runs, to write something else there. T3 ends all of them at that moment. */
    goesBack(count: number) {
      const completedAt = state.updatedAt = at(++minute);
      for (const run of runs.filter(({ status }) => status !== UNDONE).slice(-count)) Object.assign(run, { status: UNDONE, completedAt });
      update();
    },
    /** T3 sends its list row for the thread again. */
    update,
    /** Time goes by in T3. Returns what its clock says then. */
    passes(minutes: number) { minute += minutes; return at(minute); },
    /** The ID of the last thing said. */
    newest: () => messages.at(-1)!.id,
    /** What the thread was sent, after the message that started it. */
    answers: () => sent().map((m) => m.text),
    answerIds: () => sent().map((m) => m.id),
    /** A person writes in T3 itself. */
    person(text: string) { const messageId = say('user', text); update(); return messageId; },
  };
}
export type FakeT3 = Awaited<ReturnType<typeof fakeT3>>;

/** A folder of a test's own. */
export function folder() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'reply-once-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A `t3` command that notes what it is given and then does what the script says. */
export function command(script: string) {
  const dir = folder();
  const cli = path.join(dir, 't3');
  const log = path.join(dir, 'log');
  writeFileSync(cli, `#!/bin/sh\ncat >> '${log}'; echo >> '${log}'\n${script}\n`, { mode: 0o755 });
  return { cli, sent: () => (existsSync(log) ? readFileSync(log, 'utf8').trimEnd().split('\n') : []) };
}

/**
 * Pairs with a T3, or pairs again. `history`: it is this device's own. `scopes`: what the code allows. `addedAt`: when that was.
 * `rule`: since when a DONE closes only what it answers. Without it that begins when the inbox starts, after all that was said before.
 */
export function pair(t3: FakeT3, dbPath: string, { history = false, scopes = t3.session.scopes, addedAt = at(0), rule = '' } = {}) {
  const seed = new Store(dbPath);
  if (rule) seed.setMeta('done_rule_from', rule);
  const machine: Environment = {
    id: t3.id, name: t3.id[0].toUpperCase() + t3.id.slice(1), kind: 'desktop', preferredRoute: null, activeRoute: null, enabled: true,
    localFallback: history, linkOut: 'app', addedAt, t3Version: null, switchedAt: 0,
    routes: [{ kind: 'local', origin: t3.origin, latencyMs: null, mode: 'rpc', health: 'unknown', successes: 0, checkedAt: null, lastSuccessAt: null }],
  };
  new EnvironmentStore(seed.db, dbPath).pair(machine, 'local', { ...t3.session, scopes });
  t3.state.scopes = scopes;
  seed.close();
}

/**
 * Dusk, paired with one T3. `own`: that is the T3 of this device, and not of another machine, so its
 * history is here to read, unless `reads` is off. `history`: it goes on reading that while the connection
 * is away. `scopes`: what the code it was paired with allows. With `dbPath` it starts again on what it had,
 * and with `asleep` it does not wait for the machine. `kit`: the folder of the kit whose agents know lanes. `rule`: as `pair` has it.
 * `readAnswer`: reads what a person writes, in place of a plan.
 */
export async function startInbox(t3: FakeT3, { own = false, reads = true, history = false, dbPath = '', cli = 'missing-cli',
  scopes = t3.session.scopes, asleep = false, kit = '', rule = '', readAnswer = undefined as ReadAnswer | undefined } = {}) {
  if (!dbPath) {
    dbPath = path.join(folder(), 'inbox.sqlite');
    pair(t3, dbPath, { history, scopes, rule });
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
  if (own) {
    mkdirSync(data, { recursive: true });
    writeFileSync(path.join(data, 'environment-id'), t3.id);
    writeFileSync(path.join(data, 'statev2.sqlite'), '');
  }
  const { app, store, sync, environments } = await createApp({ dbPath, disableTimer: true, readAnswer, configOverride: {
    t3EnvironmentId: own ? t3.id : 'this-device', t3DataDir: own ? data : path.join(none, 'userdata'), t3CliBin: cli,
    t3HistoryBin: reads ? reader : 'missing-reader', apiToken: null,
    vaultDir: none, wattsonDir: kit, linearEnvFile: none, planeEnvFile: none, excludeThreadTitlePatterns: [],
  } });
  let open = true;
  const close = async () => { if (open) { open = false; await app.close(); } };
  cleanup.push(close);
  const post = async (url: string, payload: object) => {
    const res = await app.inject({ method: 'POST', url, payload });
    const { error, repeat, mayHaveArrived, ok, keptOpen, allResolved, askSuperseded, dispatchFailedBeforeDelivery, dispatchedMessage, messageId } = res.json();
    return { status: res.statusCode, error, repeat, mayHaveArrived, ok, keptOpen, allResolved, askSuperseded, dispatchFailedBeforeDelivery, dispatchedMessage, messageId };
  };
  const online = () => vi.waitFor(async () => {
    await app.inject({ method: 'POST', url: '/api/environments/probe-all' });
    expect((await app.inject('/api/environments')).json().environments).toMatchObject([{ status: 'online' }]);
  }, { timeout: 5000 });
  const status = async () => (await app.inject('/api/environments')).json().environments[0].status as string;
  /** The asks of the cards on the list that the link keeps. */
  const linked = async () => (await app.inject('/api/environments/feed')).json().cards.map((c: InboxCard) => c.summary) as string[];
  /** Waits until those are the asks on the list. */
  const shows = (...asks: string[]) => vi.waitFor(async () => expect(await linked()).toEqual(asks), { timeout: 5000 });
  /** Turns the machine off or on in Connections. */
  const turn = (enabled: boolean) => app.inject({ method: 'PATCH', url: `/api/environments/${t3.id}`, payload: { enabled } });
  if (!asleep) await online();
  return { app, store, answers: sync.answers!, environments, post, online, status, linked, shows, turn, close, dbPath };
}
export type Inbox = Awaited<ReturnType<typeof startInbox>>;

/** Whatever T3 sends right after an answer is through. */
export const later = () => new Promise((resolve) => setTimeout(resolve, 150));
