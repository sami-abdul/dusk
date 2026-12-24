import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { expect, vi } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import { Store } from '../../db.js';
import { createApp } from '../../index.js';
import { EnvironmentStore } from '../../t3-host/store.js';
import type { Environment } from '../../t3-host/types.js';
import type { InboxCard } from '../../types.js';
import { AS_NEW, INTERRUPTED, asSent, fail, onlyWhatT3Sends, refusal, rowOf, speakingOf, stepOf, success, threadAsSent, told } from '../stand-in-t3.js';
import { COMMAND, ENTRY, REFRESH, SETTINGS, SHELL, THREAD, UNDONE, WATCH } from '../t3-contract.js';

const cleanup: (() => void | Promise<void>)[] = [];
/** Closes what a test opened, the last first. Each test file calls it after every test. */
export async function cleanUp() {
  vi.restoreAllMocks();
  try {
    for (const f of cleanup.splice(0).reverse()) await f();
  } finally {
    // Also after something that does not close, or the next test would fail for this one.
    onlyWhatT3Sends();
  }
}

export const start = Date.parse('2026-12-01T09:00:00.000Z');
export const at = (minute: number) => new Date(start + minute * 60_000).toISOString();
export const NEEDS = (ask: string) => `Ready for you.\n\nNEEDS YOU\nNeeds operator: ${ask}\nDefault: wait`;

type Said = { id: string; role: 'user' | 'assistant'; text: string; createdBy: string; createdAt: string; updatedAt: string; streaming: boolean; runId: string };
type Command = { type: string; commandId: string; messageId: string; threadId: string; text: string };
type Request = { id: string; kind: string; createdAt: string; status?: string; resolvedAt?: string };
/** Who has a stream open, and what they were told of each thing in the thread last, by its ID. */
type Follower = { socket: WebSocket; requestId: string; told: Map<string, string> };
/** How T3 names the messages of its scheduler. */
const SCHEDULED = 'scheduled-task-message:';

/**
 * One thread of a T3, as far as a reply goes. It does what T3 0.1.17 and 0.1.18 were seen to do: a
 * command ID is taken once, whatever it says the second time and also on a new connection. A message
 * starts a run, which names it. A read leaves out what the agent said long before the end of a run.
 * Only the list says when a person last wrote. A test that makes it send what T3 never sends fails.
 */
