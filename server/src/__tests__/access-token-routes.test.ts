import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../index.js';

const TOKEN = 'a-made-up-access-token';
/** The routes that answer without the token. Adding one here is a decision, never a side effect. */
const OPEN = [
  'GET /api/health', 'HEAD /api/health', 'POST /api/auth/session', 'POST /api/onboarding/mobile-pair-redeem',
  // A browser opens these two by itself while signing in to a tool, and each asks for its own proof.
  'GET /api/connectors/:id/sign-in/open', 'GET /api/connectors/:id/sign-in/return',
];

let dir = '';
let app: Awaited<ReturnType<typeof createApp>>['app'];
/** Each route whose own code would have run. */
let ran: string[] = [];

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'access-token-routes-'));
  vi.stubEnv('COMMAND_INBOX_CONFIG', path.join(dir, 'none.json'));
  ran = [];
  ({ app } = await createApp({
    dbPath: ':memory:', disableTimer: true, webDistDir: path.join(dir, 'no-web-build'),
    configOverride: {
      port: 8471, host: '127.0.0.1', tailscaleUrl: 'http://127.0.0.1:8471', apiToken: TOKEN,
      t3EnvironmentId: 'env-test', t3DataDir: dir, t3HistoryBin: path.join(dir, 'no-t3-history'),
      wattsonDir: '', vaultDir: '', t3WatchEntry: '',
      linearEnvFile: path.join(dir, 'no-linear.env'), planeEnvFile: path.join(dir, 'no-plane.env'),
    },
    connectors: { vaultDir: null, masterKey: crypto.randomBytes(32) },
  }));
  // Comes after the token check and before the route's own code, which never starts here.
  app.addHook('preHandler', async (req, reply) => {
    ran.push(`${req.method} ${req.routeOptions.url ?? 'no route'}`);
    return reply.code(204).send();
  });
});

afterEach(async () => {
  await app.close();
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Every API route the server registers, read from the server itself so a new one is covered too. */
function apiRoutes(): Array<{ method: string; url: string }> {
  const parents: string[] = [];
  const routes: Array<{ method: string; url: string }> = [];
  for (const line of app.printRoutes({ commonPrefix: false }).split('\n')) {
    const match = /^((?:│ {3}| {4})*)(?:├── |└── )(.*?)(?: \(([A-Z, ]+)\))?$/.exec(line);
    if (!match) continue;
    const depth = match[1].length / 4;
    const url = (depth ? parents[depth - 1] : '') + match[2];
    parents[depth] = url;
    if (!url.startsWith('/api/')) continue;
    for (const method of match[3]?.split(', ') ?? []) routes.push({ method, url });
  }
  return routes;
}

describe('The token check follows the matched route', () => {
  it('runs no route without the token, except the short list', async () => {
    await app.ready();
    const routes = apiRoutes();
    expect(routes.length).toBeGreaterThan(100);
    for (const { method, url } of routes) {
      const target = url.replace(/:\w+/g, 'x');
      const res = await app.inject({ method: method as 'GET', url: target });
      expect(res.statusCode, `${method} ${url}`).toBe(OPEN.includes(`${method} ${url}`) ? 204 : 401);
    }
    expect([...new Set(ran)].sort()).toEqual([...OPEN].sort());
  });

  it('opens a route for the method it was opened for and no other', async () => {
    for (const [method, url] of [
      ['POST', '/api/health'], ['DELETE', '/api/health'],
      ['GET', '/api/auth/session'], ['DELETE', '/api/auth/session'],
      ['GET', '/api/onboarding/mobile-pair-redeem'],
      ['POST', '/api/connectors/linear/sign-in/open'], ['HEAD', '/api/connectors/linear/sign-in/return'],
      // The token of an attempt that is called `open` or `return` is no way in.
      ['POST', '/api/connectors/linear/sign-in/open/return'], ['POST', '/api/connectors/linear/sign-in/return'],
    ] as const) {
      expect((await app.inject({ method, url })).statusCode, `${method} ${url}`).toBe(401);
    }
    expect(ran).toEqual([]);
  });

  it('runs every route with the token', async () => {
    await app.ready();
    const headers = { authorization: `Bearer ${TOKEN}` };
    for (const { method, url } of apiRoutes()) {
      const res = await app.inject({ method: method as 'GET', url: url.replace(/:\w+/g, 'x'), headers });
      expect(res.statusCode, `${method} ${url}`).toBe(204);
    }
  });
});
