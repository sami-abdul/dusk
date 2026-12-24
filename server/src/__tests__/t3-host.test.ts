import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import { dispatchToT3Thread } from '../actions/t3-dispatch.js';
import { T3_FOLDER_ACTION, t3CliBaseArgs, t3CliProblem } from '../adapters/t3-cli.js';
import { T3_PROFILE_UNREADABLE, t3ProfileMismatch } from '../config.js';
import { localHistoryState, noteHistoryRead, READER_BOUNDS } from '../adapters/t3-history.js';
import { checkLocalHistory } from '../collectors/t3.js';
import { Store } from '../db.js';
import { createApp } from '../index.js';
import { T3_NO_ANSWER, T3_NOT_CONNECTED } from '../services/maintenance-plans.js';
import { SyncEngine } from '../sync.js';
import { ConnectLogin } from '../t3-host/connect.js';
import { replyIds } from '../t3-host/reply-ids.js';
import { PAIRING_MS } from '../t3-host/routes.js';
import { linkedEnvironment } from '../t3-host/adapter.js';
import { EnvironmentAskStore } from '../t3-host/asks.js';
import { EnvironmentStore } from '../t3-host/store.js';
import { RouteManager, selectRoute } from '../t3-host/route-manager.js';
import { reconnectDelay, RpcClient } from '../t3-host/rpc-client.js';
import * as transport from '../t3-host/transport.js';
import { AuthError, routeOrder, type Environment, type Route, type ShellThread } from '../t3-host/types.js';
import type { DashboardSnapshot, InboxCard, RuntimeConfig, Workstream } from '../types.js';
import { linkedEnvironmentSchema } from '@dusk/shared/schemas';
import type { EnvironmentSource, EnvironmentView } from '@dusk/shared/types';

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const f of cleanup.splice(0).reverse()) await f();
});
function temporary() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'environments-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const date = '2026-01-01T00:00:00.000Z';
const routes = (): Route[] => routeOrder.map((kind) => ({
  kind, origin: null, latencyMs: null, mode: 'rpc', health: 'unknown', successes: 0, checkedAt: null, lastSuccessAt: null,
}));
function machine(id = 'workstation-alpha'): Environment {
  return { id, name: id, kind: 'desktop', routes: routes(), preferredRoute: null, activeRoute: null,
    enabled: true, localFallback: false, linkOut: 'app', addedAt: date, t3Version: null, switchedAt: 0 };
}
const session = () => ({ token: randomUUID(), scopes: ['orchestration:read', 'orchestration:operate'], expiresAt: Date.now() + 60_000 });

describe('Route selection', () => {
  it('fails over in fixed order and returns only after three consecutive successes and a cooldown', async () => {
    const host = machine();
    const down = new Set<string>();
    const manager = new RouteManager(host, async (r) => { if (down.has(r.kind)) throw new Error(); }, vi.fn());
    for (const kind of routeOrder) {
      await manager.refresh();
      expect(host.activeRoute).toBe(kind);
      if (kind !== 't3_connect') down.add(kind);
    }
    down.delete('local');
    await manager.refresh();
    expect(host.activeRoute).toBe('t3_connect');
    down.add('local');
    await manager.refresh();
    down.clear();
    await manager.refresh();
    await manager.refresh();
    expect(selectRoute(host, host.switchedAt + 16_000)).toBe('t3_connect');
    await manager.refresh();
    expect(selectRoute(host, host.switchedAt + 14_999)).toBe('t3_connect');
    expect(selectRoute(host, host.switchedAt + 15_000)).toBe('local');
    host.preferredRoute = 'tailscale';
    manager.select(true);
    expect(host.activeRoute).toBe('tailscale');
    manager.drop(host.routes[2]);
    expect(host.activeRoute).toBe('local');
    host.preferredRoute = null;
    manager.select(true);
    expect(host.activeRoute).toBe('local');
  });

  it('bounds a hung probe, coalesces refreshes and ignores the result after a socket drop', async () => {
    const host = machine();
    const probe = vi.fn(async (r: Route) => {
      if (r.kind === 'lan') throw new AuthError();
      if (r.kind === 'local') return new Promise<void>(() => {});
    });
    const manager = new RouteManager(host, probe, vi.fn(), 25);
    const check = manager.refresh();
    expect(manager.refresh()).toBe(check);
    manager.drop(host.routes[2]);
    await check;
    expect(host.routes.map((r) => r.health)).toEqual(['offline', 'unauthorized', 'offline', 'healthy']);
    expect(host.activeRoute).toBe('t3_connect');
    expect(host.routes[3].latencyMs).toBeGreaterThanOrEqual(0);
    host.enabled = false;
    manager.select();
    await manager.refresh();
    expect(host.activeRoute).toBeNull();
    expect(probe).toHaveBeenCalledTimes(4);
  });
  it('caps reconnection delays and jitters concurrent retries', () => {
    expect(reconnectDelay(0, () => 0)).toBe(300);
    expect(reconnectDelay(1, () => 0.5)).toBe(700);
    expect(reconnectDelay(80, () => 1)).toBe(30000);
  });
});

describe('Trust boundaries', () => {
  it.each(['file:///etc', 'https://user:pass@workstation.local', 'http://10.0.0.1/path',
    'http://169.254.169.254', 'http://[::1]', 'http://127.0.0.2', 'http://2130706434', 'http://0.0.0.0',
    'http://192.168.0.1:22', 'https://example.invalid', 'https://workstation.local?token=',
    'http://100.100.100.100', 'https://168.63.129.16'])('refuses unsafe targets %s', (url) => {
    expect(() => transport.target(url)).toThrow();
  });
  it('accepts the hosted and app link formats and classifies routes without trusting URL credentials', () => {
    const code = randomUUID();
    const url = 'https://dev-laptop.local:3773';
    const link = 'https://app.t3.codes/pair?host=' + encodeURIComponent(url) + '#token=' + code;
    expect(transport.directTarget({ mode: 'direct', link }).target).toEqual({ origin: url, kind: 'lan' });
    const nested = 't3code://pair?pairingUrl=' + encodeURIComponent(link);
    expect(transport.directTarget({ mode: 'direct', link: nested }).credential === code).toBe(true);
    expect(transport.target('https://100.64.0.10:3373').kind).toBe('tailscale');
    expect(transport.target('https://dev-laptop.example.ts.net').kind).toBe('tailscale');
    expect(() => transport.directTarget({ mode: 'direct', link, code })).toThrow();
    expect(() => transport.target('http://app.t3.codes', 't3_connect')).toThrow();
    expect(() => transport.target('https://app.t3.codes.example.invalid', 't3_connect')).toThrow();
  });

  it('stores a single host with per-origin authenticated ciphertext across restart and wipes all credentials', () => {
    const dbPath = path.join(temporary(), 'inbox.sqlite');
    let db = new DatabaseSync(dbPath);
    const store = new EnvironmentStore(db, dbPath);
    const host = machine();
    host.routes = host.routes.slice(1, 3);
    host.routes[0].origin = 'https://workstation.local';
    host.routes[1].origin = 'https://workstation.example.ts.net';
    const first = session();
    const second = session();
    store.pair(host, 'lan', first);
    host.preferredRoute = host.activeRoute = 'tailscale';
    host.routes[1].latencyMs = 4;
    store.pair(host, 'tailscale', second);
    db.close();
    expect(statSync(dbPath + '.t3-key').mode & 0o777).toBe(0o600);
    for (const auth of [first, second]) expect(readFileSync(dbPath).includes(auth.token)).toBe(false);
    db = new DatabaseSync(dbPath);
    cleanup.push(() => db.close());
    const reopened = new EnvironmentStore(db, dbPath);
    expect(reopened.list()).toEqual([host]);
    expect(reopened.session(host, 'lan').token === first.token).toBe(true);
    expect(reopened.session(host, 'tailscale').token === second.token).toBe(true);
    host.routes[0].origin = 'http://workstation.local';
    expect(() => reopened.session(host, 'lan')).toThrow(AuthError);
    reopened.forget(host.id);
    expect(reopened.list()).toEqual([]);
    expect(db.prepare('SELECT * FROM t3_route_sessions').all()).toEqual([]);
  });

  it('keeps the device grant and account tokens server-side and binds a Connect bootstrap to a selected host', async () => {
    vi.useFakeTimers();
    const login = new ConnectLogin(randomUUID());
    const code = randomUUID(), account = randomUUID(), access = randomUUID(), secret = randomUUID();
    const host = { environmentId: 'dev-laptop', label: 'Dev laptop' };
    vi.spyOn(transport, 'checkedJson').mockResolvedValueOnce({
      device_code: code, user_code: randomUUID(), verification_uri: 'https://app.t3.codes/sign-in', expires_in: 300, interval: 2,
    }).mockResolvedValueOnce({ environments: [{ ...host, credential: secret }] })
      .mockResolvedValueOnce({ access_token: access, token_type: 'DPoP' })
      .mockResolvedValueOnce({ environmentId: host.environmentId, endpoint: { httpBaseUrl: 'https://host.t3.codes' }, credential: secret });
    vi.spyOn(transport, 'requestJson').mockResolvedValueOnce({ status: 400, data: { error: 'slow_down' } })
      .mockResolvedValueOnce({ status: 200, data: { access_token: account } });
    const abort = new AbortController().signal;
    const handle = await login.start(abort);
    expect(await login.poll(handle.flowId, abort)).toEqual({ retryMs: 2000 });
    vi.advanceTimersByTime(2000);
    expect(await login.poll(handle.flowId, abort)).toEqual({ retryMs: 7000 });
    vi.advanceTimersByTime(7000);
    const linked = await login.poll(handle.flowId, abort);
    expect(linked).toEqual({ machines: [host] });
    await expect(login.bootstrap(handle.flowId, 'home-lab', abort)).rejects.toThrow(AuthError);
    const result = await login.bootstrap(handle.flowId, host.environmentId, abort);
    expect(result.target.kind).toBe('t3_connect');
    expect(result.credential === secret).toBe(true);
    for (const value of [secret, code, access, account, result.key]) {
      expect(JSON.stringify([handle, linked]).includes(value)).toBe(false);
    }
    login.finish(handle.flowId);
    await expect(login.poll(handle.flowId, abort)).rejects.toThrow('expired');
  });
});

const ask = { id: 'ask-id', role: 'assistant' as const, updatedAt: date, text: 'NEEDS YOU\nNeeds operator: Pick a colour\nDefault: wait' };
const row: ShellThread = { id: 'same-thread', title: 'Build a layout', status: 'completed', providerInstanceId: 'provider',
  modelSelection: { model: 'model-1' }, updatedAt: date, latestVisibleMessage: ask, createdBy: 'user' };
const catalog = { instanceId: 'provider', driver: 'test', enabled: true, status: 'ready', models: [{ slug: 'model-1', name: 'First' }] };

