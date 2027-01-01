import fs from 'node:fs';
import { createServer, type Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { answerFor, SIGNED_OUT } from '../access/asker.js';
import { createDefaultT3McpTransport, T3McpClient } from '../services/t3-mcp.js';

const relay = 'https://relay.example.test/mcp';
const servers: Server[] = [];
let home: string;
let directory: string;
let client: T3McpClient;
let cli: string;
let runtime: string;
let remote: string[];

function write(origin?: string, pid = 123) {
  fs.writeFileSync(runtime, JSON.stringify({ origin, pid, startedAt: String(pid), connectTunnel: { pid, hostname: 'relay.example.test' } }));
}

async function listener(host = '127.0.0.1', details: object = { platform: {}, label: 'Shop' }) {
  const calls: string[] = [];
  const auth: (string | undefined)[] = [];
  const listener = { environmentId: 'shop', calls, auth, url: '', probes: 0, delay: 0, challenged: () => {}, checked: () => {}, lose: false };
  const server = createServer(async (req, res) => {
    if (req.url === '/.well-known/t3/environment') {
      if (++listener.probes === 1 && listener.delay) await new Promise(resolve => setTimeout(resolve, listener.delay));
      listener.checked();
      expect(req.headers.authorization).toBeUndefined();
      res.end(JSON.stringify({ environmentId: listener.environmentId, ...details }));
      return;
    }
    auth.push(req.headers.authorization);
    if (req.url !== '/mcp') return res.writeHead(404).end();
    if (!req.headers.authorization) {
      listener.challenged();
      return res.writeHead(401).end();
    }
    if (req.method === 'DELETE') return res.writeHead(200).end();
    let body = '';
    for await (const chunk of req) body += chunk;
    const { id, method, params } = JSON.parse(body);
    if (method === 'notifications/initialized') return res.writeHead(202).end();
    if (method === 'initialize') res.setHeader('Mcp-Session-Id', 'shop-session');
    else if (req.headers['mcp-session-id'] !== 'shop-session') return res.writeHead(404).end();
    if (method === 'tools/call') {
      calls.push(params.name);
      if (listener.lose) return res.destroy();
    }
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ id, result: { ok: true, responded: true, settled: true } }));
  });
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing local port');
  listener.url = 'http://' + (host === '::1' ? '[::1]' : host) + ':' + address.port;
  return listener;
}

const commands = () => fs.existsSync(path.join(home, 'calls')) ? fs.readFileSync(path.join(home, 'calls'), 'utf8').trim().split('\n') : [];
const plans = () => client.callTool('orchestrator_capabilities', {});

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'local-tools-'));
  directory = path.join(home, 'userdata');
  fs.mkdirSync(directory);
  fs.writeFileSync(path.join(directory, 'environment-id'), 'shop\n');
  runtime = path.join(directory, 'server-runtime.json');
  cli = path.join(home, 't3');
  fs.writeFileSync(cli, `#!/bin/sh
cd "$(dirname "$0")"
echo "$1 $2 $3" >> calls
if [ "$1" = mcp ]; then
  if [ -f starting ]; then mv starting userdata/server-runtime.json; fi
  echo '${relay}'
elif [ "$3" = issue ]; then
  echo '{"token":"synthetic","sessionId":"local-session"}'
fi
`, { mode: 0o700 });
  remote = [];
  const realFetch = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    if (['127.0.0.1', '[::1]', 'localhost'].includes(new URL(String(url)).hostname)) return realFetch(url, init);
    remote.push(String(url));
    return new Response(null, { status: 503 });
  });
  client = new T3McpClient({ t3CliBin: cli, t3DataDir: directory });
});

afterEach(async () => {
  await client.close();
  vi.restoreAllMocks();
  for (const server of servers.splice(0)) server.close();
  fs.rmSync(home, { recursive: true, force: true });
});

it('keeps plans, settlements and answers on the verified local server with Connect on', async () => {
  const here = await listener();
  write(here.url);
  const result = await plans();
  expect(remote).toEqual([]);
  expect(result.ok).toBe(true);
  expect((await client.callTool('t3_thread_organize', { action: 'settle', threadId: 'one' })).ok).toBe(true);
  expect((await client.callTool('t3_pending_request', { action: 'respond', threadId: 'one', requestId: 'ask' })).ok).toBe(true);
  expect(here.calls).toEqual(['orchestrator_capabilities', 't3_thread_organize', 't3_pending_request']);
  expect(here.auth[0]).toBeUndefined();
  expect(here.auth.slice(1).every(value => value === 'Bearer synthetic')).toBe(true);
  expect(commands()).toEqual(['auth session issue']);
  expect(remote).toEqual([]);
});

