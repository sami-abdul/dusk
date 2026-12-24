import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../index.js';
import type { RuntimeConfig } from '../types.js';

let dir = '';
let running: Awaited<ReturnType<typeof createApp>> | null = null;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'packaged-origins-'));
  vi.stubEnv('COMMAND_INBOX_CONFIG', path.join(dir, 'none.json'));
  // Vitest sets NODE_ENV=test. A packaged start sets nothing, and neither must open the dev origins.
  vi.stubEnv('COMMAND_INBOX_DEV_ORIGINS', undefined);
});

afterEach(async () => {
  await running?.app.close();
  running = null;
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

async function boot(overrides: Partial<RuntimeConfig> = {}) {
  running = await createApp({
    dbPath: ':memory:', disableTimer: true, webDistDir: path.join(dir, 'no-web-build'),
    configOverride: {
      port: 8471, host: '127.0.0.1', tailscaleUrl: 'http://127.0.0.1:8471',
      t3EnvironmentId: 'env-test', t3DataDir: dir, t3HistoryBin: path.join(dir, 'no-t3-history'),
      wattsonDir: '', vaultDir: '', t3WatchEntry: '',
      linearEnvFile: path.join(dir, 'no-linear.env'), planeEnvFile: path.join(dir, 'no-plane.env'),
      ...overrides,
    },
    connectors: { vaultDir: null, masterKey: crypto.randomBytes(32) },
  });
  return running.app;
}

const DEV_ORIGINS = ['http://127.0.0.1:5173', 'http://localhost:5173', 'http://127.0.0.1:8475', 'http://localhost:8475'];

describe('A packaged server trusts only its own pages', () => {
  it('refuses the dev servers\' origins unless the dev script opts in', async () => {
    vi.stubEnv('NODE_ENV', undefined);
    const app = await boot();
    for (const origin of DEV_ORIGINS) {
      const read = await app.inject({ method: 'GET', url: '/api/snapshot', headers: { origin } });
      expect(read.statusCode, origin).toBe(403);
      const write = await app.inject({ method: 'POST', url: '/api/onboarding/reset', headers: { origin }, payload: {} });
      expect(write.statusCode, origin).toBe(403);
      const stream = await app.inject({ method: 'GET', url: '/api/events', headers: { origin } });
      expect(stream.statusCode, origin).toBe(403);
      // CORS never hands such a page the response either.
      expect(read.headers['access-control-allow-origin']).toBeUndefined();
    }
    const own = await app.inject({ method: 'GET', url: '/api/snapshot', headers: { origin: 'http://127.0.0.1:8471' } });
    expect(own.statusCode).toBe(200);
  });

  it('refuses them under NODE_ENV=test or development too, since only the opt-in counts', async () => {
    for (const mode of ['test', 'development']) {
      vi.stubEnv('NODE_ENV', mode);
      const app = await boot();
      const res = await app.inject({ method: 'GET', url: '/api/snapshot', headers: { origin: 'http://127.0.0.1:8475' } });
      expect(res.statusCode, mode).toBe(403);
      await app.close();
      running = null;
    }
  });

  it('lets the Vite dev server in when the dev script opts in', async () => {
    vi.stubEnv('COMMAND_INBOX_DEV_ORIGINS', '1');
    const app = await boot();
    const res = await app.inject({ method: 'GET', url: '/api/snapshot', headers: { origin: 'http://127.0.0.1:8475' } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['access-control-allow-origin']).toBe('http://127.0.0.1:8475');
  });
});

describe('The address for other devices', () => {
  it('is let in as a name and as either kind of number, and no other name is', async () => {
    for (const host of ['laptop.example.ts.net', '192.168.1.5:8471', '[fd7a::1]:8471']) {
      const app = await boot({ tailscaleUrl: `http://${host}` });
      const ask = (name: string) => app.inject({ method: 'GET', url: '/api/health', headers: { host: name } });
      expect((await ask(host)).statusCode, host).toBe(200);
      expect((await ask('studio.example.ts.net')).statusCode, host).toBe(403);
      await app.close();
      running = null;
    }
  });
});

describe('Binding beyond this machine', () => {
  it('refuses to start on a network address without an access token', async () => {
    for (const host of ['0.0.0.0', '::', '192.168.1.20', '100.101.102.103']) {
      await expect(boot({ host, apiToken: null }), host).rejects.toThrow(/COMMAND_INBOX_API_TOKEN/);
      running = null;
    }
  });

  it('starts on loopback without a token, and on a network address with one', async () => {
    for (const host of ['127.0.0.1', 'localhost', '::1', '127.0.0.2']) {
      await boot({ host, apiToken: null });
      await running!.app.close();
      running = null;
    }
    const app = await boot({ host: '0.0.0.0', apiToken: 'a'.repeat(32) });
    const res = await app.inject({ method: 'GET', url: '/api/snapshot', headers: { host: '127.0.0.1' } });
    expect(res.statusCode).toBe(401);
  });
});
