import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { T3_WINDOW } from '@dusk/shared/types';
import { createApp } from '../index.js';
import { apiRoutes } from './api-routes.js';

let dir = '';
let app: Awaited<ReturnType<typeof createApp>>['app'];

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'other-sites-'));
  vi.stubEnv('COMMAND_INBOX_CONFIG', path.join(dir, 'none.json'));
  const web = path.join(dir, 'web');
  fs.mkdirSync(path.join(web, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(web, 'index.html'), '<!doctype html><div id="root"></div>');
  fs.writeFileSync(path.join(web, 'assets', 'index-abc12345.js'), 'export {};\n');
  // Without an access token, as nearly everybody runs it: a request of this computer gets in.
  ({ app } = await createApp({
    dbPath: ':memory:', disableTimer: true, webDistDir: web,
    configOverride: {
      port: 8471, host: '127.0.0.1', tailscaleUrl: '', apiToken: '',
      t3EnvironmentId: 'env-test', t3DataDir: dir, t3HistoryBin: path.join(dir, 'no-t3-history'),
      wattsonDir: '', vaultDir: '', t3WatchEntry: '',
      linearEnvFile: path.join(dir, 'no-linear.env'), planeEnvFile: path.join(dir, 'no-plane.env'),
    },
    connectors: { vaultDir: null, masterKey: crypto.randomBytes(32) },
  }));
});

afterEach(async () => {
  await app.close();
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('Pages of other sites', () => {
  it('can show nothing of Dusk in a frame, and T3\'s desktop app its page alone', async () => {
    for (const url of ['/', '/index.html', '/workstreams', '/?card=one']) {
      const page = await app.inject({ url, headers: { host: '127.0.0.1:8471' } });
      expect(page.statusCode, url).toBe(200);
      // One address and no list: neither http, https, file, a whole scheme nor another program is in it.
      expect(page.headers['content-security-policy'], url).toBe(`frame-src 'none'; frame-ancestors ${T3_WINDOW}`);
      // For a browser that does not know the line above.
      expect(page.headers['x-frame-options'], url).toBe('DENY');
      expect(page.headers['cross-origin-resource-policy'], url).toBe('same-origin');
    }
    for (const [url, status] of [
      ['/assets/index-abc12345.js', 200], ['/assets/gone.js', 404],
      ['/api/health', 200], ['/api/snapshot', 200], ['/api/none', 404], ['/api/media?path=/none.svg', 404],
      ['/api/connectors/linear/sign-in/return', 400], ['/api/connectors/linear/oauth/callback', 400],
    ] as const) {
      const res = await app.inject({ url, headers: { host: '127.0.0.1:8471' } });
      expect(res.statusCode, url).toBe(status);
      expect(res.headers['content-security-policy'], url).toContain("frame-ancestors 'none'");
      expect(res.headers['x-frame-options'], url).toBe('DENY');
      expect(res.headers['cross-origin-resource-policy'], url).toBe('same-origin');
    }
    const stream = await fetch(`${await app.listen({ port: 0, host: '127.0.0.1' })}/api/events`);
    expect(stream.headers.get('content-type')).toBe('text/event-stream');
    expect(stream.headers.get('x-frame-options')).toBe('DENY');
    expect(stream.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    await stream.body!.cancel();
  });

  it('run no route, also when they come from another port of this computer', async () => {
    const ran: string[] = [];
    app.addHook('preHandler', async (req, reply) => {
      ran.push(`${req.method} ${req.routeOptions.url}`);
      return reply.code(204).send();
    });
    await app.ready();
    const routes = apiRoutes(app);
    expect(routes.length).toBeGreaterThan(100);
    const foreign: Record<string, string>[] = [
      { 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' },
      { origin: 'https://elsewhere.example' }, { origin: 'http://localhost:3000' }, { origin: 'null' },
    ];
    for (const { method, url } of routes) {
      const target = url.replace(/:\w+/g, 'x');
      const send = (headers: Record<string, string>) => app.inject({ method: method as 'GET', url: target, headers: { host: 'localhost:8471', ...headers } });
      for (const headers of foreign) {
        const said = await send({ 'sec-fetch-mode': 'no-cors', ...headers });
        expect(said.statusCode, `${method} ${url} ${JSON.stringify(headers)}`).toBe(403);
      }
      expect((await send({ 'sec-fetch-site': 'same-origin', origin: 'http://localhost:8471' })).statusCode, `${method} ${url}`).toBe(204);
    }
    expect(ran).toHaveLength(routes.length);
  });

  it('lead back from a sign-in, and to no other route', async () => {
    const back = ['/api/connectors/:id/oauth/callback', '/api/connectors/:id/sign-in/return'];
    const ran = new Set<string>();
    app.addHook('preHandler', async (req, reply) => {
      ran.add(`${req.method} ${req.routeOptions.url}`);
      return reply.code(204).send();
    });
    await app.ready();
    for (const site of ['cross-site', 'same-site']) {
      ran.clear();
      for (const { method, url } of apiRoutes(app)) {
        await app.inject({
          method: method as 'GET', url: url.replace(/:\w+/g, 'x'),
          headers: { host: 'localhost:8471', 'sec-fetch-site': site, 'sec-fetch-mode': 'navigate' },
        });
      }
      expect([...ran].sort(), site).toEqual(back.map((url) => `GET ${url}`));
    }
  });
});