it('checks the listener again when another program takes a cached port, even at shutdown', async () => {
  const here = await listener();
  write(here.url);
  expect((await plans()).ok).toBe(true);
  here.environmentId = 'elsewhere';
  const before = here.auth.length;
  expect(await plans()).toMatchObject({ ok: false, unavailable: true });
  await client.close();
  expect(here.auth).toHaveLength(before);
  expect(remote).toEqual([]);
});

it('does not ask the command when the port is closed or belongs to a different T3', async () => {
  const here = await listener();
  write(here.url);
  here.environmentId = 'elsewhere';
  expect(await plans()).toMatchObject({ ok: false, unavailable: true });
  expect(here.probes).toBeGreaterThan(0);
  expect(here.auth).toEqual([]);
  here.environmentId = 'shop';
  expect((await plans()).ok).toBe(true);
  servers[0].close();
  servers[0].closeAllConnections();
  expect(await plans()).toMatchObject({ ok: false, unavailable: true });
  expect(commands()).toEqual(['auth session issue']);
  expect(remote).toEqual([]);
});

it('uses the new port and negotiates a new session on the first call after restart', async () => {
  const first = await listener();
  const second = await listener();
  write(first.url);
  expect((await plans()).ok).toBe(true);
  const before = first.auth.length;
  write(second.url, 456);
  expect((await plans()).ok).toBe(true);
  expect(first.auth).toHaveLength(before);
  expect(second.probes).toBeGreaterThan(0);
  expect(second.auth[0]).toBe('Bearer synthetic');
  expect(commands()).toEqual(['auth session issue']);
  expect(second.calls).toEqual(['orchestrator_capabilities']);
  expect(remote).toEqual([]);
});

it('drops the relay answer when T3 starts while the command runs', async () => {
  const here = await listener();
  write(here.url);
  fs.renameSync(runtime, path.join(home, 'starting'));
  expect((await plans()).ok).toBe(true);
  expect(commands()[0]).toContain('mcp url');
  expect(here.calls).toEqual(['orchestrator_capabilities']);
  expect(remote).toEqual([]);
});

it.each([undefined, 'http://192.0.2.1:3773'])('keeps command discovery for origin %s', async origin => {
  write(origin);
  await plans();
  expect(commands()[0]).toContain('mcp url');
  expect(remote).toEqual([relay]);
});

it('waits for the next call when the runtime file is half written', async () => {
  fs.writeFileSync(runtime, '{"origin":');
  expect(await plans()).toMatchObject({ ok: false, unavailable: true });
  expect(commands()).toEqual([]);
  const here = await listener();
  write(here.url);
  expect((await plans()).ok).toBe(true);
  expect(remote).toEqual([]);
});

it('checks again after the challenge before sending a new credential', async () => {
  const here = await listener();
  write(here.url);
  here.challenged = () => { here.environmentId = 'other'; };
  expect(await plans()).toMatchObject({ ok: false, unavailable: true });
  expect(here.auth).toEqual([undefined]);
  expect(remote).toEqual([]);
});

it('sends no cleanup credential if another program takes the port before shutdown', async () => {
  const here = await listener();
  write(here.url);
  expect((await plans()).ok).toBe(true);
  here.environmentId = 'other';
  const before = here.auth.length;
  await client.close();
  expect(here.auth).toHaveLength(before);
});

it.each(['folder', 'command', 'identity', 'profile'])('refuses a local call with a bad %s', async problem => {
  const here = await listener();
  write(here.url);
  if (problem === 'command') fs.unlinkSync(cli);
  if (problem === 'identity') fs.unlinkSync(path.join(directory, 'environment-id'));
  if (problem === 'folder') {
    const other = path.join(home, 'other');
    fs.renameSync(directory, other);
    client = new T3McpClient({ t3CliBin: cli, t3DataDir: other });
  }
  if (problem === 'profile') {
    const config = { t3CliBin: cli, t3DataDir: directory, t3BoundEnvironmentId: 'elsewhere' };
    client = new T3McpClient(config);
  }
  expect(await plans()).toMatchObject({ ok: false, unavailable: true });
  expect(here.auth).toEqual([]);
  expect(commands()).toEqual([]);
  expect(remote).toEqual([]);
});

it('checks sign-out after the last identity check', async () => {
  const here = await listener();
  write(here.url);
  expect((await plans()).ok).toBe(true);
  let signedIn = true;
  here.checked = () => { signedIn = false; };
  const result = await new Promise(resolve => answerFor(() => signedIn, () => {
    resolve(client.callTool('t3_thread_organize', { action: 'settle', threadId: 'one' }));
  }));
  expect(result).toMatchObject({ ok: false, error: SIGNED_OUT });
  expect(here.calls).toEqual(['orchestrator_capabilities']);
});

