import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getActionableHealthSummary } from '@dusk/shared/sorting';
import type { ConnectorsOverviewResponse } from '@dusk/shared/types';
import type { T3McpProvider } from '../connectors/index.js';
import { createApp } from '../index.js';

// Checks that span the phases: a fresh host's Health (Phases 1, 2 and 4) and setup choices that
// reach the connectors platform (Phases 3 and 4).

let dir: string;
let running: Awaited<ReturnType<typeof createApp>> | null = null;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cross-phase-'));
  vi.stubEnv('COMMAND_INBOX_CONFIG', path.join(dir, 'none.json'));
});

afterEach(async () => {
  await running?.app.close();
  running = null;
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

const server = (name: string) => ({
  name, transport: 'sse' as const, endpointSummary: 'https://mcp.example/sse', capabilities: ['read'],
  status: 'available' as const, source: 't3_api' as const,
});

async function start(options: { historyReader?: string; t3McpProvider?: T3McpProvider } = {}) {
  running = await createApp({
    dbPath: ':memory:', disableTimer: true, webDistDir: path.join(dir, 'no-web-build'),
    configOverride: {
      t3EnvironmentId: 'env-test', t3DataDir: dir, t3HistoryBin: options.historyReader ?? path.join(dir, 'no-t3-history'),
      wattsonDir: '', vaultDir: '', t3WatchEntry: '',
      linearEnvFile: path.join(dir, 'no-linear.env'), planeEnvFile: path.join(dir, 'no-plane.env'),
    },
    connectors: { vaultDir: null, masterKey: crypto.randomBytes(32), t3McpProvider: options.t3McpProvider },
  });
  return running;
}

describe('a fresh host', () => {
  it('raises no alert and no Health warning without the history reader or tracker settings', async () => {
    const { sync } = await start();
    const snapshot = await sync.syncNow(false);
    expect(snapshot.cards.filter((card) => card.kind === 'connector_alert')).toEqual([]);
    const ids = snapshot.health.map((check) => check.id);
    for (const id of ['t3:history-reader', 't3:runtime-requests', 'connector:linear', 'connector:plane']) {
      expect(ids, id).not.toContain(id);
    }
    const summary = getActionableHealthSummary(snapshot);
    expect({ count: summary.count, labels: summary.labels }).toEqual({ count: 0, labels: [] });
  });

  it('still raises one urgent alert when an installed history reader fails', async () => {
    const reader = path.join(dir, 't3-history');
    fs.writeFileSync(reader, '#!/bin/sh\necho "database is locked" >&2\nexit 2\n', { mode: 0o700 });
    const { sync } = await start({ historyReader: reader });
    const snapshot = await sync.syncNow(false);
    const alerts = snapshot.cards.filter((card) => card.kind === 'connector_alert');
    expect(alerts).toMatchObject([{ id: 'auto-health:t3:history-reader', priority: 'urgent' }]);
    expect(snapshot.health.find((check) => check.id === 't3:history-reader')?.state).toBe('broken');
  });
});

describe('setup choices on the tools screen', () => {
  const listed = ['linear', '@team/docs', 'already-on'];

  it('turn on the picked T3 servers and leave OAuth accounts to their consent screen', async () => {
    const provider: T3McpProvider = {
      listRegisteredServers: async () => ({ available: true, servers: listed.map(server) }),
    };
    const { app } = await start({ t3McpProvider: provider });
    await app.inject({ method: 'POST', url: '/api/connectors/t3-mcp/already-on/toggle', payload: { enabled: true } });

    const done = await app.inject({
      method: 'POST', url: '/api/onboarding/complete',
      payload: { preferences: { connectorIntents: { reuseT3: ['linear', '@team/docs', 'already-on', 'gone'], oauth: ['github'] } } },
    });
    expect(done.statusCode).toBe(200);
    expect(done.json()).toMatchObject({ applied: true, applyError: null });

    const overview = (await app.inject({ method: 'GET', url: '/api/connectors' })).json() as ConnectorsOverviewResponse;
    const enabled = Object.fromEntries(overview.t3Bridge.servers.map((entry) => [entry.name, entry.enabled]));
    expect(enabled).toEqual({ linear: true, '@team/docs': true, 'already-on': true });
    expect(overview.connectors.find((item) => item.id === 'github')?.status).toBe('disconnected');
  });

  it('say which server could not be turned on, and keep the saved choices', async () => {
    let calls = 0;
    const provider: T3McpProvider = {
      listRegisteredServers: async () => {
        calls += 1;
        if (calls > 1) throw new Error('T3 went away');
        return { available: true, servers: listed.map(server) };
      },
    };
    const { app } = await start({ t3McpProvider: provider });
    const done = await app.inject({
      method: 'POST', url: '/api/onboarding/complete',
      payload: { preferences: { connectorIntents: { reuseT3: ['linear'] } } },
    });
    expect(done.statusCode).toBe(200);
    expect(done.json()).toMatchObject({
      applied: false,
      applyError: expect.stringContaining('linear could not be turned on'),
      state: { status: 'completed', committedPreferences: { connectorIntents: { reuseT3: ['linear'] } } },
    });
  });
});
