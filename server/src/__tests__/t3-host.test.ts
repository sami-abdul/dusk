import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import { createApp } from '../index.js';
import { ConnectLogin } from '../t3-host/connect.js';
import { EnvironmentStore } from '../t3-host/store.js';
import { RouteManager, selectRoute } from '../t3-host/route-manager.js';
import { reconnectDelay, RpcClient } from '../t3-host/rpc-client.js';
import * as transport from '../t3-host/transport.js';
import { AuthError, routeOrder, type Environment, type Route, type ShellThread } from '../t3-host/types.js';
import type { DashboardSnapshot, InboxCard } from '../types.js';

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
    const url = 'http://dev-laptop.local:3773';
    const link = 'https://app.t3.codes/pair?host=' + encodeURIComponent(url) + '#token=' + code;
    expect(transport.directTarget({ mode: 'direct', link }).target).toEqual({ origin: url, kind: 'lan' });
    const nested = 't3code://pair?pairingUrl=' + encodeURIComponent(link);
    expect(transport.directTarget({ mode: 'direct', link: nested }).credential === code).toBe(true);
    expect(transport.target('http://100.77.12.3:3373').kind).toBe('tailscale');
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
  modelSelection: { model: 'model-1' }, updatedAt: date, latestVisibleMessage: ask };
const catalog = { instanceId: 'provider', driver: 'test', enabled: true, status: 'ready', models: [{ slug: 'model-1', name: 'First' }] };