async function mockServer(id: string) {
  const auth = session();
  const code = randomUUID();
  const tickets = new Set<string>();
  const state = { lastMessage: ask, messages: null as object[] | null, reads: 0, reject: false, sockets: 0, acks: 0,
    pings: 0, answerHeartbeat: true, sent: [] as Record<string, unknown>[],
    /** What a full read says about the thread and its runs, when a test sets them. */
    thread: null as object | null, runs: [] as object[],
    /** Fields the thread list's first snapshot sets on the thread, when a test sets them. */
    shell: null as object | null,
    /** Runs while T3 answers a full read, before the answer goes out. */
    beforeRead: null as (() => void) | null,
    /** What the descriptor advertises, when a test sets it. */
    capabilities: null as Record<string, unknown> | null,
    /** How long the thread list's first snapshot waits before it goes out. */
    shellDelayMs: 0,
    /** The environments this server links to, as `peerLinks.list` reports them. */
    links: [] as Record<string, unknown>[],
    /** Holds every linked-machine answer until it settles, when a test sets it. */
    linksGate: null as Promise<void> | null,
    /** Scopes a pairing code may be exchanged for. */
    grantable: ['orchestration:read', 'orchestration:operate', 'access:read'],
    /** What `peerLinks.pairClient` answers, and the payloads it was asked with. */
    pairClient: null as object | null, pairClientAsked: [] as object[],
    /** Sessions ended through `/api/auth/clients/revoke`. */
    revoked: [] as string[],
    /** Takes every web request and answers none, as T3 does while it hangs. */
    hangs: false,
    /** Every RPC request's tag, in order. */
    calls: [] as string[] };
  const server = createServer(async (req, res) => {
    const respond = (data: unknown, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    if (state.hangs) return;
    if (req.url === '/.well-known/t3/environment') return respond({
      environmentId: id, label: id, platform: { machine: 'desktop' }, orchestrationProtocolVersion: 2,
      ...(state.capabilities ? { capabilities: state.capabilities } : {}),
    });
    if (req.url === '/oauth/token') {
      let body = '';
      for await (const chunk of req) body += chunk;
      const params = new URLSearchParams(body);
      const requested = (params.get('scope') ?? '').split(' ');
      if (params.get('subject_token') === code && requested.includes('orchestration:read') &&
          requested.every((scope) => state.grantable.includes(scope))) {
        auth.scopes = requested;
        return respond({ access_token: auth.token, token_type: 'Bearer', expires_in: 60, scope: auth.scopes.join(' ') });
      }
    }
    if (!state.reject && req.headers.authorization === 'Bearer ' + auth.token) {
      if (req.url === '/api/auth/session') return respond({ authenticated: true, scopes: auth.scopes, token: auth.token, sessionId: 'session-' + auth.scopes.length });
      if (req.url === '/api/auth/clients/revoke' && req.method === 'POST') {
        let body = '';
        for await (const chunk of req) body += chunk;
        state.revoked.push(JSON.parse(body).sessionId);
        return respond({ revoked: true });
      }
      if (req.url === '/api/auth/websocket-ticket/rpc' && req.method === 'POST') {
        const ticket = randomUUID();
        tickets.add(ticket);
        return respond({ ticket, expiresAt: new Date(Date.now() + 60000).toISOString() });
      }
    }
    respond({ error: auth.token }, 401);
  });
  const ws = new WebSocketServer({ server, path: '/ws' });
  let socket: WebSocket;
  const ids = new Map<string, string>();
  function update(tag: string, ...values: object[]) {
    socket.send(JSON.stringify({ _tag: 'Chunk', requestId: ids.get(tag), values }));
  }
  ws.on('connection', (client, req) => {
    const params = new URL(req.url!, 'http://localhost').searchParams;
    if (!tickets.delete(params.get('wsTicket')!) || params.get('clientSurface') !== 'web' ||
        params.get('orchestrationProtocol') !== '2') return client.terminate();
    socket = client;
    state.sockets++;
    client.on('message', (data) => {
      const frame = JSON.parse(data.toString());
      if (frame._tag === 'Ack') { state.acks++; return; }
      if (frame._tag === 'Ping') {
        state.pings++;
        if (state.answerHeartbeat) client.send(JSON.stringify({ _tag: 'Pong' }));
        return;
      }
      if (frame._tag !== 'Request') return;
      state.calls.push(frame.tag);
      if (frame.tag.startsWith('peerLinks.')) {
        const exit = (exit: object) => client.send(JSON.stringify({ _tag: 'Exit', requestId: frame.id, exit }));
        const answer = () => {
          // An older T3 does not know the method, and its answer closes the whole connection.
          if (!state.capabilities?.peerLinks) return client.send(JSON.stringify({ _tag: 'Defect', defect: 'Unknown request tag' }));
          if (frame.tag === 'peerLinks.names') {
            return exit({ _tag: 'Success', value: { links: state.links.map(({ environmentId, label }) => ({ environmentId, label })) } });
          }
          if (frame.tag === 'peerLinks.list' && auth.scopes.includes('access:read')) return exit({ _tag: 'Success', value: { links: state.links } });
          if (frame.tag === 'peerLinks.pairClient' && auth.scopes.includes('access:write') && state.pairClient) {
            state.pairClientAsked.push(frame.payload);
            return exit({ _tag: 'Success', value: state.pairClient });
          }
          return exit({ _tag: 'Failure', cause: { _tag: 'Fail', error: { _tag: 'EnvironmentAuthorizationError' } } });
        };
        // A held answer goes out as T3 had it when the read came in.
        if (!state.linksGate) return answer();
        const gate = state.linksGate;
        const asked = { capabilities: state.capabilities, links: state.links };
        state.linksGate = null;
        void gate.then(() => {
          const now = { capabilities: state.capabilities, links: state.links };
          Object.assign(state, asked);
          answer();
          Object.assign(state, now);
        });
        return;
      }
      const config = { environment: { environmentId: id }, providers: [{ ...catalog, token: auth.token }],
        directEndpoints: [{ kind: 'tailnet', httpBaseUrl: 'https://workstation.example.ts.net' }] };
      ids.set(frame.tag, frame.id);
      if (frame.tag === 'orchestration.subscribeShell') {
        const send = () => update(frame.tag, { kind: 'snapshot', snapshot: { threads: [{ ...row, latestVisibleMessage: null, ...state.shell }] } });
        if (state.shellDelayMs) return void setTimeout(send, state.shellDelayMs);
        return send();
      }
      if (frame.tag === 'subscribeServerConfig') return update(frame.tag, { type: 'snapshot', config });
      if (frame.tag === 'orchestration.subscribeThread') return update(frame.tag,
        { kind: 'snapshot', projection: { messages: [ask], runs: [{ id: 'queued-1', status: 'queued' }] } });
      if (frame.tag === 'orchestration.dispatchCommand') state.sent.push(frame.payload);
      if (frame.tag === 'orchestration.getThreadProjection') {
        state.reads++;
        state.beforeRead?.();
      }
      const value = frame.tag === 'server.getConfig' ? config :
        frame.tag === 'orchestration.getThreadProjection'
          ? { messages: state.messages ?? [state.lastMessage], runtimeRequests: [], runs: state.runs,
            ...(state.thread ? { thread: state.thread } : {}) } : { sequence: 42 };
      client.send(JSON.stringify({ _tag: 'Exit', requestId: frame.id, exit: { _tag: 'Success', value } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  /** Stops this T3: its port no longer answers. */
  const close = async () => {
    for (const client of ws.clients) client.terminate();
    ws.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  cleanup.push(close);
  return { state, code, auth, update, port, origin: 'http://127.0.0.1:' + port, id, drop: () => socket.terminate(), close };
}

/**
 * A history reader that reads T3's tables and finds no rows: it answers the server's check with the
 * check's row, and any other query as the real reader answers an empty one.
 */
const WORKING_READER = `#!/bin/sh
for last; do :; done
case "$last" in
  *"'ok' AS reader"*) printf '[{"reader":"ok","threads":0,"messages":0,"runs":0,"json":1}]' ;;
  *) printf '[]'; exit 1 ;;
esac
`;
/** A history reader that is installed but fails every read. */
const BROKEN_READER = '#!/bin/sh\nexit 1\n';
/** A history reader that answers every query with no rows, so it never shows that it read T3's tables. */
const EMPTY_READER = "#!/bin/sh\nprintf '[]'\nexit 1\n";
/** A history reader that runs each query on the database it is given, read-only, as the real one does. */
const SQL_READER = `#!/usr/bin/env node
process.removeAllListeners('warning');
const args = process.argv.slice(2);
try {
  const { DatabaseSync } = require('node:sqlite');
  const rows = new DatabaseSync(args[args.indexOf('--db') + 1], { readOnly: true }).prepare(args[args.length - 1]).all();
  process.stdout.write(JSON.stringify(rows));
  process.exitCode = rows.length ? 0 : 1;
} catch (error) {
  process.stderr.write('t3-history: SQLite: ' + error.message + '\\n');
  process.exitCode = 2;
}
`;
/** An SQLite database that is not T3's: it opens and answers `SELECT 1`, and holds none of T3's tables. */
function foreignDatabase(file: string) {
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT)');
  db.close();
}

async function fixture(overrides: Partial<RuntimeConfig> = {}) {
  const host = await mockServer('dev-laptop');
  const dir = temporary();
  writeFileSync(path.join(dir, 'environment-id'), host.id);
  writeFileSync(path.join(dir, 'server-runtime.json'), JSON.stringify({ port: host.port }));
  // The reader is configured but not installed. A test that needs it writes this file.
  const reader = path.join(dir, 'bin', 't3-history');
  const { app, store, sync, config, environments } = await createApp({ dbPath: ':memory:', disableTimer: true,
    configOverride: { t3EnvironmentId: host.id, t3DataDir: dir, t3CliBin: 'missing-cli', t3HistoryBin: reader, apiToken: null, ...overrides } });
  cleanup.push(async () => { await app.close(); });
  const call = async (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url = '', payload?: object) => {
    const res = await app.inject({ method, url: '/api/environments' + url, payload });
    for (const secret of [host.code, host.auth.token]) expect(res.body.includes(secret)).toBe(false);
    return { status: res.statusCode, body: res.json() };
  };
  const pair = async () => {
    const res = await call('POST', '/pair', { mode: 'direct', url: host.origin, code: host.code });
    expect(res.status).toBe(200);
    await vi.waitFor(async () => {
      expect((await call('GET')).body.environments[0].status).toBe('online');
      expect((await call('GET', '/feed')).body.cards).toHaveLength(1);
    });
  };
  return { host, dir, reader, call, pair, store, sync, app, config, environments };
}

describe('Setup preview right after pairing', () => {
  it('waits for a machine paired a moment ago and shows its real threads, not the sample', async () => {
    const f = await fixture();
    expect((await f.call('POST', '/pair', { mode: 'direct', url: f.host.origin, code: f.host.code })).status).toBe(200);
    // The machine is still connecting when setup asks: the preview waits for its first thread list.
    const res = await f.app.inject({ method: 'POST', url: '/api/onboarding/scan-preview', payload: { refresh: true } });
    expect(res.statusCode).toBe(200);
    expect(res.json().preview).toMatchObject({ source: 'live', totals: { userThreads: 1 } });
  });

  it('says a machine is still sending its threads when they come after the wait, and shows them once they arrive', async () => {
    const f = await fixture();
    // The machine's first thread list comes after setup's wait for it ends.
    f.host.state.shellDelayMs = 1200;
    vi.spyOn(f.environments, 'settled').mockResolvedValue(undefined);
    expect((await f.call('POST', '/pair', { mode: 'direct', url: f.host.origin, code: f.host.code })).status).toBe(200);
    const scan = async (refresh: boolean) =>
      (await f.app.inject({ method: 'POST', url: '/api/onboarding/scan-preview', payload: { refresh } })).json().preview;
    const waiting = await scan(true);
    expect(waiting).toMatchObject({ source: 'live', connecting: true, totals: { userThreads: 0 } });
    expect(waiting.machines).toMatchObject([{ name: 'dev-laptop', threads: 0, state: 'sending' }]);
    // Nothing kept that answer: once the list arrives, a read that takes a cached answer shows the thread.
    await vi.waitFor(async () => expect(await scan(false)).toMatchObject({ source: 'live', totals: { userThreads: 1 } }), { timeout: 5000 });
    expect((await scan(false)).connecting).toBeUndefined();
  });

  it('says a paired machine turned off in Connections is off, and never shows the sample for it', async () => {
    const f = await fixture();
    await f.pair();
    const scan = async (refresh: boolean) =>
      (await f.app.inject({ method: 'POST', url: '/api/onboarding/scan-preview', payload: { refresh } })).json().preview;
    expect(await scan(false)).toMatchObject({ source: 'live', totals: { userThreads: 1 } });
    expect((await f.call('PATCH', '/' + f.host.id, { enabled: false })).status).toBe(200);
    // An ordinary read first, which must not reuse the scan taken while the machine was on, then a fresh one.
    for (const refresh of [false, true]) {
      const preview = await scan(refresh);
      expect(preview.source, 'refresh ' + refresh).not.toBe('synthetic');
      expect(preview, 'refresh ' + refresh).toMatchObject({ t3Connected: false, clusters: [], totals: { userThreads: 0 } });
      expect(preview.machines, 'refresh ' + refresh).toMatchObject([{ name: 'dev-laptop', threads: 0, state: 'off' }]);
    }
    // The pairing stays stored.
    expect((await f.call('GET')).body.environments).toMatchObject([{ id: f.host.id, enabled: false }]);
  });
});

describe('Authenticated RPC and environment routes', () => {
  it('pairs a second transport with the existing host and switches back only after recovery', async () => {
    const { call, store } = await fixture();
    const info = { environmentId: 'workstation-alpha', label: 'Studio', platform: { machine: 'desktop' } };
    const a = session(), b = session();
    const outages = new Set<string>();
    vi.spyOn(transport, 'describe').mockImplementation(async (target) => {
      if (outages.has(target.kind)) throw new Error();
      return info;
    });
    vi.spyOn(transport, 'exchange').mockResolvedValueOnce(a).mockResolvedValueOnce(b);
    vi.spyOn(transport, 'verifySession').mockImplementation(async (_target, session) => session.scopes);
    vi.spyOn(RpcClient.prototype, 'start').mockImplementation(() => {});
    for (const url of ['https://workstation.local:3773', 'https://dev-laptop.example.ts.net']) {
      expect((await call('POST', '/pair', { mode: 'direct', url, code: randomUUID() })).status).toBe(200);
    }
    const list = (await call('GET')).body;
    expect(list.summary).toMatchObject({ total: 1, links: 2 });
    expect(list.environments[0].activeRoute).toBe('lan');
    const sessions = new EnvironmentStore(store.db, ':memory:');
    expect(sessions.list()).toHaveLength(1);
    expect(store.db.prepare('SELECT kind FROM t3_route_sessions').all()).toHaveLength(2);
    outages.add('lan');
    const refresh = async () => (await call('POST', '/probe-all')).body.environments[0].activeRoute;
    expect(await refresh()).toBe('tailscale');
    outages.clear();
    expect(await refresh()).toBe('tailscale');
    const preferred = await call('PATCH', '/workstation-alpha', { preferredRoute: 'lan' });
    expect(preferred.body.environment.activeRoute).toBe('lan');
    expect(JSON.stringify(preferred.body).includes(a.token)).toBe(false);
    expect(JSON.stringify(preferred.body).includes(b.token)).toBe(false);
  });

  it('detects only the configured server, rejects unsafe pairs and keeps errors private', async () => {
    const { call, host, app } = await fixture();
    expect((await call('POST', '/discover-local')).body.environmentId).toBe(host.id);
    const data = { mode: 'direct', code: host.code };
    for (const url of ['http://169.254.169.254', 'http://127.0.0.1:1700', 'http://user:pw@localhost']) {
      expect((await call('POST', '/pair', { ...data, url })).status).toBe(400);
    }
    expect((await call('POST', '/pair', { ...data, url: host.origin, environmentId: 'another' })).status).toBe(409);
    expect((await call('POST', '/pair', { ...data, url: host.origin, code: randomUUID() })).status).toBe(403);
    expect((await app.inject({ method: 'POST', url: '/api/environments/pair', headers: { origin: 'https://example.invalid' }, payload: data })).statusCode).toBe(403);
    expect((await call('GET')).body.environments).toEqual([]);
  });

  it('loads asks when T3 omits message bodies and rejects a stale answer before writing', async () => {
    const { call, pair, host } = await fixture();
    await pair();
    const data = (await call('GET', '/feed')).body;
    expect(host.state.reads).toBe(1);
    expect(data.cards[0].summary).toBe('Pick a colour');
    host.state.lastMessage = { ...ask, id: 'different-message' };
    const reply = await call('POST', '/' + host.id + '/reply', {
      environmentId: host.id, cardId: data.cards[0].id, threadId: row.id, requestId: randomUUID(), text: 'Blue', confirmed: true,
    });
    expect(reply.status).toBe(409);
    expect(host.state.sent).toHaveLength(0);
    host.state.lastMessage = { ...ask, text: 'DONE', id: 'finished' };
    host.update('orchestration.subscribeShell', { kind: 'thread.updated', thread: { ...row, latestVisibleMessage: null } });
    await vi.waitFor(async () => expect((await call('GET', '/feed')).body.cards).toHaveLength(0));
  });

  it('streams messages, runs, queued work, requests and model changes without a history reader', async () => {
    const { host, call, pair, sync } = await fixture();
    await pair();
    const active = { ...row, status: 'running', activeRunId: 'run-1' };
    host.update('orchestration.subscribeShell', { kind: 'thread.updated', thread: active });
    const feed = async () => (await call('GET', '/feed')).body;
    await vi.waitFor(async () => expect((await feed()).threads[0].queuedRuns).toEqual(['queued-1']));
    expect((await feed()).activeRuns[0]).toMatchObject({ environmentId: host.id, runId: 'run-1' });
    const event = (type: string, payload: object) => ({ kind: 'event', event: { type, payload } });
    host.update('orchestration.subscribeThread',
      event('run.updated', { id: 'run-1', status: 'completed' }),
      event('run.updated', { id: 'queued-1', status: 'cancelled' }),
      event('runtime-request.updated', { kind: 'user_input', id: 'q-1', status: 'pending', createdAt: date }),
      event('message.updated', { ...ask, id: 'new-message', text: 'Follow up' }));
    host.update('subscribeServerConfig', { type: 'providerStatuses', payload: { providers: [{ ...catalog, status: 'busy' }] } });
    await vi.waitFor(async () => expect((await feed()).requests[0]?.id).toBe('q-1'));
    const data = await feed();
    expect(data.activeRuns).toEqual([]);
    expect(data.threads[0].latestMessage.text).toBe('Follow up');
    expect(data.threads[0].queuedRuns).toEqual([]);
    expect(data.providers[0]).toMatchObject({ status: 'busy', environmentId: host.id });
    expect(data.subscriptions[0]).not.toHaveProperty('models');
    expect(data.cards[0].threadLink).toBe('t3-thread://v2/dev-laptop/same-thread');
    expect(sync.buildSnapshot().cards[0].threadId).toBe('@dev-laptop/same-thread');
    expect(JSON.stringify(sync.buildSnapshot()).includes(host.auth.token)).toBe(false);
    expect((await call('GET')).body.environments[0].suggestedRoutes[0].kind).toBe('tailscale');
    expect(host.state.acks).toBeGreaterThanOrEqual(4);
    host.update('orchestration.subscribeShell', { kind: 'thread.removed', threadId: row.id });
    await vi.waitFor(async () => expect((await feed()).threads).toEqual([]));
  });

  it('says that the plan picked for tidying cannot run as soon as T3 sends it, and asks T3 nothing for that', async () => {
    const { app, host, pair, sync } = await fixture();
    await pair();
    const work = { instanceId: 'claudeAgent', driver: 'claudeAgent', displayName: 'Work', enabled: true, status: 'ready', auth: { status: 'authenticated' } };
    const send = (provider: object) => host.update('subscribeServerConfig', { type: 'providerStatuses', payload: { providers: [provider] } });
    const fault = () => sync.buildSnapshot().tidyingFault;
    const pick = { provider: 'claudeAgent', model: 'small-haiku', effort: null, profile: host.id };
    const told = vi.fn();
    sync.subscribe(told);
    expect((await app.inject({ method: 'PATCH', url: '/api/automation/settings', payload: pick })).statusCode).toBe(200);
    // T3 has not named this plan, so an open page hears of it with the pick.
    expect(told).toHaveBeenCalled();
    expect(fault()).toEqual({ plan: null, covered: false });
    send(work);
    await vi.waitFor(() => expect(fault()).toBeUndefined());
    send({ ...work, auth: { status: 'unauthenticated' } });
    await vi.waitFor(() => expect(fault()).toMatchObject({ plan: { displayName: 'Work', quota: { note: 'Signed out in T3' } }, covered: false }));
    const { plans } = (await app.inject({ method: 'GET', url: '/api/plans' })).json();
    expect(plans).toMatchObject([{ displayName: 'Work', quota: { note: 'Signed out in T3' } }]);
    expect(host.state.calls).not.toContain('server.getConfig');
    host.drop();
    await vi.waitFor(() => expect(fault()).toBeUndefined());
  });

  it('verifies access without writes, routes only a confirmed owned card and never replays a write after reconnect', async () => {
    const { call, pair, host } = await fixture();
    await pair();
    expect((await call('POST', '/' + host.id + '/test-dispatch')).body.canDispatch).toBe(true);
    expect(host.state.sent).toHaveLength(0);
    const path = '/' + host.id + '/reply';
    const card = (await call('GET', '/feed')).body.cards[0];
    const input = { environmentId: host.id, cardId: card.id, threadId: row.id, requestId: randomUUID(), text: 'Use blue', confirmed: true };
    expect((await call('POST', path, { ...input, confirmed: false })).status).toBe(400);
    expect((await call('POST', path, { ...input, environmentId: 'other' })).status).toBe(409);
    expect((await call('POST', path, { ...input, cardId: 'stale' })).status).toBe(409);
    const sent = await call('POST', path, input);
    expect(sent).toMatchObject({ status: 200, body: { ok: true } });
    // The same request again is the same reply: it was sent, and it is not sent a second time.
    expect(await call('POST', path, input)).toMatchObject({ status: 200, body: { ok: true, messageId: sent.body.messageId } });
    // A different request ID cannot answer the same ask twice: the reply closed it.
    expect((await call('POST', path, { ...input, requestId: randomUUID() })).status).toBe(409);
    expect((await call('GET', '/feed')).body.cards).toEqual([]);
    expect(host.state.sent[0]).toMatchObject({
      type: 'message.dispatch', createdBy: 'user', creationSource: 'web', messageId: sent.body.messageId,
      text: input.text, threadId: row.id, dispatchMode: { type: 'start_immediately' },
    });
    host.drop();
    await vi.waitFor(async () => expect((await call('GET')).body.environments[0].status).toBe('degraded'));
    await vi.waitFor(() => expect(host.state.sockets).toBe(2), { timeout: 2000 });
    expect(host.state.sent).toHaveLength(1);
  });

  it('pins and disables, probes all, emits one sign-in card on expiry, and forgets the host', async () => {
    const { call, pair, host, store } = await fixture();
    await pair();
    const path = '/' + host.id;
    expect((await call('PATCH', path, { preferredRoute: 'lan' })).status).toBe(400);
    const updated = await call('PATCH', path, { name: 'Studio', preferredRoute: 'local', linkOut: 'web' });
    expect(updated.body.environment).toMatchObject({ name: 'Studio', preferredRoute: 'local', linkOut: 'web' });
    await call('PATCH', path, { enabled: false, preferredRoute: null });
    expect((await call('GET', '/feed')).body.threads).toHaveLength(0);
    expect((await call('POST', path + '/test-dispatch')).status).toBe(503);
    await call('PATCH', path, { enabled: true });
    await vi.waitFor(() => expect(host.state.sockets).toBe(2));
    host.state.reject = true;
    await call('POST', path + '/probe');
    const all = (await call('POST', '/probe-all')).body;
    expect(all.environments[0].status).toBe('sign_in');
    const feed = (await call('GET', '/feed')).body;
    expect(feed.cards.filter((c: { kind: string }) => c.kind === 'auth_grant')).toHaveLength(1);
    expect(feed.cards.find((c: { threadId: string }) => c.threadId).stale).toBe(true);
    expect((await call('DELETE', path)).status).toBe(200);
    expect((await call('GET')).body.summary.total).toBe(0);
    expect(store.db.prepare('SELECT * FROM t3_route_sessions').all()).toHaveLength(0);
  });

  it('counts this device\'s T3 as connected while it is offline, and not once it is turned off or refused', async () => {
    const { app, call, pair, host, environments } = await fixture();
    const why = async () =>
      (await app.inject({ method: 'POST', url: '/api/onboarding/scan-preview', payload: { refresh: true } })).json().preview.maintenance.notes;
    expect(environments.localConnected()).toBe(false);
    await pair();
    expect(environments.localConnected()).toBe(true);
    await call('PATCH', '/' + host.id, { enabled: false });
    expect(environments.localConnected()).toBe(false);
    expect(await why()).toEqual([T3_NOT_CONNECTED.none]);
    await call('PATCH', '/' + host.id, { enabled: true });
    const status = async () => (await call('GET')).body.environments[0].status;
    await vi.waitFor(async () => expect(await status()).toBe('online'));
    vi.spyOn(environments, 'localProviderLimits').mockResolvedValue(null);
    host.drop();
    await vi.waitFor(async () => expect(await status()).not.toBe('online'));
    expect(environments.localConnected()).toBe(true);
    expect(await why()).toEqual([T3_NO_ANSWER.none]);
    host.state.reject = true;
    await call('POST', '/probe-all');
    expect(await status()).toBe('sign_in');
    expect(environments.localConnected()).toBe(false);
  });

  it('reconnects with a fresh ticket when the host stops answering heartbeats', async () => {
    const host = await mockServer('home-lab');
    host.state.answerHeartbeat = false;
    const client = new RpcClient({ session: host.auth, environmentId: host.id,
      target: transport.target(host.origin, 'local'), heartbeatMs: 35, accepts: () => true, onEvent: vi.fn(), onChange: vi.fn() });
    cleanup.push(() => client.stop());
    client.start();
    await vi.waitFor(() => expect(host.state.sockets).toBeGreaterThan(1), { timeout: 2500 });
    expect(host.state.pings).toBeGreaterThan(0);
  });

  it('detects a legacy projection without scanning for other T3 installations', async () => {
    const { call, dir, reader } = await fixture();
    writeFileSync(path.join(dir, 'server-runtime.json'), '{}');
    expect((await call('POST', '/discover-local')).status).toBe(404);
    writeFileSync(path.join(dir, 'statev2.sqlite'), '');
    // T3's database alone is not readable history: without the reader nothing would read it.
    expect((await call('POST', '/discover-local')).status).toBe(404);
    expect((await call('POST', '/pair', { mode: 'local' })).status).toBe(404);
    expect((await call('GET')).body.environments).toEqual([]);
    // A reader that is installed but fails every read is not readable history either.
    mkdirSync(path.dirname(reader), { recursive: true });
    writeFileSync(reader, BROKEN_READER, { mode: 0o755 });
    expect((await call('POST', '/discover-local')).status).toBe(404);
    expect((await call('POST', '/pair', { mode: 'local', compatibility: true })).status).toBe(404);
    expect((await call('GET')).body.environments).toEqual([]);
    // Nor is one that answers every query with no rows, so it never shows it read T3's tables.
    writeFileSync(reader, EMPTY_READER, { mode: 0o755 });
    expect((await call('POST', '/discover-local')).status).toBe(404);
    expect((await call('POST', '/pair', { mode: 'local', compatibility: true })).status).toBe(404);
    expect((await call('GET')).body.environments).toEqual([]);
    writeFileSync(reader, WORKING_READER, { mode: 0o755 });
    expect((await call('POST', '/discover-local')).body.mode).toBe('compatibility');
    expect((await call('POST', '/pair', { mode: 'local' })).body.environment.status).toBe('compatibility');
  });
});

it('upgrades local cards in place, routes identical thread IDs separately and tolerates one offline host', async () => {
  const first = await mockServer('dev-laptop');
  const second = await mockServer('workstation-alpha');
  const dir = temporary();
  const dbPath = path.join(dir, 'inbox.sqlite');
  const db = new DatabaseSync(dbPath);
  const saved = new EnvironmentStore(db, dbPath);
  for (const host of [first, second]) {
    const env = machine(host.id);
    env.routes = [{ ...routes()[0], origin: host.origin }];
    saved.pair(env, 'local', host.auth);
  }
  db.close();
  const { app, sync, store } = await createApp({ dbPath, disableTimer: true,
    configOverride: { t3EnvironmentId: first.id, t3DataDir: dir, t3CliBin: 'missing-cli', t3HistoryBin: 'missing-reader', apiToken: null } });
  cleanup.push(async () => { await app.close(); });
  const feed = async () => (await app.inject({ method: 'GET', url: '/api/environments/feed' })).json();
  await vi.waitFor(async () => expect((await feed()).cards).toHaveLength(2), { timeout: 2500 });
  const data = await feed();
  expect(data.providers).toHaveLength(2);
  const firstCard = data.cards.find((c: EnvironmentCard) => c.environmentId === first.id);
  const secondCard = data.cards.find((c: EnvironmentCard) => c.environmentId === second.id);
  expect(firstCard.id).not.toBe(secondCard.id);
  const legacy = store.upsertCard({ ...firstCard, id: 'existing', fingerprint: 'existing', threadId: row.id, metadata: {} });
  const snapshot = sync.buildSnapshot();
  expect(snapshot.cards).toHaveLength(2);
  expect(snapshot.cards.find((c) => c.id === legacy.card.id)).toMatchObject({
    environmentId: first.id, threadId: row.id, threadLink: 't3-thread://v2/dev-laptop/same-thread',
  });
  expect(snapshot.workstreams.map((w) => w.threadLink)).toContain('t3-thread://v2/workstation-alpha/same-thread');
  first.state.reject = true;
  await app.inject({ method: 'POST', url: '/api/environments/probe-all' });
  const before = await feed();
  expect(before.environments.find((e: EnvironmentCard) => e.environmentId === first.id).status).toBe('sign_in');
  expect(before.environments.find((e: EnvironmentCard) => e.environmentId === second.id).status).toBe('online');
  const reply = (cardId: string) => app.inject({ method: 'POST', url: '/api/environments/' + second.id + '/reply',
    payload: { cardId, environmentId: second.id, threadId: row.id, requestId: randomUUID(), text: 'Use blue', confirmed: true } });
  expect((await reply(firstCard.id)).statusCode).toBe(409);
  expect((await reply(secondCard.id)).statusCode).toBe(200);
  expect(first.state.sent).toEqual([]);
  expect(second.state.sent).toHaveLength(1);
  expect(store.getCardById(legacy.card.id)?.status).toBe('open');
});

it('hides a context on every paired machine while their feeds keep running, and restores it at once', async () => {
  const local = await mockServer('dev-laptop');
  const other = await mockServer('workstation-alpha');
  const dir = temporary();
  const dbPath = path.join(dir, 'inbox.sqlite');
  const db = new DatabaseSync(dbPath);
  const saved = new EnvironmentStore(db, dbPath);
  for (const host of [local, other]) {
    const env = machine(host.id);
    env.routes = [{ ...routes()[0], origin: host.origin }];
    saved.pair(env, 'local', host.auth);
  }
  db.close();
  const workspace = (id: string, title: string) => ({
    id, label: id, threadTitlePatterns: [title], commsFilePatterns: [], trackerSources: [],
  });
  const { app, sync, store } = await createApp({ dbPath, disableTimer: true, configOverride: {
    t3EnvironmentId: local.id, t3DataDir: dir, t3CliBin: 'missing-cli', t3HistoryBin: 'missing-reader', apiToken: null,
    workspaces: [workspace('alpha', 'layout'), workspace('beta', 'rollout')],
  } });
  cleanup.push(async () => { await app.close(); });
  const feed = async () => (await app.inject('/api/environments/feed')).json();
  const setHidden = async (hidden: boolean) => {
    const res = await app.inject({ method: 'PATCH', url: '/api/settings/contexts', payload: { contextId: 'beta', hidden } });
    expect(res.statusCode).toBe(200);
    // Other clients read the same state from the settings route and from the next snapshot.
    expect((await app.inject('/api/settings/contexts')).json().contexts).toEqual(res.json().contexts);
    return res.json().snapshot as DashboardSnapshot;
  };
  const shown = (snapshot: DashboardSnapshot) => ({
    cards: snapshot.cards.map((c) => c.threadId).sort(),
    threads: snapshot.workstreams.map((w) => w.threadId).sort(),
    needsYou: snapshot.counts.needsYou,
    waiting: snapshot.contextVisibility?.contexts.map((v) => v.activeItemCount),
  });

  // Every machine has a thread of each context that waits on an answer.
  const rollout = { ...row, id: 'rollout', title: 'Plan the rollout' };
  await vi.waitFor(async () => expect((await feed()).cards).toHaveLength(2), { timeout: 2500 });
  for (const host of [local, other]) host.update('orchestration.subscribeShell', { kind: 'thread.updated', thread: rollout });
  await vi.waitFor(async () => expect((await feed()).cards).toHaveLength(4));
  // The store has read this device's threads too.
  const cards: InboxCard[] = (await feed()).cards;
  for (const id of [row.id, rollout.id]) {
    const live = cards.find((c) => c.threadId === `@${local.id}/${id}`)!;
    store.upsertCard({ ...live, id, fingerprint: id, threadId: id, metadata: {} });
  }
  const everything = {
    cards: ['@workstation-alpha/rollout', '@workstation-alpha/same-thread', 'rollout', 'same-thread'],
    threads: ['@dev-laptop/rollout', '@dev-laptop/same-thread', '@workstation-alpha/rollout', '@workstation-alpha/same-thread'],
    needsYou: 4,
    waiting: [2, 2],
  };
  expect(shown(sync.buildSnapshot())).toEqual(everything);

  expect(shown(await setHidden(true))).toEqual({
    cards: ['@workstation-alpha/same-thread', 'same-thread'],
    threads: ['@dev-laptop/same-thread', '@workstation-alpha/same-thread'],
    needsYou: 2,
    // Settings still says how much it holds.
    waiting: [2, 2],
  });

  // Work that arrives in the meantime is collected, and stays out of view.
  other.update('orchestration.subscribeShell', { kind: 'thread.updated', thread: {
    ...rollout, id: 'rollout-2', status: 'running', activeRunId: 'run-1',
  } });
  await vi.waitFor(() => expect(sync.buildSnapshot({ includeHidden: true }).counts.needsYou).toBe(5));
  const hidden = sync.buildSnapshot();
  expect(shown(hidden)).toMatchObject({ needsYou: 2, waiting: [2, 3] });
  expect(JSON.stringify([hidden.cards, hidden.workstreams, hidden.activeRunsByThread])).not.toContain('rollout');
  expect(shown(sync.buildSnapshot({ includeHidden: true })).needsYou).toBe(5);
  // The raw machine feed keeps the hidden context out too: no card, thread, run, request or deep
  // link, and no copy of an ask this device's own store already holds.
  const raw = await feed();
  expect(JSON.stringify(raw)).not.toContain('rollout');
  expect(raw.cards.map((c: InboxCard) => c.threadId)).toEqual(['@workstation-alpha/same-thread']);
  expect(raw.activeRuns).toEqual([]);

  // A machine to pair again holds up every context, so its card shows wherever it was filed.
  other.state.reject = true;
  await app.inject({ method: 'POST', url: '/api/environments/probe-all' });
  expect((await feed()).cards.find((c: InboxCard) => c.kind === 'auth_grant')).toMatchObject({ workspace: 'alpha' });
  expect(sync.buildSnapshot().cards.filter((c) => c.kind === 'auth_grant')).toMatchObject([
    { title: 'Pair workstation-alpha again', workspace: 'alpha' },
  ]);

  const restored = await setHidden(false);
  expect(shown(restored)).toMatchObject({ needsYou: 6, waiting: [2, 3] });
  expect(restored.activeRunsByThread).toHaveProperty(['@workstation-alpha/rollout-2']);
});

type EnvironmentCard = { environmentId: string };

describe('Paired-machine asks are stored and reconciled', () => {
  const at = (minutes: number) => new Date(Date.parse(date) + minutes * 60_000).toISOString();
  const said = (id: string, role: 'user' | 'assistant', text: string, minutes: number, createdBy: string = role) =>
    ({ id, role, text, updatedAt: at(minutes), createdAt: at(minutes), createdBy: createdBy === 'assistant' ? 'agent' : createdBy });
  const askCardId = (ask: string) => '@dev-laptop/same-thread/' + ask;
  const shown = (snapshot: DashboardSnapshot) => snapshot.cards.map((c) => c.id).sort();
  const shell = (thread: object) => ({ kind: 'thread.updated', thread: { ...row, latestVisibleMessage: null, ...thread } });

  /** This device paired with itself: its store also holds a card for the stream's ask. */
  async function selfPaired() {
    const f = await fixture();
    await f.pair();
    const live: InboxCard = (await f.call('GET', '/feed')).body.cards[0];
    expect(live.id).toBe(askCardId('ask-id'));
    const keep = (id: string, overrides: Partial<InboxCard> = {}) => f.store.upsertCard({
      ...live, id, fingerprint: id, threadId: row.id, metadata: {}, askMessageId: 'ask-id', ...overrides,
    }).card;
    const reply = (cardId: string) => f.call('POST', '/' + f.host.id + '/reply', {
      environmentId: f.host.id, cardId, threadId: row.id, requestId: randomUUID(), text: 'Use blue', confirmed: true,
    });
    return { ...f, live, keep, reply };
  }

  it('keeps a snoozed, done or hidden local card from coming back as an open duplicate, past the snapshot limit', async () => {
    const { sync, store, keep, reply, host, call } = await selfPaired();
    // Before this device's store has read the ask, the stream's card is the only one.
    expect(shown(sync.buildSnapshot())).toEqual([askCardId('ask-id')]);
    const local = keep('local-ask');
    for (const [status, opts] of [
      ['snoozed', { snoozedUntil: at(60 * 24 * 365 * 10) }], ['done', { resolutionNote: 'manual_done' }],
      ['hidden', { resolutionNote: 'suppressed_by_rule' }],
    ] as const) {
      store.updateCardStatus(local.id, status, opts);
      const snapshot = sync.buildSnapshot();
      expect(snapshot.cards.filter((c) => c.status === 'open')).toEqual([]);
      expect(snapshot.counts.needsYou).toBe(0);
      // The machine's own feed leaves it out too, so no client shows it as open.
      expect((await call('GET', '/feed')).body.cards).toEqual([]);
      expect((await reply(askCardId('ask-id'))).status).toBe(409);
    }
    // Seventy newer resolved cards push the local one past the snapshot's 60-row archive.
    store.updateCardStatus(local.id, 'done', { resolutionNote: 'manual_done' });
    for (let i = 0; i < 70; i++) {
      store.upsertCard({ ...local, id: 'other-' + i, fingerprint: 'other-' + i, threadId: 'other-' + i, askMessageId: 'm-' + i,
        status: 'done', resolvedAt: at(5), resolutionNote: 'manual_done' });
    }
    const snapshot = sync.buildSnapshot();
    expect(snapshot.cards.some((c) => c.id === local.id)).toBe(false);
    expect(snapshot.cards.filter((c) => c.status === 'open')).toEqual([]);
    expect(host.state.sent).toEqual([]);
  });

  it('lets setup preview the paired machine\'s threads on a host without t3-history', async () => {
    const { app, pair, host } = await fixture();
    const scan = async () => (await app.inject({ method: 'POST', url: '/api/onboarding/scan-preview', payload: { refresh: true } })).json().preview;
    expect(await scan()).toMatchObject({ source: 'synthetic', t3Connected: false });
    await pair();
    const preview = await scan();
    expect(preview).toMatchObject({ source: 'live', t3Connected: true, totals: { userThreads: 1 } });
    expect(preview.clusters).toMatchObject([{ label: host.id, threadCount: 1 }]);
  });

  it('shows and accepts a reply to a newer ask on a thread whose older ask this device\'s store holds', async () => {
    const { sync, store, keep, reply, host, call } = await selfPaired();
    const older = keep('local-q1');
    const q2 = said('q2', 'assistant', 'NEEDS YOU\nNeeds operator: Pick a size\nDefault: medium', 5);
    host.update('orchestration.subscribeShell', shell({ latestVisibleMessage: q2, updatedAt: at(5) }));
    await vi.waitFor(async () => expect((await call('GET', '/feed')).body.cards.map((c: InboxCard) => c.id)).toEqual([askCardId('q2')]));
    const snapshot = sync.buildSnapshot();
    // The history reader is away, so the link itself closes the card of the ask that the newer one replaced.
    expect(shown(snapshot)).toEqual([older.id, askCardId('q2')].sort());
    expect(store.getCardById(older.id)).toMatchObject({ status: 'done', resolutionNote: 'superseded_in_t3' });
    expect(snapshot.counts.needsYou).toBe(1);
    host.state.messages = [ask, q2];
    expect((await reply(askCardId('ask-id'))).status).toBe(409);
    expect((await reply(askCardId('q2'))).status).toBe(200);
    expect(host.state.sent).toHaveLength(1);
  });

  it('keeps an unanswered ask through progress messages and a reconnect, and closes it on a real answer', async () => {
    const { host, call, reply, sync } = await selfPaired();
    const progress = said('progress-1', 'assistant', 'Still checking the colour tokens.', 2);
    host.update('orchestration.subscribeShell', shell({ latestVisibleMessage: progress, updatedAt: at(2) }));
    await vi.waitFor(async () => expect((await call('GET', '/feed')).body.threads[0].latestMessage.id).toBe('progress-1'));
    expect((await call('GET', '/feed')).body.cards.map((c: InboxCard) => c.id)).toEqual([askCardId('ask-id')]);
    // The socket drops and comes back. The thread list carries no bodies, and the window holds both messages.
    host.state.messages = [ask, progress];
    host.drop();
    await vi.waitFor(() => expect(host.state.sockets).toBe(2), { timeout: 2500 });
    await vi.waitFor(async () => expect((await call('GET')).body.environments[0].status).toBe('online'));
    await vi.waitFor(() => expect(host.state.reads).toBeGreaterThanOrEqual(2));
    expect((await call('GET', '/feed')).body.cards.map((c: InboxCard) => c.id)).toEqual([askCardId('ask-id')]);
    expect(sync.buildSnapshot().counts.needsYou).toBe(1);
    // An agent's own user-role message is not an answer either.
    const nudge = said('nudge', 'user', 'Continue.', 3, 'agent');
    host.update('orchestration.subscribeShell', shell({ latestVisibleMessage: nudge, updatedAt: at(3) }));
    await vi.waitFor(async () => expect((await call('GET', '/feed')).body.threads[0].latestMessage.id).toBe('nudge'));
    expect((await call('GET', '/feed')).body.cards).toHaveLength(1);
    // The ask can still be answered from the inbox.
    host.state.messages = [ask, progress, nudge];
    expect((await reply(askCardId('ask-id'))).status).toBe(200);
    expect((await call('GET', '/feed')).body.cards).toEqual([]);
  });

  it('closes an ask when a person answers in T3 or a later closing block replaces it', async () => {
    const { host, call } = await selfPaired();
    const answer = said('answer', 'user', 'Blue, please.', 4);
    host.update('orchestration.subscribeShell', shell({ latestVisibleMessage: answer, updatedAt: at(4) }));
    await vi.waitFor(async () => expect((await call('GET', '/feed')).body.cards).toEqual([]));
    const next = said('next', 'assistant', 'NEEDS YOU\nNeeds operator: Pick a font\nDefault: wait', 6);
    host.update('orchestration.subscribeShell', shell({ latestVisibleMessage: next, updatedAt: at(6) }));
    await vi.waitFor(async () => expect((await call('GET', '/feed')).body.cards.map((c: InboxCard) => c.id)).toEqual([askCardId('next')]));
    const done = said('done', 'assistant', 'DONE\nNeeds operator: nothing\nDefault: none', 8);
    host.update('orchestration.subscribeShell', shell({ latestVisibleMessage: done, updatedAt: at(8) }));
    await vi.waitFor(async () => expect((await call('GET', '/feed')).body.cards).toEqual([]));
  });

  it('keeps agent-made, forked, delegated and subagent threads out of the inbox', async () => {
    const { host, call } = await fixture();
    const children = [
      { id: 'agent-made', createdBy: 'agent' },
      { id: 'forked', lineage: { parentThreadId: row.id, relationshipToParent: 'fork', rootThreadId: row.id } },
      { id: 'subagent', lineage: { parentThreadId: null, relationshipToParent: 'subagent', rootThreadId: row.id } },
      { id: 'child', parentThreadId: row.id },
      { id: 'delegated', delegatedFrom: { threadId: row.id } },
      { id: 'thread:subagent:worker' },
      { id: 'thread:delegated-task:task' },
    ];
    const res = await call('POST', '/pair', { mode: 'direct', url: host.origin, code: host.code });
    expect(res.status).toBe(200);
    await vi.waitFor(async () => expect((await call('GET', '/feed')).body.cards).toHaveLength(1));
    for (const child of children) host.update('orchestration.subscribeShell', { kind: 'thread.updated', thread: { ...row, ...child } });
    await new Promise((resolve) => setTimeout(resolve, 150));
    const feed = (await call('GET', '/feed')).body;
    expect(feed.threads.map((t: { threadId: string }) => t.threadId)).toEqual([row.id]);
    expect(feed.cards.map((c: InboxCard) => c.id)).toEqual([askCardId('ask-id')]);
  });

  it('keeps a newer ask open when a delayed read still holds only the older one', async () => {
    const { host, call, reply } = await selfPaired();
    const ids = async () => (await call('GET', '/feed')).body.cards.map((c: InboxCard) => c.id);
    // The thread starts a run, so its own stream opens. Its first answer holds only the first ask.
    host.update('orchestration.subscribeShell', shell({ status: 'running', activeRunId: 'run-1', updatedAt: at(1) }));
    await new Promise((resolve) => setTimeout(resolve, 100));
    const q2 = said('q2', 'assistant', 'NEEDS YOU\nNeeds operator: Pick a size\nDefault: medium', 5);
    host.update('orchestration.subscribeThread', { kind: 'event', event: { type: 'message.updated', payload: q2 } });
    await vi.waitFor(async () => expect(await ids()).toEqual([askCardId('q2')]));
    // A read T3 answered before q2 arrives late, holding only the first ask. It closes nothing.
    host.update('orchestration.subscribeThread', { kind: 'snapshot', projection: { messages: [ask], runs: [] } });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(await ids()).toEqual([askCardId('q2')]);
    // A full read that holds q2 keeps it, and it can still be answered.
    host.update('orchestration.subscribeThread', { kind: 'snapshot', projection: { messages: [ask, q2], runs: [] } });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(await ids()).toEqual([askCardId('q2')]);
    host.state.messages = [ask, q2];
    expect((await reply(askCardId('q2'))).status).toBe(200);
  });

  it('opens an ask again when a full read from T3 still waits on it after it was closed by inference', async () => {
    const { host, call, store } = await selfPaired();
    const ids = async () => (await call('GET', '/feed')).body.cards.map((c: InboxCard) => c.id);
    // An earlier build closed the ask on a partial read.
    store.db.prepare(`UPDATE environment_asks SET status = 'done', resolution_note = 'superseded_in_t3', resolved_at = ?
      WHERE id = ?`).run(at(1), askCardId('ask-id'));
    // Its card closes with the next news of the machine.
    host.update('orchestration.subscribeShell', shell({ latestVisibleMessage: ask, updatedAt: at(0) }));
    await vi.waitFor(async () => expect(await ids()).toEqual([]));
    // T3's own read still ends on that ask, with nothing after it.
    host.update('orchestration.subscribeShell', shell({ status: 'running', activeRunId: 'run-1', updatedAt: at(1) }));
    await vi.waitFor(async () => expect(await ids()).toEqual([askCardId('ask-id')]));
    // An ask answered from the inbox never opens again, whatever a read says.
    store.db.prepare(`UPDATE environment_asks SET status = 'done', resolution_note = 'answered_in_dusk' WHERE id = ?`)
      .run(askCardId('ask-id'));
    host.update('orchestration.subscribeThread', { kind: 'snapshot', projection: { messages: [ask], runs: [] } });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(await ids()).toEqual([]);
  });

  it('files a failed run under the same card as this device\'s reader, so a closed one stays closed and silent', async () => {
    const { OnboardingAwarePushService } = await import('../onboarding/apply.js');
    const notified = vi.spyOn(OnboardingAwarePushService.prototype, 'notifyForCard').mockResolvedValue(false);
    const { host, call, keep, store, sync } = await selfPaired();
    const report = said('failed-report', 'assistant', 'FAILED\nNeeds operator: Check the build\nDefault: retry', 3);
    // This device's reader filed the agent's FAILED report, and the operator closed it.
    const local = keep('local-failed', { kind: 'failed_run', askMessageId: 'failed-report', summary: 'Check the build', askCreatedAt: at(3) });
    store.updateCardStatus(local.id, 'done', { resolutionNote: 'manual_done' });
    notified.mockClear();
    host.update('orchestration.subscribeShell', shell({
      status: 'failed', latestVisibleMessage: report, updatedAt: at(3), latestRunId: 'run-1', latestRunStartedAt: at(2),
    }));
    await vi.waitFor(async () => expect((await call('GET', '/feed')).body.threads[0].latestMessage.id).toBe('failed-report'));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect((await call('GET', '/feed')).body.cards).toEqual([]);
    // The snapshot keeps the closed local card in its archive, and adds no open one beside it.
    expect(sync.buildSnapshot().cards.filter((c) => c.kind === 'failed_run').map((c) => [c.id, c.status]))
      .toEqual([[local.id, 'done']]);
    // Nothing alerted when the stream filed it, and the sync's alert pass finds nothing to push.
    expect(notified.mock.calls.filter(([card]) => card.kind === 'failed_run')).toEqual([]);
    expect(store.listCards('open')).toEqual([]);
  });

  it('keeps an unanswered ask and its hidden context count through more progress than one window holds', async () => {
    const host = await mockServer('workstation-alpha');
    const dir = temporary();
    const dbPath = path.join(dir, 'inbox.sqlite');
    const db = new DatabaseSync(dbPath);
    const env = machine(host.id);
    env.routes = [{ ...routes()[0], origin: host.origin }];
    new EnvironmentStore(db, dbPath).pair(env, 'local', host.auth);
    db.close();
    const workspace = (id: string, title: string) => ({ id, label: id, threadTitlePatterns: [title], commsFilePatterns: [], trackerSources: [] });
    const { app, sync } = await createApp({ dbPath, disableTimer: true, configOverride: {
      t3EnvironmentId: 'this-device', t3DataDir: dir, t3CliBin: 'missing-cli', t3HistoryBin: 'missing-reader', apiToken: null,
      workspaces: [workspace('alpha', 'layout'), workspace('beta', 'rollout')],
    } });
    cleanup.push(async () => { await app.close(); });
    const id = '@workstation-alpha/same-thread/ask-id';
    const feed = async () => (await app.inject('/api/environments/feed')).json();
    const waiting = () => sync.buildSnapshot().contextVisibility?.contexts.find((c) => c.contextId === 'alpha')?.activeItemCount;
    await vi.waitFor(async () => expect((await feed()).cards.map((c: InboxCard) => c.id)).toEqual([id]), { timeout: 2500 });
    expect((await app.inject({ method: 'PATCH', url: '/api/settings/contexts', payload: { contextId: 'alpha', hidden: true } })).statusCode).toBe(200);
    expect(waiting()).toBe(1);
    // More progress than one window of messages holds pushes the ask out of what this inbox keeps.
    const progress = Array.from({ length: 205 }, (_, i) => ({
      id: 'progress-' + i, role: 'assistant' as const, text: 'Still working, step ' + i,
      updatedAt: new Date(Date.parse(date) + (i + 1) * 1000).toISOString(),
    }));
    // A thread of a shown context comes last in the same frame, so once it shows, all of it was read.
    const rollout = { ...row, id: 'rollout', title: 'Plan the rollout',
      latestVisibleMessage: { id: 'rollout-1', role: 'assistant' as const, text: 'Working', updatedAt: progress.at(-1)!.updatedAt } };
    host.update('orchestration.subscribeShell', ...progress.map((message) => ({
      kind: 'thread.updated', thread: { ...row, latestVisibleMessage: message, updatedAt: message.updatedAt },
    })), { kind: 'thread.updated', thread: rollout });
    await vi.waitFor(async () => expect((await feed()).threads.map((t: { threadId: string }) => t.threadId)).toContain('rollout'),
      { timeout: 2500 });
    const asks = () => sync.buildSnapshot({ includeHidden: true }).cards
      .filter((c) => c.threadId === '@workstation-alpha/same-thread').map((c) => c.id);
    expect(asks()).toEqual([id]);
    expect(waiting()).toBe(1);
    // After a reconnect the read holds only the latest window. The ask is older than all of it, not gone.
    host.state.messages = [ask, ...progress];
    host.drop();
    await vi.waitFor(() => expect(host.state.sockets).toBe(2), { timeout: 2500 });
    await vi.waitFor(() => expect(host.state.reads).toBeGreaterThanOrEqual(2), { timeout: 2500 });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(asks()).toEqual([id]);
    expect(waiting()).toBe(1);
    // T3 sent every message, so the ask is still the one to answer and a reply to it goes out.
    const reply = await app.inject({ method: 'POST', url: '/api/environments/' + host.id + '/reply', payload: {
      environmentId: host.id, cardId: id, threadId: row.id, requestId: randomUUID(), text: 'Use blue', confirmed: true,
    } });
    expect(reply.statusCode).toBe(200);
    expect(host.state.sent).toHaveLength(1);
  }, 15_000);

  it('sends no live update for a removed thread of a hidden context or one the inbox never held', async () => {
    const host = await mockServer('workstation-alpha');
    const dir = temporary();
    const dbPath = path.join(dir, 'inbox.sqlite');
    const db = new DatabaseSync(dbPath);
    const env = machine(host.id);
    env.routes = [{ ...routes()[0], origin: host.origin }];
    new EnvironmentStore(db, dbPath).pair(env, 'local', host.auth);
    db.close();
    const workspace = (id: string, title: string) => ({ id, label: id, threadTitlePatterns: [title], commsFilePatterns: [], trackerSources: [] });
    const { app, sync } = await createApp({ dbPath, disableTimer: true, configOverride: {
      t3EnvironmentId: 'this-device', t3DataDir: dir, t3CliBin: 'missing-cli', t3HistoryBin: 'missing-reader', apiToken: null,
      workspaces: [workspace('alpha', 'layout'), workspace('beta', 'rollout')],
    } });
    cleanup.push(async () => { await app.close(); });
    // A live stream is open, so the machine's news is passed on.
    await app.listen({ port: 0, host: '127.0.0.1' });
    const { port } = app.server.address() as AddressInfo;
    const abort = new AbortController();
    cleanup.push(() => abort.abort());
    const stream = await fetch(`http://127.0.0.1:${port}/api/events`, { signal: abort.signal });
    await stream.body!.getReader().read();
    const events: string[][] = [];
    cleanup.push(sync.subscribeTimeline((event) => events.push(event.threadIds)));
    const feed = async () => (await app.inject('/api/environments/feed')).json();
    await vi.waitFor(async () => expect((await feed()).cards).toHaveLength(1), { timeout: 2500 });
    host.update('orchestration.subscribeShell', { kind: 'thread.updated', thread: { ...row, id: 'rollout', title: 'Plan the rollout' } });
    await vi.waitFor(() => expect(events.flat()).toContain('@workstation-alpha/rollout'));
    expect((await app.inject({ method: 'PATCH', url: '/api/settings/contexts', payload: { contextId: 'beta', hidden: true } })).statusCode).toBe(200);
    events.length = 0;
    host.update('orchestration.subscribeShell', { kind: 'thread.removed', threadId: 'rollout' });
    host.update('orchestration.subscribeShell', { kind: 'thread.removed', threadId: 'never-held' });
    // A visible thread's news still goes out, which shows the stream is live.
    host.update('orchestration.subscribeShell', { kind: 'thread.updated', thread: { ...row, updatedAt: at(9) } });
    await vi.waitFor(() => expect(events.flat()).toContain('@workstation-alpha/same-thread'));
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(events.flat()).not.toContain('@workstation-alpha/rollout');
    expect(events.flat()).not.toContain('@workstation-alpha/never-held');
  });

  it('checks, just before a reply goes out, that the thread is still the operator\'s and a failed run has not recovered', async () => {
    const { host, call, reply } = await selfPaired();
    // The thread became an agent's own fork since the card was read.
    host.state.thread = { id: row.id, title: row.title, createdBy: 'user', lineage: { parentThreadId: 'other', relationshipToParent: 'fork', rootThreadId: 'other' } };
    expect((await reply(askCardId('ask-id'))).status).toBe(409);
    host.state.thread = { id: row.id, title: row.title, createdBy: 'agent' };
    expect((await reply(askCardId('ask-id'))).status).toBe(409);
    expect(host.state.sent).toEqual([]);

    // A failed run: the reply goes out only while that run is still the latest and still failed.
    const report = said('failed-report', 'assistant', 'FAILED\nNeeds operator: Check the build\nDefault: retry', 3);
    host.update('orchestration.subscribeShell', shell({
      status: 'failed', latestVisibleMessage: report, updatedAt: at(3), latestRunId: 'run-1', latestRunStartedAt: at(2),
    }));
    await vi.waitFor(async () => expect((await call('GET', '/feed')).body.cards.map((c: InboxCard) => c.id))
      .toEqual([askCardId('failed-report')]));
    host.state.thread = { id: row.id, title: row.title, createdBy: 'user' };
    host.state.messages = [ask, report];
    host.state.runs = [{ id: 'run-1', status: 'failed', startedAt: at(2) }, { id: 'run-2', status: 'running', startedAt: at(4) }];
    expect((await reply(askCardId('failed-report'))).status).toBe(409);
    host.state.runs = [{ id: 'run-1', status: 'completed', startedAt: at(2) }];
    expect((await reply(askCardId('failed-report'))).status).toBe(409);
    expect(host.state.sent).toEqual([]);
    host.state.runs = [{ id: 'run-1', status: 'failed', startedAt: at(2) }];
    expect((await reply(askCardId('failed-report'))).status).toBe(200);
    expect(host.state.sent).toHaveLength(1);
  });

  it('keeps stored asks across a restart while the machine is offline, counts them and alerts once per ask', async () => {
    const host = await mockServer('workstation-alpha');
    const dir = temporary();
    const dbPath = path.join(dir, 'inbox.sqlite');
    const db = new DatabaseSync(dbPath);
    const env = machine(host.id);
    env.routes = [{ ...routes()[0], origin: host.origin }];
    new EnvironmentStore(db, dbPath).pair(env, 'local', host.auth);
    db.close();
    const workspace = (id: string, title: string) => ({ id, label: id, threadTitlePatterns: [title], commsFilePatterns: [], trackerSources: [] });
    const none = path.join(dir, 'none');
    const options = { dbPath, disableTimer: true, configOverride: {
      t3EnvironmentId: 'this-device', t3DataDir: dir, t3CliBin: 'missing-cli', t3HistoryBin: 'missing-reader', apiToken: null,
      vaultDir: none, wattsonDir: none, linearEnvFile: none, planeEnvFile: none,
      workspaces: [workspace('alpha', 'layout'), workspace('beta', 'rollout')],
    } };
    const { OnboardingAwarePushService } = await import('../onboarding/apply.js');
    const notified = vi.spyOn(OnboardingAwarePushService.prototype, 'notifyForCard').mockResolvedValue(false);
    const first = await createApp(options);
    const feed = async (app: typeof first.app) => (await app.inject('/api/environments/feed')).json();
    await vi.waitFor(async () => expect((await feed(first.app)).cards).toHaveLength(1), { timeout: 2500 });
    await vi.waitFor(() => expect(notified).toHaveBeenCalledTimes(1));
    expect(notified.mock.calls[0][0]).toMatchObject({ id: '@workstation-alpha/same-thread/ask-id', workspace: 'alpha' });
    await first.app.close();
    // The machine goes away. The ask was never answered, so it stays, marked out of date.
    host.state.reject = true;
    host.drop();
    const second = await createApp(options);
    cleanup.push(async () => { await second.app.close(); });
    // The startup probe settles first: the refused machine files its sign-in alert. Every check
    // below then sees the same state, however slowly the probe ran.
    await vi.waitFor(async () => expect((await feed(second.app)).cards.map((c: InboxCard) => c.id))
      .toContain('@signin/workstation-alpha'), { timeout: 5000 });
    const cards: InboxCard[] = (await feed(second.app)).cards;
    expect(cards.filter((c) => c.kind !== 'auth_grant').map((c) => [c.id, (c as InboxCard & { stale: boolean }).stale]))
      .toEqual([['@workstation-alpha/same-thread/ask-id', true]]);
    const snapshot = second.sync.buildSnapshot();
    // The stored ask, and the machine's own sign-in alert, which no context counts as its work.
    expect(snapshot.cards.map((c) => c.id).sort()).toEqual(['@signin/workstation-alpha', '@workstation-alpha/same-thread/ask-id']);
    expect(snapshot.counts.needsYou).toBe(2);
    expect(snapshot.contextVisibility?.contexts.map((c) => [c.contextId, c.activeItemCount])).toEqual([['alpha', 1], ['beta', 0]]);
    // The sync's alert pass takes it up with the stored cards. The push log keeps it to one alert.
    notified.mockClear();
    await second.sync.syncNow(true);
    expect(notified.mock.calls.map(([card]) => card.id)).toContain('@workstation-alpha/same-thread/ask-id');
    // Hidden, the ask stays counted in Settings, leaves the inbox and stays quiet.
    await second.app.inject({ method: 'PATCH', url: '/api/settings/contexts', payload: { contextId: 'alpha', hidden: true } });
    const hidden = second.sync.buildSnapshot();
    // Only the machine's own sign-in alert stays in view, moved to a visible context.
    expect(hidden.cards.map((c) => [c.id, c.workspace])).toEqual([['@signin/workstation-alpha', 'beta']]);
    expect(hidden.contextVisibility?.contexts.find((c) => c.contextId === 'alpha')?.activeItemCount).toBe(1);
    notified.mockClear();
    await second.sync.syncNow(true);
    expect(notified.mock.calls.map(([card]) => card.id)).not.toContain('@workstation-alpha/same-thread/ask-id');
    // Shown again, it is back in the inbox. Like a stored card, it does not alert for arriving while hidden.
    await second.app.inject({ method: 'PATCH', url: '/api/settings/contexts', payload: { contextId: 'alpha', hidden: false } });
    expect(second.sync.buildSnapshot().cards.map((c) => c.id)).toContain('@workstation-alpha/same-thread/ask-id');
    notified.mockClear();
    await second.sync.syncNow(true);
    expect(notified.mock.calls.map(([card]) => card.id)).not.toContain('@workstation-alpha/same-thread/ask-id');
  }, 30_000);

  type Host = Awaited<ReturnType<typeof mockServer>>;
  type Call = Awaited<ReturnType<typeof fixture>>['call'];
  /** The asks the list shows now, by the ID each has. A run's report takes over the card of the run seen without one. */
  const cards = async (call: Call) => (await call('GET', '/feed')).body.cards.map((c: InboxCard) => {
    const from = c.metadata.environment as Partial<EnvironmentSource>;
    return from.askId ? '@' + from.environmentId + '/' + from.threadId + '/' + from.askId : c.id;
  });
  /** Sends a bodyless thread list row and waits for the full read it starts. */
  async function list(host: Host, thread: object) {
    const reads = host.state.reads;
    host.update('orchestration.subscribeShell', shell(thread));
    await vi.waitFor(() => expect(host.state.reads).toBeGreaterThan(reads));
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const progress = (count: number) => Array.from({ length: count }, (_, i) => ({
    id: 'progress-' + i, role: 'assistant', text: 'Still working, step ' + i,
    updatedAt: new Date(Date.parse(date) + (i + 1) * 1000).toISOString(), createdBy: 'agent',
  }));

  /** A machine paired with an inbox whose database is a file, so the inbox can restart. */
  async function restartable() {
    const host = await mockServer('workstation-alpha');
    const dir = temporary();
    const dbPath = path.join(dir, 'inbox.sqlite');
    const db = new DatabaseSync(dbPath);
    const env = machine(host.id);
    env.routes = [{ ...routes()[0], origin: host.origin }];
    new EnvironmentStore(db, dbPath).pair(env, 'local', host.auth);
    db.close();
    const none = path.join(dir, 'none');
    const options = { dbPath, disableTimer: true, configOverride: {
      t3EnvironmentId: 'this-device', t3DataDir: dir, t3CliBin: 'missing-cli', t3HistoryBin: 'missing-reader', apiToken: null,
      vaultDir: none, wattsonDir: none, linearEnvFile: none, planeEnvFile: none,
    } };
    let running: Awaited<ReturnType<typeof createApp>> | undefined;
    cleanup.push(async () => { await running?.app.close(); });
    /** Starts the inbox, closing the one before, and waits for the machine and its first read. */
    const boot = async () => {
      await running?.app.close();
      const reads = host.state.reads;
      running = await createApp(options);
      const { app } = running;
      const call: Call = async (method, url = '', payload) => {
        const res = await app.inject({ method, url: '/api/environments' + url, payload });
        return { status: res.statusCode, body: res.json() };
      };
      await vi.waitFor(async () => expect((await call('GET')).body.environments[0].status).toBe('online'), { timeout: 5000 });
      await vi.waitFor(() => expect(host.state.reads).toBeGreaterThan(reads), { timeout: 5000 });
      await new Promise((resolve) => setTimeout(resolve, 100));
      const reply = (cardId: string) => call('POST', '/' + host.id + '/reply', {
        environmentId: host.id, cardId, threadId: row.id, requestId: randomUUID(), text: 'Use blue', confirmed: true,
      });
      return { call, reply, store: running.store };
    };
    const cardOf = (askId: string) => '@' + host.id + '/' + row.id + '/' + askId;
    return { host, boot, cardOf };
  }

  describe('a failed run\'s placeholder after a person answered its report, Codex R5', () => {
    const report = said('failed-report', 'assistant', 'FAILED\nNeeds operator: Check the build\nDefault: retry', 3);
    const placeholder = askCardId('failed:' + at(2));
    /** The thread list names the failed run without bodies. Its last change, and the person's last message, are at `minute`. */
    const failedList = (minute: number) => shell({
      status: 'failed', updatedAt: at(minute), latestRunStartedAt: at(2), latestUserAuthoredMessageAt: at(minute),
    });
    /** The bodyless list files the run's placeholder, and the read after it still holds only the older ask. */
    async function placeholderOpen(minute: number) {
      const paired = await selfPaired();
      const reads = paired.host.state.reads;
      paired.host.update('orchestration.subscribeShell', failedList(minute));
      await vi.waitFor(() => expect(paired.host.state.reads).toBeGreaterThan(reads));
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect((await paired.call('GET', '/feed')).body.cards.map((c: InboxCard) => c.id)).toEqual([placeholder]);
      return paired;
    }

    // The answer is written after the report, or at the same moment and listed after it.
    for (const [timing, minute] of [['later than', 4], ['the same moment as', 3]] as const) {
      const answered = () => [ask, report, said('answer', 'user', 'Retry with the cache cleared.', minute)];

      it(`closes once a read shows an answer written ${timing} the report, and takes no reply`, async () => {
        const { host, call, reply } = await placeholderOpen(minute);
        host.state.messages = answered();
        const reads = host.state.reads;
        host.update('orchestration.subscribeShell', failedList(minute));
        await vi.waitFor(() => expect(host.state.reads).toBeGreaterThan(reads));
        await vi.waitFor(async () => expect((await call('GET', '/feed')).body.cards).toEqual([]));
        expect((await reply(placeholder)).status).toBe(409);
        expect(host.state.sent).toEqual([]);
      });

      it(`takes no reply once the read just before sending shows an answer written ${timing} the report`, async () => {
        const { host, reply } = await placeholderOpen(minute);
        host.state.messages = answered();
        expect((await reply(placeholder)).status).toBe(409);
        expect(host.state.sent).toEqual([]);
      });
    }

    it('still takes a reply for a newer run when a person answered only an older run\'s report', async () => {
      const { host, call, reply } = await selfPaired();
      // Run 1 failed and a person asked for a retry. Run 2 started then, and failed without a report.
      host.state.messages = [ask, report, said('retry', 'user', 'Retry.', 4)];
      const reads = host.state.reads;
      host.update('orchestration.subscribeShell', shell({
        status: 'failed', updatedAt: at(5), latestRunId: 'run-2', latestRunStartedAt: at(4), latestUserAuthoredMessageAt: at(4),
      }));
      await vi.waitFor(() => expect(host.state.reads).toBeGreaterThan(reads));
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect((await call('GET', '/feed')).body.cards.map((c: InboxCard) => c.id)).toEqual([askCardId('failed:run-2')]);
      expect((await reply(askCardId('failed:run-2'))).status).toBe(200);
      expect(host.state.sent).toHaveLength(1);
    });
  });

  describe('failed runs and answers of the ask\'s own moment, Codex R6', () => {
    const report = said('failed-report', 'assistant', 'FAILED\nNeeds operator: Check the build\nDefault: retry', 3);
    it('takes a reply for a newer run that the thread list names without its start, over an older run\'s answered report', async () => {
      const { host, call, reply } = await selfPaired();
      // Run 1's report names no run. A person asked for a retry, and run 2 failed without a report.
      host.state.messages = [ask, report, said('retry', 'user', 'Retry.', 4)];
      host.state.runs = [{ id: 'run-1', status: 'failed', startedAt: at(2) }, { id: 'run-2', status: 'failed', startedAt: at(4) }];
      await list(host, { status: 'failed', updatedAt: at(5), latestRunId: 'run-2', latestUserAuthoredMessageAt: at(4) });
      expect(await cards(call)).toEqual([askCardId('failed:run-2')]);
      expect((await reply(askCardId('failed:run-2'))).status).toBe(200);
      expect(host.state.sent).toHaveLength(1);
    });

    it('takes a reply for a run the thread list names only by when it started, when T3\'s run list gives its ID', async () => {
      const { host, call, reply } = await selfPaired();
      host.state.messages = [ask];
      host.state.runs = [{ id: 'run-1', status: 'failed', startedAt: at(2) }];
      await list(host, { status: 'failed', updatedAt: at(3), latestRunStartedAt: at(2), latestUserAuthoredMessageAt: at(1) });
      const placeholder = askCardId('failed:' + at(2));
      expect(await cards(call)).toEqual([placeholder]);
      expect((await reply(placeholder)).status).toBe(200);
      expect(host.state.sent).toHaveLength(1);
    });

    it('takes no reply for a failed run once a same-moment answer closed it, when a later read holds the report alone', async () => {
      const { host, call, reply } = await selfPaired();
      const failedList = { status: 'failed', updatedAt: at(3), latestRunStartedAt: at(2), latestUserAuthoredMessageAt: at(3) };
      await list(host, failedList);
      const placeholder = askCardId('failed:' + at(2));
      expect(await cards(call)).toEqual([placeholder]);
      host.state.messages = [ask, report, said('answer', 'user', 'Retry with the cache cleared.', 3)];
      await list(host, failedList);
      expect(await cards(call)).toEqual([]);
      // A pruned read holds the report alone.
      host.state.messages = [ask, report];
      await list(host, failedList);
      expect(await cards(call)).toEqual([]);
      for (const id of [placeholder, askCardId('failed-report')]) expect((await reply(id)).status).toBe(409);
      expect(host.state.sent).toEqual([]);
    });

    it('takes no reply for a run\'s placeholder after a restart, once a person answered the run\'s report', async () => {
      const { host, boot, cardOf } = await restartable();
      const first = await boot();
      const failedList = { status: 'failed', updatedAt: at(3), latestRunId: 'run-1', latestRunStartedAt: at(2), latestUserAuthoredMessageAt: at(1) };
      host.state.runs = [{ id: 'run-1', status: 'failed', startedAt: at(2) }];
      host.update('orchestration.subscribeShell', shell({ ...failedList, latestVisibleMessage: report }));
      await vi.waitFor(async () => expect(await cards(first.call)).toEqual([cardOf('failed-report')]));
      host.update('orchestration.subscribeShell', shell({
        ...failedList, updatedAt: at(4), latestUserAuthoredMessageAt: at(4), latestVisibleMessage: said('answer', 'user', 'Retry.', 4),
      }));
      await vi.waitFor(async () => expect(await cards(first.call)).toEqual([]));

      // Restart. The list still says run 1 failed and has no bodies; the read after it was pruned.
      host.state.messages = [said('older', 'assistant', 'Starting the build', 1)];
      const second = await boot();
      await list(host, { ...failedList, updatedAt: at(4) });
      expect(await cards(second.call)).toEqual([]);
      for (const id of [cardOf('failed:run-1'), cardOf('failed-report')]) expect((await second.reply(id)).status).toBe(409);
      expect(host.state.sent).toEqual([]);
    }, 30_000);

    // A person answered the ask a minute later, alone or after a message of the ask's own moment
    // that reached the inbox after the ask and closed it first.
    for (const tieFirst of [false, true]) {
      it(`takes no reply after a restart for an ask a person answered later, when the read lists a same-moment message first${tieFirst ? ', after that message closed it first' : ''}`, async () => {
        const { host, boot, cardOf } = await restartable();
        const first = await boot();
        expect(await cards(first.call)).toEqual([cardOf('ask-id')]);
        const note = said('note', 'user', 'Use the wide layout.', 0);
        if (tieFirst) {
          host.update('orchestration.subscribeShell', shell({ updatedAt: at(0), latestVisibleMessage: note }));
          await vi.waitFor(async () => expect(await cards(first.call)).toEqual([]));
        }
        host.update('orchestration.subscribeShell', shell({ updatedAt: at(1), latestVisibleMessage: said('answer', 'user', 'Blue.', 1) }));
        // The inbox has taken in the answer before it stops.
        await vi.waitFor(async () => expect((await first.call('GET', '/feed')).body.threads[0].latestMessage?.id).toBe('answer'));
        expect(await cards(first.call)).toEqual([]);

        // Restart. The read lists the note before the ask, and no longer holds the answer.
        host.state.messages = [note, ask];
        const second = await boot();
        expect(await cards(second.call)).toEqual([]);
        expect((await second.reply(cardOf('ask-id'))).status).toBe(409);
        expect(host.state.sent).toEqual([]);
      }, 30_000);
    }

    it('takes a reply for an ask whose same-moment message T3 lists first, however much progress follows it', async () => {
      const { host, call, reply } = await selfPaired();
      // A person's message of the ask's own moment reaches the inbox after the ask, and closes it.
      const note = said('note', 'user', 'Use the wide layout.', 0);
      host.update('orchestration.subscribeShell', shell({ updatedAt: at(0), latestVisibleMessage: note }));
      await vi.waitFor(async () => expect(await cards(call)).toEqual([]));
      // T3's full read lists the note first, then the ask and 199 progress messages.
      host.state.messages = [note, ask, ...progress(199)];
      await list(host, { updatedAt: at(4) });
      expect(await cards(call)).toEqual([askCardId('ask-id')]);
      expect((await reply(askCardId('ask-id'))).status).toBe(200);
      expect(host.state.sent).toHaveLength(1);
    });
  });

  describe('runs named by ID alone, replies in flight, long reads and replayed reports, Codex R7', () => {
    const failure = (id: string, minute: number, what = 'Check the build') =>
      said(id, 'assistant', 'FAILED\nNeeds operator: ' + what + '\nDefault: retry', minute);
    const older = said('older', 'assistant', 'Starting the build', 1);
    const stored = (store: { db: DatabaseSync }, id: string) => {
      const found = store.db.prepare('SELECT content_json FROM environment_asks WHERE id = ?').get(id) as { content_json: string } | undefined;
      return found ? JSON.parse(found.content_json) : null;
    };

    // The thread list named run 1 by its ID and start, or by its start alone, when the report was filed.
    for (const [named, first] of [['by its ID and start', { latestRunId: 'run-1' }], ['by its start alone', {}]] as const) {
      it(`takes a reply for a newer run that the thread list names by ID alone, over an older run's open report the list named ${named}`, async () => {
        const { host, boot, cardOf } = await restartable();
        const { call, reply } = await boot();
        // Run 1 failed. Its report names no run, and stays open.
        const report = failure('failed-report', 3);
        host.state.runs = [{ id: 'run-1', status: 'failed', startedAt: at(2) }];
        host.update('orchestration.subscribeShell', shell({
          status: 'failed', updatedAt: at(3), latestRunStartedAt: at(2), ...first, latestVisibleMessage: report,
        }));
        await vi.waitFor(async () => expect(await cards(call)).toEqual([cardOf('failed-report')]));
        // A person asked for a retry, then run 2 started and failed without a report. The list names run 2
        // by its ID alone, with no start and no time for the person's last message. The read after it holds
        // both runs' starts and the answer to run 1.
        host.state.messages = [older, report, said('retry', 'user', 'Retry.', 4)];
        host.state.runs = [{ id: 'run-1', status: 'failed', startedAt: at(2) }, { id: 'run-2', status: 'failed', startedAt: at(4) }];
        await list(host, { status: 'failed', updatedAt: at(5), latestRunId: 'run-2' });
        expect(await cards(call)).toEqual([cardOf('failed:run-2')]);
        expect((await reply(cardOf('failed:run-2'))).status).toBe(200);
        expect(host.state.sent).toHaveLength(1);
      }, 30_000);
    }

    it('takes a reply for the current run when T3 lists more than a hundred runs newest first', async () => {
      const { host, boot, cardOf } = await restartable();
      const { call, reply, store } = await boot();
      const report = failure('failed-report', 3);
      host.state.runs = [{ id: 'run-1', status: 'failed', startedAt: at(2) }];
      host.update('orchestration.subscribeShell', shell({
        status: 'failed', updatedAt: at(3), latestRunId: 'run-1', latestRunStartedAt: at(2), latestVisibleMessage: report,
      }));
      await vi.waitFor(async () => expect(await cards(call)).toEqual([cardOf('failed-report')]));
      // 101 runs a second apart from run 1, then run 102, which started with the retry and failed
      // without a report. T3 lists all 102, newest first.
      const runs = Array.from({ length: 102 }, (_, i) => ({ id: 'run-' + (i + 1), status: 'failed',
        startedAt: i === 101 ? at(4) : new Date(Date.parse(at(2)) + i * 1000).toISOString() }));
      host.state.messages = [older, report, said('retry', 'user', 'Retry.', 4)];
      host.state.runs = runs.reverse();
      await list(host, { status: 'failed', updatedAt: at(5), latestRunId: 'run-102' });
      expect(await cards(call)).toEqual([cardOf('failed:run-102')]);
      // The current run's start survived the run limit.
      expect(stored(store, cardOf('failed:run-102'))).toMatchObject({ runId: 'run-102', runStartedAt: at(4) });
      expect((await reply(cardOf('failed:run-102'))).status).toBe(200);
      expect(host.state.sent).toHaveLength(1);
    }, 30_000);

    it('answers the run\'s report that replaced its placeholder while a reply was on its way, through a restart', async () => {
      const { host, boot, cardOf } = await restartable();
      const failedList = { status: 'failed', updatedAt: at(3), latestRunId: 'run-1', latestRunStartedAt: at(2) };
      host.state.shell = failedList;
      host.state.messages = [older];
      host.state.runs = [{ id: 'run-1', status: 'failed', startedAt: at(2) }];
      const first = await boot();
      expect(await cards(first.call)).toEqual([cardOf('failed:run-1')]);
      // The run's own report reaches the inbox during the read the reply makes before it sends, and
      // replaces the placeholder there and then.
      const report = failure('failed-report', 3);
      host.state.messages = [older, report];
      host.state.beforeRead = () => {
        host.state.beforeRead = null;
        host.update('orchestration.subscribeShell', shell({ ...failedList, latestVisibleMessage: report }));
      };
      expect((await first.reply(cardOf('failed:run-1'))).status).toBe(200);
      expect(host.state.sent).toHaveLength(1);
      expect(await cards(first.call)).toEqual([]);
      expect((await first.reply(cardOf('failed-report'))).status).toBe(409);

      // Restart. The list still says run 1 failed, and the read holds the report but not the reply.
      const second = await boot();
      expect(await cards(second.call)).toEqual([]);
      for (const id of [cardOf('failed-report'), cardOf('failed:run-1')]) expect((await second.reply(id)).status).toBe(409);
      expect(host.state.sent).toHaveLength(1);
    }, 30_000);

    it('takes no reply for a run\'s placeholder after a restart, once a person answered a report that named the run when the list named none', async () => {
      const { host, boot, cardOf } = await restartable();
      const first = await boot();
      // The report names its run. The thread list names no run at all.
      const report = { ...failure('failed-report', 3), runId: 'run-x' };
      const unnamed = { status: 'failed', updatedAt: at(3) };
      host.state.runs = [{ id: 'run-x', status: 'failed', startedAt: at(2) }];
      host.update('orchestration.subscribeShell', shell({ ...unnamed, latestVisibleMessage: report }));
      await vi.waitFor(async () => expect(await cards(first.call)).toEqual([cardOf('failed-report')]));
      host.update('orchestration.subscribeShell', shell({
        ...unnamed, updatedAt: at(4), latestUserAuthoredMessageAt: at(4), latestVisibleMessage: said('answer', 'user', 'Retry.', 4),
      }));
      await vi.waitFor(async () => expect(await cards(first.call)).toEqual([]));

      // Restart. The bodyless list names run x now; the read after it was pruned.
      host.state.shell = { ...unnamed, updatedAt: at(4), latestRunId: 'run-x' };
      host.state.messages = [older];
      const second = await boot();
      expect(await cards(second.call)).toEqual([]);
      for (const id of [cardOf('failed:run-x'), cardOf('failed-report')]) expect((await second.reply(id)).status).toBe(409);
      expect(host.state.sent).toEqual([]);
      // The report kept the run it named, which is how the placeholder knows the run was answered.
      expect(stored(second.store, cardOf('failed-report'))).toMatchObject({ runId: 'run-x' });
    }, 30_000);

    it('takes no reply after a restart for an ask answered a minute later, when a read of 204 messages showed that answer', async () => {
      const { host, boot, cardOf } = await restartable();
      const first = await boot();
      expect(await cards(first.call)).toEqual([cardOf('ask-id')]);
      // A person's message of the ask's own moment reaches the inbox after the ask, and closes it.
      const note = said('note', 'user', 'Use the wide layout.', 0);
      host.update('orchestration.subscribeShell', shell({ updatedAt: at(0), latestVisibleMessage: note }));
      await vi.waitFor(async () => expect(await cards(first.call)).toEqual([]));
      // T3's full read: the note, the ask, a reply of the same moment, a person's answer a minute later
      // and 200 progress messages after it. No thread list row says when the person last wrote.
      const after = Array.from({ length: 200 }, (_, i) => ({
        id: 'progress-' + i, role: 'assistant', text: 'Still working, step ' + i,
        updatedAt: new Date(Date.parse(at(1)) + (i + 1) * 1000).toISOString(), createdBy: 'agent',
      }));
      host.state.messages = [note, ask, said('same-moment', 'user', 'Blue.', 0), said('answer', 'user', 'Make it navy.', 1), ...after];
      await list(host, { updatedAt: at(5) });
      expect(await cards(first.call)).toEqual([]);

      // Restart. The read after it was pruned to the note and the ask.
      host.state.messages = [note, ask];
      const second = await boot();
      expect(await cards(second.call)).toEqual([]);
      expect((await second.reply(cardOf('ask-id'))).status).toBe(409);
      expect(host.state.sent).toEqual([]);
    }, 30_000);

    it('keeps the newer of two FAILED reports of one moment when a thread list sends the older one again after a restart', async () => {
      const { host, boot, cardOf } = await restartable();
      const first = await boot();
      const failedList = { status: 'failed', updatedAt: at(3), latestRunStartedAt: at(2) };
      const a = failure('report-a', 3, 'Fix the lint');
      const b = failure('report-b', 3);
      host.state.shell = failedList;
      host.state.messages = [older, a];
      await list(host, failedList);
      expect(await cards(first.call)).toEqual([cardOf('report-a')]);
      // T3 lists the second report after the first, from the same moment: it is the thread's latest word.
      host.state.messages = [older, a, b];
      await list(host, failedList);
      expect(await cards(first.call)).toEqual([cardOf('report-b')]);

      // Restart with the newer report alone. Then the thread list sends the older one again on its own.
      host.state.messages = [older, b];
      const second = await boot();
      expect(await cards(second.call)).toEqual([cardOf('report-b')]);
      host.update('orchestration.subscribeShell', shell({ ...failedList, latestVisibleMessage: a }));
      await vi.waitFor(async () => expect((await second.call('GET', '/feed')).body.threads[0].latestMessage?.id).toBe('report-a'));
      expect(await cards(second.call)).toEqual([cardOf('report-b')]);
      expect((await second.reply(cardOf('report-b'))).status).toBe(200);
      expect(host.state.sent).toHaveLength(1);
    }, 30_000);
  });

  describe('runs named by ID alone, answers in a first read, late acknowledgements, stale copies and replays, Codex R8', () => {
    const failure = (id: string, minute: number, what = 'Check the build') =>
      said(id, 'assistant', 'FAILED\nNeeds operator: ' + what + '\nDefault: retry', minute);
    const older = said('older', 'assistant', 'Starting the build', 1);

    it('takes a reply for a newer run the thread list names by ID alone along with the retry, over an older report stored with its run\'s start alone', async () => {
      const { host, boot, cardOf } = await restartable();
      const { call, reply } = await boot();
      // Run 1 failed. The list names it by its start alone and the report names no run, so the report
      // is stored with that start and no ID.
      const report = failure('failed-report', 3);
      host.update('orchestration.subscribeShell', shell({
        status: 'failed', updatedAt: at(3), latestRunStartedAt: at(2), latestVisibleMessage: report,
      }));
      await vi.waitFor(async () => expect(await cards(call)).toEqual([cardOf('failed-report')]));
      // A person asked for a retry, then run 2 failed without a report. The list names run 2 by its ID
      // alone and carries the retry, so no read follows it.
      const retry = said('retry', 'user', 'Retry.', 4);
      host.update('orchestration.subscribeShell', shell({ status: 'failed', updatedAt: at(5), latestRunId: 'run-2', latestVisibleMessage: retry }));
      await vi.waitFor(async () => expect((await call('GET', '/feed')).body.threads[0].latestMessage?.id).toBe('retry'));
      expect(await cards(call)).toEqual([cardOf('failed:run-2')]);
      host.state.messages = [older, report, retry];
      host.state.runs = [{ id: 'run-1', status: 'failed', startedAt: at(2) }, { id: 'run-2', status: 'failed', startedAt: at(4) }];
      expect((await reply(cardOf('failed:run-2'))).status).toBe(200);
      expect(host.state.sent).toHaveLength(1);
    }, 30_000);

    it('takes no reply for a run after a restart, once the read that first showed its report, which names the run, also showed the answer', async () => {
      const { host, boot, cardOf } = await restartable();
      // The thread list names no run, and the read holds no report: the failure has its placeholder.
      const unnamed = { status: 'failed', updatedAt: at(3) };
      host.state.shell = unnamed;
      host.state.messages = [older];
      host.state.runs = [{ id: 'run-x', status: 'failed', startedAt: at(2) }];
      const first = await boot();
      expect(await cards(first.call)).toEqual([cardOf('failed:run')]);
      // The next read holds the run's report, which names run x, and a person's answer to it.
      host.state.messages = [older, { ...failure('failed-report', 3), runId: 'run-x' }, said('answer', 'user', 'Retry.', 4)];
      await list(host, { ...unnamed, updatedAt: at(4) });
      expect(await cards(first.call)).toEqual([]);

      // Restart. The bodyless list names run x now; the read after it was pruned.
      host.state.shell = { ...unnamed, updatedAt: at(4), latestRunId: 'run-x' };
      host.state.messages = [older];
      const second = await boot();
      expect(await cards(second.call)).toEqual([]);
      for (const id of [cardOf('failed:run-x'), cardOf('failed-report'), cardOf('failed:run')]) {
        expect((await second.reply(id)).status).toBe(409);
      }
      expect(host.state.sent).toEqual([]);
    }, 30_000);

    it('keeps a newer run the thread list names open through a restart, when a reply to a failure on no known run is acknowledged after it arrived', async () => {
      const { host, boot, cardOf } = await restartable();
      // The thread list names no run, and the read holds no report: the failure has its placeholder.
      host.state.shell = { status: 'failed', updatedAt: at(3) };
      host.state.messages = [older];
      const first = await boot();
      expect(await cards(first.call)).toEqual([cardOf('failed:run')]);
      // While the reply is on its way, the list names run 2, which started after that failure and failed too.
      const named = { status: 'failed', updatedAt: at(5), latestRunId: 'run-2', latestRunStartedAt: at(4) };
      host.state.beforeRead = () => {
        host.state.beforeRead = null;
        host.state.runs = [{ id: 'run-2', status: 'failed', startedAt: at(4) }];
        host.update('orchestration.subscribeShell', shell(named));
      };
      expect((await first.reply(cardOf('failed:run'))).status).toBe(200);
      expect(host.state.sent).toHaveLength(1);
      await vi.waitFor(async () => expect(await cards(first.call)).toEqual([cardOf('failed:run-2')]));

      // Restart. The list still names run 2, and the read after it holds no answer.
      host.state.shell = named;
      const second = await boot();
      expect(await cards(second.call)).toEqual([cardOf('failed:run-2')]);
      expect((await second.reply(cardOf('failed:run-2'))).status).toBe(200);
      expect(host.state.sent).toHaveLength(2);
    }, 30_000);

    it('takes a reply for an ask a full read shows open again, after a late read held an older streaming copy of it before a person\'s earlier message', async () => {
      const { host, boot, cardOf } = await restartable();
      // A person wrote at minute 1, and the ask finished at minute 2.
      const note = said('note', 'user', 'Use the wide layout.', 1);
      const q = said('q', 'assistant', 'NEEDS YOU\nNeeds operator: Pick a colour\nDefault: wait', 2);
      host.state.messages = [note, q];
      const { call, reply } = await boot();
      expect(await cards(call)).toEqual([cardOf('q')]);
      // A person's message of the ask's own moment reaches the inbox after the ask, and closes it.
      const same = said('same-moment', 'user', 'Blue.', 2);
      host.update('orchestration.subscribeShell', shell({ updatedAt: at(2), latestVisibleMessage: same }));
      await vi.waitFor(async () => expect(await cards(call)).toEqual([]));
      // A late read holds a streaming copy of the ask from minute 0, and the person's message of minute 1 after it.
      host.state.messages = [{ ...q, text: 'Thinking', streaming: true, updatedAt: at(0), createdAt: at(0) }, note];
      await list(host, { updatedAt: at(2) });
      expect(await cards(call)).toEqual([]);
      // T3's full read lists the message of the ask's own moment before the ask: it answered something earlier.
      host.state.messages = [note, same, q];
      await list(host, { updatedAt: at(3) });
      expect(await cards(call)).toEqual([cardOf('q')]);
      expect((await reply(cardOf('q'))).status).toBe(200);
      expect(host.state.sent).toHaveLength(1);
    }, 30_000);

    it('keeps the newer of two FAILED reports of one moment that arrived in one read when a thread list sends the older one again after a restart', async () => {
      const { host, boot, cardOf } = await restartable();
      const failedList = { status: 'failed', updatedAt: at(3), latestRunStartedAt: at(2) };
      const a = failure('report-a', 3, 'Fix the lint');
      const b = failure('report-b', 3);
      // Both reports reach the inbox in one read, B listed after A, so only B is filed.
      host.state.shell = failedList;
      host.state.messages = [older, a, b];
      const first = await boot();
      expect(await cards(first.call)).toEqual([cardOf('report-b')]);

      // Restart with the newer report alone. Then the thread list sends the older one again on its own.
      host.state.messages = [older, b];
      const second = await boot();
      expect(await cards(second.call)).toEqual([cardOf('report-b')]);
      host.update('orchestration.subscribeShell', shell({ ...failedList, latestVisibleMessage: a }));
      await vi.waitFor(async () => expect((await second.call('GET', '/feed')).body.threads[0].latestMessage?.id).toBe('report-a'));
      expect(await cards(second.call)).toEqual([cardOf('report-b')]);
      expect((await second.reply(cardOf('report-b'))).status).toBe(200);
      expect(host.state.sent).toHaveLength(1);
    }, 30_000);
  });

  describe('runs a report names late, runs known by their start, older copies of a report and replays, Codex R9', () => {
    const failure = (id: string, minute: number, what = 'Check the build') =>
      said(id, 'assistant', 'FAILED\nNeeds operator: ' + what + '\nDefault: retry', minute);
    const older = said('older', 'assistant', 'Starting the build', 1);

    it('takes no reply for a run after a restart, once the first read to name the run of a report the thread list stored untagged also showed the answer', async () => {
      const { host, boot, cardOf } = await restartable();
      const first = await boot();
      // The thread list names no run and carries the report without the run it names, so the report is stored untagged.
      const report = failure('failed-report', 3);
      const unnamed = { status: 'failed', updatedAt: at(3) };
      host.update('orchestration.subscribeShell', shell({ ...unnamed, latestVisibleMessage: report }));
      await vi.waitFor(async () => expect(await cards(first.call)).toEqual([cardOf('failed-report')]));
      // The first read to hold the report says it names run x, and holds a person's answer to it.
      host.state.messages = [older, { ...report, runId: 'run-x' }, said('answer', 'user', 'Retry.', 4)];
      host.state.runs = [{ id: 'run-x', status: 'failed', startedAt: at(2) }];
      await list(host, { ...unnamed, updatedAt: at(4) });
      expect(await cards(first.call)).toEqual([]);

      // Restart. The bodyless list names run x now; the read after it was pruned.
      host.state.shell = { ...unnamed, updatedAt: at(4), latestRunId: 'run-x' };
      host.state.messages = [older];
      const second = await boot();
      expect(await cards(second.call)).toEqual([]);
      for (const id of [cardOf('failed:run-x'), cardOf('failed-report')]) expect((await second.reply(id)).status).toBe(409);
      expect(host.state.sent).toEqual([]);
    }, 30_000);

    it('keeps a newer report on no known run open through a restart, when a reply to an older report whose run the list named by its start alone is acknowledged after it arrived', async () => {
      const { host, boot, cardOf } = await restartable();
      // The list names run 1 by its start alone, and T3's run list gives no ID for it: report A is stored with that start.
      const a = failure('report-a', 3, 'Fix the lint');
      host.state.shell = { status: 'failed', updatedAt: at(3), latestRunStartedAt: at(2) };
      host.state.messages = [older, a];
      const first = await boot();
      expect(await cards(first.call)).toEqual([cardOf('report-a')]);
      // While the reply to A is on its way, report B of minute 5 arrives, and the list names no run.
      const b = failure('report-b', 5);
      const unnamed = { status: 'failed', updatedAt: at(5) };
      host.state.beforeRead = () => {
        host.state.beforeRead = null;
        host.update('orchestration.subscribeShell', shell({ ...unnamed, latestVisibleMessage: b }));
      };
      expect((await first.reply(cardOf('report-a'))).status).toBe(200);
      expect(host.state.sent).toHaveLength(1);
      await vi.waitFor(async () => expect(await cards(first.call)).toEqual([cardOf('report-b')]));

      // Restart. The list still names no run, and the read holds both reports and no answer.
      host.state.shell = unnamed;
      host.state.messages = [older, a, b];
      const second = await boot();
      expect(await cards(second.call)).toEqual([cardOf('report-b')]);
      expect((await second.reply(cardOf('report-b'))).status).toBe(200);
      expect(host.state.sent).toHaveLength(2);
    }, 30_000);

    it('takes a reply for a run\'s report a full read shows open, after a late read held an older copy of it before a person\'s earlier message', async () => {
      const { host, call, reply } = await selfPaired();
      // The run started at minute 1. A bodyless thread list files its placeholder.
      const failedList = { status: 'failed', updatedAt: at(3), latestRunStartedAt: at(1), latestUserAuthoredMessageAt: at(3) };
      await list(host, failedList);
      const placeholder = askCardId('failed:' + at(1));
      expect(await cards(call)).toEqual([placeholder]);
      // A person wrote at minute 2, during the run. The report came at minute 3, and a person's message of its
      // own moment listed after it closes the run.
      const note = said('note', 'user', 'Use the wide layout.', 2);
      const report = failure('failed-report', 3);
      const same = said('same-moment', 'user', 'Retry.', 3);
      host.state.messages = [note, report, same];
      await list(host, failedList);
      expect(await cards(call)).toEqual([]);
      // A late read holds a copy of the report older than the person's message of minute 2, and that message after it.
      host.state.messages = [{ ...report, updatedAt: at(1.5), createdAt: at(1.5) }, note];
      await list(host, failedList);
      expect(await cards(call)).toEqual([]);
      // T3's full read lists the message of the report's own moment before the report: it answered something earlier.
      host.state.messages = [note, same, report];
      await list(host, failedList);
      expect(await cards(call)).toEqual([askCardId('failed-report')]);
      expect((await reply(askCardId('failed-report'))).status).toBe(200);
      expect(host.state.sent).toHaveLength(1);
    });

    for (const [shape, held] of [['an empty', []], ['a pruned', [older]]] as const) {
      it(`keeps the newer of two FAILED reports of one moment open when a thread list sends the older one again, ${shape} read follows and a full read lists both`, async () => {
        const { host, boot, cardOf } = await restartable();
        const failedList = { status: 'failed', updatedAt: at(3), latestRunStartedAt: at(2) };
        const a = failure('report-a', 3, 'Fix the lint');
        const b = failure('report-b', 3);
        // Both reports reach the inbox in one read, B listed after A, so only B is filed.
        host.state.shell = failedList;
        host.state.messages = [older, a, b];
        const first = await boot();
        expect(await cards(first.call)).toEqual([cardOf('report-b')]);

        // Restart with the newer report alone. Then the thread list sends the older one again on its own.
        host.state.messages = [older, b];
        const second = await boot();
        expect(await cards(second.call)).toEqual([cardOf('report-b')]);
        host.update('orchestration.subscribeShell', shell({ ...failedList, latestVisibleMessage: a }));
        await vi.waitFor(async () => expect((await second.call('GET', '/feed')).body.threads[0].latestMessage?.id).toBe('report-a'));
        expect(await cards(second.call)).toEqual([cardOf('report-b')]);
        // A read that holds neither report, then T3's full read listing both, B after A.
        host.state.messages = [...held];
        await list(host, failedList);
        expect(await cards(second.call)).toEqual([cardOf('report-b')]);
        host.state.messages = [older, a, b];
        await list(host, { ...failedList, updatedAt: at(4) });
        expect(await cards(second.call)).toEqual([cardOf('report-b')]);
        expect((await second.reply(cardOf('report-b'))).status).toBe(200);
        expect(host.state.sent).toHaveLength(1);
      }, 30_000);
    }
  });

  describe('older copies of a run\'s report once nothing holds the finished one, Codex R10', () => {
    // The run started at minute 1. A person wrote at minute 2, during the run. The report came at minute 3,
    // and a person's message of its own moment, listed after it, closed the run.
    const failedList = { status: 'failed', updatedAt: at(3), latestRunStartedAt: at(1), latestUserAuthoredMessageAt: at(3) };
    const note = said('note', 'user', 'Use the wide layout.', 2);
    const report = said('failed-report', 'assistant', 'FAILED\nNeeds operator: Check the build\nDefault: retry', 3);
    const same = said('same-moment', 'user', 'Retry.', 3);
    const stale = { ...report, updatedAt: at(1.5), createdAt: at(1.5) };
    /** How the run's placeholder closed, as stored. */
    const closure = (store: { db: DatabaseSync }) => JSON.parse(String((store.db.prepare(
      'SELECT closure_json FROM environment_asks WHERE ask_id = ?').get('failed:' + at(1)) as { closure_json: string }).closure_json));
    const tie = { answered: true, by: 'same-moment', tie: true, report: 'failed-report', reportAt: at(3) };

    it('takes a reply for the report a full read shows open, when the first read after a restart held an older copy of it before a person\'s earlier message', async () => {
      const { host, boot, cardOf } = await restartable();
      host.state.shell = failedList;
      host.state.messages = [said('older', 'assistant', 'Starting the build', 1)];
      const first = await boot();
      expect(await cards(first.call)).toEqual([cardOf('failed:' + at(1))]);
      host.state.messages = [note, report, same];
      await list(host, failedList);
      expect(await cards(first.call)).toEqual([]);
      expect(closure(first.store)).toEqual(tie);

      // Restart. The first read holds a copy of the report older than the person's message of minute 2, and that message after it.
      host.state.messages = [stale, note];
      const second = await boot();
      expect(await cards(second.call)).toEqual([]);
      // The answer stays one of the report's own moment, and the report keeps when it was finished.
      expect(closure(second.store)).toEqual(tie);
      // T3's full read lists the message of the report's own moment before the report: it answered something earlier.
      host.state.messages = [note, same, report];
      await list(host, failedList);
      expect(await cards(second.call)).toEqual([cardOf('failed-report')]);
      expect((await second.reply(cardOf('failed-report'))).status).toBe(200);
      expect(host.state.sent).toHaveLength(1);
    }, 30_000);

    it('takes a reply for the report a full read shows open, when a pruned read dropped the finished report and a late read held an older copy of it before a person\'s earlier message', async () => {
      const { host, call, reply, store } = await selfPaired();
      await list(host, failedList);
      expect(await cards(call)).toEqual([askCardId('failed:' + at(1))]);
      host.state.messages = [note, report, same];
      await list(host, failedList);
      expect(await cards(call)).toEqual([]);
      expect(closure(store)).toEqual(tie);

      // A read pruned to the answer alone leaves this inbox holding no copy of the report.
      host.state.messages = [same];
      await list(host, failedList);
      expect(await cards(call)).toEqual([]);
      // A late read holds a copy of the report older than the person's message of minute 2, and that message after it.
      host.state.messages = [stale, note];
      await list(host, failedList);
      expect(await cards(call)).toEqual([]);
      expect(closure(store)).toEqual(tie);
      // T3's full read lists the message of the report's own moment before the report: it answered something earlier.
      host.state.messages = [note, same, report];
      await list(host, failedList);
      expect(await cards(call)).toEqual([askCardId('failed-report')]);
      expect((await reply(askCardId('failed-report'))).status).toBe(200);
      expect(host.state.sent).toHaveLength(1);
    }, 30_000);
  });

  describe('a placeholder filed before its run\'s report, and an older copy of the report that first names the run, Codex R11', () => {
    // The run started at minute 1. A person wrote at minute 2, during the run. The report came at minute 3,
    // and a person's message of its own moment, listed after it, closed the run.
    const failedList = { status: 'failed', updatedAt: at(3), latestRunStartedAt: at(1), latestUserAuthoredMessageAt: at(3) };
    // A thread list that first shows the run failed at minute 1.5, before the report was finished, and never says when a person wrote.
    const early = { filedAt: at(1.5), thread: { status: 'failed', updatedAt: at(3), latestRunStartedAt: at(1) } };
    const note = said('note', 'user', 'Use the wide layout.', 2);
    const report = said('failed-report', 'assistant', 'FAILED\nNeeds operator: Check the build\nDefault: retry', 3);
    const same = said('same-moment', 'user', 'Retry.', 3);
    const stale = { ...report, updatedAt: at(1.5), createdAt: at(1.5) };
    /** How an ask closed, as stored, or null when nothing is stored under that ID. */
    const closure = (store: { db: DatabaseSync }, askId = 'failed:' + at(1)) => {
      const saved = store.db.prepare('SELECT closure_json FROM environment_asks WHERE ask_id = ?').get(askId) as
        { closure_json: string | null } | undefined;
      return saved ? JSON.parse(String(saved.closure_json)) : null;
    };
    const tie = { answered: true, by: 'same-moment', tie: true, report: 'failed-report', reportAt: at(3) };
    /** The answer stays one of the report's own moment, no report is filed, and T3's full read opens the report for one reply. */
    const reopened = { kept: tie, filed: null, open: ['failed-report'], status: 200, dispatches: 1 };

    /**
     * Closes the run's placeholder, first filed from a thread list that last changed at `filedAt`, on the
     * report's own-moment answer. Then the inbox meets a copy of the report older than the person's message
     * of minute 2, that message after it, and the `later` messages: in the first read after a restart, or in
     * a late read after a read pruned to the answer alone. A `runId` makes that copy the first to name the
     * report's run. Returns how the placeholder and the report were stored after that read, which asks T3's
     * full read leaves open, and how a reply to the report fared.
     */
    async function olderCopy(restart: boolean, { filedAt, thread, runId, later = [] }:
      { filedAt: string; thread: object; runId?: string; later?: object[] }) {
      const { host, boot, cardOf } = await restartable();
      host.state.shell = { ...thread, updatedAt: filedAt };
      host.state.messages = [said('older', 'assistant', 'Starting the build', 1)];
      const first = await boot();
      expect(await cards(first.call)).toEqual([cardOf('failed:' + at(1))]);
      host.state.shell = thread;
      host.state.messages = [note, report, same];
      await list(host, thread);
      expect(await cards(first.call)).toEqual([]);
      expect(closure(first.store)).toEqual(tie);

      const named = runId ? { runId } : {};
      const copy = [{ ...stale, ...named }, note, ...later];
      let last = first;
      if (restart) {
        host.state.messages = copy;
        last = await boot();
      } else {
        // A read pruned to the answer alone leaves this inbox holding no copy of the report.
        host.state.messages = [same];
        await list(host, thread);
        host.state.messages = copy;
        await list(host, thread);
      }
      expect(await cards(last.call)).toEqual([]);
      const kept = closure(last.store);
      const filed = closure(last.store, 'failed-report');
      // T3's full read lists the message of the report's own moment before the report: it answered something earlier.
      host.state.messages = [note, same, { ...report, ...named }, ...later];
      await list(host, thread);
      const open = (await cards(last.call)).map((id: string) => id.slice(cardOf('').length));
      const { status } = await last.reply(cardOf('failed-report'));
      return { kept, filed, open, status, dispatches: host.state.sent.length };
    }

    for (const restart of [true, false]) {
      const read = restart ? 'the first read after a restart' : 'a late read after a pruned one';

      it(`takes a reply for the report a full read shows open, when the run's placeholder dates from before the report and ${read} held an older copy of it before a person's earlier message`, async () => {
        expect(await olderCopy(restart, early)).toEqual(reopened);
      }, 30_000);

      it(`takes a reply for the report a full read shows open, when ${read} held an older copy of it that first named its run, before a person's earlier message`, async () => {
        expect(await olderCopy(restart, { filedAt: at(3), thread: failedList, runId: 'run-x' })).toEqual(reopened);
      }, 30_000);

      it(`takes a reply for the report a full read shows open, when the run's placeholder dates from before the report and ${read} held an older copy of it that first named its run`, async () => {
        expect(await olderCopy(restart, { ...early, runId: 'run-x' })).toEqual(reopened);
      }, 30_000);

      it(`takes no reply once ${read} held, after an older copy of the report, a person's message written after the report`, async () => {
        // That person answered the run: the placeholder's answer is final, and T3's full read finds the report answered too.
        expect(await olderCopy(restart, { ...early, later: [said('later', 'user', 'Retry now.', 4)] })).toEqual({
          kept: { answered: true, by: 'later', tie: false, report: 'failed-report', reportAt: at(3) },
          filed: null, open: [], status: 409, dispatches: 0,
        });
      }, 30_000);
    }
  });

  describe('a stale copy of a report that first names its run, read after a person answered the report, Codex R12', () => {
    // The thread list names no run, so the run's placeholder is an unnamed one. The report came at minute 3.
    const older = said('older', 'assistant', 'Starting the build', 1);
    const report = said('failed-report', 'assistant', 'FAILED\nNeeds operator: Check the build\nDefault: retry', 3);
    // A copy of the report that T3 sent at minute 1.5, before the report was finished: the first to name its run.
    const stale = { ...report, updatedAt: at(1.5), createdAt: at(1.5), runId: 'run-x' };
    // A person answered the report at minute 4, or by a message of the report's own moment listed after it.
    const later = said('later', 'user', 'Retry now.', 4);
    const same = said('same-moment', 'user', 'Retry.', 3);
    const answeredLater = { status: 'failed', updatedAt: at(4), latestUserAuthoredMessageAt: at(4) };
    const answeredSame = { status: 'failed', updatedAt: at(3), latestUserAuthoredMessageAt: at(3) };
    const working = said('working', 'assistant', 'Still working', 5);
    /** What an ask stored in `field`, or null when nothing is stored under that ID. */
    const saved = (store: { db: DatabaseSync }, askId: string, field: 'closure_json' | 'content_json') => {
      const entry = store.db.prepare(`SELECT ${field} AS value FROM environment_asks WHERE ask_id = ?`).get(askId) as
        { value: string | null } | undefined;
      return entry ? JSON.parse(String(entry.value)) : null;
    };

    /**
     * Files the run's unnamed placeholder and closes it on `answer`, read after the report under the thread
     * list `thread`. Then the inbox meets the stale copy of the report: in the first read after a restart, or in
     * a late read after a read pruned to the answer alone. Returns the inbox after that read, how the
     * placeholder closed before and after it, the run the placeholder names, and the report's own row, if filed.
     */
    async function staleCopy(restart: boolean, thread: object, answer: object) {
      const { host, boot, cardOf } = await restartable();
      host.state.shell = { status: 'failed', updatedAt: at(1.5) };
      host.state.messages = [older];
      const first = await boot();
      expect(await cards(first.call)).toEqual([cardOf('failed:run')]);
      host.state.messages = [older, report, answer];
      await list(host, thread);
      expect(await cards(first.call)).toEqual([]);
      const before = saved(first.store, 'failed:run', 'closure_json');
      let last = first;
      if (restart) {
        host.state.shell = thread;
        host.state.messages = [older, stale];
        last = await boot();
      } else {
        // A read pruned to the answer alone leaves this inbox holding no copy of the report.
        host.state.messages = [answer];
        await list(host, thread);
        host.state.messages = [older, stale];
        await list(host, thread);
      }
      expect(await cards(last.call)).toEqual([]);
      return { host, boot, cardOf, last, before, kept: saved(last.store, 'failed:run', 'closure_json'),
        run: saved(last.store, 'failed:run', 'content_json')?.runId ?? null, filed: saved(last.store, 'failed-report', 'content_json') };
    }
    const shortId = (cardOf: (askId: string) => string) => (id: string) => id.slice(cardOf('').length);

    for (const restart of [true, false]) {
      const read = restart ? 'the first read after a restart' : 'a late read after a pruned one';

      it(`takes no reply for the run after a restart that names it, once ${read} held a stale copy of the report that first named the run, after a person answered the report`, async () => {
        const { host, boot, cardOf, before, kept, run, filed } = await staleCopy(restart, answeredLater, later);
        // Restart. The bodyless list names run x now, T3's run list says when it started, and the read after it holds only progress.
        host.state.shell = { ...answeredLater, updatedAt: at(5), latestRunId: 'run-x' };
        host.state.runs = [{ id: 'run-x', status: 'failed', startedAt: at(1) }];
        host.state.messages = [working];
        const second = await boot();
        const open = (await cards(second.call)).map(shortId(cardOf));
        const { status } = await second.reply(cardOf('failed:run-x'));
        // The answer stands as it closed, and takes from the copy only the run it names. No report is filed.
        const final = { answered: true, by: 'later', tie: false, report: 'failed-report', reportAt: at(3) };
        expect({ before, kept, run, filed, open, status, dispatches: host.state.sent.length }).toEqual({
          before: final, kept: final, run: 'run-x', filed: null, open: [], status: 409, dispatches: 0,
        });
      }, 30_000);

      it(`takes a reply for the report a full read shows open, once ${read} held a stale copy of it that first named its run, after an answer of the report's own moment`, async () => {
        const { host, cardOf, last, before, kept, run, filed } = await staleCopy(restart, answeredSame, same);
        // T3's full read lists the message of the report's own moment before the report: it answered something earlier.
        host.state.messages = [older, same, { ...report, runId: 'run-x' }];
        await list(host, answeredSame);
        const open = (await cards(last.call)).map(shortId(cardOf));
        const { status } = await last.reply(cardOf('failed-report'));
        // The answer stays one of the report's own moment, as recorded, while it learns the run.
        const tie = { answered: true, by: 'same-moment', tie: true, report: 'failed-report', reportAt: at(3) };
        expect({ before, kept, run, filed, open, status, dispatches: host.state.sent.length }).toEqual({
          before: tie, kept: tie, run: 'run-x', filed: null, open: ['failed-report'], status: 200, dispatches: 1,
        });
      }, 30_000);

      it(`takes a reply for a newer run that failed after the answer, once ${read} held a stale copy of the report that named the answered run`, async () => {
        const { host, boot, cardOf } = await staleCopy(restart, answeredLater, later);
        // Restart. Run y started after the person's answer and failed too. The read after it holds only progress.
        host.state.shell = { ...answeredLater, updatedAt: at(6), latestRunId: 'run-y' };
        host.state.runs = [{ id: 'run-x', status: 'failed', startedAt: at(1) }, { id: 'run-y', status: 'failed', startedAt: at(4.5) }];
        host.state.messages = [working];
        const second = await boot();
        const open = (await cards(second.call)).map(shortId(cardOf));
        const { status } = await second.reply(cardOf('failed:run-y'));
        expect({ open, status, dispatches: host.state.sent.length }).toEqual({ open: ['failed:run-y'], status: 200, dispatches: 1 });
      }, 30_000);
    }
  });
});

describe('Network routes need https', () => {
  it('refuses plain http off this device unless insecure LAN routes are allowed', () => {
    for (const url of ['http://workstation.local:3773', 'http://192.168.1.20:3773', 'http://100.64.0.10:3373',
      'http://dev-laptop.example.ts.net']) {
      expect(() => transport.target(url)).toThrow('https');
      expect(transport.target(url, undefined, false, true).origin).toBe(url);
    }
    const code = randomUUID();
    expect(() => transport.directTarget({ mode: 'direct', url: 'http://workstation.local:3773', code })).toThrow('https');
    expect(transport.directTarget({ mode: 'direct', url: 'http://workstation.local:3773', code }, true).target.kind).toBe('lan');
    expect(transport.target('http://127.0.0.1:3773').kind).toBe('local');
    expect(transport.target('http://localhost:3773').kind).toBe('local');
    expect(transport.target('https://workstation.local:3773').kind).toBe('lan');
  });

  it('refuses to pair over plain LAN http through the route', async () => {
    const { call } = await fixture();
    const res = await call('POST', '/pair', { mode: 'direct', url: 'http://workstation.local:3773', code: randomUUID() });
    expect(res.status).toBe(400);
    expect((await call('GET')).body.environments).toEqual([]);
  });
});

type Mock = Awaited<ReturnType<typeof mockServer>>;

/** T3's data folder as T3 lays it out, and a `t3` command that mints the mock's pairing code. */
function localT3(host: Mock, options: { cli?: boolean; identity?: boolean } = {}) {
  const root = temporary();
  const dir = path.join(root, 'userdata');
  mkdirSync(path.join(root, 'bin'), { recursive: true });
  mkdirSync(dir, { recursive: true });
  if (options.identity !== false) writeFileSync(path.join(dir, 'environment-id'), host.id);
  writeFileSync(path.join(dir, 'server-runtime.json'), JSON.stringify({ port: host.port }));
  const cli = path.join(root, 'bin', 't3');
  const args = path.join(root, 'cli-args');
  const installCli = () =>
    writeFileSync(cli, `#!/bin/sh\nprintf '%s\\n' "$@" >> '${args}'\nprintf '{"credential":"${host.code}"}'\n`, { mode: 0o755 });
  if (options.cli !== false) installCli();
  const reader = path.join(root, 'bin', 't3-history');
  return {
    root, dir, cli, reader, installCli,
    /** Every argument the command was called with, one per line. */
    args: () => { try { return readFileSync(args, 'utf8').split('\n'); } catch { return []; } },
    /** Installs a history reader that reads, and leaves T3's database in the folder, so local history can be read. */
    readable: () => {
      writeFileSync(reader, WORKING_READER, { mode: 0o755 });
      writeFileSync(path.join(dir, 'statev2.sqlite'), '');
    },
  };
}

/** An inbox database that has synced before, so the install counts as existing. */
function existingDatabase(root: string) {
  const dbPath = path.join(root, 'inbox.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec("CREATE TABLE kv_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL); INSERT INTO kv_meta VALUES ('last_synced_at', '" + date + "')");
  db.close();
  return dbPath;
}

async function boot(dbPath: string, t3: ReturnType<typeof localT3>, overrides: Partial<RuntimeConfig> = {}) {
  const { app, store, sync, environments, config } = await createApp({ dbPath, disableTimer: true, uploadsDir: path.join(t3.root, 'uploads'),
    configOverride: { t3DataDir: t3.dir, t3CliBin: t3.cli, t3HistoryBin: t3.reader, apiToken: null, ...overrides } });
  let closed = false;
  const close = async () => { if (!closed) { closed = true; await app.close(); } };
  cleanup.push(close);
  const call = async (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url = '', payload?: object) => {
    const res = await app.inject({ method, url: '/api/environments' + url, payload });
    return { status: res.statusCode, body: res.json() };
  };
  const machines = async () => (await call('GET')).body.environments as EnvironmentView[];
  return { app, store, sync, environments, config, call, machines, close };
}

describe('This device joins Connections on its own', () => {
  it('adds this device over T3\'s interface on an existing install, with a name and the scope for linked machines', async () => {
    const host = await mockServer('dev-laptop');
    host.state.capabilities = { peerLinks: true };
    const t3 = localT3(host);
    const { machines, store } = await boot(existingDatabase(t3.root), t3, { t3EnvironmentId: host.id });
    await vi.waitFor(async () => expect((await machines())[0]).toMatchObject({ id: host.id, name: host.id, status: 'online' }), { timeout: 5000 });
    const [device] = await machines();
    expect(device.routes).toMatchObject([{ kind: 'local', mode: 'rpc', origin: host.origin }]);
    expect(device.localFallback).toBe(false);
    const args = t3.args();
    expect(args.slice(0, 5)).toEqual(['auth', 'pairing', 'create', '--base-dir', t3.root]);
    expect(args).toContain('access:read');
    expect(host.auth.scopes).toEqual(['orchestration:read', 'orchestration:operate', 'access:read']);
    // The code and the session never leave the server.
    expect(JSON.stringify(device).includes(host.code)).toBe(false);
    expect(store.db.prepare('SELECT COUNT(*) AS n FROM t3_route_sessions').get()).toEqual({ n: 1 });
  });

  it('asks an older T3 for the usual scopes only', async () => {
    const host = await mockServer('dev-laptop');
    const t3 = localT3(host);
    const { machines } = await boot(existingDatabase(t3.root), t3, { t3EnvironmentId: host.id });
    await vi.waitFor(async () => expect((await machines())[0]?.status).toBe('online'), { timeout: 5000 });
    expect(t3.args()).not.toContain('access:read');
    expect(host.auth.scopes).toEqual(['orchestration:read', 'orchestration:operate']);
  });

  it('waits for setup on a fresh install, adds nothing when setup is skipped, and joins once setup completes', async () => {
    const host = await mockServer('dev-laptop');
    const t3 = localT3(host);
    const { machines, app } = await boot(path.join(t3.root, 'inbox.sqlite'), t3, { t3EnvironmentId: host.id });
    const settle = () => new Promise((resolve) => setTimeout(resolve, 300));
    await settle();
    expect(await machines()).toEqual([]);
    expect(t3.args()).toEqual([]);
    const finish = async (payload: object) => {
      const version = (await app.inject({ method: 'GET', url: '/api/onboarding/state' })).json().state.version;
      return app.inject({ method: 'POST', url: '/api/onboarding/complete', payload: { expectedVersion: version, ...payload } });
    };
    expect((await finish({ skipped: true })).statusCode).toBe(200);
    await settle();
    expect(await machines()).toEqual([]);
    expect((await finish({})).statusCode).toBe(200);
    await vi.waitFor(async () => expect((await machines())[0]).toMatchObject({ id: host.id, status: 'online' }), { timeout: 5000 });
  });

  it('starts this device with the local fallback on when setup completes and the history reader reads', async () => {
    const host = await mockServer('dev-laptop');
    const t3 = localT3(host);
    t3.readable();
    const { machines, app } = await boot(path.join(t3.root, 'inbox.sqlite'), t3, { t3EnvironmentId: host.id });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await machines()).toEqual([]);
    const version = (await app.inject({ method: 'GET', url: '/api/onboarding/state' })).json().state.version;
    expect((await app.inject({ method: 'POST', url: '/api/onboarding/complete', payload: { expectedVersion: version } })).statusCode).toBe(200);
    // The reader was not needed before setup, so the check after it reads through it first.
    await vi.waitFor(async () => expect((await machines())[0]).toMatchObject({ id: host.id, status: 'online', localFallback: true }), { timeout: 5000 });
  });

  it('remembers a disconnect of this device across a restart until the operator pairs it again', async () => {
    const host = await mockServer('dev-laptop');
    const t3 = localT3(host);
    const dbPath = existingDatabase(t3.root);
    const first = await boot(dbPath, t3, { t3EnvironmentId: host.id });
    await vi.waitFor(async () => expect((await first.machines())[0]?.status).toBe('online'), { timeout: 5000 });
    expect((await first.call('DELETE', '/' + host.id)).status).toBe(200);
    await first.close();

    const second = await boot(dbPath, t3, { t3EnvironmentId: host.id });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await second.machines()).toEqual([]);
    expect((await second.call('POST', '/pair', { mode: 'local' })).status).toBe(200);
    await second.close();

    const third = await boot(dbPath, t3, { t3EnvironmentId: host.id });
    await vi.waitFor(async () => expect((await third.machines())[0]?.status).toBe('online'), { timeout: 5000 });
    expect(await third.machines()).toHaveLength(1);
  });

  it('turns the local fallback on when the operator pairs this device in setup and the history reader reads', async () => {
    const host = await mockServer('dev-laptop');
    const t3 = localT3(host);
    t3.readable();
    // A fresh install reads nothing through the reader before setup's connect screen pairs this device.
    const { machines, call } = await boot(path.join(t3.root, 'inbox.sqlite'), t3, { t3EnvironmentId: host.id });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(localHistoryState({ t3HistoryBin: t3.reader, t3DataDir: t3.dir })).toBe('unknown');
    const res = await call('POST', '/pair', { mode: 'local' });
    expect(res.status).toBe(200);
    expect(res.body.environment).toMatchObject({ id: host.id, localFallback: true, thisDevice: true });
    await vi.waitFor(async () => expect((await machines())[0]?.status).toBe('online'), { timeout: 5000 });
    // T3 stops: this device reads its local history instead of going offline.
    await host.close();
    await vi.waitFor(async () => expect((await machines())[0]?.status).toBe('compatibility'), { timeout: 5000 });
  });

  it('files no card and sends no alert from the stream after a restart until the reader\'s first check answers', async () => {
    /** A reader whose answers wait until `gate` exists, as a slow first read after a start does. */
    const gated = (gate: string, reads: boolean) => '#!/bin/sh\n' + `while [ ! -f '${gate}' ]; do sleep 0.05; done\n` +
      (reads ? WORKING_READER.replace('#!/bin/sh\n', '') : 'echo "t3-history: SQLite: no such table" >&2\nexit 2\n');
    const exchange = transport.exchange;
    vi.spyOn(transport, 'exchange').mockImplementation(async (...args: Parameters<typeof exchange>) =>
      ({ ...(await exchange(...args)), expiresAt: Date.now() + 60 * 60_000 }));
    const notify = vi.spyOn(SyncEngine.prototype, 'notifyCards');
    const recorded = vi.spyOn(EnvironmentAskStore.prototype, 'record');
    for (const reads of [true, false]) {
      const host = await mockServer('dev-laptop');
      const t3 = localT3(host);
      const dbPath = existingDatabase(t3.root);
      // The agent asks only once the inbox is closed: an ask that has a card already keeps it through a restart.
      host.state.messages = [];
      const first = await boot(dbPath, t3, { t3EnvironmentId: host.id });
      await vi.waitFor(async () => expect((await first.machines())[0]?.status).toBe('online'), { timeout: 5000 });
      await first.close();
      host.state.messages = null;

      const gate = path.join(t3.root, 'reader-gate');
      writeFileSync(t3.reader, gated(gate, reads), { mode: 0o755 });
      writeFileSync(path.join(t3.dir, 'statev2.sqlite'), '');
      notify.mockClear();
      recorded.mockClear();
      const second = await boot(dbPath, t3, { t3EnvironmentId: host.id });
      const cards = async () => (await second.call('GET', '/feed')).body.cards as InboxCard[];
      const streamed = () => notify.mock.calls.flatMap(([sent]) => sent).filter((card) => card.id.startsWith('@' + host.id + '/'));
      // The first boot can leave the row behind. Wait for this boot to process the stream.
      await vi.waitFor(() => expect(recorded.mock.calls.some(([ask]) => ask.environmentId === host.id)).toBe(true),
        { timeout: 5000 });
      expect(second.store.db.prepare('SELECT COUNT(*) AS n FROM environment_asks').get()).toEqual({ n: 1 });
      expect(localHistoryState({ t3HistoryBin: t3.reader, t3DataDir: t3.dir })).toBe('unknown');
      expect(await cards()).toEqual([]);
      expect(streamed()).toEqual([]);

      writeFileSync(gate, '');
      await vi.waitFor(() => expect(localHistoryState({ t3HistoryBin: t3.reader, t3DataDir: t3.dir }))
        .toBe(reads ? 'readable' : 'unreadable'), { timeout: 5000 });
      if (reads) {
        // The reader files this device's asks: the stream's shows only when that takes too long.
        await new Promise((resolve) => setTimeout(resolve, 200));
        expect(await cards()).toEqual([]);
        expect(streamed()).toEqual([]);
      } else {
        // The reader does not read, so the stream's ask shows and alerts now, once.
        await vi.waitFor(async () => expect(await cards()).toHaveLength(1), { timeout: 5000 });
        // The card can appear before the notification. Also catch a second alert after the first.
        await vi.waitFor(() => expect(streamed()).toHaveLength(1), { timeout: 5000 });
        await new Promise((resolve) => setTimeout(resolve, 200));
        expect(streamed()).toHaveLength(1);
      }
      await second.close();
    }
  });

  it('renews this device\'s session through the t3 command when it nears its end or is rejected, and keeps a long one', async () => {
    const host = await mockServer('dev-laptop');
    const t3 = localT3(host);
    const dbPath = existingDatabase(t3.root);
    const exchange = transport.exchange;
    let lifetime = 5 * 60_000;
    vi.spyOn(transport, 'exchange').mockImplementation(async (...args: Parameters<typeof exchange>) =>
      ({ ...(await exchange(...args)), expiresAt: Date.now() + lifetime }));
    const pairings = () => t3.args().filter((arg) => arg === 'create').length;
    const online = async (app: Awaited<ReturnType<typeof boot>>) =>
      vi.waitFor(async () => expect((await app.machines())[0]?.status).toBe('online'), { timeout: 5000 });
    const restart = async () => {
      const app = await boot(dbPath, t3, { t3EnvironmentId: host.id });
      await online(app);
      // Startup probes, then checks the session; give that check time to finish.
      await new Promise((resolve) => setTimeout(resolve, 300));
      await online(app);
      return app;
    };

    // The first session ends within ten minutes, so the next start mints a new one.
    await (await restart()).close();
    expect(pairings()).toBe(1);
    lifetime = 60 * 60_000;
    await (await restart()).close();
    expect(pairings()).toBe(2);

    // A session with an hour left is kept.
    await (await restart()).close();
    expect(pairings()).toBe(2);

    // T3 rejects the stored session, so the next start pairs again and comes back online.
    host.auth.token = randomUUID();
    const last = await restart();
    expect(pairings()).toBe(3);
    expect(last.store.db.prepare('SELECT COUNT(*) AS n FROM t3_route_sessions').get()).toEqual({ n: 1 });
    expect(await last.machines()).toHaveLength(1);
  });

  it('pairs this device through the t3 command at most once every five minutes on its own, and at once when setup completes', async () => {
    const host = await mockServer('dev-laptop');
    const t3 = localT3(host);
    const { app, machines, environments } = await boot(existingDatabase(t3.root), t3, { t3EnvironmentId: host.id });
    await vi.waitFor(async () => expect((await machines())[0]?.status).toBe('online'), { timeout: 5000 });
    const pairings = () => t3.args().filter((arg) => arg === 'create').length;
    expect(pairings()).toBe(1);
    // The mock's sessions last a minute, so every check finds this one about to end.
    const now = Date.now.bind(Date);
    const later = (ms: number) => vi.spyOn(Date, 'now').mockImplementation(() => now() + ms);

    later(2 * 60_000);
    await environments.checkLocal();
    expect(pairings()).toBe(1);
    later(6 * 60_000);
    await environments.checkLocal();
    expect(pairings()).toBe(2);
    await vi.waitFor(async () => expect((await machines())[0]?.status).toBe('online'), { timeout: 5000 });

    // Finishing setup is the operator asking for this device, so it does not wait.
    const version = (await app.inject({ method: 'GET', url: '/api/onboarding/state' })).json().state.version;
    const res = await app.inject({ method: 'POST', url: '/api/onboarding/complete', payload: { expectedVersion: version } });
    expect(res.statusCode).toBe(200);
    await vi.waitFor(() => expect(pairings()).toBe(3), { timeout: 5000 });
  });

  it('leaves this device\'s settings alone when T3 stops before a renewal, and renews once T3 answers', async () => {
    const host = await mockServer('dev-laptop');
    const t3 = localT3(host);
    t3.readable();
    const { machines, environments, call } = await boot(existingDatabase(t3.root), t3, { t3EnvironmentId: host.id });
    await vi.waitFor(async () => expect((await machines())[0]?.status).toBe('online'), { timeout: 5000 });
    const pairings = () => t3.args().filter((arg) => arg === 'create').length;
    expect(pairings()).toBe(1);
    // The reader works, so the device starts out falling back to it. The operator turns that off.
    expect((await machines())[0]?.localFallback).toBe(true);
    expect((await call('PATCH', '/' + host.id, { localFallback: false })).status).toBe(200);
    const now = Date.now.bind(Date);
    const later = (ms: number) => vi.spyOn(Date, 'now').mockImplementation(() => now() + ms);

    // T3 stops while the session nears its end: the check waits for T3 and does not read local history instead.
    host.state.reject = true;
    host.drop();
    writeFileSync(path.join(t3.dir, 'server-runtime.json'), JSON.stringify({ port: 1024 }));
    later(6 * 60_000);
    await environments.checkLocal();
    expect(pairings()).toBe(1);
    expect((await machines())[0]).toMatchObject({ localFallback: false, routes: [{ kind: 'local', mode: 'rpc' }] });

    // T3 answers again, and the next check half a minute later renews the session.
    host.state.reject = false;
    writeFileSync(path.join(t3.dir, 'server-runtime.json'), JSON.stringify({ port: host.port }));
    later(6 * 60_000 + 31_000);
    await environments.checkLocal();
    expect(pairings()).toBe(2);
    await vi.waitFor(async () => expect((await machines())[0]?.status).toBe('online'), { timeout: 5000 });
    expect((await machines())[0]?.localFallback).toBe(false);
  });

  it('starts the history reader to check it only when no read through it worked lately', async () => {
    // A session with an hour left, so no check renews the pairing, which reads as well.
    const exchange = transport.exchange;
    vi.spyOn(transport, 'exchange').mockImplementation(async (...args: Parameters<typeof exchange>) =>
      ({ ...(await exchange(...args)), expiresAt: Date.now() + 60 * 60_000 }));
    const host = await mockServer('dev-laptop');
    // An ask that waits for the reader keeps every check going.
    host.state.lastMessage = { ...ask, text: 'The compact layout is done.' };
    const t3 = localT3(host);
    t3.readable();
    const log = path.join(t3.root, 'starts');
    writeFileSync(t3.reader, WORKING_READER.replace('\n', `\necho start >> '${log}'\n`), { mode: 0o755 });
    const { machines, environments, config } = await boot(existingDatabase(t3.root), t3, { t3EnvironmentId: host.id });
    await vi.waitFor(async () => expect((await machines())[0]?.status).toBe('online'), { timeout: 5000 });
    await environments.checkLocal();
    const starts = () => readFileSync(log, 'utf8').split('\n').length;
    const before = starts();
    await environments.checkLocal();
    await environments.checkLocal();
    expect(starts()).toBe(before);

    // A sync's read failed: the next check looks for itself.
    noteHistoryRead(config, false);
    await environments.checkLocal();
    expect(starts()).toBe(before + 1);

    const now = performance.now.bind(performance);
    vi.spyOn(performance, 'now').mockImplementation(() => now() + 6 * 60_000);
    await environments.checkLocal();
    expect(starts()).toBe(before + 2);
  });

  it('keeps a disconnect the operator makes while a renewal runs, across a restart', async () => {
    const host = await mockServer('dev-laptop');
    const t3 = localT3(host);
    const dbPath = existingDatabase(t3.root);
    const first = await boot(dbPath, t3, { t3EnvironmentId: host.id });
    await vi.waitFor(async () => expect((await first.machines())[0]?.status).toBe('online'), { timeout: 5000 });
    // The next code takes a while to mint, so the renewal is still running when the operator disconnects.
    writeFileSync(t3.cli, `#!/bin/sh\nsleep 1\nprintf '{"credential":"${host.code}"}'\n`);
    const now = Date.now.bind(Date);
    vi.spyOn(Date, 'now').mockImplementation(() => now() + 6 * 60_000);
    const renewal = first.environments.checkLocal();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect((await first.call('DELETE', '/' + host.id)).status).toBe(200);
    await renewal;
    expect(await first.machines()).toEqual([]);
    await first.close();

    const second = await boot(dbPath, t3, { t3EnvironmentId: host.id });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await second.machines()).toEqual([]);
  });

  it('mints no second code within five minutes when T3 does not accept the first', async () => {
    const host = await mockServer('dev-laptop');
    // T3 takes the code but rejects the session it gives.
    host.state.reject = true;
    const t3 = localT3(host);
    const { machines, environments } = await boot(existingDatabase(t3.root), t3, { t3EnvironmentId: host.id });
    const pairings = () => t3.args().filter((arg) => arg === 'create').length;
    await vi.waitFor(() => expect(pairings()).toBe(1), { timeout: 5000 });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(await machines()).toEqual([]);
    const now = Date.now.bind(Date);
    const later = (ms: number) => vi.spyOn(Date, 'now').mockImplementation(() => now() + ms);
    later(40_000);
    await environments.checkLocal();
    expect(pairings()).toBe(1);
    host.state.reject = false;
    later(6 * 60_000);
    await environments.checkLocal();
    expect(pairings()).toBe(2);
    await vi.waitFor(async () => expect((await machines())[0]?.status).toBe('online'), { timeout: 5000 });
  });

  it('starts no five-minute wait while the t3 command is missing, so the next check pairs once it is back', async () => {
    const host = await mockServer('dev-laptop');
    const t3 = localT3(host, { cli: false });
    t3.readable();
    const { machines, environments } = await boot(existingDatabase(t3.root), t3, { t3EnvironmentId: host.id });
    // Without the command, this device reads local history, and nothing was minted.
    await vi.waitFor(async () => expect((await machines())[0]).toMatchObject({ id: host.id, status: 'compatibility' }), { timeout: 5000 });
    expect(t3.args()).toEqual([]);
    // The command is back before the next check, half a minute on.
    t3.installCli();
    const now = Date.now.bind(Date);
    vi.spyOn(Date, 'now').mockImplementation(() => now() + 31_000);
    await environments.checkLocal();
    expect(t3.args().filter((arg) => arg === 'create')).toHaveLength(1);
    await vi.waitFor(async () => expect((await machines())[0]).toMatchObject({
      status: 'online', routes: [{ kind: 'local', mode: 'rpc', origin: host.origin }],
    }), { timeout: 5000 });
  });

  it('starts no five-minute wait when the t3 command cannot start, so the next check pairs once it can', async () => {
    const host = await mockServer('dev-laptop');
    const t3 = localT3(host, { cli: false });
    t3.readable();
    // The command is there but cannot run.
    writeFileSync(t3.cli, `#!/bin/sh\nprintf '{"credential":"${host.code}"}'\n`, { mode: 0o644 });
    const { machines, environments } = await boot(existingDatabase(t3.root), t3, { t3EnvironmentId: host.id });
    await vi.waitFor(async () => expect((await machines())[0]).toMatchObject({ id: host.id, status: 'compatibility' }), { timeout: 5000 });
    chmodSync(t3.cli, 0o755);
    const now = Date.now.bind(Date);
    vi.spyOn(Date, 'now').mockImplementation(() => now() + 31_000);
    await environments.checkLocal();
    await vi.waitFor(async () => expect((await machines())[0]).toMatchObject({
      status: 'online', routes: [{ kind: 'local', mode: 'rpc', origin: host.origin }],
    }), { timeout: 5000 });
  });

  it('moves from local history to T3\'s interface at the next check once T3 answers', async () => {
    const host = await mockServer('dev-laptop');
    const t3 = localT3(host);
    t3.readable();
    writeFileSync(path.join(t3.dir, 'server-runtime.json'), JSON.stringify({ port: 1024 }));
    const { machines, environments } = await boot(existingDatabase(t3.root), t3, { t3EnvironmentId: host.id });
    await vi.waitFor(async () => expect((await machines())[0]?.status).toBe('compatibility'), { timeout: 5000 });
    writeFileSync(path.join(t3.dir, 'server-runtime.json'), JSON.stringify({ port: host.port }));
    const now = Date.now.bind(Date);
    vi.spyOn(Date, 'now').mockImplementation(() => now() + 40_000);
    await environments.checkLocal();
    await vi.waitFor(async () => expect((await machines())[0]).toMatchObject({
      status: 'online', routes: [{ kind: 'local', mode: 'rpc', origin: host.origin }],
    }), { timeout: 5000 });
  });

  it('pairs with T3 again when it starts on another port while the session still holds', async () => {
    const first = await mockServer('dev-laptop');
    const t3 = localT3(first);
    const exchange = transport.exchange;
    vi.spyOn(transport, 'exchange').mockImplementation(async (...args: Parameters<typeof exchange>) =>
      ({ ...(await exchange(...args)), expiresAt: Date.now() + 60 * 60_000 }));
    const { machines, environments, call } = await boot(existingDatabase(t3.root), t3, { t3EnvironmentId: first.id });
    await vi.waitFor(async () => expect((await machines())[0]?.status).toBe('online'), { timeout: 5000 });
    // T3 stops, then starts again on another port with the same identity.
    await first.close();
    await call('POST', '/probe-all');
    await vi.waitFor(async () => expect((await machines())[0]?.routes[0]?.health).toBe('offline'), { timeout: 5000 });
    const second = await mockServer('dev-laptop');
    writeFileSync(t3.cli, `#!/bin/sh\nprintf '{"credential":"${second.code}"}'\n`);
    writeFileSync(path.join(t3.dir, 'server-runtime.json'), JSON.stringify({ port: second.port }));
    const now = Date.now.bind(Date);
    vi.spyOn(Date, 'now').mockImplementation(() => now() + 6 * 60_000);
    await environments.checkLocal();
    await vi.waitFor(async () => expect((await machines())[0]).toMatchObject({
      status: 'online', routes: [{ kind: 'local', mode: 'rpc', origin: second.origin }],
    }), { timeout: 5000 });
  });

  it('pairs with the usual scopes when T3 offers linked machines but will not grant reading them', async () => {
    const host = await mockServer('dev-laptop');
    host.state.capabilities = { peerLinks: true };
    host.state.grantable = ['orchestration:read', 'orchestration:operate'];
    const t3 = localT3(host);
    const { machines } = await boot(existingDatabase(t3.root), t3, { t3EnvironmentId: host.id });
    await vi.waitFor(async () => expect((await machines())[0]?.status).toBe('online'), { timeout: 5000 });
    expect(host.auth.scopes).toEqual(['orchestration:read', 'orchestration:operate']);
    // The refused code may be spent, so a second one paired.
    expect(t3.args().filter((arg) => arg === 'create')).toHaveLength(2);
    expect(t3.args().filter((arg) => arg === 'access:read')).toHaveLength(1);
  });

  it('reads local history when T3 does not answer, and adds nothing when nothing can be read', async () => {
    const host = await mockServer('dev-laptop');
    const t3 = localT3(host);
    writeFileSync(path.join(t3.dir, 'server-runtime.json'), JSON.stringify({ port: 1024 }));
    const dbPath = existingDatabase(t3.root);
    const none = await boot(dbPath, t3, { t3EnvironmentId: host.id });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await none.machines()).toEqual([]);
    await none.close();

    t3.readable();
    const { machines } = await boot(dbPath, t3, { t3EnvironmentId: host.id });
    await vi.waitFor(async () => expect((await machines())[0]).toMatchObject({
      id: host.id, status: 'compatibility', localFallback: true, routes: [{ kind: 'local', mode: 'compatibility' }],
    }), { timeout: 5000 });
  });

  it('keeps this device\'s T3 route and session when T3 stops and the device is paired for local history', async () => {
    const host = await mockServer('dev-laptop');
    const t3 = localT3(host);
    t3.readable();
    const { machines, call, store } = await boot(existingDatabase(t3.root), t3, { t3EnvironmentId: host.id });
    await vi.waitFor(async () => expect((await machines())[0]?.status).toBe('online'), { timeout: 5000 });
    const sessionRow = () => store.db.prepare("SELECT value FROM t3_route_sessions WHERE kind = 'local'").get();
    const before = sessionRow();
    host.state.reject = true;
    host.drop();
    writeFileSync(path.join(t3.dir, 'server-runtime.json'), JSON.stringify({ port: 1024 }));
    const res = await call('POST', '/pair', { mode: 'local', compatibility: true });
    expect(res.status).toBe(200);
    expect(res.body.environment).toMatchObject({ localFallback: true, routes: [{ kind: 'local', mode: 'rpc', origin: host.origin }] });
    expect(sessionRow()).toEqual(before);
    await vi.waitFor(async () => expect((await machines())[0]?.status).toBe('compatibility'), { timeout: 5000 });
  });

  it('moves a placeholder stored before T3 wrote its identity to that identity on the next start', async () => {
    const host = await mockServer('dev-laptop');
    const t3 = localT3(host, { identity: false });
    t3.readable();
    const dbPath = existingDatabase(t3.root);
    const first = await boot(dbPath, t3, { t3EnvironmentId: 'local' });
    // With no identity, nothing names this device, so the server stores nothing by itself.
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(await first.machines()).toEqual([]);
    // An earlier build, or the operator, stored this device under the placeholder.
    expect((await first.call('POST', '/pair', { mode: 'local', compatibility: true })).status).toBe(200);
    await vi.waitFor(async () => expect((await first.machines())[0]).toMatchObject({ id: 'local', status: 'compatibility' }), { timeout: 5000 });
    await first.close();

    // T3 wrote its identity while the server was stopped, so the next start reads it.
    writeFileSync(path.join(t3.dir, 'environment-id'), host.id);
    const second = await boot(dbPath, t3, { t3EnvironmentId: host.id });
    // It moves at startup, before T3 is asked anything.
    expect((await second.machines()).map((m) => m.id)).toEqual([host.id]);
    await vi.waitFor(async () => expect((await second.machines())[0]?.status).toBe('online'), { timeout: 5000 });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect((await second.machines()).map((m) => m.id)).toEqual([host.id]);
  });

  it('keeps this device out after the operator deletes the placeholder, when T3 writes its identity later, until the operator pairs it', async () => {
    const host = await mockServer('dev-laptop');
    const t3 = localT3(host, { identity: false });
    t3.readable();
    const dbPath = existingDatabase(t3.root);
    const first = await boot(dbPath, t3);
    expect((await first.call('POST', '/pair', { mode: 'local', compatibility: true })).status).toBe(200);
    // The operator deletes the placeholder, the only record of this device on an install not bound yet.
    expect((await first.call('DELETE', '/local')).status).toBe(200);
    expect(await first.machines()).toEqual([]);
    // T3 writes its identity while the server runs, and again before the next start.
    writeFileSync(path.join(t3.dir, 'environment-id'), host.id);
    await first.environments.registerLocal();
    await first.call('POST', '/probe-all');
    expect(await first.machines()).toEqual([]);
    await first.close();
    const second = await boot(dbPath, t3);
    await second.environments.registerLocal();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect([await second.machines(), second.config.t3BoundEnvironmentId, host.state.sockets]).toEqual([[], undefined, 0]);
    expect(t3.args().filter((arg) => arg === 'pairing')).toEqual([]);
    // Only the operator's own pairing brings it back, and binds the install.
    const paired = await second.call('POST', '/pair', { mode: 'local' });
    expect(paired.status, JSON.stringify(paired.body)).toBe(200);
    expect((await second.machines()).map((m) => m.id)).toEqual([host.id]);
    expect(second.config.t3BoundEnvironmentId).toBe(host.id);
    expect(second.store.db.prepare("SELECT key FROM t3_environment_settings WHERE key LIKE 'removed:%'").all()).toEqual([]);
  }, 15_000);

  it('drops a stored placeholder when this device is also stored under T3\'s identity', async () => {
    const host = await mockServer('dev-laptop');
    const t3 = localT3(host);
    t3.readable();
    const dbPath = existingDatabase(t3.root);
    const first = await boot(dbPath, t3, { t3EnvironmentId: host.id });
    await vi.waitFor(async () => expect((await first.machines())[0]?.status).toBe('online'), { timeout: 5000 });
    await first.close();
    // An earlier build also kept the placeholder it read local history under before T3 had an identity.
    const db = new DatabaseSync(dbPath);
    const stored = JSON.parse(String((db.prepare('SELECT data FROM t3_environments WHERE id = ?').get(host.id) as { data: string }).data));
    db.prepare('INSERT INTO t3_environments VALUES (?, ?)').run('local', JSON.stringify({
      ...stored, id: 'local', localFallback: true, activeRoute: null, preferredRoute: null,
      routes: [{ ...stored.routes[0], origin: null, latencyMs: null, mode: 'compatibility' }],
    }));
    db.close();

    const second = await boot(dbPath, t3, { t3EnvironmentId: host.id });
    expect((await second.machines()).map((m) => m.id)).toEqual([host.id]);
    await vi.waitFor(async () => expect((await second.machines())[0]?.status).toBe('online'), { timeout: 5000 });
  });

  it('adopts T3\'s identity when T3 wrote it after the server started, with one card and one thread per ask', async () => {
    const host = await mockServer('dev-laptop');
    const t3 = localT3(host, { identity: false });
    t3.readable();
    // The server started before T3 wrote its identity, so it holds the placeholder.
    const { machines, call, sync, store } = await boot(existingDatabase(t3.root), t3, { t3EnvironmentId: 'local' });
    // Before T3 has an identity, the operator pairs this device for local history under a placeholder.
    expect((await call('POST', '/pair', { mode: 'local', compatibility: true })).status).toBe(200);
    await vi.waitFor(async () => expect((await machines())[0]).toMatchObject({ id: 'local', status: 'compatibility' }), { timeout: 5000 });
    writeFileSync(path.join(t3.dir, 'environment-id'), host.id);
    expect((await call('POST', '/discover-local')).body).toMatchObject({ environmentId: host.id, mode: 'rpc' });
    expect((await machines()).map((m) => m.id)).toEqual([host.id]);
    expect((await call('POST', '/pair', { mode: 'local' })).status).toBe(200);
    await vi.waitFor(async () => expect((await machines())[0]?.status).toBe('online'), { timeout: 5000 });
    expect(await machines()).toHaveLength(1);
    // The local reader's card and the stream's ask are the same ask.
    store.upsertCard({
      id: 'local-ask', fingerprint: 'local-ask', kind: 'decision', workspace: 'workspace-b', priority: 'normal',
      basePriority: 'normal', score: 50, status: 'open', title: 'Pick a colour', summary: 'Pick a colour', body: 'Pick a colour',
      recommendedDefault: null, defaultDeadlinePkt: null, reversibleDefault: false, items: [], threadId: row.id,
      threadTitle: row.title, threadLink: null, sourceRef: null, sender: null, channel: null, buriedTurns: 0, askCreatedAt: date,
      snoozedUntil: null, resolvedAt: null, resolutionNote: null, appliedRuleIds: [], askMessageId: 'ask-id', metadata: {},
    });
    await vi.waitFor(async () => expect((await call('GET', '/feed')).body.threads).toHaveLength(1));
    const snapshot = sync.buildSnapshot();
    expect(snapshot.cards.filter((c) => c.status === 'open').map((c) => c.id)).toEqual(['local-ask']);
    expect(snapshot.workstreams.filter((w) => w.threadId === row.id || w.threadId.endsWith('/' + row.id))).toHaveLength(1);
  });
});

describe('A message to a thread of this device', () => {
  async function online() {
    const host = await mockServer('dev-laptop');
    const t3 = localT3(host);
    const { environments, machines } = await boot(existingDatabase(t3.root), t3, { t3EnvironmentId: host.id });
    await vi.waitFor(async () => expect((await machines())[0]?.status).toBe('online'), { timeout: 5000 });
    return { host, environments, ids: replyIds('note', 'record-1') };
  }

  it('goes into a settled thread only when the caller asks for that, under the ID it was given', async () => {
    const { host, environments, ids } = await online();
    host.state.thread = { id: row.id, title: row.title, createdBy: 'user', settledAt: row.updatedAt };
    expect(await environments.localReply(row.id, 'Sent.', { ids })).toMatchObject({ ok: false, failedBeforeDelivery: true, refused: true });
    expect(await environments.localReply(row.id, 'Sent.', { ids, settled: true })).toMatchObject({ ok: true });
    expect(host.state.sent).toMatchObject([{ commandId: ids.commandId, messageId: ids.messageId, text: 'Sent.' }]);
    // Archived and deleted threads stay closed.
    for (const shut of [{ archivedAt: row.updatedAt }, { deletedAt: row.updatedAt }]) {
      host.state.thread = { id: row.id, title: row.title, createdBy: 'user', settledAt: row.updatedAt, ...shut };
      expect(await environments.localReply(row.id, 'Sent.', { ids: replyIds('note', 'record-2'), settled: true })).toMatchObject({ ok: false, refused: true });
    }
    expect(host.state.sent).toHaveLength(1);
  });

  it('tells a no about the thread from a T3 that could not be asked', async () => {
    const { host, environments, ids } = await online();
    host.state.thread = { id: row.id, title: row.title, createdBy: 'agent' };
    expect(await environments.localReply(row.id, 'Sent.', { ids })).toMatchObject({ failedBeforeDelivery: true, refused: true, repeat: false });
    host.state.beforeRead = () => host.drop();
    expect(await environments.localReply(row.id, 'Sent.', { ids })).toMatchObject({ failedBeforeDelivery: true, refused: false, repeat: true });
    expect(host.state.sent).toEqual([]);
  });

  it('knows a T3 that hangs from one that answers and from one that is off', async () => {
    const { host, environments } = await online();
    const { timeout } = AbortSignal;
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => timeout.call(AbortSignal, Math.min(ms, 300)));
    expect(await environments.hangs()).toBe(false);
    host.state.hangs = true;
    expect(await environments.hangs()).toBe(true);
    await host.close();
    expect(await environments.hangs()).toBe(false);
  });
});

describe('The local reader owns this device\'s asks', () => {
  it('leaves this device\'s asks to the stream when the reader is installed but does not read', async () => {
    const f = await fixture();
    mkdirSync(path.dirname(f.reader), { recursive: true });
    writeFileSync(f.reader, BROKEN_READER, { mode: 0o755 });
    writeFileSync(path.join(f.dir, 'statev2.sqlite'), '');
    expect(await checkLocalHistory(f.config)).toBe(false);
    // Nothing else reads this device's history, so the stream's ask shows.
    await f.pair();
  });

  it('keeps the stream\'s ask and shows T3 offline when the reader opens an SQLite file that is not T3\'s', async () => {
    const f = await fixture();
    mkdirSync(path.dirname(f.reader), { recursive: true });
    writeFileSync(f.reader, SQL_READER, { mode: 0o755 });
    foreignDatabase(path.join(f.dir, 'statev2.sqlite'));
    // The file answers a bare query, and holds none of T3's tables.
    const { runT3Sql } = await import('../collectors/t3.js');
    expect(await runT3Sql(f.config, 'SELECT 1 AS ok')).toEqual({ rows: [{ ok: 1 }], error: null });
    expect(await checkLocalHistory(f.config)).toBe(false);
    await f.pair();
    expect((await f.call('POST', '/pair', { mode: 'local', compatibility: true })).status).toBe(404);
    const id = (await f.call('GET')).body.environments[0].id as string;
    expect((await f.call('PATCH', '/' + id, { localFallback: true })).status).toBe(200);
    // T3 stops: with no history to read, the machine is offline and its ask stays in the inbox.
    await f.host.close();
    await vi.waitFor(async () => expect((await f.call('GET')).body.environments[0].status).toBe('degraded'), { timeout: 5000 });
    expect((await f.call('GET', '/feed')).body.cards).toHaveLength(1);
  });

  it('shows one card and sends no alert from the stream while the reader reads this device\'s history', async () => {
    const f = await fixture();
    mkdirSync(path.dirname(f.reader), { recursive: true });
    writeFileSync(f.reader, WORKING_READER, { mode: 0o755 });
    writeFileSync(path.join(f.dir, 'statev2.sqlite'), '');
    expect(await checkLocalHistory(f.config)).toBe(true);
    const notify = vi.spyOn(f.sync, 'notifyCards');
    const res = await f.call('POST', '/pair', { mode: 'direct', url: f.host.origin, code: f.host.code });
    expect(res.status).toBe(200);
    await vi.waitFor(async () => expect((await f.call('GET', '/feed')).body.threads).toHaveLength(1));
    // A failed run the reader files under its own name, and an ask it has not read yet.
    f.host.update('orchestration.subscribeShell', { kind: 'thread.updated', thread: {
      ...row, status: 'failed', latestRunId: 'run-9', latestRunStartedAt: date, latestVisibleMessage: null } });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect((await f.call('GET', '/feed')).body.cards).toEqual([]);
    expect(f.sync.buildSnapshot().cards).toEqual([]);
    expect(notify.mock.calls.flatMap(([cards]) => cards)).toEqual([]);
    // Its stream still says what runs, and a reply to a stream ask is refused.
    const reply = await f.call('POST', '/' + f.host.id + '/reply', {
      environmentId: f.host.id, cardId: '@dev-laptop/same-thread/ask-id', threadId: row.id,
      requestId: randomUUID(), text: 'Use blue', confirmed: true });
    expect(reply.status).toBe(409);
    expect(f.host.state.sent).toEqual([]);
  });
});

describe('A self-paired thread is listed once', () => {
  it('lists a live run once while this device is not online', async () => {
    const f = await fixture();
    await f.pair();
    f.host.update('orchestration.subscribeShell', { kind: 'thread.updated', thread: {
      ...row, status: 'running', activeRunId: 'run-1', latestRunStartedAt: date, latestVisibleMessage: null } });
    const key = '@' + f.host.id + '/' + row.id;
    await vi.waitFor(async () => expect((await f.call('GET', '/feed')).body.activeRunsByThread).toHaveProperty([key]));
    const live = (await f.call('GET', '/feed')).body.workstreams.find((w: Workstream) => w.threadId === key);
    // The local reader holds the same thread and its run under the thread's own ID.
    f.store.replaceWorkstreams([{ ...live, id: row.id, threadId: row.id, threadLink: 't3-thread://v2/' + f.host.id + '/' + row.id }]);
    (f.sync as unknown as { activeRunsByThread: Map<string, unknown> }).activeRunsByThread.set(row.id, live.activeRun);
    f.host.state.reject = true;
    f.host.drop();
    await vi.waitFor(async () => expect((await f.call('GET')).body.environments[0].status).not.toBe('online'));
    const snapshot = f.sync.buildSnapshot();
    expect(Object.keys(snapshot.activeRunsByThread ?? {})).toEqual([row.id]);
    expect(snapshot.workstreams.filter((w) => w.threadId === row.id || w.threadId === key)).toHaveLength(1);
  });
});

describe('Machines linked in T3', () => {
  const peers = [
    { environmentId: 'build-box', label: 'Build box', status: 'reachable', access: 'operate', linkedAt: date, expiresAt: date,
      urls: ['https://build-box.example.ts.net/pair#token=secret', 'http://127.0.0.1:3773', 'https://user:pw@build.local:3773/x'] },
    { environmentId: 'dev-laptop', label: 'Itself', status: 'reachable', urls: [] },
    { environmentId: 'old-box', label: 'Old\nbox', status: 'expired', urls: ['not a url'], lastError: 'token rejected' },
    { environmentId: '../escape', label: 'Bad', status: 'reachable', urls: [] },
  ];

  it('lists unpaired linked machines under the machine that reports them, with origins only', async () => {
    const f = await fixture();
    f.host.state.capabilities = { peerLinks: true };
    f.host.state.links = peers;
    await f.pair();
    // A pairing link from T3 grants the usual scopes, so only names are read.
    await vi.waitFor(async () => expect((await f.call('GET')).body.summary.discovered).toBe(2));
    const list = (await f.call('GET')).body;
    expect(list.environments[0].linkedEnvironments).toEqual([
      { environmentId: 'build-box', label: 'Build box', status: 'unknown', routeHints: [] },
      { environmentId: 'old-box', label: 'Old box', status: 'unknown', routeHints: [] },
    ]);
    expect(f.host.state.calls.filter((tag) => tag.startsWith('peerLinks.'))).toEqual(['peerLinks.names']);
    expect(f.host.state.sockets).toBe(1);
  });

  it('reads addresses and status when the session may, and drops the reporting machine\'s own loopback', async () => {
    const f = await fixture();
    f.host.state.capabilities = { peerLinks: true };
    f.host.state.links = peers;
    vi.spyOn(transport, 'exchange').mockImplementation(async () => ({
      token: f.host.auth.token, expiresAt: Date.now() + 60_000, scopes: ['orchestration:read', 'orchestration:operate', 'access:read'],
    }));
    f.host.auth.scopes = ['orchestration:read', 'orchestration:operate', 'access:read'];
    expect((await f.call('POST', '/pair', { mode: 'direct', url: f.host.origin, code: f.host.code })).status).toBe(200);
    await vi.waitFor(async () => expect((await f.call('GET')).body.summary.discovered).toBe(2));
    const [machine] = (await f.call('GET')).body.environments;
    expect(machine.linkedEnvironments).toEqual([
      { environmentId: 'build-box', label: 'Build box', status: 'reachable', routeHints: [
        { kind: 'tailscale', origin: 'https://build-box.example.ts.net' }, { kind: 'lan', origin: 'https://build.local:3773' },
      ] },
      { environmentId: 'old-box', label: 'Old box', status: 'expired', routeHints: [] },
    ]);
    const body = JSON.stringify(machine);
    for (const secret of ['secret', 'token rejected', 'operate', 'user:pw']) expect(body.includes(secret)).toBe(false);
    expect(f.host.state.calls.filter((tag) => tag.startsWith('peerLinks.'))).toEqual(['peerLinks.list']);
  });

  it('names a linked machine with no label by its ID, cut to the name limit', () => {
    const id = 'a'.repeat(100);
    const linked = linkedEnvironment({ environmentId: id, label: ' \n ', status: 'reachable', urls: [] } as never);
    expect(linked?.label).toBe(id.slice(0, 80));
    expect(linkedEnvironmentSchema.safeParse(linked).success).toBe(true);
  });

  it('asks for no names after a refused list once T3 stopped offering linked machines, so its connection stays open', async () => {
    const f = await fixture();
    f.host.state.capabilities = { peerLinks: true };
    f.host.state.links = peers;
    const scopes = ['orchestration:read', 'orchestration:operate', 'access:read'];
    vi.spyOn(transport, 'exchange').mockImplementation(async () => ({ token: f.host.auth.token, expiresAt: Date.now() + 60_000, scopes }));
    f.host.auth.scopes = scopes;
    let release!: () => void;
    f.host.state.linksGate = new Promise<void>((resolve) => { release = resolve; });
    expect((await f.call('POST', '/pair', { mode: 'direct', url: f.host.origin, code: f.host.code })).status).toBe(200);
    await vi.waitFor(() => expect(f.host.state.calls).toContain('peerLinks.list'));
    // T3 stops offering linked machines and withdraws access while the list is on its way, and the list comes back refused.
    f.host.state.capabilities = null;
    f.host.auth.scopes = ['orchestration:read', 'orchestration:operate'];
    await f.call('POST', '/probe-all');
    release();
    await new Promise((resolve) => setTimeout(resolve, 200));
    const [machine] = (await f.call('GET')).body.environments;
    expect(machine.status).toBe('online');
    expect(machine.linkedEnvironments).toEqual([]);
    expect(f.host.state.calls.filter((tag) => tag.startsWith('peerLinks.'))).toEqual(['peerLinks.list']);
    expect(f.host.state.sockets).toBe(1);
  });

  it('never asks a T3 that does not advertise peer links, so its connection stays open', async () => {
    const f = await fixture();
    f.host.state.links = peers;
    await f.pair();
    await f.call('POST', '/probe-all');
    const list = (await f.call('GET')).body;
    expect(list.environments[0].linkedEnvironments).toEqual([]);
    expect(list.summary.discovered).toBe(0);
    expect(f.host.state.calls.some((tag) => tag.startsWith('peerLinks.'))).toBe(false);
    expect(f.host.state.sockets).toBe(1);
  });

  it('drops a linked-machine list that arrives after T3 stopped offering it, and keeps the list empty', async () => {
    const f = await fixture();
    f.host.state.capabilities = { peerLinks: true };
    f.host.state.links = peers;
    let release!: () => void;
    f.host.state.linksGate = new Promise<void>((resolve) => { release = resolve; });
    await f.pair();
    // The read is on its way when T3 stops offering linked machines, and a probe hears it.
    await vi.waitFor(() => expect(f.host.state.calls).toContain('peerLinks.names'));
    f.host.state.capabilities = null;
    await f.call('POST', '/probe-all');
    release();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect((await f.call('GET')).body.environments[0].linkedEnvironments).toEqual([]);
    // Another probe asks nothing, and nothing fills the list again.
    await f.call('POST', '/probe-all');
    const list = (await f.call('GET')).body;
    expect(list.environments[0].linkedEnvironments).toEqual([]);
    expect(list.summary.discovered).toBe(0);
    expect(f.host.state.calls.filter((tag) => tag.startsWith('peerLinks.'))).toEqual(['peerLinks.names']);
  });

  it('leaves out a linked machine that is paired here', async () => {
    const first = await mockServer('dev-laptop');
    const second = await mockServer('workstation-alpha');
    first.state.capabilities = { peerLinks: true };
    first.state.links = [
      { environmentId: 'workstation-alpha', label: 'Workstation', status: 'reachable', urls: [] },
      { environmentId: 'build-box', label: 'Build box', status: 'reachable', urls: [] },
    ];
    const dir = temporary();
    const dbPath = path.join(dir, 'inbox.sqlite');
    const db = new DatabaseSync(dbPath);
    const saved = new EnvironmentStore(db, dbPath);
    for (const host of [first, second]) {
      const env = machine(host.id);
      env.routes = [{ ...routes()[0], origin: host.origin }];
      saved.pair(env, 'local', host.auth);
    }
    db.close();
    const { app } = await createApp({ dbPath, disableTimer: true, uploadsDir: path.join(dir, 'uploads'),
      configOverride: { t3EnvironmentId: first.id, t3DataDir: dir, t3CliBin: 'missing-cli', t3HistoryBin: 'missing-reader', apiToken: null } });
    cleanup.push(async () => { await app.close(); });
    const get = async () => (await app.inject({ method: 'GET', url: '/api/environments' })).json();
    await vi.waitFor(async () => expect((await get()).summary.discovered).toBe(1), { timeout: 5000 });
    const list = await get();
    expect(list.environments.find((e: EnvironmentView) => e.id === first.id).linkedEnvironments.map((l: { environmentId: string }) => l.environmentId))
      .toEqual(['build-box']);
  });
});

describe('A fresh machine', () => {
  it('boots with a new home, no kit tools and T3 running, logs no problem, opens setup and pairs only after it', async () => {
    const host = await mockServer('fresh-desktop');
    const home = temporary();
    const data = path.join(home, '.t3', 'userdata');
    mkdirSync(data, { recursive: true });
    writeFileSync(path.join(data, 'environment-id'), host.id);
    writeFileSync(path.join(data, 'server-runtime.json'), JSON.stringify({ port: host.port }));
    // The t3 command is on PATH and nowhere else; no other program is.
    const tools = path.join(home, 'tools');
    mkdirSync(tools);
    const args = path.join(home, 'cli-args');
    writeFileSync(path.join(tools, 't3'), `#!/bin/sh\nprintf '%s\\n' "$@" >> '${args}'\nprintf '{"credential":"${host.code}"}'\n`, { mode: 0o755 });
    cleanup.push(() => { vi.unstubAllEnvs(); });
    vi.stubEnv('HOME', home);
    vi.stubEnv('PATH', tools);
    for (const name of Object.keys(process.env)) {
      if (/^(COMMAND_INBOX_|DUSK_|T3_)/.test(name) || name === 'T3CODE_HOME') vi.stubEnv(name, undefined);
    }
    const errors = vi.spyOn(console, 'error');
    const warnings = vi.spyOn(console, 'warn');

    const root = temporary();
    const { app, store, sync, config } = await createApp({ dbPath: path.join(root, 'inbox.sqlite'), uploadsDir: path.join(root, 'uploads'),
      disableTimer: true });
    cleanup.push(async () => { await app.close(); });
    expect(config.t3DataDir).toBe(data);
    expect(config.t3EnvironmentId).toBe(host.id);
    expect(config.t3CliBin).toBe(path.join(tools, 't3'));
    const get = async (url: string) => (await app.inject({ method: 'GET', url })).json();

    const { state } = await get('/api/onboarding/state');
    expect(state).toMatchObject({ status: 'not_started', installKind: 'fresh', shouldAutoStart: true, environment: { localT3Detected: true } });
    const health = await get('/api/health');
    expect(health.capabilities).toMatchObject({ quota: false, watch: false, vault: false });

    // A partial-coverage record left from a reader that is gone is cleared, so no banner shows.
    store.setMeta('t3_coverage', JSON.stringify({ threadsOmitted: 3, messageWindowsTruncated: 0, asksOmitted: 0, incomplete: true }));
    const synced = await sync.syncNow(false);
    expect(synced.t3Coverage).toBeUndefined();
    expect(store.getMeta('t3_coverage')).toBeNull();
    // Tools that only some hosts have raise no card and no failing check when they are absent.
    expect(synced.cards).toEqual([]);
    expect(synced.health.filter((check) => check.state === 'broken' || check.state === 'degraded')).toEqual([]);
    // Nothing pairs before the operator agrees in setup.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect((await get('/api/environments')).environments).toEqual([]);
    expect(existsSync(args)).toBe(false);

    const finish = await app.inject({ method: 'POST', url: '/api/onboarding/complete', payload: { expectedVersion: state.version } });
    expect(finish.statusCode).toBe(200);
    await vi.waitFor(async () => expect((await get('/api/environments')).environments[0]).toMatchObject({ id: host.id, status: 'online' }),
      { timeout: 5000 });
    expect(readFileSync(args, 'utf8').split('\n').slice(0, 5)).toEqual(['auth', 'pairing', 'create', '--base-dir', path.join(home, '.t3')]);
    // The first local pairing binds the inbox to the profile it paired, and that machine's threads show.
    expect(config.t3BoundEnvironmentId).toBe(host.id);
    expect((await get('/api/environments')).profile).toEqual({ state: 'bound', boundEnvironmentId: host.id, message: null });
    await vi.waitFor(async () => expect((await get('/api/environments/feed')).threads)
      .toEqual([expect.objectContaining({ environmentId: host.id, threadId: row.id })]));
    expect(errors).not.toHaveBeenCalled();
    expect(warnings).not.toHaveBeenCalled();
  });
});

describe('Rule 1: the history reader never hides a live ask', () => {
  const usual = { ...READER_BOUNDS };
  const bound = { runMs: 1_500, checkMs: 400, askWaitMs: 2_500 };
  beforeEach(() => { Object.assign(READER_BOUNDS, bound); });
  afterEach(() => { Object.assign(READER_BOUNDS, usual); });
  const CHECK_ROW = `[{"reader":"ok","threads":1,"messages":1,"runs":1,"json":1}]`;
  const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

  type Case = {
    reader: string | null;
    /** What the reader is known as once its check is done. */
    after: 'readable' | 'unreadable' | 'not readable';
    during?: (f: Awaited<ReturnType<typeof fixture>>) => Promise<void>;
    finally?: (f: Awaited<ReturnType<typeof fixture>>) => Promise<void>;
  };
  const cases: Record<string, Case> = {
    'is not installed': { reader: null, after: 'unreadable' },
    'exits 1': { reader: BROKEN_READER, after: 'unreadable' },
    'answers no rows and exits 1': { reader: EMPTY_READER, after: 'unreadable' },
    'answers a row without T3\'s tables': { reader: `#!/bin/sh\nprintf '[{"reader":"ok"}]'\n`, after: 'unreadable' },
    'answers after its bound': { reader: `#!/bin/sh\nsleep 3\nprintf '${CHECK_ROW}'\n`, after: 'unreadable' },
    'hangs and ignores SIGTERM': {
      reader: `#!/bin/sh\necho $$ >> "$0.pids"\ntrap '' TERM\nsleep 600 &\necho $! >> "$0.pids"\nwait\n`,
      after: 'unreadable',
      // Killed hard at the bound: the reader and what it started are gone.
      finally: async (f) => {
        const pids = readFileSync(f.reader + '.pids', 'utf8').trim().split('\n').map(Number);
        expect(pids).toHaveLength(2);
        await vi.waitFor(() => expect(pids.filter(alive)).toEqual([]), { timeout: 2000 });
      },
    },
    'passes its check and fails to read a thread': {
      reader: `#!/bin/sh\nfor last; do :; done\ncase "$last" in\n  *"'ok' AS reader"*) printf '${CHECK_ROW}' ;;\n  *) echo 'SQLite: malformed JSON' >&2; exit 2 ;;\nesac\n`,
      after: 'readable',
    },
    'reads and has not filed the ask': { reader: WORKING_READER, after: 'readable' },
    'is replaced while its check runs': {
      reader: `#!/bin/sh\nsleep 0.3\nprintf '${CHECK_ROW}'\n`,
      after: 'not readable',
      // A new reader is put in place, as an install does, before the old check answers.
      during: async (f) => {
        await new Promise((resolve) => setTimeout(resolve, 100));
        writeFileSync(f.reader + '.new', '#!/bin/sh\nexit 2\n', { mode: 0o755 });
        renameSync(f.reader + '.new', f.reader);
      },
    },
    'is removed after its check passed': {
      reader: WORKING_READER,
      after: 'unreadable',
      during: async (f) => {
        await vi.waitFor(() => expect(localHistoryState(f.config)).toBe('readable'), { timeout: 2000 });
        rmSync(f.reader);
      },
    },
  };

  for (const [name, c] of Object.entries(cases)) {
    it(`shows the stream's ask within the bound, and alerts once, when the reader ${name}`, async () => {
      const f = await fixture();
      writeFileSync(path.join(f.dir, 'statev2.sqlite'), '');
      if (c.reader) {
        mkdirSync(path.dirname(f.reader), { recursive: true });
        writeFileSync(f.reader, c.reader, { mode: 0o755 });
      }
      const notify = vi.spyOn(f.sync, 'notifyCards');
      const started = Date.now();
      const paired = f.call('POST', '/pair', { mode: 'direct', url: f.host.origin, code: f.host.code });
      await c.during?.(f);
      expect((await paired).status).toBe(200);
      await vi.waitFor(async () => expect((await f.call('GET', '/feed')).body.cards).toHaveLength(1),
        { timeout: bound.askWaitMs + 3_000, interval: 50 });
      expect(Date.now() - started).toBeLessThan(bound.askWaitMs + 2_000);
      // Past every bound: one card, one alert, and the reader known for what it did.
      await new Promise((resolve) => setTimeout(resolve, bound.askWaitMs + 300));
      expect((await f.call('GET', '/feed')).body.cards).toHaveLength(1);
      expect(notify.mock.calls.flatMap(([cards]) => cards).map((card) => card.id)).toEqual([
        (await f.call('GET', '/feed')).body.cards[0].id,
      ]);
      const state = localHistoryState(f.config);
      if (c.after === 'not readable') expect(state).not.toBe('readable');
      else expect(state).toBe(c.after);
      await c.finally?.(f);
    }, 15_000);
  }

  it('reports a reader whose rows the sync cannot read, and the sync goes on', async () => {
    // The sync reads no tracker, vault or kit file of this computer.
    const none = path.join(temporary(), 'none');
    const f = await fixture({ vaultDir: none, wattsonDir: none, linearEnvFile: none, planeEnvFile: none });
    writeFileSync(path.join(f.dir, 'statev2.sqlite'), '');
    mkdirSync(path.dirname(f.reader), { recursive: true });
    // It answers every query with the same row, which has none of the fields a thread row has.
    writeFileSync(f.reader, `#!/bin/sh\nprintf '[{"reader":"ok"}]'\n`, { mode: 0o755 });
    expect((await f.call('POST', '/pair', { mode: 'direct', url: f.host.origin, code: f.host.code })).status).toBe(200);
    await vi.waitFor(async () => expect((await f.call('GET', '/feed')).body.cards).toHaveLength(1),
      { timeout: bound.askWaitMs + 3_000, interval: 50 });
    const snapshot = await f.sync.syncNow(false);
    expect(snapshot.health.find((check) => check.id === 't3:history-reader')).toMatchObject({
      state: 'broken', summary: expect.stringMatching(/^T3 read failed: the reader answered rows the sync cannot read/),
    });
    expect(snapshot.cards.filter((card) => card.kind === 'connector_alert').map((card) => card.id))
      .toEqual(['auto-health:t3:history-reader']);
    // The stream's ask still shows.
    expect((await f.call('GET', '/feed')).body.cards).toHaveLength(1);
  }, 15_000);
});

describe('Closing the server', () => {
  it('stops the history reader a pending setup preview started, so closing never waits for it', async () => {
    const host = await mockServer('dev-laptop');
    const t3 = localT3(host);
    writeFileSync(path.join(t3.dir, 'statev2.sqlite'), '');
    // The check answers at once, and a read of the threads takes six seconds.
    writeFileSync(t3.reader, `#!/bin/sh\necho $$ >> "$0.pids"\nfor last; do :; done\ncase "$last" in\n  *"'ok' AS reader"*) printf '[{"reader":"ok","threads":1,"messages":1,"runs":1,"json":1}]' ;;\n  *) sleep 6 &\n     echo $! >> "$0.pids"\n     wait\n     printf '[]' ;;\nesac\n`, { mode: 0o755 });
    const { app, close } = await boot(path.join(t3.root, 'new.sqlite'), t3);
    const pids = () => { try { return readFileSync(t3.reader + '.pids', 'utf8').trim().split('\n').map(Number); } catch { return []; } };
    const preview = app.inject({ method: 'POST', url: '/api/onboarding/scan-preview', payload: { refresh: true } });
    await vi.waitFor(() => expect(pids().length).toBeGreaterThanOrEqual(3), { timeout: 3000, interval: 20 });
    const closed = performance.now();
    await close();
    await preview;
    expect(performance.now() - closed).toBeLessThan(1_000);
    const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
    await vi.waitFor(() => expect(pids().filter(alive)).toEqual([]), { timeout: 1000, interval: 20 });
  }, 15_000);
});

describe('Rule 2: the history reader never fails a pairing', () => {
  const usual = { ...READER_BOUNDS };
  beforeEach(() => { Object.assign(READER_BOUNDS, { checkMs: 600 }); });
  afterEach(() => { Object.assign(READER_BOUNDS, usual); });

  it('bounds the reader check well below the pairing deadline', () => {
    expect(usual.checkMs * 2).toBeLessThan(PAIRING_MS);
  });

  const readers = { sleeps: '#!/bin/sh\nsleep 60\n', fails: BROKEN_READER, reads: WORKING_READER } as const;
  for (const mode of ['local', 'link'] as const) {
    for (const [name, reader] of Object.entries(readers)) {
      it(`stores a ${mode} pairing when the reader ${name}, with local history ${name === 'reads' ? 'on' : 'off'}`, async () => {
        const host = await mockServer('dev-laptop');
        const t3 = localT3(host);
        writeFileSync(t3.reader, reader, { mode: 0o755 });
        writeFileSync(path.join(t3.dir, 'statev2.sqlite'), '');
        // A new install: nothing pairs on its own, so the operator's pairing is the only one.
        const { call, machines } = await boot(path.join(t3.root, 'new.sqlite'), t3, { t3EnvironmentId: host.id });
        const started = Date.now();
        const res = await call('POST', '/pair', mode === 'local' ? { mode: 'local' } : { mode: 'direct', url: host.origin, code: host.code });
        expect(res.status).toBe(200);
        expect(Date.now() - started).toBeLessThan(PAIRING_MS);
        expect(await machines()).toMatchObject([{ id: host.id, localFallback: name === 'reads', routes: [{ kind: 'local', mode: 'rpc' }] }]);
      }, 20_000);
    }
  }
});

/** A card this device's reader files for the ask on `row`, under the T3 it read. */
const localCard = (environmentId: string): Omit<InboxCard, 'id' | 'createdAt' | 'updatedAt'> & { id?: string } => ({
  fingerprint: 'local-ask-' + environmentId, kind: 'decision', workspace: 'workspace-b', priority: 'normal',
  basePriority: 'normal', score: 50, status: 'open', title: 'Pick a colour', summary: 'Pick a colour', body: 'Pick a colour',
  recommendedDefault: null, defaultDeadlinePkt: null, reversibleDefault: false, items: [], threadId: row.id,
  threadTitle: row.title, threadLink: 't3-thread://v2/' + environmentId + '/' + row.id, sourceRef: null, sender: null,
  channel: 'T3 Thread', buriedTurns: 0, askCreatedAt: date, snoozedUntil: null, resolvedAt: null, resolutionNote: null,
  appliedRuleIds: [], askMessageId: 'ask-id', metadata: {},
} as never);

describe('Rule 4: an action goes to the card\'s own machine or it is refused', () => {
  it('refuses a reply on another profile than the inbox\'s, whatever the settings name, and sends nothing', async () => {
    const a = await mockServer('dev-laptop');
    const b = await mockServer('workstation-alpha');
    // The server reads B's folder. Its settings still name A, which an earlier build paired here.
    const t3 = localT3(b);
    t3.readable();
    const dbPath = existingDatabase(t3.root);
    const db = new DatabaseSync(dbPath);
    const saved = new EnvironmentStore(db, dbPath);
    const paired = machine(a.id);
    paired.routes = [{ ...routes()[0], origin: a.origin }];
    saved.pair(paired, 'local', a.auth);
    db.close();
    const { app, store, config, machines, environments } = await boot(dbPath, t3, { t3EnvironmentId: a.id, excludeThreadTitlePatterns: [] });
    // The inbox was A's, so it stays A's: B is neither paired nor reached, and A is not reached here.
    expect([config.t3BoundEnvironmentId, config.t3EnvironmentId]).toEqual([a.id, a.id]);
    await environments.registerLocal();
    expect((await machines()).map((m) => [m.id, m.status])).toEqual([[a.id, 'degraded']]);
    const { card } = store.upsertCard(localCard(b.id) as never);
    const res = await app.inject({ method: 'POST', url: '/api/cards/' + card.id + '/reply',
      payload: { message: 'Use blue', expectedAskMessageId: 'ask-id' } });
    expect(res.statusCode, res.body).not.toBe(200);
    expect([a.state.sent, b.state.sent, a.state.sockets, b.state.sockets]).toEqual([[], [], 0, 0]);
  }, 15_000);

  it('says the real reason when the t3 command cannot be pointed at the T3 folder, and runs no command', async () => {
    const host = await mockServer('dev-laptop');
    const root = temporary();
    const dir = path.join(root, 'custom-state');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'environment-id'), host.id);
    writeFileSync(path.join(dir, 'server-runtime.json'), JSON.stringify({ port: host.port }));
    const calls = path.join(root, 'calls');
    const cli = path.join(root, 't3');
    writeFileSync(cli, `#!/bin/sh\necho "$@" >> '${calls}'\n`, { mode: 0o755 });
    const { app } = await createApp({ dbPath: ':memory:', disableTimer: true, configOverride: {
      t3DataDir: dir, t3CliBin: cli, t3HistoryBin: path.join(root, 'missing'), apiToken: null, excludeThreadTitlePatterns: [] } });
    cleanup.push(async () => { await app.close(); });
    // Paired by a link: T3's interface reads and replies.
    const pair = await app.inject({ method: 'POST', url: '/api/environments/pair',
      payload: { mode: 'direct', url: host.origin, code: host.code } });
    expect(pair.statusCode, pair.body).toBe(200);
    const settle = await app.inject({ method: 'POST', url: '/api/threads/' + row.id + '/settle' });
    expect(settle.statusCode).toBe(403);
    expect(settle.json()).toMatchObject({ error: T3_FOLDER_ACTION, requiresT3Action: true });
    const answer = await app.inject({ method: 'POST', url: '/api/threads/' + row.id + '/requests/request-1/respond',
      payload: { answers: { colour: 'blue' }, expectedQuestionsHash: 'a'.repeat(64) } });
    expect(answer.statusCode).toBe(503);
    expect(answer.json()).toMatchObject({ error: T3_FOLDER_ACTION, requiresT3Action: true });
    expect(existsSync(calls)).toBe(false);
  });
});

describe('Upgrade from main', () => {
  const usual = { ...READER_BOUNDS };
  afterEach(() => { Object.assign(READER_BOUNDS, usual); });

  it('pairs this device once, with one code and one session, and keeps its open ask one card with no new alert, through a restart', async () => {
    Object.assign(READER_BOUNDS, { askWaitMs: 400 });
    const host = await mockServer('dev-laptop');
    const t3 = localT3(host);
    t3.readable();
    // An install main ran: its reader filed the open ask that T3's stream also reports.
    const dbPath = existingDatabase(t3.root);
    const seed = new Store(dbPath);
    const { card } = seed.upsertCard(localCard(host.id) as never);
    seed.close();
    // A session that lasts an hour, so the restart has no reason to renew it.
    const real = transport.exchange;
    const exchange = vi.spyOn(transport, 'exchange').mockImplementation(async (...args: Parameters<typeof real>) =>
      ({ ...(await real(...args)), expiresAt: Date.now() + 60 * 60_000 }));
    const notify = vi.spyOn(SyncEngine.prototype, 'notifyCards');
    const later = new Date(Date.parse(date) + 60_000).toISOString();
    const size = { ...ask, id: 'ask-2', updatedAt: later, text: 'NEEDS YOU\nNeeds operator: Pick a size\nDefault: wait' };
    for (const start of ['upgrade', 'restart']) {
      const app = await boot(dbPath, t3);
      await vi.waitFor(async () => expect(await app.machines()).toMatchObject([{ id: host.id, status: 'online', thisDevice: true }]),
        { timeout: 5000 });
      // The upgrade binds the inbox to the profile main paired.
      expect((await app.call('GET')).body.profile, start).toEqual({ state: 'bound', boundEnvironmentId: host.id, message: null });
      // Past the stream ask's wait: a second copy would show by now.
      await new Promise((resolve) => setTimeout(resolve, 900));
      const shown = app.sync.buildSnapshot().cards.filter((c) => c.status === 'open' && c.threadId === row.id);
      expect(shown.map((c) => c.id), start).toEqual([card.id]);
      expect(app.store.db.prepare('SELECT COUNT(*) AS n FROM t3_route_sessions').get(), start).toEqual({ n: 1 });
      if (start === 'restart') {
        // A new ask after the upgrade shows as one card.
        host.state.lastMessage = size;
        host.update('orchestration.subscribeShell', { kind: 'thread.updated', thread: { ...row, latestVisibleMessage: size, updatedAt: later } });
        const asked = () => app.sync.buildSnapshot().cards.filter((c) => c.status === 'open' && c.askMessageId === 'ask-2');
        await vi.waitFor(() => expect(asked()).toHaveLength(1), { timeout: 5000 });
        await new Promise((resolve) => setTimeout(resolve, 900));
        expect(asked()).toHaveLength(1);
      }
      await app.close();
    }
    expect(t3.args().filter((arg) => arg === 'pairing')).toHaveLength(1);
    expect(exchange).toHaveBeenCalledTimes(1);
    // One alert, for the new ask alone.
    expect(notify.mock.calls.flatMap(([cards]) => cards).filter((c) => c.threadId === row.id || c.threadId?.endsWith('/' + row.id))
      .map((c) => c.askMessageId)).toEqual(['ask-2']);
  }, 20_000);

  it('keeps the operator\'s settings and drafts through the upgrade and a restart, and adds only the binding', async () => {
    const host = await mockServer('dev-laptop');
    const t3 = localT3(host);
    const dbPath = existingDatabase(t3.root);
    const online = async (app: Awaited<ReturnType<typeof boot>>) => vi.waitFor(async () =>
      expect(await app.machines()).toMatchObject([{ id: host.id, status: 'online', thisDevice: true }]), { timeout: 5000 });
    const first = await boot(dbPath, t3);
    await online(first);
    const inject = async (method: 'PATCH', url: string, payload: object) => {
      const res = await first.app.inject({ method, url, payload });
      expect(res.statusCode, res.body).toBe(200);
    };
    // The operator's settings: this device's, another machine they disconnected, upkeep, and setup.
    await inject('PATCH', '/api/environments/' + host.id, { name: 'Studio desk', preferredRoute: 'local', localFallback: false });
    first.store.db.prepare('INSERT INTO t3_environment_settings VALUES (?, ?)').run('removed:old-laptop', date);
    await inject('PATCH', '/api/automation/settings', { enabled: false, intervalMinutes: 45 });
    await inject('PATCH', '/api/onboarding/state', { currentStep: 2, expectedVersion: 0, quietHours: { start: '21:30', end: '06:15' } });
    // A draft reply to a person, waiting for the operator to approve it.
    const { card } = first.store.upsertCard({ ...localCard(host.id), fingerprint: 'draft-to-a-person', kind: 'outbound_draft',
      threadId: 'studio-chat', askMessageId: 'draft', title: 'Reply to the studio', summary: 'Reply to the studio',
      body: 'Thanks, Tuesday works.' } as never);
    await first.close();
    // main kept no binding: the rest of its database is what this build wrote.
    const db = new DatabaseSync(dbPath);
    db.prepare("DELETE FROM t3_environment_settings WHERE key = 'profile'").run();
    const kept = () => ({
      settings: db.prepare("SELECT key FROM t3_environment_settings WHERE key != 'profile' ORDER BY key").all(),
      machine: (() => {
        const { name, enabled, preferredRoute, localFallback, linkOut, addedAt } = JSON.parse(String(
          (db.prepare('SELECT data FROM t3_environments WHERE id = ?').get(host.id) as { data: string }).data));
        return { name, enabled, preferredRoute, localFallback, linkOut, addedAt };
      })(),
      automation: db.prepare("SELECT key, value FROM kv_meta WHERE key LIKE '%automation%' ORDER BY key").all(),
      onboarding: db.prepare('SELECT current_step, draft_json, committed_json, status FROM onboarding_state').all(),
      draft: db.prepare('SELECT kind, status, title, body FROM cards WHERE id = ?').get(card.id),
    });
    const before = kept();
    expect(before.machine).toMatchObject({ name: 'Studio desk', preferredRoute: 'local', localFallback: false });
    expect(before.settings).toEqual([{ key: 'removed:old-laptop' }]);
    expect(before.onboarding).toHaveLength(1);
    expect(before.draft).toMatchObject({ kind: 'outbound_draft', status: 'open' });
    for (const start of ['upgrade', 'restart']) {
      const app = await boot(dbPath, t3);
      await online(app);
      expect((await app.call('GET')).body.profile, start).toEqual({ state: 'bound', boundEnvironmentId: host.id, message: null });
      expect((await app.machines())[0], start).toMatchObject({ name: 'Studio desk', preferredRoute: 'local', localFallback: false });
      expect((await app.app.inject({ method: 'GET', url: '/api/automation/settings' })).json().settings, start)
        .toMatchObject({ enabled: false, intervalMinutes: 45 });
      expect((await app.app.inject({ method: 'GET', url: '/api/onboarding/state' })).json().state, start)
        .toMatchObject({ currentStep: 2, preferences: { quietHours: { start: '21:30', end: '06:15' } } });
      await app.close();
      expect(kept(), start).toEqual(before);
      expect(db.prepare("SELECT value FROM t3_environment_settings WHERE key = 'profile'").get(), start).toEqual({ value: host.id });
    }
    db.close();
  }, 20_000);

  it('binds nothing to a compatibility record main kept under a configured ID, and binds T3\'s own ID at its first pairing', async () => {
    const host = await mockServer('dev-laptop');
    const t3 = localT3(host);
    t3.readable();
    const dbPath = existingDatabase(t3.root);
    // main stored this device in compatibility mode under the ID the settings named.
    const db = new DatabaseSync(dbPath);
    const earlier = { ...machine('configured-earlier'), localFallback: true,
      routes: [{ ...routes()[0], kind: 'local' as const, mode: 'compatibility' as const }] };
    new EnvironmentStore(db, dbPath).pair(earlier, 'local', null);
    db.close();
    const app = await boot(dbPath, t3);
    expect(app.config.t3BoundEnvironmentId).not.toBe('configured-earlier');
    expect((await app.call('GET')).body.profile.state).not.toBe('mismatch');
    const paired = await app.call('POST', '/pair', { mode: 'local' });
    expect(paired.status, JSON.stringify(paired.body)).toBe(200);
    expect((await app.call('GET')).body.profile).toEqual({ state: 'bound', boundEnvironmentId: host.id, message: null });
  }, 15_000);

  it('shows a card main filed under a profile it switched away from as that machine\'s, not this device\'s', async () => {
    const host = await mockServer('dev-laptop');
    const t3 = localT3(host);
    const dbPath = existingDatabase(t3.root);
    const db = new DatabaseSync(dbPath);
    // main paired profile A over T3's interface, then switched to this profile and paired it too.
    const store = new EnvironmentStore(db, dbPath);
    store.pair({ ...machine('profile-a'), routes: [{ ...routes()[0], kind: 'local' as const, origin: 'http://127.0.0.1:1' }] }, 'local', null);
    store.pair({ ...machine(host.id), routes: [{ ...routes()[0], kind: 'local' as const, origin: host.origin }] }, 'local', null);
    db.close();
    const seed = new Store(dbPath);
    const { card } = seed.upsertCard(localCard('profile-a') as never);
    seed.close();
    const app = await boot(dbPath, t3);
    expect(app.config.t3BoundEnvironmentId).toBe(host.id);
    const shown = app.sync.buildSnapshot().cards.filter((c) => c.id === card.id) as Array<InboxCard & { environmentId?: string }>;
    expect(shown.map((c) => c.environmentId)).not.toContain(host.id);
  }, 15_000);

  it('keeps an old failed run one card with no new alert when T3 cannot tie its report to the run, through a restart', async () => {
    Object.assign(READER_BOUNDS, { askWaitMs: 400 });
    const host = await mockServer('dev-laptop');
    const t3 = localT3(host);
    t3.readable();
    // T3 names the failed run by its ID alone, with no start, and the agent's FAILED report names no run.
    const reportAt = new Date(Date.parse(date) + 3 * 60_000).toISOString();
    const report = { id: 'failed-report', role: 'assistant' as const, updatedAt: reportAt,
      text: 'FAILED\nNeeds operator: Check the build\nDefault: retry' };
    host.state.lastMessage = report;
    host.state.shell = { status: 'failed', latestRunId: 'run-1', latestVisibleMessage: report, updatedAt: reportAt };
    // main's reader filed that report, and main alerted it.
    const dbPath = existingDatabase(t3.root);
    const seed = new Store(dbPath);
    const { card } = seed.upsertCard({ ...localCard(host.id), fingerprint: 'local-failed-report', kind: 'failed_run',
      askMessageId: 'failed-report', title: 'Build a layout: Check the build', summary: 'Check the build', body: report.text,
      askCreatedAt: reportAt, metadata: { closingState: 'FAILED' } } as never);
    seed.close();
    const real = transport.exchange;
    vi.spyOn(transport, 'exchange').mockImplementation(async (...args: Parameters<typeof real>) =>
      ({ ...(await real(...args)), expiresAt: Date.now() + 60 * 60_000 }));
    const notify = vi.spyOn(SyncEngine.prototype, 'notifyCards');
    const onThread = (c: InboxCard) => c.threadId === row.id || Boolean(c.threadId?.endsWith('/' + row.id));
    for (const start of ['upgrade', 'restart']) {
      const app = await boot(dbPath, t3);
      await vi.waitFor(async () => expect(await app.machines()).toMatchObject([{ id: host.id, status: 'online', thisDevice: true }]),
        { timeout: 5000 });
      await vi.waitFor(() => expect(app.store.db.prepare("SELECT ask_id FROM environment_asks WHERE status = 'open'").all())
        .toEqual([{ ask_id: 'failed:run-1' }]));
      // Past the stream ask's wait: a second copy would show by now.
      await new Promise((resolve) => setTimeout(resolve, 900));
      const shown = app.sync.buildSnapshot().cards.filter((c) => c.status === 'open' && onThread(c));
      expect(shown.map((c) => c.id), start).toEqual([card.id]);
      expect(app.store.listCards('open').filter(onThread).map((c) => c.id), start).toEqual([card.id]);
      await app.close();
    }
    expect(notify.mock.calls.flatMap(([cards]) => cards).filter(onThread)).toEqual([]);

    // The agent then writes after the report, and a later run fails without one: a new failure, which shows.
    const app = await boot(dbPath, t3);
    await vi.waitFor(async () => expect(await app.machines()).toMatchObject([{ id: host.id, status: 'online', thisDevice: true }]),
      { timeout: 5000 });
    await new Promise((resolve) => setTimeout(resolve, 300));
    const later = { id: 'later-note', role: 'assistant' as const, updatedAt: new Date(Date.parse(reportAt) + 60_000).toISOString(),
      text: 'Trying the build again.' };
    host.state.messages = [report, later];
    host.state.lastMessage = later;
    host.state.shell = { status: 'failed', latestRunId: 'run-2', latestVisibleMessage: later, updatedAt: later.updatedAt };
    host.update('orchestration.subscribeShell', { kind: 'thread.updated', thread: { ...row, ...host.state.shell } });
    await vi.waitFor(() => expect(app.sync.buildSnapshot().cards.filter((c) => c.status === 'open' && onThread(c)).map((c) => c.id))
      .toContain('@' + host.id + '/' + row.id + '/failed:run-2'), { timeout: 5000 });
    // run-2 wrote no report: its card takes no words from run-1's.
    const run2 = app.sync.buildSnapshot().cards.find((c) => c.id === '@' + host.id + '/' + row.id + '/failed:run-2');
    expect([run2?.summary, run2?.body]).toEqual(['Run failed', 'Trying the build again.']);
    await app.close();
  }, 20_000);

  for (const known of [false, true]) {
    it(`gives a later run that fails before it starts its own card and one alert${known ? ', with the first run\'s start known' : ''}`, async () => {
      Object.assign(READER_BOUNDS, { askWaitMs: 400 });
      const host = await mockServer('dev-laptop');
      const t3 = localT3(host);
      t3.readable();
      const at = (minutes: number) => new Date(Date.parse(date) + minutes * 60_000).toISOString();
      // The prompt for run-2 was queued before run-1 wrote its FAILED report, which names no run.
      const queued = { id: 'queued-prompt', role: 'user' as const, createdBy: 'user', updatedAt: at(2), text: 'Then fix the tests.' };
      const report = { id: 'failed-report', role: 'assistant' as const, updatedAt: at(3),
        text: 'FAILED\nNeeds operator: Check the build\nDefault: retry' };
      host.state.messages = [queued, report];
      host.state.lastMessage = report;
      host.state.shell = { status: 'failed', latestRunId: 'run-1', latestRunStartedAt: known ? at(1) : null,
        latestUserAuthoredMessageAt: at(2), latestVisibleMessage: report, updatedAt: at(3) };
      // main's reader filed that report, and main alerted it.
      const dbPath = existingDatabase(t3.root);
      const seed = new Store(dbPath);
      const { card } = seed.upsertCard({ ...localCard(host.id), fingerprint: 'local-failed-report', kind: 'failed_run',
        askMessageId: 'failed-report', title: 'Build a layout: Check the build', summary: 'Check the build', body: report.text,
        askCreatedAt: at(3), metadata: { closingState: 'FAILED' } } as never);
      seed.close();
      const real = transport.exchange;
      vi.spyOn(transport, 'exchange').mockImplementation(async (...args: Parameters<typeof real>) =>
        ({ ...(await real(...args)), expiresAt: Date.now() + 60 * 60_000 }));
      const notify = vi.spyOn(SyncEngine.prototype, 'notifyCards');
      const onThread = (c: InboxCard) => c.threadId === row.id || Boolean(c.threadId?.endsWith('/' + row.id));
      const shown = (app: Awaited<ReturnType<typeof boot>>) =>
        app.sync.buildSnapshot().cards.filter((c) => c.status === 'open' && onThread(c)).map((c) => c.id).sort();
      const alerted = () => notify.mock.calls.flatMap(([cards]) => cards).filter(onThread).map((c) => c.id);
      const online = async (app: Awaited<ReturnType<typeof boot>>) => vi.waitFor(async () =>
        expect(await app.machines()).toMatchObject([{ id: host.id, status: 'online', thisDevice: true }]), { timeout: 5000 });
      // Upgrade, then restart: the report's card is the failure's one copy.
      for (const start of ['upgrade', 'restart']) {
        const app = await boot(dbPath, t3);
        await online(app);
        await new Promise((resolve) => setTimeout(resolve, 900));
        expect(shown(app), start).toEqual([card.id]);
        await app.close();
      }
      expect(alerted()).toEqual([]);

      // run-2 fails before it starts or writes anything. Both messages stay as they were.
      const app = await boot(dbPath, t3);
      await online(app);
      await new Promise((resolve) => setTimeout(resolve, 300));
      host.state.shell = { ...host.state.shell, latestRunId: 'run-2', latestRunStartedAt: null, updatedAt: at(4) };
      host.update('orchestration.subscribeShell', { kind: 'thread.updated', thread: { ...row, ...host.state.shell } });
      const second = '@' + host.id + '/' + row.id + '/failed:run-2';
      await vi.waitFor(() => expect(shown(app)).toEqual([card.id, second].sort()), { timeout: 5000 });
      // Past every wait: still two cards, and run-2 alerted once.
      await new Promise((resolve) => setTimeout(resolve, 900));
      expect(shown(app)).toEqual([card.id, second].sort());
      expect(alerted()).toEqual([second]);
      // run-1's report is run-1's: run-2's card and its alert say only that run-2 failed.
      const words = (c?: InboxCard) => [c?.summary, c?.body];
      expect(words(app.sync.buildSnapshot().cards.find((c) => c.id === second))).toEqual(['Run failed', 'Run failed']);
      expect(words(notify.mock.calls.flatMap(([cards]) => cards).find((c) => c.id === second))).toEqual(['Run failed', 'Run failed']);
      await app.close();
    }, 20_000);
  }
});

describe('Rule 5: one inbox, one T3 profile', () => {
  const asksOn = (snapshot: DashboardSnapshot) => snapshot.cards
    .filter((c) => c.status === 'open' && (c.threadId === row.id || Boolean(c.threadId?.endsWith('/' + row.id))))
    .map((c) => c as InboxCard & { environmentId?: string });
  /** Paths that hold nothing, so a sync reads no vault and calls no tracker. */
  const none = (root: string) => {
    const missing = path.join(root, 'none');
    return { vaultDir: missing, wattsonDir: missing, linearEnvFile: missing, planeEnvFile: missing };
  };
  const mismatch = (bound: string) => ({ state: 'mismatch', boundEnvironmentId: bound, message: t3ProfileMismatch(bound) });
  const openAsks = (store: Store) => store.db.prepare("SELECT environment_id AS id FROM environment_asks WHERE status = 'open'").all();
  const shape = { ...ask, text: 'NEEDS YOU\nNeeds operator: Pick a shape\nDefault: wait' };

  /** An inbox whose first local pairing was profile A, so it is bound to A. */
  async function boundToA(options: { readable?: boolean } = {}) {
    const a = await mockServer('profile-a');
    const ta = localT3(a);
    if (options.readable) ta.readable();
    const dbPath = existingDatabase(ta.root);
    const first = await boot(dbPath, ta);
    await vi.waitFor(async () => expect((await first.machines())[0]).toMatchObject({ id: a.id, status: 'online', thisDevice: true }),
      { timeout: 5000 });
    expect(first.config.t3BoundEnvironmentId).toBe(a.id);
    expect((await first.call('GET')).body.profile).toEqual({ state: 'bound', boundEnvironmentId: a.id, message: null });
    return { a, ta, dbPath, first };
  }

  it('known limit 1: refuses B started with A\'s configured ID, so a reply to B\'s card reaches no T3', async () => {
    const { a, dbPath, first } = await boundToA({ readable: true });
    await first.close();
    // B holds a thread of the same ID with another ask, and the settings still name A.
    const b = await mockServer('profile-b');
    b.state.lastMessage = shape;
    const tb = localT3(b);
    tb.readable();
    // B's reader notes each run.
    const runs = path.join(tb.root, 'reader-runs');
    writeFileSync(tb.reader, WORKING_READER.replace('#!/bin/sh\n', `#!/bin/sh\necho run >> '${runs}'\n`), { mode: 0o755 });
    const second = await boot(dbPath, tb, { t3EnvironmentId: a.id, ...none(tb.root) });
    expect(second.config.t3EnvironmentId).toBe(a.id);
    expect((await second.call('GET')).body.profile).toEqual(mismatch(a.id));
    await second.environments.registerLocal();
    // B is not paired or read. A is offline: this device's route now reaches B's T3.
    expect((await second.machines()).map((m) => [m.id, m.status, m.thisDevice])).toEqual([[a.id, 'degraded', true]]);
    expect(localHistoryState(second.config)).toBe('unreadable');
    expect(await second.call('POST', '/discover-local')).toEqual({ status: 409, body: { error: t3ProfileMismatch(a.id) } });
    expect(await second.call('POST', '/pair', { mode: 'local' })).toEqual({ status: 409, body: { error: t3ProfileMismatch(a.id) } });
    // B's card, as B's reader would have filed it: the reply and the other local actions run nothing.
    const { card } = second.store.upsertCard(localCard(b.id) as never);
    const reply = await second.app.inject({ method: 'POST', url: '/api/cards/' + card.id + '/reply',
      payload: { message: 'Use blue', expectedAskMessageId: 'ask-id' } });
    expect(reply.statusCode, reply.body).not.toBe(200);
    const settle = await second.app.inject({ method: 'POST', url: '/api/threads/' + row.id + '/settle' });
    expect(settle.json()).toMatchObject({ error: t3ProfileMismatch(a.id) });
    // A sync reads none of B's history, and says why in Health.
    const synced = await second.sync.syncNow(false);
    expect(synced.health.find((check) => check.id === 't3:profile')).toMatchObject({ state: 'broken', summary: t3ProfileMismatch(a.id) });
    // Health and its badge name the other profile once: not a second time as a row or as a silent machine.
    expect(synced.t3).toMatchObject({ otherProfile: true, machines: [{ id: a.id, status: 'degraded', thisDevice: true }] });
    expect(synced.counts.healthIssues).toBe(1);
    expect(existsSync(runs)).toBe(false);
    expect([a.state.sent, b.state.sent, b.state.sockets, tb.args()]).toEqual([[], [], 0, []]);
  }, 20_000);

  it('known limit 1, B\'s ID missing at the start and written later: no placeholder, then the same refusal', async () => {
    const { a, dbPath, first } = await boundToA({ readable: true });
    await first.close();
    const b = await mockServer('profile-b');
    b.state.lastMessage = shape;
    const tb = localT3(b, { identity: false });
    tb.readable();
    const second = await boot(dbPath, tb, { t3EnvironmentId: a.id });
    // B names no profile: the inbox stays A's, A is offline, and nothing local runs.
    expect(second.config.t3EnvironmentId).toBe(a.id);
    expect((await second.call('GET')).body.profile).toEqual({ state: 'unreadable', boundEnvironmentId: a.id, message: null });
    expect(await second.call('POST', '/pair', { mode: 'local', compatibility: true }))
      .toEqual({ status: 409, body: { error: T3_PROFILE_UNREADABLE } });
    await second.environments.registerLocal();
    expect((await second.machines()).map((m) => [m.id, m.status])).toEqual([[a.id, 'degraded']]);
    expect(localHistoryState(second.config)).toBe('unreadable');
    const { card } = second.store.upsertCard(localCard(a.id) as never);
    const reply = await second.app.inject({ method: 'POST', url: '/api/cards/' + card.id + '/reply',
      payload: { message: 'Use blue', expectedAskMessageId: 'ask-id' } });
    expect(reply.statusCode, reply.body).not.toBe(200);
    // B's identity is written: it is another profile, and the inbox says so.
    writeFileSync(path.join(tb.dir, 'environment-id'), b.id);
    await second.environments.registerLocal();
    expect((await second.call('GET')).body.profile).toEqual(mismatch(a.id));
    expect((await second.machines()).map((m) => m.id)).toEqual([a.id]);
    expect([a.state.sent, b.state.sent, b.state.sockets, tb.args()]).toEqual([[], [], 0, []]);
  }, 20_000);

  it('known limit 2: keeps A\'s synced ask on A after a restart onto readerless B with the same IDs, while A runs', async () => {
    const { a, dbPath, first } = await boundToA();
    await vi.waitFor(() => expect(openAsks(first.store)).toEqual([{ id: a.id }]));
    await first.close();
    const sockets = a.state.sockets;
    // A keeps running. B has the same thread and message IDs with other text, and no history reader.
    const b = await mockServer('profile-b');
    b.state.lastMessage = shape;
    b.state.shell = { latestVisibleMessage: shape };
    const tb = localT3(b);
    const second = await boot(dbPath, tb);
    await second.environments.registerLocal();
    expect((await second.call('GET')).body.profile).toEqual(mismatch(a.id));
    expect((await second.machines()).map((m) => [m.id, m.status, m.thisDevice])).toEqual([[a.id, 'degraded', true]]);
    // A's ask shows once, as A's, with A's text. Nothing of B's is read.
    expect(asksOn(second.sync.buildSnapshot()).map((c) => [c.environmentId, c.summary])).toEqual([[a.id, 'Pick a colour']]);
    expect(openAsks(second.store)).toEqual([{ id: a.id }]);
    // A is not reached over this device's route while the T3 here is B, so its ask takes no reply here.
    const reply = await second.call('POST', '/' + a.id + '/reply', {
      environmentId: a.id, cardId: '@' + a.id + '/' + row.id + '/ask-id', threadId: row.id, requestId: randomUUID(),
      text: 'Use blue', confirmed: true,
    });
    expect(reply.status).not.toBe(200);
    expect([a.state.sockets, a.state.sent, b.state.sockets, tb.args()]).toEqual([sockets, [], 0, []]);
  }, 20_000);

  it('known limit 3: adds no placeholder or copy while T3 cannot be identified, and keeps the operator\'s disconnect after', async () => {
    const { a, ta, dbPath, first } = await boundToA({ readable: true });
    await vi.waitFor(() => expect(openAsks(first.store)).toEqual([{ id: a.id }]));
    await first.close();
    // A stops, and its identity and runtime files go. The history reader is still there.
    await a.close();
    rmSync(path.join(ta.dir, 'environment-id'));
    rmSync(path.join(ta.dir, 'server-runtime.json'));
    const second = await boot(dbPath, ta);
    expect(second.config.t3EnvironmentId).toBe(a.id);
    expect((await second.call('GET')).body.profile).toEqual({ state: 'unreadable', boundEnvironmentId: a.id, message: null });
    expect(await second.call('POST', '/pair', { mode: 'local', compatibility: true }))
      .toEqual({ status: 409, body: { error: T3_PROFILE_UNREADABLE } });
    await second.environments.registerLocal();
    expect((await second.machines()).map((m) => [m.id, m.status])).toEqual([[a.id, 'degraded']]);
    expect(asksOn(second.sync.buildSnapshot()).map((c) => c.environmentId)).toEqual([a.id]);
    // The operator disconnects A.
    expect((await second.call('DELETE', '/' + a.id)).status).toBe(200);
    await second.close();

    // A comes back as the same profile: the server leaves it disconnected and adds nothing in its place.
    const again = await mockServer(a.id);
    writeFileSync(path.join(ta.dir, 'environment-id'), again.id);
    writeFileSync(path.join(ta.dir, 'server-runtime.json'), JSON.stringify({ port: again.port }));
    writeFileSync(ta.cli, `#!/bin/sh\nprintf '{"credential":"${again.code}"}'\n`, { mode: 0o755 });
    const third = await boot(dbPath, ta);
    await third.environments.registerLocal();
    expect((await third.call('GET')).body.profile).toEqual({ state: 'bound', boundEnvironmentId: a.id, message: null });
    expect([await third.machines(), again.state.sockets]).toEqual([[], 0]);
    // Only the operator's own pairing takes the disconnect back.
    const repaired = await third.call('POST', '/pair', { mode: 'local' });
    expect(repaired.status, JSON.stringify(repaired.body)).toBe(200);
    expect((await third.machines()).map((m) => m.id)).toEqual([a.id]);
  }, 20_000);

  it('known limit 4: refuses empty B after a switch from A, and registers nothing when the operator deletes A', async () => {
    const { a, dbPath, first } = await boundToA();
    // A's reader filed its open ask, as a sync does.
    const { card } = first.store.upsertCard(localCard(a.id) as never);
    await first.close();
    const b = await mockServer('profile-b');
    const tb = localT3(b);
    const second = await boot(dbPath, tb, none(tb.root));
    await second.environments.registerLocal();
    expect((await second.call('GET')).body.profile).toEqual(mismatch(a.id));
    expect((await second.call('DELETE', '/' + a.id)).status).toBe(200);
    await second.environments.registerLocal();
    expect(await second.machines()).toEqual([]);
    // A's card left the list with A. Closed says why, and nothing acts on it while the T3 here is B.
    expect(asksOn(second.sync.buildSnapshot())).toEqual([]);
    expect(second.store.getCardById(card.id)).toMatchObject({ status: 'done', resolutionNote: 'machine_removed',
      threadLink: 't3-thread://v2/' + a.id + '/' + row.id });
    const reply = await second.app.inject({ method: 'POST', url: '/api/cards/' + card.id + '/reply',
      payload: { message: 'Use blue', expectedAskMessageId: 'ask-id' } });
    expect(reply.statusCode, reply.body).not.toBe(200);
    await second.close();
    // After a restart B is still another profile: nothing pairs it, and the inbox still says why.
    const third = await boot(dbPath, tb, none(tb.root));
    await third.environments.registerLocal();
    expect(await third.machines()).toEqual([]);
    expect((await third.call('GET')).body.profile).toEqual(mismatch(a.id));
    const synced = await third.sync.syncNow(false);
    expect(synced.health.find((check) => check.id === 't3:profile')).toMatchObject({ state: 'broken', summary: t3ProfileMismatch(a.id) });
    expect(third.store.db.prepare("SELECT key FROM t3_environment_settings WHERE key LIKE 'removed:%'").all())
      .toEqual([{ key: 'removed:' + a.id }]);
    expect([a.state.sent, b.state.sent, b.state.sockets, tb.args()]).toEqual([[], [], 0, []]);
  }, 20_000);

  it('runs no t3 command on another profile or one that cannot be identified, and says why', async () => {
    const root = temporary();
    const dir = path.join(root, 'userdata');
    mkdirSync(dir, { recursive: true });
    const calls = path.join(root, 'calls');
    const cli = path.join(root, 't3');
    writeFileSync(cli, `#!/bin/sh\necho "$@" >> '${calls}'\n`, { mode: 0o755 });
    const config = { t3DataDir: dir, t3CliBin: cli, t3BoundEnvironmentId: 'profile-a' } as RuntimeConfig;
    for (const [id, problem] of [['profile-b', t3ProfileMismatch('profile-a')], [null, T3_PROFILE_UNREADABLE]] as const) {
      if (id) writeFileSync(path.join(dir, 'environment-id'), id);
      expect([t3CliBaseArgs(config), t3CliProblem(config, true)]).toEqual([null, problem]);
      expect(await dispatchToT3Thread(config, row.id, 'Use blue')).toMatchObject({ ok: false, stderr: problem, failedBeforeDelivery: true });
      rmSync(path.join(dir, 'environment-id'), { force: true });
    }
    // The profile the inbox is bound to runs as before.
    writeFileSync(path.join(dir, 'environment-id'), 'profile-a');
    expect(t3CliBaseArgs(config)).not.toBeNull();
    expect(existsSync(calls)).toBe(false);
  });

  it('keeps a card filed under an ID no machine here has as this device\'s, as an earlier build filed it under a configured ID', async () => {
    const host = await mockServer('dev-laptop');
    const t3 = localT3(host);
    t3.readable();
    const dbPath = existingDatabase(t3.root);
    const seed = new Store(dbPath);
    const { card } = seed.upsertCard({ ...localCard('configured-earlier'), askMessageId: 'other-ask' } as never);
    seed.close();
    const app = await boot(dbPath, t3);
    await vi.waitFor(async () => expect(await app.machines()).toMatchObject([{ id: host.id, status: 'online' }]), { timeout: 5000 });
    const shown = asksOn(app.sync.buildSnapshot()).filter((c) => c.askMessageId === 'other-ask');
    expect(shown.map((c) => [c.id, c.environmentId])).toEqual([[card.id, host.id]]);
  });

  it('shows an ask once on an install not bound yet, where this device is the placeholder and a machine paired by a link', async () => {
    const a = await mockServer('dev-laptop');
    // T3 has written no identity, so the install is not bound yet, and the reader reads T3's history.
    const t3 = localT3(a, { identity: false });
    t3.readable();
    const dbPath = existingDatabase(t3.root);
    const db = new DatabaseSync(dbPath);
    // The operator paired this device's T3 by a network link, and its stream filed the ask.
    const linked = machine(a.id);
    linked.routes = [{ ...routes()[1], origin: 'https://dev-laptop.local:3773' }];
    new EnvironmentStore(db, dbPath).pair(linked, 'lan', a.auth);
    new EnvironmentAskStore(db).record({ id: '@' + a.id + '/' + row.id + '/ask-id', environmentId: a.id, nativeThreadId: row.id,
      askId: 'ask-id', kind: 'closing', askAt: date, content: { cardKind: 'decision', title: 'Pick a colour',
        threadTitle: row.title, summary: 'Pick a colour', body: 'Pick a colour', items: [], priority: 'high' } });
    db.close();
    const { call, config, machines, store, sync } = await boot(dbPath, t3);
    expect([config.t3BoundEnvironmentId, config.t3EnvironmentId]).toEqual([undefined, 'local']);
    // The operator also pairs this device in compatibility mode, as the placeholder.
    expect((await call('POST', '/pair', { mode: 'local', compatibility: true })).status).toBe(200);
    expect((await machines()).map((m) => m.id).sort()).toEqual([a.id, 'local']);
    // The reader files the same ask with no identity to name.
    store.upsertCard(localCard('local') as never);
    expect(asksOn(sync.buildSnapshot()).map((c) => c.environmentId)).toEqual([a.id]);
  }, 15_000);

  it('takes this device offline when T3 stops and back when it starts again on the same profile, with nothing twice', async () => {
    const host = await mockServer('dev-laptop');
    const t3 = localT3(host);
    const dbPath = existingDatabase(t3.root);
    const app = await boot(dbPath, t3);
    await vi.waitFor(async () => expect((await app.machines())[0]).toMatchObject({ id: host.id, status: 'online' }), { timeout: 5000 });
    await vi.waitFor(() => expect(openAsks(app.store)).toEqual([{ id: host.id }]));
    await host.close();
    await app.call('POST', '/probe-all');
    expect((await app.machines()).map((m) => m.status)).not.toContain('online');
    // T3 starts again on the same profile, on another port.
    const again = await mockServer(host.id);
    writeFileSync(path.join(t3.dir, 'server-runtime.json'), JSON.stringify({ port: again.port }));
    writeFileSync(t3.cli, `#!/bin/sh\nprintf '{"credential":"${again.code}"}'\n`, { mode: 0o755 });
    await app.environments.registerLocal();
    await vi.waitFor(async () => expect((await app.machines()).map((m) => [m.id, m.status])).toEqual([[host.id, 'online']]),
      { timeout: 5000 });
    expect((await app.call('GET')).body.profile).toEqual({ state: 'bound', boundEnvironmentId: host.id, message: null });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(app.store.db.prepare('SELECT environment_id AS id, status FROM environment_asks').all()).toEqual([{ id: host.id, status: 'open' }]);
    expect(asksOn(app.sync.buildSnapshot())).toHaveLength(1);
  }, 15_000);
});

describe('How T3 stands, for Health', () => {
  const later = (ms: number) => {
    const now = Date.now.bind(Date);
    vi.spyOn(Date, 'now').mockImplementation(() => now() + ms);
  };

  it('is connecting until the first check is done, and only then missing, without a new sync', async () => {
    // T3's address is known, but what listens there holds its answer.
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    const silent = createServer(async (_req, res) => { await held; res.writeHead(503).end(); });
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
    cleanup.push(() => new Promise<void>((resolve) => { release(); silent.close(() => resolve()); }));
    const host = await mockServer('dev-laptop');
    const t3 = localT3(host);
    writeFileSync(path.join(t3.dir, 'server-runtime.json'), JSON.stringify({ port: (silent.address() as AddressInfo).port }));
    const { sync } = await boot(existingDatabase(t3.root), t3, { t3EnvironmentId: host.id });
    const before = sync.buildSnapshot();
    expect(before.t3).toEqual({ state: 'connecting', otherProfile: false, machines: [] });
    expect(before.counts.healthIssues).toBe(0);
    const told: string[] = [];
    cleanup.push(sync.subscribe(() => { told.push(sync.buildSnapshot().t3!.state); }));
    release();
    await vi.waitFor(() => expect(told.at(-1)).toBe('missing'), { timeout: 5000 });
    expect(sync.buildSnapshot().counts.healthIssues).toBe(1);
  });

  it('is missing on a computer without T3', async () => {
    const { app, sync } = await createApp({ dbPath: ':memory:', disableTimer: true, configOverride: {
      t3EnvironmentId: 'local', t3DataDir: temporary(), t3CliBin: 'missing-cli', t3HistoryBin: 'missing-reader', apiToken: null,
    } });
    cleanup.push(async () => { await app.close(); });
    await vi.waitFor(() => expect(sync.buildSnapshot().t3).toEqual({ state: 'missing', otherProfile: false, machines: [] }));
  });

  it('names a machine with its state, and calls this computer\'s T3 a fault once it was gone for a minute', async () => {
    const f = await fixture();
    await f.pair();
    const t3 = () => f.sync.buildSnapshot().t3!;
    const issues = () => f.sync.buildSnapshot().counts.healthIssues;
    const row = { id: f.host.id, name: f.host.id, kind: 'desktop', thisDevice: true };
    expect(t3()).toEqual({
      state: 'connected', otherProfile: false, machines: [{ ...row, status: 'online', route: 'local', silent: false, lastSuccessAt: null }],
    });
    const before = issues();
    await f.host.close();
    await f.call('POST', '/probe-all');
    await vi.waitFor(() => expect(t3().machines[0].status).toBe('degraded'), { timeout: 5000 });
    expect(t3()).toMatchObject({ state: 'connecting', machines: [{ route: null, silent: false, lastSuccessAt: expect.any(String) }] });
    expect(issues()).toBe(before);
    later(61_000);
    expect(t3()).toMatchObject({ state: 'offline', machines: [{ silent: true }] });
    expect(issues()).toBe(before + 1);
  });

  it('counts another machine that must be paired again, and not one that is turned off', async () => {
    const host = await mockServer('workstation-alpha');
    const dir = temporary();
    const dbPath = path.join(dir, 'inbox.sqlite');
    const db = new DatabaseSync(dbPath);
    const stored = machine(host.id);
    stored.routes = [{ ...routes()[0], origin: host.origin }];
    new EnvironmentStore(db, dbPath).pair(stored, 'local', host.auth);
    db.close();
    const { app, sync } = await createApp({ dbPath, disableTimer: true, configOverride: {
      t3EnvironmentId: 'this-device', t3DataDir: dir, t3CliBin: 'missing-cli', t3HistoryBin: 'missing-reader', apiToken: null,
    } });
    cleanup.push(async () => { await app.close(); });
    const issues = () => sync.buildSnapshot().counts.healthIssues;
    await vi.waitFor(() => expect(sync.buildSnapshot().t3).toMatchObject({
      state: 'connected', machines: [{ thisDevice: false, status: 'online' }],
    }));
    const before = issues();
    host.state.reject = true;
    host.drop();
    await app.inject({ method: 'POST', url: '/api/environments/probe-all' });
    await vi.waitFor(() => expect(sync.buildSnapshot().t3).toMatchObject({ state: 'offline', machines: [{ status: 'sign_in' }] }));
    expect(issues()).toBe(before + 1);
    await app.inject({ method: 'PATCH', url: '/api/environments/' + host.id, payload: { enabled: false } });
    expect(sync.buildSnapshot().t3).toMatchObject({ state: 'offline', machines: [{ status: 'disabled', silent: false }] });
    expect(issues()).toBe(before);
  });
});

describe('Setup map of T3 machines', () => {
  const linked = [{ environmentId: 'build-box', label: 'Build box', status: 'reachable', access: 'approval-required',
    linkedAt: date, expiresAt: date, urls: ['https://build-box.example.ts.net', 'http://127.0.0.1:3773'] }];

  it('shows this device and the machines its T3 links to, with routes read from their addresses', async () => {
    const host = await mockServer('dev-laptop');
    host.state.capabilities = { peerLinks: true };
    host.state.links = linked;
    const t3 = localT3(host);
    const { call } = await boot(existingDatabase(t3.root), t3, { t3EnvironmentId: host.id });
    await vi.waitFor(async () => expect((await call('GET', '/setup-map')).body.machines).toHaveLength(2), { timeout: 5000 });
    const map = (await call('GET', '/setup-map')).body;
    expect(map.scannedAt).toBeNull();
    expect(map.machines).toEqual([
      { environmentId: host.id, label: host.id, source: 'this_device', paired: true, online: true, routes: [{ kind: 'local', origin: null }] },
      { environmentId: 'build-box', label: 'Build box', source: 'linked', paired: false, online: true, pairThroughT3: true,
        routes: [{ kind: 'tailscale', origin: 'https://build-box.example.ts.net' }] },
    ]);
  });

  it('finds nothing on the tailnet without Tailscale, and says nothing', async () => {
    const host = await mockServer('dev-laptop');
    const t3 = localT3(host);
    const prior = process.env.TAILSCALE_BIN;
    process.env.TAILSCALE_BIN = path.join(t3.root, 'missing-tailscale');
    try {
      const { call } = await boot(existingDatabase(t3.root), t3, { t3EnvironmentId: host.id });
      const res = await call('POST', '/scan-tailnet');
      expect(res.status).toBe(200);
      expect(res.body.scannedAt).toEqual(expect.any(String));
      expect(res.body.machines.map((m: { source: string }) => m.source)).toEqual(['this_device']);
    } finally {
      if (prior === undefined) delete process.env.TAILSCALE_BIN;
      else process.env.TAILSCALE_BIN = prior;
    }
  });

  it('asks this device\'s T3 to pair a linked machine on a one-time session that may manage access', async () => {
    const host = await mockServer('dev-laptop');
    host.state.capabilities = { peerLinks: true };
    host.state.links = linked;
    host.state.grantable = [...host.state.grantable, 'access:write'];
    const t3 = localT3(host);
    const { call, machines } = await boot(existingDatabase(t3.root), t3, { t3EnvironmentId: host.id });
    await vi.waitFor(async () => expect((await machines())[0]?.status).toBe('online'), { timeout: 5000 });

    host.state.pairClient = { type: 'unsupported', environmentId: 'build-box', label: 'Build box', urls: [], reason: 'link_access' };
    const refused = await call('POST', '/pair-linked', { environmentId: 'build-box' });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatch(/^T3 links to this machine with access too narrow to pair it from here\. Pair it with a code/);
    expect(host.state.pairClientAsked).toEqual([{ environmentId: 'build-box' }]);
    // The one-time session is ended in T3 as soon as its one call is answered.
    expect(host.state.revoked).toEqual(['session-2']);
    // The one-time code asked for access management, and nothing about it was stored.
    const args = t3.args().join(' ');
    expect(args).toContain('--scope orchestration:read --scope access:write');
    expect((await machines()).map((m) => m.id)).toEqual([host.id]);

    // With a credential, Dusk pairs over the link's address. This one cannot be reached in a test, so the pairing fails there.
    host.state.pairClient = { type: 'credential', environmentId: 'build-box', label: 'Build box', expiresAt: date,
      urls: ['http://127.0.0.1:3773', 'https://build-box.invalid.ts.net'], credential: 'peer-code-123456' };
    const unreachable = await call('POST', '/pair-linked', { environmentId: 'build-box' });
    expect(unreachable.status).toBe(502);
    expect(JSON.stringify(unreachable.body)).not.toContain('peer-code-123456');

    expect((await call('POST', '/pair-linked', { environmentId: host.id })).status).toBe(409);
    expect((await call('POST', '/pair-linked', { environmentId: '../x' })).status).toBe(400);
  });
});