export async function fakeT3(id: string, ask: string, text = NEEDS(ask)) {
  const token = randomUUID();
  const messages: Said[] = [];
  const runs: { id: string; status: string; startedAt: string | null; completedAt: string | null; userMessageId: string | null }[] = [];
  const tools = new Map<string, number>();
  const taken = new Map<string, number>();
  /** T3's number of the last thing that happened. */
  let sequence = 0;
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
    title: 'Header colour', updatedAt: at(0),
    /** A person put the thread into T3's archive, which takes it off the list. */
    archivedAt: null as string | null,
    /** What the session may do, as the code it was paired with allows. */
    scopes: ['orchestration:read', 'orchestration:operate'],
    /** The question or approval that T3 waits on. */
    pending: null as Request | null,
    /** The row of the list has a shape that this Dusk does not know. */
    unreadable: false,
  };
  const say = (role: Said['role'], text: string, { id: messageId = randomUUID() as string, by = role === 'user' ? 'user' : 'agent', to = '' } = {}) => {
    const now = at(++minute);
    sequence++;
    if (role === 'user') runs.push({ id: 'run-' + minute, status: state.busy ? 'queued' : 'running', startedAt: state.busy ? null : now, completedAt: null, userMessageId: messageId });
    const run = role === 'user' ? runs.at(-1)! : runs.find((one) => one.userMessageId === to) ?? runs.findLast((one) => one.startedAt)!;
    // T3 lists what was said turn by turn.
    const behind = messages.findLastIndex(({ runId }) => runId === run.id) + 1 || messages.length;
    messages.splice(behind, 0, { id: messageId, role, text, createdBy: by, createdAt: now, updatedAt: now, streaming: false, runId: run.id });
    // What the agent writes can be the last of its run, which then ended with it.
    if (!state.busy && (role === 'assistant' || !state.works)) {
      for (const one of runs) if (one === run || (role === 'assistant' && !one.completedAt)) Object.assign(one, { status: 'completed', completedAt: now });
    }
    state.updatedAt = now;
    return messageId;
  };
  say('user', 'Pick a colour for the header');
  const askId = say('assistant', text);
  /** The runs as T3 has them now. The last one that began goes on while the agent is busy, or T3 waits for a person. */
  const present = () => {
    const last = runs.findLast((run) => run.startedAt);
    return runs.map((run) => (run === last && (state.busy || state.pending) ? { ...run, status: 'running', completedAt: null } : run));
  };
  const asked = new Map<string, Request>();
  /** Every question and approval that T3 waited on so far. One that a test takes away was answered. */
  const requests = () => {
    if (state.pending) asked.set(state.pending.id, state.pending);
    for (const one of asked.values()) if (one !== state.pending && !one.resolvedAt) asked.set(one.id, { ...one, status: 'resolved', resolvedAt: at(minute) });
    return [...asked.values()];
  };
  const row = () => {
    const wrote = (by: (m: Said) => boolean) => messages.findLast(by)?.createdAt ?? null;
    return rowOf({ runs, told: { ...speakingOf({ id: 'thread-1', title: state.title, providerInstanceId: 'claudeAgent', modelSelection: { model: 'model-1' } }, present()),
      ...(state.unreadable && { status: { of: 'a newer T3' } }), pendingRuntimeRequest: state.pending,
      latestUserMessageAt: wrote((m) => m.role === 'user'), latestUserAuthoredMessageAt: wrote((m) => m.createdBy === 'user' && !m.id.startsWith(SCHEDULED)),
      itemCount: messages.length, createdAt: at(0), updatedAt: state.updatedAt, archivedAt: state.archivedAt } });
  };
  /** The orders in which T3 listed the messages. */
  const orders: string[][] = [];
  /** Everything that is in the thread, as far as a read or its stream tells of it. */
  const done = () => ({ messages: state.hidesNewest ? messages.slice(0, -1) : messages, runs: present(), requests: requests(), tools, orders });
  const environment = { environmentId: id, label: id, platform: { os: 'linux', arch: 'x64', machine: 'desktop' }, serverVersion: '0.1.17',
    orchestrationProtocolVersion: 2, capabilities: { peerLinks: true, linkClientPairing: true } };

  const server = createServer((req, res) => {
    const respond = (data: unknown, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    if (req.url === '/.well-known/t3/environment') return respond(environment);
    const known = req.headers.authorization === 'Bearer ' + token;
    // T3 answers this with 200 whatever it says, also to somebody it does not know.
    if (req.url === '/api/auth/session') return respond(known ? { authenticated: true, scopes: state.scopes } : { authenticated: false });
    if (!known) return respond({ _tag: 'EnvironmentAuthInvalidError', code: 'auth_invalid', reason: 'invalid_credential' }, 401);
    if (req.url === '/api/auth/websocket-ticket/rpc') return respond({ ticket: 'ticket-1', expiresAt: new Date(Date.now() + 60_000).toISOString() });
    respond({}, 404);
  });
  const sockets = new WebSocketServer({ server, path: '/ws' });
  let list: Omit<Follower, 'told'> | undefined;
  let follower: Follower | undefined;
  const chunk = (to: Omit<Follower, 'told'>, tag: string, value: object) => to.socket.send(JSON.stringify({ _tag: 'Chunk',
    requestId: to.requestId, values: [state.unreadable ? value : asSent(tag, value, row())] }));
  /** What happened in the thread since the one who follows it was told last, with the name T3 has for each. */
  const news = (known: Follower['told']) => {
    const { messages: said, runs: all, requests: waited } = done();
    const things: [string, { id: string }[]][] = [['run.created', all.filter((run) => !known.has(run.id))], ['message.updated', said],
      ['run.updated', all.filter((run) => known.has(run.id))], ['runtime-request.updated', waited]];
    return things.flatMap(([type, some]) => some.map((one) => ({ type, one, now: JSON.stringify(one) }))).filter(({ one, now }) => {
      const isNew = known.get(one.id) !== now;
      known.set(one.id, now);
      return isNew;
    });
  };
  const update = () => {
    sequence++;
    if (state.silent) return;
    if (list) {
      chunk(list, SHELL, { sequence, location: 'active',
        ...(state.archivedAt ? { kind: 'thread.removed', threadId: 'thread-1' } : { kind: 'thread.updated', thread: row() }) });
    }
    if (!follower) return;
    for (const { type, one } of news(follower.told)) {
      chunk(follower, WATCH, { kind: 'event', sequence, event: { id: randomUUID(), threadId: 'thread-1', type, occurredAt: at(minute), payload: told(row(), done(), type, one) } });
    }
  };
  sockets.on('connection', (socket) => {
    socket.on('message', (data) => {
      const { _tag, tag, payload, id: requestId, requestId: ended } = JSON.parse(data.toString());
      const exit = (value: object, of = requestId) => socket.send(JSON.stringify({ _tag: 'Exit', requestId: of, exit: value }));
      if (_tag === 'Ping') return void socket.send(JSON.stringify({ _tag: 'Pong' }));
      if (_tag === 'Interrupt') {
        if (list?.socket === socket && list.requestId === ended) list = undefined;
        else if (follower?.socket === socket && follower.requestId === ended) follower = undefined;
        return exit(INTERRUPTED, ended);
      }
      if (_tag !== 'Request') return;
      const refused = refusal(tag, state.scopes);
      if (refused) return exit(refused);
      const config = { environment, providers: [], settings: AS_NEW, directEndpoints: [] };
      if (tag === SETTINGS) return chunk({ socket, requestId }, tag, { type: 'snapshot', config });
      if (tag === 'server.getConfig') return exit(success(config));
      if (tag === REFRESH) return exit(success({ providers: config.providers }));
      if (tag.startsWith('peerLinks.')) return exit(success({ links: [] }));
      if (tag === SHELL) {
        list = { socket, requestId };
        return chunk(list, tag, { kind: 'snapshot', snapshot: { schemaVersion: 2, snapshotSequence: sequence, threads: state.archivedAt ? [] : [row()], archivedThreads: [],
          projects: [{ id: 'project-1', title: 'website', workspaceRoot: '/work/website', createdAt: at(0), updatedAt: at(0) }] } });
      }
      const read = (asks: { watched?: boolean; whole?: boolean }) => threadAsSent(row(), done(), asks);
      if (tag === ENTRY) return exit(success(asSent(tag, stepOf('thread-1', payload.itemId, done()))));
      if ((tag === THREAD || tag === WATCH) && state.gone) return exit(fail('OrchestrationV2GetThreadProjectionError', { threadId: payload.threadId }));
      if (tag === THREAD) return exit(success(read({ whole: payload.acceptPrunedOffWindowMessages !== true })));
      if (tag === WATCH) {
        follower = { socket, requestId, told: new Map() };
        news(follower.told);
        return chunk(follower, tag, { kind: 'snapshot', snapshotSequence: sequence, projection: read({ watched: true }), historyCursor: null, hasMoreHistory: false,
          latestLocalTurnOrdinal: null });
      }
      if (tag !== COMMAND) throw new Error(`This made-up T3 has no ${tag}. The stand-in does.`);
      const what = state.next;
      state.next = 'taken';
      if (what === 'command lost') return socket.terminate();
      state.commands.push(payload);
      if (what === 'refused') return exit(fail('OrchestrationV2DispatchCommandError', { commandId: payload.commandId }));
      const write = () => {
        if (taken.has(payload.commandId)) return;
        say('user', payload.text, { id: payload.messageId });
        taken.set(payload.commandId, sequence);
      };
      if (what === 'slow') { finish = write; return socket.terminate(); }
      write();
      if (what === 'answer lost') return socket.terminate();
      if (what === 'no answer') return;
      exit(success({ sequence: taken.get(payload.commandId) }));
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
      sequence++;
      for (const run of runs.filter(({ status }) => status !== UNDONE).slice(-count)) Object.assign(run, { status: UNDONE, completedAt });
      update();
    },
    /** T3 sends its list row for the thread again. */
    update,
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

/** Pairs with a T3, or pairs again. `history`: it is this device's own. `scopes`: what the code allows. `addedAt`: when that was. */
export function pair(t3: FakeT3, dbPath: string, { history = false, scopes = t3.session.scopes, addedAt = at(0) } = {}) {
  const seed = new Store(dbPath);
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
 * and with `asleep` it does not wait for the machine. `kit`: the folder of the kit whose agents know lanes.
 */
export async function startInbox(t3: FakeT3, { own = false, reads = true, history = false, dbPath = '', cli = 'missing-cli',
  scopes = t3.session.scopes, asleep = false, kit = '' } = {}) {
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
  if (own) {
    mkdirSync(data, { recursive: true });
    writeFileSync(path.join(data, 'environment-id'), t3.id);
    writeFileSync(path.join(data, 'statev2.sqlite'), '');
  }
  const { app, store, environments } = await createApp({ dbPath, disableTimer: true, configOverride: {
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
  return { app, store, environments, post, online, status, linked, shows, turn, close, dbPath };
}
export type Inbox = Awaited<ReturnType<typeof startInbox>>;

/** Whatever T3 sends right after an answer is through. */
export const later = () => new Promise((resolve) => setTimeout(resolve, 150));
