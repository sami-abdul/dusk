import { randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, vi } from 'vitest';
import webpush from 'web-push';
import { WebSocketServer, type WebSocket } from 'ws';
import { Store } from '../../db.js';
import { createApp } from '../../index.js';
import { THIS_COMPUTER } from '../../own-devices.js';
import { linkedSource } from '../../t3-host/linked-source.js';
import { EnvironmentStore } from '../../t3-host/store.js';
import * as transport from '../../t3-host/transport.js';
import type { AuthSession, Environment } from '../../t3-host/types.js';
import type { InboxCard, RuntimeConfig } from '../../types.js';
import {
  AS_NEW, INTERRUPTED, NEWEST, RESPOND, answerSaid, asSent, everything, fail, isSaid, noAnswer, onlyWhatT3Sends, refusal, rowAsSent, rowOf, shortened, speakingOf,
  stepOf, success, thingsOf, threadAsSent, told,
} from '../stand-in-t3.js';
import { COMMAND, ENTRY, REFRESH, SETTINGS, SHELL, THREAD, WATCH } from '../t3-contract.js';

/** What a test opened, closed again by `cleanUp`, the last first. Each test file calls that after every test. */
export const cleanup: (() => void | Promise<void>)[] = [];
export async function cleanUp() {
  vi.restoreAllMocks();
  try {
    for (const f of cleanup.splice(0).reverse()) await f();
  } finally {
    // Also after something that does not close, or the next test would fail for this one.
    onlyWhatT3Sends();
  }
}

/** Two hours ago, to the minute: the history reader reads the messages of the last two weeks. */
const START = Math.floor(Date.now() / 60_000) * 60_000 - 7_200_000;
/** The time so many minutes after the threads of a test began. */
export const at = (minute: number) => new Date(START + minute * 60_000).toISOString();
export const NEEDS = (ask: string) => `Ready for you.\n\nNEEDS YOU\nNeeds operator: ${ask}\nDefault: wait`;
export const DONE = 'All set.\n\nDONE\nNeeds operator: none\nDefault: none';
export const FAILED = (ask: string) => `It stopped.\n\nFAILED\nNeeds operator: ${ask}\nDefault: none`;

export type Said = {
  id: string; role: 'user' | 'assistant'; text: string; createdBy: string; createdAt: string; updatedAt: string; streaming: boolean;
  /** The run it belongs to. Left out, it is the one that ran at that time. `null`: the message names none, as T3 never does. */
  runId?: string | null;
};
export const said = (id: string, role: Said['role'], text: string, minute: number): Said => ({
  id, role, text, createdBy: role === 'user' ? 'user' : 'agent', createdAt: at(minute), updatedAt: at(minute), streaming: false,
});

/** A question or an approval as T3 keeps it: that an answer is awaited, and with an answer, which. */
export type Pending = Record<string, unknown> & { id: string; status: string; answers?: object };
/** The entry of a thread with the words of a question. */
type Asked = Record<string, unknown> & { id: string; requestId: string; questions: object[]; status: string };
/** An answer to a question, as Dusk sends it. */
export type Respond = { type: string; commandId: string; threadId: string; requestId: string; answers: Record<string, unknown> };

/** Long enough for all that T3 has sent, and what Dusk makes of it, to be through. */
export const later = () => new Promise((resolve) => setTimeout(resolve, 150));

/** A thread as T3 lists it: one that a person wrote in once, whose agent is done, unless `extra` says something else. */
export type Listed = Record<string, unknown> & { id: string; title: string };
export const listed = (id: string, title: string, extra: Record<string, unknown> = {}) => rowOf({ runs: [], told: {
  id, title, providerInstanceId: 'claudeAgent', modelSelection: { model: 'model-1' }, latestRunId: `run:${id}:1`, latestRunStartedAt: at(0),
  latestRunCompletedAt: at(1), latestUserMessageAt: at(0), latestUserAuthoredMessageAt: at(0), createdAt: at(0), updatedAt: at(1), ...extra,
} }) as Listed;
export const project = (id: string, folder: string, identity: boolean) => ({
  id, title: folder, workspaceRoot: '/work/' + folder, createdAt: at(0), updatedAt: at(0),
  repositoryIdentity: identity ? { canonicalKey: 'github.com/northwind/' + folder, provider: 'github', owner: 'northwind', name: folder } : null,
});

/**
 * Another machine's T3. It sends the messages a real T3 0.1.17 was recorded to send, in the same
 * order: the full list, then the details of the projects' repositories with an empty thread list.
 * A test says only what it is about, and the rest is filled in as T3 has it. A test that makes it send
 * what T3 never sends fails, unless it says that this T3 is `strange`.
 */