it.each([['t3_thread_organize', 'settle'], ['t3_pending_request', 'respond']])('does not replay %s after a lost response', async (name, action) => {
  const here = await listener();
  write(here.url);
  here.lose = true;
  expect((await client.callTool(name, { action, threadId: 'one', requestId: 'ask' })).ok).toBe(false);
  expect(here.calls).toEqual([name]);
  expect(remote).toEqual([]);
});

it('drops a cached relay when a local origin appears in the same run', async () => {
  write();
  await plans();
  expect(remote).toEqual([relay]);
  const here = await listener();
  write(here.url);
  expect((await plans()).ok).toBe(true);
  expect(here.calls).toEqual(['orchestrator_capabilities']);
  expect(remote).toEqual([relay]);
});

it.for(['localhost', '::1'])('uses the same origin for the identity and the tool on %s', async (host, { skip }) => {
  const here = await listener(host).catch(error => {
    if (host === '::1' && ['EAFNOSUPPORT', 'EADDRNOTAVAIL'].includes(error.code)) skip('No IPv6 loopback');
    throw error;
  });
  write(here.url);
  expect((await plans()).ok).toBe(true);
  expect(vi.mocked(fetch).mock.calls.every(([url]) => new URL(String(url)).origin === here.url)).toBe(true);
  expect(here.calls).toEqual(['orchestrator_capabilities']);
  expect(remote).toEqual([]);
});

it('lets a busy T3 use the call timeout for its identity check', async () => {
  const here = await listener();
  here.delay = 2200;
  write(here.url);
  expect((await client.callTool('orchestrator_capabilities', {}, { timeoutMs: 4000 })).ok).toBe(true);
  expect(here.calls).toEqual(['orchestrator_capabilities']);
}, 8000);

it.each(['http://localhost:80', 'http://[::1]:800'])('uses the local origin %s on a low port', async origin => {
  write(origin);
  const request = vi.mocked(fetch).mockResolvedValue(new Response(null, { status: 404 }));
  expect((await plans()).ok).toBe(false);
  expect(request).toHaveBeenCalledExactlyOnceWith(new URL(origin).origin + '/.well-known/t3/environment',
    expect.objectContaining({ redirect: 'error' }));
  expect(commands()).toEqual([]);
});

it.each([
  ['the ID alone', {}],
  ['a long name', { label: 'Shop'.repeat(30), platform: {} }],
  ['a later protocol', { label: 'Shop', platform: {}, orchestrationProtocolVersion: 3 }],
] as const)('recognises this T3 with %s', async (_case, details) => {
  const here = await listener('127.0.0.1', details);
  write(here.url);
  expect((await plans()).ok).toBe(true);
  expect(here.calls).toEqual(['orchestrator_capabilities']);
  expect(remote).toEqual([]);
});

it.each(['missing', 'malformed', 'too large'])('refuses a %s identity response', async problem => {
  write('http://127.0.0.1:3773');
  const info = problem === 'missing' ? {} : problem === 'malformed' ? { environmentId: 'not an ID' }
    : { environmentId: 'shop', padding: 'x'.repeat(4 * 1024 * 1024) };
  const request = vi.mocked(fetch).mockResolvedValue(Response.json(info));
  expect(await plans()).toMatchObject({ ok: false, unavailable: true });
  expect(request).toHaveBeenCalledTimes(1);
  expect(commands()).toEqual([]);
});

it('follows a new ID written in an unbound folder after startup', async () => {
  const here = await listener();
  const config = { t3DataDir: directory, t3CliBin: cli, t3EnvironmentId: here.environmentId };
  client = new T3McpClient(config);
  write(here.url);
  expect((await plans()).ok).toBe(true);
  here.environmentId = 'new-shop';
  fs.writeFileSync(path.join(directory, 'environment-id'), here.environmentId);
  write(here.url, 456);
  expect((await plans()).ok).toBe(true);
  expect(here.calls).toEqual(['orchestrator_capabilities', 'orchestrator_capabilities']);
});

it('keeps checking the first local address when a second call asks the command', async () => {
  const here = await listener();
  write(here.url);
  const transport = createDefaultT3McpTransport();
  const challenged = Promise.withResolvers<void>();
  const discovered = Promise.withResolvers<string | null>();
  transport.issueSessionToken = async () => {
    challenged.resolve();
    await discovered.promise;
    return { token: 'synthetic' };
  };
  client = new T3McpClient({ t3DataDir: directory, t3CliBin: cli }, transport);
  const first = plans();
  await challenged.promise;
  // T3 closes while the first call waits for its token. Another listener takes the port.
  fs.unlinkSync(runtime);
  here.environmentId = 'other';
  const discover = transport.resolveMcpUrl;
  transport.resolveMcpUrl = config => {
    const next = discover(config);
    discovered.resolve(next);
    return next;
  };
  await Promise.all([first, plans()]);
  expect(await discovered.promise).toBe(relay);
  expect(here.auth).toEqual([undefined]);
  expect(here.calls).toEqual([]);
});