async function mockServer(id: string) {
  const auth = session();
  const code = randomUUID();
  const tickets = new Set<string>();
  const state = { lastMessage: ask, reads: 0, reject: false, sockets: 0, acks: 0, pings: 0, answerHeartbeat: true, sent: [] as Record<string, unknown>[] };
  const server = createServer(async (req, res) => {
    const respond = (data: unknown, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    if (req.url === '/.well-known/t3/environment') return respond({
      environmentId: id, label: id, platform: { machine: 'desktop' }, orchestrationProtocolVersion: 2,
    });
    if (req.url === '/oauth/token') {
      let body = '';
      for await (const chunk of req) body += chunk;
      const params = new URLSearchParams(body);
      if (params.get('subject_token') === code && params.get('scope') === auth.scopes.join(' ')) {
        return respond({ access_token: auth.token, token_type: 'Bearer', expires_in: 60, scope: auth.scopes.join(' ') });
      }
    }
    if (!state.reject && req.headers.authorization === 'Bearer ' + auth.token) {
      if (req.url === '/api/auth/session') return respond({ authenticated: true, scopes: auth.scopes, token: auth.token });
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
      const config = { environment: { environmentId: id }, providers: [{ ...catalog, token: auth.token }],
        directEndpoints: [{ kind: 'tailnet', httpBaseUrl: 'https://workstation.example.ts.net' }] };
      ids.set(frame.tag, frame.id);
      if (frame.tag === 'orchestration.subscribeShell') return update(frame.tag, { kind: 'snapshot', snapshot: { threads: [{ ...row, latestVisibleMessage: null }] } });
      if (frame.tag === 'subscribeServerConfig') return update(frame.tag, { type: 'snapshot', config });
      if (frame.tag === 'orchestration.subscribeThread') return update(frame.tag,
        { kind: 'snapshot', projection: { messages: [ask], runs: [{ id: 'queued-1', status: 'queued' }] } });
      if (frame.tag === 'orchestration.dispatchCommand') state.sent.push(frame.payload);
      if (frame.tag === 'orchestration.getThreadProjection') state.reads++;
      const value = frame.tag === 'server.getConfig' ? config :
        frame.tag === 'orchestration.getThreadProjection' ? { messages: [state.lastMessage], runtimeRequests: [], runs: [] } : { sequence: 42 };
      client.send(JSON.stringify({ _tag: 'Exit', requestId: frame.id, exit: { _tag: 'Success', value } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  cleanup.push(async () => {
    for (const client of ws.clients) client.terminate();
    ws.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return { state, code, auth, update, port, origin: 'http://127.0.0.1:' + port, id, drop: () => socket.terminate() };
}

async function fixture() {
  const host = await mockServer('dev-laptop');
  const dir = temporary();
  writeFileSync(path.join(dir, 'environment-id'), host.id);
  writeFileSync(path.join(dir, 'server-runtime.json'), JSON.stringify({ port: host.port }));
  const { app, store, sync } = await createApp({ dbPath: ':memory:', disableTimer: true,
    configOverride: { t3EnvironmentId: host.id, t3DataDir: dir, t3CliBin: 'missing-cli', t3HistoryBin: 'missing-reader', apiToken: null } });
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
  return { host, dir, call, pair, store, sync, app };
}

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
    for (const url of ['http://workstation.local:3773', 'https://dev-laptop.example.ts.net']) {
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
    expect((await call('POST', path, input)).status).toBe(200);
    expect((await call('POST', path, input)).status).toBe(409);
    expect(host.state.sent[0]).toMatchObject({
      type: 'message.dispatch', createdBy: 'user', creationSource: 'web', commandId: input.requestId,
      text: input.text, threadId: row.id, dispatchMode: { type: 'start_immediately' },
    });
    host.drop();
    await vi.waitFor(async () => expect((await call('GET')).body.environments[0].status).toBe('degraded'));
    expect((await call('GET', '/feed')).body.cards[0].stale).toBe(true);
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
    const { call, dir } = await fixture();
    writeFileSync(path.join(dir, 'server-runtime.json'), '{}');
    expect((await call('POST', '/discover-local')).status).toBe(404);
    writeFileSync(path.join(dir, 'statev2.sqlite'), '');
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

it('hides a venture on every paired machine while their feeds keep running, and restores it at once', async () => {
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
    const res = await app.inject({ method: 'PATCH', url: '/api/settings/ventures', payload: { ventureId: 'beta', hidden } });
    expect(res.statusCode).toBe(200);
    // Other clients read the same state from the settings route and from the next snapshot.
    expect((await app.inject('/api/settings/ventures')).json().ventures).toEqual(res.json().ventures);
    return res.json().snapshot as DashboardSnapshot;
  };
  const shown = (snapshot: DashboardSnapshot) => ({
    cards: snapshot.cards.map((c) => c.threadId).sort(),
    threads: snapshot.workstreams.map((w) => w.threadId).sort(),
    needsYou: snapshot.counts.needsYou,
    waiting: snapshot.ventureVisibility?.ventures.map((v) => v.activeItemCount),
  });

  // Every machine has a thread of each venture that waits on an answer.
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
  await vi.waitFor(async () => expect((await feed()).cards).toHaveLength(5));
  const hidden = sync.buildSnapshot();
  expect(shown(hidden)).toMatchObject({ needsYou: 2, waiting: [2, 3] });
  expect(JSON.stringify([hidden.cards, hidden.workstreams, hidden.activeRunsByThread])).not.toContain('rollout');
  expect(shown(sync.buildSnapshot({ includeHidden: true })).needsYou).toBe(5);

  // A machine to pair again holds up every venture, so its card shows wherever it was filed.
  other.state.reject = true;
  await app.inject({ method: 'POST', url: '/api/environments/probe-all' });
  expect((await feed()).cards.find((c: InboxCard) => c.kind === 'auth_grant')).toMatchObject({ workspace: 'beta' });
  expect(sync.buildSnapshot().cards.filter((c) => c.kind === 'auth_grant')).toMatchObject([
    { title: 'Pair workstation-alpha again', workspace: 'alpha' },
  ]);

  const restored = await setHidden(false);
  expect(shown(restored)).toMatchObject({ needsYou: 6, waiting: [2, 3] });
  expect(restored.activeRunsByThread).toHaveProperty(['@workstation-alpha/rollout-2']);
});

type EnvironmentCard = { environmentId: string };