export async function anotherMachine(id = 'studio', name = 'Studio') {
  const token = randomUUID();
  const rows = new Map<string, Listed>();
  const messages = new Map<string, Said[]>();
  const requests = new Map<string, object[]>();
  const asked = new Map<string, Asked[]>();
  /** What T3 said to each command that answers a question. It takes the ID of one once. */
  const receipts = new Map<string, string | null>();
  const state = {
    sockets: 0, acks: 0,
    /** Newer than any T3 there is, older than those Dusk was tried with, or broken: it may send anything. */
    strange: false,
    /** T3's number of the last thing that happened. It numbers list rows and threads' own messages alike. */
    sequence: 1,
    /** Live subscriptions to single threads, in order, by thread. */
    subscribed: [] as string[], interrupted: [] as string[],
    /** Full reads of single threads, in order, how many of the next ones fail, and what T3 does right after one. */
    reads: [] as string[], failReads: 0, afterRead: (_threadId: string) => {},
    /** Sends the repository details right after every full list, as T3 does while they are news. */
    detailsAfterList: true,
    /** The first message of a connection, when a test sets it. */
    firstMessage: null as object | null,
    /** T3 is slow to say what it holds of a thread that Dusk asks to follow. */
    slowToTell: false,
    /** T3 takes the connection, and its list does not come. */
    noList: false,
    /** A thread's own list of its runs, when it says more than the thread's row. */
    runs: new Map<string, (Record<string, unknown> & { id: string })[]>(),
    /** How many commands an agent ran after a message, by the message's ID. */
    work: new Map<string, number>(),
    /**
     * How many of the things in a thread, commands and all, T3 looks at for a read, has in its newest part, and in a part
     * before it. Without a `window` it has as many as the real one: 75 for a read and 500 for the newest part.
     */
    window: null as number | null, part: 40,
    /** The reads of a conversation, in order, and how many of the next ones for a part fail. */
    talk: [] as ('newest' | 'bounded' | 'history')[], failParts: 0,
    /** What a part waits for, as on a slow line. It does not come when this fails. */
    parts: (async () => {}) as (kind: 'bounded' | 'history') => Promise<void>,
    /** What Dusk asked for with the thread list, on each connection. */
    listOptions: [] as object[],
    /** What T3 says of itself on each connection, where a test wants it other than usual. */
    settings: {} as object,
    /** A slow line: the list comes in this many pieces, one with each call of `piece`. The same for reads of threads. */
    pieces: 0, readPieces: 0,
    /** Turned off: nothing answers at its address. */
    away: false,
    /** The person ended Dusk's session in T3. */
    signedOut: false,
    /** Something in front of T3 lets nobody through any more, such as a sign-in page. */
    walled: false,
    /** How far this machine's clock is behind Dusk's. */
    behindMs: 0,
    /** The answers T3 was given, in order, and the same as commands with the IDs Dusk gave them. */
    answers: [] as string[], commands: [] as { threadId: string; messageId: string; text: string }[],
    /** The answers to questions T3 was given, in order. */
    responds: [] as Respond[],
    /** T3 says that it took an answer once this is over. `null`: the connection breaks before it says so. */
    says: Promise.resolve() as Promise<void> | null,
    /** The connection breaks before an answer to a question gets to T3. */
    loses: false,
    /** Why T3 takes no answer to a question that still waited when Dusk read it. A function runs right before T3 would take it. */
    refuses: null as string | (() => string | null) | null,
  };
  const session = { token, scopes: ['orchestration:read', 'orchestration:operate'], expiresAt: Date.now() + 3_600_000 };
  /** What this T3 says of itself, or what another one does. */
  const environment = (environmentId = id) => ({
    environmentId, label: name, platform: { os: 'linux', arch: 'x64', machine: 'desktop' }, serverVersion: '0.1.17',
    orchestrationProtocolVersion: 2, capabilities: { peerLinks: true, linkClientPairing: true },
  });
  const server = createServer(async (req, res) => {
    if (state.away) return void req.socket.destroy();
    const respond = (data: unknown, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    if (state.walled) return respond({ error: 'Sign in first' }, 403);
    if (req.url === '/.well-known/t3/environment') return respond(environment());
    const known = !state.signedOut && req.headers.authorization === 'Bearer ' + token;
    // T3 answers this with 200 whatever it says, also to somebody it does not know.
    if (req.url === '/api/auth/session') return respond(known ? { authenticated: true, scopes: session.scopes } : { authenticated: false });
    if (!known) return respond({ _tag: 'EnvironmentAuthInvalidError', code: 'auth_invalid', reason: 'invalid_credential' }, 401);
    if (req.url === '/api/auth/websocket-ticket/rpc') return respond({ ticket: 'ticket-1', expiresAt: new Date(Date.now() - state.behindMs + 60_000).toISOString() });
    const url = new URL(req.url!, 'http://t3');
    const [, named = '', kind] = /^\/api\/orchestration\/threads\/([^/]+)\/(bounded|history)$/.exec(url.pathname) ?? [];
    const threadId = decodeURIComponent(named);
    if (!rows.has(threadId)) return respond({ _tag: 'EnvironmentResourceNotFoundError', code: 'not_found', reason: 'thread_not_found' }, 404);
    state.talk.push(kind as 'bounded' | 'history');
    const comes = await state.parts(kind as 'bounded' | 'history').then(() => true, () => false);
    if (!comes || state.failParts > 0) { state.failParts -= Number(comes); return respond({ code: 'internal_error' }, 500); }
    const all = thingsOf(threadId, held(threadId));
    // T3 names a place by a text of its own, which nobody but T3 can read.
    const place = (from: number) => (from > 0 ? '+/ &?=' + Buffer.from(all[from].item.id).toString('base64') : null);
    if (kind === 'bounded') {
      const from = Math.max(0, all.length - (state.window ?? NEWEST));
      return respond(look(kind, { snapshotSequence: state.sequence, historyCursor: place(from), hasMoreHistory: from > 0,
        projection: { messages: [], turnItems: [], visibleTurnItems: all.slice(from) } }));
    }
    const to = all.findIndex((_, index) => index > 0 && place(index) === url.searchParams.get('cursor'));
    if (to < 0 || url.searchParams.get('view') !== 'conversation') {
      return respond({ _tag: 'EnvironmentRequestInvalidError', code: 'invalid_request', reason: 'invalid_history_cursor' }, 400);
    }
    const from = Math.max(0, to - state.part);
    respond(look(kind, { items: all.slice(from, to).filter(isSaid), nextCursor: place(from), hasMoreHistory: from > 0 }));
  });
  const sockets = new WebSocketServer({ server, path: '/ws' });
  let socket: WebSocket | undefined;
  /** The open streams of the current connection: the thread list, and one per watched thread. */
  let streams = new Map<string, string>();
  /** A message that fills a slow line: its pieces still to come, and what T3 sent after it. */
  let slow: { left: string[]; behind: string[] } | null = null;
  const put = (frame: object, to = socket!) => {
    const text = JSON.stringify(frame);
    if (slow && to === socket) slow.behind.push(text);
    else to.send(text);
  };
  const putSlowly = (frame: object, pieces: number) => {
    const text = JSON.stringify(frame);
    const size = Math.ceil(text.length / pieces);
    slow = { left: Array.from({ length: pieces }, (_, i) => text.slice(i * size, (i + 1) * size)), behind: [] };
  };
  /** Looks at what goes out for one of T3's methods, and gives it back. */
  const look = <T>(tag: string, value: T, row?: Listed): T => (state.strange ? value : asSent(tag, value, row));
  const chunk = (stream: string, ...values: unknown[]) => {
    const requestId = streams.get(stream);
    if (!requestId) return false;
    put({ _tag: 'Chunk', requestId, values: values.map((value) => look({ list: SHELL, config: SETTINGS }[stream] ?? WATCH, value, rows.get(stream))) });
    return true;
  };
  /** A thread's row as T3 has it now. With its own list of runs, it speaks of the newest of those. */
  const row = (threadId: string) => {
    const [held, runs] = [rows.get(threadId)!, state.runs.get(threadId)];
    return runs && !state.strange ? speakingOf(held, runs) : held;
  };
  const list = (options = {}) => ({ kind: 'snapshot', snapshot: { schemaVersion: 2, snapshotSequence: state.sequence,
    threads: shortened([...rows.keys()].map(row), options), archivedThreads: [], projects: [project('project-1', 'website', false)] } });
  const details = () => ({ kind: 'snapshot', snapshot: { schemaVersion: 2, snapshotSequence: state.sequence, threads: [],
    archivedThreads: [], projects: [project('project-1', 'website', true)] }, resolvedRepositoryIdentityRoots: ['/work/website'] });
  /** The orders in which T3 listed the messages of each thread. */
  const orders = new Map<string, string[][]>();
  /**
   * What was said, done and asked in a thread. Without its own list of runs, it had the one that its row names. A test adds a
   * message anywhere, and T3 has it where the agent began with it. One that has no place there yet comes last.
   */
  const held = (threadId: string) => {
    const { latestRunId, status, latestRunStartedAt: startedAt, latestRunCompletedAt: completedAt } = rows.get(threadId)!;
    if (!orders.has(threadId)) orders.set(threadId, []);
    const done = { messages: messages.get(threadId) ?? [], requests: requests.get(threadId) ?? [], forms: asked.get(threadId) ?? [], tools: state.work, orders: orders.get(threadId)!,
      runs: state.runs.get(threadId) ?? (latestRunId ? [{ id: latestRunId as string, status, startedAt, completedAt }] : []) };
    const things = thingsOf(threadId, done);
    const places = new Map(things.map(({ item }, place) => [item.messageId, place]));
    const place = ({ id }: Said) => places.get(id) ?? things.length;
    return { ...done, messages: done.messages.toSorted((a, b) => place(a) - place(b)) };
  };
  const read = (threadId: string, asks: { watched?: boolean; whole?: boolean; fields?: string[] }) =>
    (state.strange ? everything : threadAsSent)(row(threadId), held(threadId), { newest: state.window ?? undefined, ...asks });
  /** Sends an event on one thread's live stream, when Dusk still has it open. */
  const live = (threadId: string, type: string, payload: object) => {
    const all = told(row(threadId), held(threadId), type, { ...payload });
    return chunk(threadId, { kind: 'event', sequence: ++state.sequence, event: { id: randomUUID(), threadId, type, occurredAt: at(0), payload: all } });
  };
  /** A question or an approval is over. T3 says so of the request, then in the entry with the words, and then on its list. */
  const close = (threadId: string, requestId: string, how: { status: 'resolved' | 'expired' | 'cancelled'; answers?: Respond['answers'] }) => {
    const resolvedAt = new Date().toISOString();
    const waited = requests.get(threadId) as Pending[];
    const request = { ...waited.find((one) => one.id === requestId)!, ...how, resolvedAt };
    requests.set(threadId, waited.map((one) => (one.id === requestId ? request : one)));
    const entry = asked.get(threadId)?.find((one) => one.requestId === requestId);
    const row: Listed = { ...rows.get(threadId)!, status: 'running', pendingRuntimeRequest: null, updatedAt: resolvedAt };
    rows.set(threadId, row);
    if (entry) entry.status = how.status === 'resolved' ? 'completed' : how.status;
    if (entry && how.answers) {
      entry.questionAnswer = { requestId, answers: how.answers };
      // T3 writes the answer down as a message of the person too.
      const message: Said = { ...said('', 'user', '', 0), ...answerSaid(entry, how.answers, resolvedAt), createdAt: resolvedAt };
      messages.set(threadId, [...messages.get(threadId)!, message]);
      Object.assign(row, { latestUserMessageAt: resolvedAt, latestUserAuthoredMessageAt: resolvedAt });
      live(threadId, 'message.updated', message);
    }
    live(threadId, 'runtime-request.updated', request);
    if (entry) live(threadId, 'turn-item.updated', entry);
    chunk('list', { kind: 'thread.updated', sequence: ++state.sequence, location: 'active', thread: row });
  };
  /** Takes an answer to a question as T3 does. Returns why not, or null. */
  const respond = (command: Respond): string | null => {
    const { commandId, threadId, requestId, answers } = command;
    if (receipts.has(commandId)) return receipts.get(commandId)!;
    const refusal = noAnswer(held(threadId), command) ?? (typeof state.refuses === 'function' ? state.refuses() : state.refuses);
    receipts.set(commandId, refusal);
    if (!refusal) close(threadId, requestId, { status: 'resolved', answers });
    return refusal;
  };
  sockets.on('connection', (client) => {
    socket = client;
    streams = new Map();
    slow = null;
    state.sockets++;
    client.on('message', (data) => {
      const frame = JSON.parse(data.toString());
      if (frame._tag === 'Ack') { state.acks++; return; }
      if (frame._tag === 'Ping') return put({ _tag: 'Pong' }, client);
      if (frame._tag === 'Interrupt') {
        const stream = [...streams].find(([, requestId]) => requestId === frame.requestId)?.[0];
        if (!stream) return;
        streams.delete(stream);
        state.interrupted.push(stream);
        return put({ _tag: 'Exit', requestId: frame.requestId, exit: INTERRUPTED }, client);
      }
      const { tag, payload } = frame;
      // Two Dusks can be connected at once, and each gets its own answers.
      const exit = (exit: object) => put({ _tag: 'Exit', requestId: frame.id, exit }, client);
      const refused = refusal(tag, session.scopes);
      if (refused) return exit(refused);
      if (tag === SHELL) {
        streams.set('list', frame.id);
        state.listOptions.push(payload);
        if (state.noList) return;
        if (state.pieces) putSlowly({ _tag: 'Chunk', requestId: frame.id, values: [look(SHELL, list(payload))] }, state.pieces);
        else chunk('list', state.firstMessage ?? list(payload));
        if (state.detailsAfterList) chunk('list', details());
        return;
      }
      const config = { environment: environment(), providers: [], settings: AS_NEW, directEndpoints: [], ...state.settings };
      if (tag === 'server.getConfig') return exit(success(config));
      if (tag === REFRESH) return exit(success({ providers: config.providers }));
      if (tag === SETTINGS) {
        streams.set('config', frame.id);
        return void chunk('config', { type: 'snapshot', config });
      }
      if (tag.startsWith('peerLinks.')) return exit(success({ links: [] }));
      const { threadId } = payload;
      if (tag === ENTRY) return exit(success(look(tag, stepOf(threadId, payload.itemId, rows.has(threadId) ? held(threadId) : undefined))));
      const notFound = () => fail('OrchestrationV2GetThreadProjectionError', { threadId });
      if (tag === WATCH) {
        state.subscribed.push(threadId);
        if (!rows.has(threadId)) return exit(notFound());
        streams.set(threadId, frame.id);
        if (state.slowToTell) return;
        return void chunk(threadId, { kind: 'snapshot', snapshotSequence: state.sequence, projection: read(threadId, { watched: true }), historyCursor: null,
          hasMoreHistory: false, latestLocalTurnOrdinal: null });
      }
      if (tag === THREAD) {
        state.reads.push(threadId);
        const whole = payload.acceptPrunedOffWindowMessages !== true;
        if (whole) state.talk.push('newest');
        const fails = state.failReads > 0;
        if (fails) state.failReads--;
        const answer = fails || !rows.has(threadId) ? notFound() : success(read(threadId, { whole, fields: payload.fields }));
        if (state.readPieces && !slow) putSlowly({ _tag: 'Exit', requestId: frame.id, exit: answer }, state.readPieces);
        else exit(answer);
        return state.afterRead(threadId);
      }
      if (tag !== COMMAND) throw new Error(`This made-up T3 has no ${tag}. The stand-in does.`);
      const taken = () => exit(success({ sequence: ++state.sequence }));
      if (payload.type === RESPOND) {
        if (state.loses) return client.terminate();
        state.responds.push(payload);
        const refusal = respond(payload);
        if (!state.says) return client.terminate();
        return void state.says.then(refusal === null ? taken : () => exit(fail('OrchestrationV2DispatchCommandError', { message: refusal })));
      }
      state.answers.push(`${threadId}: ${payload.text}`);
      state.commands.push(payload);
      if (!state.says) return client.terminate();
      void state.says.then(taken);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  cleanup.push(async () => {
    for (const client of sockets.clients) client.terminate();
    sockets.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return {
    id, name, origin, session, state, rows, messages, environment, list,
    /** Adds or changes a thread, as T3 holds it. Nothing is sent. */
    hold(row: Listed, said: Said[] = messages.get(row.id) ?? [], pending: object[] = []) {
      rows.set(row.id, row);
      messages.set(row.id, said);
      requests.set(row.id, pending);
    },
    /**
     * Holds a thread whose agent asks something with T3's form, as T3 keeps it: that an answer is awaited, and in an entry
     * the words. Nothing is sent.
     */
    asks(row: Listed, questions: object[], request: Partial<Pending> = {}, said: Said[] = messages.get(row.id) ?? []) {
      const pending = { id: `request-${row.id}`, kind: 'user_input', status: 'pending', createdAt: row.updatedAt as string,
        responseCapability: { type: 'live', providerSessionId: 'session-1' }, ...request };
      rows.set(row.id, { ...row, status: 'waiting', activeRunId: `run:${row.id}:1`, pendingRuntimeRequest: pending });
      messages.set(row.id, said);
      requests.set(row.id, [pending]);
      asked.set(row.id, [{ id: `item-${pending.id}`, threadId: row.id, type: 'user_input_request', requestId: pending.id, questions, status: 'waiting' }]);
    },
    /** The words of a question change, as when T3 asks again under the same ID. Nothing is sent. */
    rewords: (threadId: string, questions: object[]) => { asked.get(threadId)![0].questions = questions; },
    /** A question or an approval is over, and T3 says so. */
    closes: close,
    /** Sends messages on the thread list stream, in one frame. */
    send: (...values: unknown[]) => chunk('list', ...values),
    /** Sends news of T3's settings. */
    sendSettings: (...values: unknown[]) => chunk('config', ...values),
    /** Starts the same over a slow line. Nothing T3 sends meanwhile gets through before its last piece. */
    sendSlowly: (pieces: number, ...values: unknown[]) => putSlowly({ _tag: 'Chunk', requestId: streams.get('list'),
      values: values.map((value) => look(SHELL, value)) }, pieces),
    /** Sends messages on the thread list stream although an answer is still held back. */
    sendAnyway: (...values: unknown[]) => socket!.send(JSON.stringify({ _tag: 'Chunk', requestId: streams.get('list'),
      values: values.map((value) => look(SHELL, value)) })),
    piece() {
      const { left, behind } = slow!;
      socket!.send(left.shift()!, { fin: !left.length });
      if (left.length) return;
      slow = null;
      for (const text of behind) socket!.send(text);
    },
    details,
    /** A thread's row as T3 lists it now, or as it was at an earlier number. The one it holds is sent as it stands. */
    updated(thread: Listed, sequence?: number) {
      const now = thread === rows.get(thread.id) ? row(thread.id) : thread;
      const runs = state.runs.get(thread.id);
      if (runs && sequence === undefined && !state.strange) rowAsSent(now, runs);
      return { kind: 'thread.updated', sequence: sequence ?? ++state.sequence, location: 'active', thread: now };
    },
    live,
    /** T3 ends one thread's live stream, and nothing else. */
    ends(threadId: string) {
      put({ _tag: 'Exit', requestId: streams.get(threadId), exit: { _tag: 'Success' } });
      streams.delete(threadId);
    },
    /** What keeps a connection open and says nothing about T3. */
    ping: () => socket!.ping(),
    drop: () => socket!.terminate(),
  };
}
export type Machine = Awaited<ReturnType<typeof anotherMachine>>;

function folder(name: string) {
  const dir = mkdtempSync(path.join(os.tmpdir(), name));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A place for an inbox database, removed after the test. */
export const database = () => path.join(folder('linked-threads-'), 'inbox.sqlite');

/** A reader that runs each query on T3's database, read-only, as the real one does, until a file says for which it is broken. */
const READER = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const broken = path.join(__dirname, 'broken');
fs.appendFileSync(path.join(__dirname, 'starts'), '.');
if (fs.existsSync(broken) && process.argv.at(-1).includes(fs.readFileSync(broken, 'utf8'))) {
  process.stderr.write('t3-history: SQLite: database is locked');
  process.exit(2);
}
const rows = new DatabaseSync(path.join(__dirname, 'statev2.sqlite'), { readOnly: true }).prepare(process.argv.at(-1)).all();
process.stdout.write(JSON.stringify(rows));
process.exitCode = rows.length ? 0 : 1;
`;

/**
 * This computer's own T3 history, and the reader the kit installs for it. The reader can stop working
 * and work again.
 */
export function ownHistory(id = 'studio') {
  // The `t3` command is used only with a folder that T3 would name this way.
  const dir = path.join(folder('own-history-'), 'userdata');
  mkdirSync(dir);
  writeFileSync(path.join(dir, 'environment-id'), id);
  writeFileSync(path.join(dir, 't3-history'), READER, { mode: 0o755 });
  const db = new DatabaseSync(path.join(dir, 'statev2.sqlite'));
  cleanup.push(() => db.close());
  db.exec(`
    CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT PRIMARY KEY, project_id TEXT, title TEXT,
      provider_instance_id TEXT, default_provider TEXT, updated_at TEXT, payload_json TEXT, archived_at TEXT, deleted_at TEXT);
    CREATE TABLE orchestration_v2_projection_turn_items (turn_item_id TEXT PRIMARY KEY, thread_id TEXT, run_id TEXT,
      ordinal INTEGER, type TEXT, status TEXT, updated_at TEXT, payload_json TEXT);
    CREATE TABLE orchestration_v2_projection_messages (message_id TEXT PRIMARY KEY, thread_id TEXT, run_id TEXT, role TEXT,
      streaming INTEGER DEFAULT 0, created_at TEXT, updated_at TEXT, payload_json TEXT);
    CREATE TABLE orchestration_v2_projection_runs (run_id TEXT PRIMARY KEY, thread_id TEXT, ordinal INTEGER, provider TEXT,
      provider_instance_id TEXT, status TEXT, requested_at TEXT, completed_at TEXT, payload_json TEXT);
    CREATE TABLE orchestration_v2_projection_subagents (thread_id TEXT, subagent_id TEXT, payload_json TEXT, status TEXT, updated_at TEXT);
    CREATE TABLE projection_projects (project_id TEXT, title TEXT, default_model_selection_json TEXT, deleted_at TEXT, archived_at TEXT);
    INSERT INTO projection_projects VALUES ('project-1', 'website', NULL, NULL, NULL);
  `);
  return {
    config: { t3EnvironmentId: id, t3DataDir: dir, t3HistoryBin: path.join(dir, 't3-history') } satisfies Partial<RuntimeConfig>,
    /** Adds a question that an agent asks in a thread, as T3 stores it under the ID of its runtime request. */
    ask(threadId: string, requestId: string, question: string, options: string[]) {
      this.asks(threadId, requestId, [{ id: 'q1', header: 'Header', question, options: options.map((label) => ({ label })) }]);
    },
    /** Adds or changes what an agent asks with T3's form. */
    asks(threadId: string, requestId: string, questions: object[]) {
      db.prepare(`INSERT OR REPLACE INTO orchestration_v2_projection_turn_items VALUES (?, ?, NULL, 1, 'user_input_request', 'waiting', ?, ?)`)
        .run(`item-${requestId}`, threadId, at(1), JSON.stringify({ requestId, createdAt: at(1), questions }));
    },
    /** A question was answered. */
    answered(requestId: string, answers: object) {
      db.prepare(`UPDATE orchestration_v2_projection_turn_items SET status = 'completed',
        payload_json = json_set(payload_json, '$.questionAnswer', json(?)) WHERE turn_item_id = ?`)
        .run(JSON.stringify({ requestId, answers }), `item-${requestId}`);
    },
    /** What T3's own tool says of a question: its words, and the ones of a thread that wait. */
    questions: (requestId: string): object[] => JSON.parse((db.prepare('SELECT payload_json AS json FROM orchestration_v2_projection_turn_items WHERE turn_item_id = ?')
      .get(`item-${requestId}`) as { json: string }).json).questions,
    open: (threadId: string) => (db.prepare(`SELECT json_extract(payload_json, '$.requestId') AS id FROM orchestration_v2_projection_turn_items
      WHERE thread_id = ? AND status = 'waiting'`).all(threadId) as { id: string }[]).map(({ id }) => id),
    /** Adds or changes a thread as T3 stores it. */
    hold(row: Listed, messages: readonly Said[]) {
      db.prepare(`INSERT OR REPLACE INTO orchestration_v2_projection_threads VALUES (?, 'project-1', ?, 'claudeAgent', 'claude', ?, ?, NULL, NULL)`)
        .run(row.id, row.title, String(row.updatedAt), JSON.stringify({ createdBy: 'user', settledAt: row.settledAt, pullRequests: row.pullRequests }));
      db.prepare('DELETE FROM orchestration_v2_projection_messages WHERE thread_id = ?').run(row.id);
      for (const m of messages) {
        db.prepare('INSERT INTO orchestration_v2_projection_messages VALUES (?, ?, NULL, ?, 0, ?, ?, ?)')
          .run(m.id, row.id, m.role, m.createdAt, m.updatedAt, JSON.stringify({ createdBy: m.createdBy, text: m.text }));
      }
    },
    /** Changes T3's database itself, as another version of T3 does. */
    change: (sql: string) => db.exec(sql),
    /** The reader stops reading, or only queries that hold these words, or reads again. */
    breaks: (words = '') => writeFileSync(path.join(dir, 'broken'), words),
    works: () => rmSync(path.join(dir, 'broken'), { force: true }),
    /** The kit installs another version of the reader. */
    replaces: () => writeFileSync(path.join(dir, 't3-history'), READER + '// Another version.\n'),
    /** How often the reader was started. */
    starts: () => statSync(path.join(dir, 'starts'), { throwIfNoEntry: false })?.size ?? 0,
    /** T3 writes something that no card or conversation shows, now or so many milliseconds from now. */
    stores: (inMs = 0) => utimesSync(path.join(dir, 'statev2.sqlite'), new Date(Date.now() + inMs), new Date(Date.now() + inMs)),
  };
}

/**
 * Pairs the inbox of a database with a machine, as Connections does: over this computer, over the
 * network, or both. A network address of a test's machine is on this computer too, which Dusk itself refuses.
 */
export function pair(dbPath: string, by: Partial<Record<'local' | 'lan', Pick<Machine, 'id' | 'name' | 'origin'> & { session: AuthSession }>>, addedAt = at(0)) {
  const t3 = (by.local ?? by.lan)!;
  const routes = (['local', 'lan'] as const).flatMap((kind) => (by[kind] ? [{ kind, origin: by[kind].origin, latencyMs: null,
    mode: 'rpc' as const, health: 'unknown' as const, successes: 0, checkedAt: null, lastSuccessAt: null }] : []));
  const machine: Environment = {
    id: t3.id, name: t3.name, kind: 'desktop', preferredRoute: null, activeRoute: null, enabled: true, localFallback: false,
    linkOut: 'app', addedAt, t3Version: null, switchedAt: 0, routes,
  };
  const seed = new Store(dbPath);
  const environments = new EnvironmentStore(seed.db, dbPath);
  for (const { kind } of routes) environments.pair(machine, kind, by[kind]!.session);
  seed.savePushSubscription({ endpoint: 'https://fcm.googleapis.com/fcm/send/device-1', p256dh: 'key', auth: 'auth', letInAs: THIS_COMPUTER });
  // Signed up before the asks below, so each of them alerts it.
  seed.db.prepare('UPDATE push_subscriptions SET created_at = ?').run(at(0));
  seed.close();
  if (by.lan && !vi.isMockFunction(transport.target)) {
    const { target } = transport;
    vi.spyOn(transport, 'target').mockImplementation((origin) => target(origin, 'local'));
  }
}

/**
 * Dusk, with the other machine paired. Alerts go to `alerts` in place of a push service. `config` says
 * which T3 this computer has: without it, none, and no history reader either. Nothing runs by the clock,
 * except the quick watch of this computer's T3 when `watchMs` says how often.
 */
export async function dusk(t3: Machine | null, dbPath = database(), config: Partial<RuntimeConfig> = {}, watchMs?: number) {
  if (t3) pair(dbPath, { local: t3 });
  const alerts: string[] = [];
  vi.spyOn(webpush, 'sendNotification').mockImplementation(async (_device, payload) => {
    alerts.push(JSON.parse(String(payload)).cardId);
    return { statusCode: 201, body: '', headers: {} };
  });
  const none = path.join(path.dirname(dbPath), 'none');
  const { app, store, sync, environments } = await createApp({ dbPath, disableTimer: true, fastWatchIntervalMs: watchMs, configOverride: {
    t3EnvironmentId: 'this-device', t3DataDir: none, t3CliBin: 'missing-cli', t3HistoryBin: 'missing-reader', apiToken: null,
    vaultDir: none, wattsonDir: none, linearEnvFile: none, planeEnvFile: none, quietHours: { enabled: false, start: '22:00', end: '08:00', timezone: null }, ...config,
  } });
  let open = true;
  const close = async () => { if (open) { open = false; await app.close(); } };
  cleanup.push(close);
  /** Asks the server as the page does. */
  const call = async (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) => {
    const res = await app.inject({ method, url: '/api' + url, payload });
    return { status: res.statusCode, body: res.json() };
  };
  /** The threads' cards the page has, on the list, snoozed, hidden and closed, by thread title. Of two on one thread, the one that waits. */
  const board = async () => {
    const waits = (card: InboxCard) => Number(card.status === 'open' || card.status === 'snoozed');
    const cards = ((await call('GET', '/snapshot')).body.cards as InboxCard[]).filter((card) => card.threadId);
    return Object.fromEntries(cards.sort((a, b) => waits(a) - waits(b)).map((card) => [card.threadTitle, card]));
  };
  const feed = async () => (await app.inject('/api/environments/feed')).json() as {
    cards: InboxCard[]; threads: { threadId: string; title: string; status: string }[]; environments: { status: string }[];
    providers: { instanceId: string }[] };
  const threads = async () => (await feed()).threads.map((t) => t.threadId).sort();
  const cards = async () => (await feed()).cards.map((c) => c.id.split('/')[1]).sort();
  /** Every stored ask of the other machine: its thread, its state and why it closed. */
  const asks = () => Object.fromEntries((store.db.prepare(
    'SELECT native_thread_id AS thread, ask_id AS ask, status, resolution_note AS note FROM environment_asks ORDER BY ask_id'
  ).all() as { thread: string; ask: string; status: string; note: string | null }[])
    .map((row) => [row.thread + '/' + row.ask, row.note ?? row.status]));
  /** Waits until Dusk shows this thread title: everything T3 sent before it has then been applied. */
  const shows = (title: string) => vi.waitFor(async () => expect((await feed()).threads.map((t) => t.title)).toContain(title), { timeout: 5000 });
  /** Answers the ask a thread's card shows, as the page does. Returns the HTTP status and any refusal. */
  const answer = async (threadId: string, message: string) => {
    const card = (await feed()).cards.find((c) => linkedSource(c)?.threadId === threadId)!;
    const sent = await call('POST', `/cards/${encodeURIComponent(card.id)}/reply`, {
      message, clientRequestId: randomUUID(), expectedAskMessageId: card.askMessageId });
    return [sent.status, sent.body.error];
  };
  return { app, store, sync, environments, call, board, feed, threads, cards, asks, shows, alerts, answer, close, dbPath };
}
