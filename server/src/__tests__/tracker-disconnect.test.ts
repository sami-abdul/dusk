import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../config.js';
import { createConnectorRuntime } from '../connectors/index.js';
import { createApp } from '../index.js';
import { ConnectorStore } from '../connectors/store.js';
import {
  collectLinearTrackers,
  collectPlaneTrackers,
  linkedTrackerKeyInUse,
  mutateLinearIssue,
  mutatePlaneIssue,
  trackerAccountStamp,
} from '../collectors/trackers.js';
import { Store } from '../db.js';
import { EncryptedTokenStore } from '../connectors/token-store.js';
import { createLinkedAccountsProvider } from '../linked-accounts/index.js';
import type { PushService } from '../services/push.js';
import type { VoiceService } from '../services/voice.js';
import { SyncEngine } from '../sync.js';
import type { RuntimeConfig, WorkspaceDefinition } from '../types.js';

// The sync pass reads nothing real: T3, runtime requests, vault comms and settings-file trackers are fakes.
vi.mock('../collectors/t3.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../collectors/t3.js')>();
  return {
    ...actual,
    collectFromT3: vi.fn(async () => ({
      coverage: { scannedThreads: 0, totalThreads: 0, complete: true, incomplete: false, truncated: false, asksOmitted: 0, t3Error: null },
      pullRequestsByThread: new Map(), cards: [], workstreams: [], projects: [], projectsOk: true, draftComms: [],
      providerRuns24h: new Map(), activeRunsByThread: new Map(), threadVersions: new Map(),
      latestHumanReplyByThread: new Map(), latestHumanMessageByThread: new Map(), latestAuthConfirmByThread: new Map(),
      latestProgressAfterReplyByThread: new Map(), latestDoneAtByThread: new Map(), t3Error: null,
    })),
    findInactiveThreadIds: vi.fn(async () => ({ settled: new Set(), nonUser: new Set() })),
    getT3DbChangeSignature: vi.fn(() => null),
  };
});
vi.mock('../collectors/t3-runtime-requests.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../collectors/t3-runtime-requests.js')>();
  return {
    ...actual,
    collectT3RuntimeRequests: vi.fn(async () => ({ cards: [], activeRuntimeRequestIds: new Set(), error: null })),
    resolveFinishedRuntimeRequests: vi.fn(async () => {}),
  };
});
vi.mock('../collectors/comms.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../collectors/comms.js')>();
  return { ...actual, collectVaultComms: vi.fn(() => ({ items: [], supersededFiles: [], scannedOk: true })) };
});

const tempDirs: string[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  while (tempDirs.length) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

const MISSING = '/nonexistent/tracker-disconnect-test';
const today = new Date(Date.now() + 5 * 3600_000).toISOString().slice(0, 10);

function testConfig(): { root: string; config: RuntimeConfig } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-tracker-disconnect-'));
  tempDirs.push(root);
  vi.stubEnv('COMMAND_INBOX_CONFIG', path.join(root, 'missing.json'));
  const linearEnvFile = path.join(root, 'linear.env');
  const planeEnvFile = path.join(root, 'plane.env');
  fs.writeFileSync(linearEnvFile, 'LINEAR_API_KEY=file-linear-key\n');
  fs.writeFileSync(planeEnvFile, 'PLANE_API_KEY=file-plane-key\n');
  const workspace = {
    id: 'tools', label: 'Tools', threadTitlePatterns: [], commsFilePatterns: [], trackerSources: ['linear', 'plane'],
  } as unknown as WorkspaceDefinition;
  return {
    root,
    config: {
      ...loadConfig(root),
      vaultDir: path.join(MISSING, 'vault'),
      wattsonDir: path.join(MISSING, 'wattson'),
      t3WatchEntry: path.join(MISSING, 't3-watch.js'),
      linearEnvFile,
      planeEnvFile,
      linearEnvVar: 'LINEAR_API_KEY',
      planeBaseUrl: 'https://plane.example.test',
      planeWorkspaceSlug: 'studio',
      operatorNames: ['Operator'],
      workspaces: [workspace],
    },
  };
}

/** A Linear that answers every query with one issue due today, assigned to the operator. */
function fakeLinear() {
  const keys: string[] = [];
  const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    if (String(url).includes('linear.app')) {
      keys.push(String(headers.Authorization));
      return Response.json({ data: {
        viewer: { id: 'v1', name: 'Operator' },
        myIssues: { nodes: [{
          id: 'lin-1', identifier: 'APP-1', title: 'Ship the fix', dueDate: today, priority: 2,
          url: 'https://linear.example.test/APP-1', updatedAt: '2026-12-01T00:00:00.000Z',
          state: { name: 'Todo', type: 'unstarted' }, assignee: { id: 'v1', name: 'Operator' },
          team: { id: 't1', key: 'APP', name: 'Platform' }, project: null,
        }], pageInfo: { hasNextPage: false, endCursor: null } },
        teamIssues: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } },
      } });
    }
    keys.push(String(headers['X-API-Key'] ?? headers.Authorization));
    return Response.json({ results: [], next_page_results: false });
  });
  vi.stubGlobal('fetch', fetchMock);
  return { keys, fetchMock };
}

function fixture(dbFile?: string) {
  const { config, root } = testConfig();
  const store = new Store(dbFile ?? path.join(root, 'inbox.sqlite'));
  const push = { getPublicKey: () => null, notifyForCard: async () => false } as unknown as PushService;
  const voice = { getStatus: () => ({ available: false, backend: 'none', model: '', detail: 'test' }) } as unknown as VoiceService;
  const runtime = createConnectorRuntime({
    db: store.db, vaultDir: null, allowedOrigins: new Set(['http://127.0.0.1:8479']), defaultOrigin: 'http://127.0.0.1:8479',
    masterKey: crypto.randomBytes(32), env: {},
  });
  // The same wiring createApp does: the settings-file key is read only while the person has not disconnected it.
  config.trackerFileKeyIgnored = (id) => runtime.connectorStore.isFileKeyIgnored(id);
  config.trackerAccessGeneration = (id) => runtime.connectorStore.getGeneration(id);
  const engine = new SyncEngine(store, config, push, voice);
  engine.linkedAccounts = createLinkedAccountsProvider(runtime, { http: async () => ({ status: 200, body: { items: [] } }), ghApi: async () => null });
  return { store, engine, runtime, config };
}

const trackerCards = (store: Store) => store.listCards('open').filter((c) => c.kind === 'tracker_triage');

describe('Disconnect on Linear or Plane stops the settings-file key everywhere', () => {
  it('Needs You stops reading linear.env, drops its items and closes its card, and Connect brings it back', async () => {
    const fx = fixture();
    const linear = fakeLinear();
    await fx.engine.syncNow(false);
    expect(linear.keys).toContain('file-linear-key');
    expect(fx.store.listTrackerItems().filter((t) => t.source === 'linear')).toHaveLength(1);
    expect(trackerCards(fx.store)).toHaveLength(1);

    await fx.runtime.oauthManager.revoke('linear');
    linear.keys.length = 0;
    await fx.engine.syncNow(false);
    expect(linear.keys).not.toContain('file-linear-key');
    expect(fx.store.listTrackerItems().filter((t) => t.source === 'linear')).toEqual([]);
    expect(trackerCards(fx.store)).toEqual([]);
    // The settings file is left as it was.
    expect(fs.readFileSync(fx.config.linearEnvFile, 'utf8')).toBe('LINEAR_API_KEY=file-linear-key\n');

    // Connecting again with the settings file reads it again.
    fx.runtime.connectorStore.upsertConnector({ id: 'linear', tier: 'tier_b', status: 'connected', authMode: 'settings_file' });
    await fx.engine.syncNow(false);
    expect(linear.keys).toContain('file-linear-key');
    expect(fx.store.listTrackerItems().filter((t) => t.source === 'linear')).toHaveLength(1);
  });

  it('a pasted Linear key that is disconnected takes its items and card with it', async () => {
    const fx = fixture();
    fs.writeFileSync(fx.config.linearEnvFile, '');
    const linear = fakeLinear();
    fx.runtime.tokenStore.setToken({
      connectorId: 'linear', accessToken: 'pasted-linear-key', tokenType: 'api_key', scope: '', scopes: [], expiresAt: null,
      obtainedAt: new Date().toISOString(), accountLabel: 'Operator', authMode: 'api_key',
    });
    fx.runtime.connectorStore.upsertConnector({ id: 'linear', tier: 'tier_b', status: 'connected', authMode: 'api_key' });
    await fx.engine.syncNow(false);
    expect(linear.keys).toContain('pasted-linear-key');
    expect(trackerCards(fx.store)).toHaveLength(1);

    await fx.runtime.oauthManager.revoke('linear');
    await fx.engine.syncNow(false);
    expect(fx.store.listTrackerItems().filter((t) => t.source === 'linear')).toEqual([]);
    expect(trackerCards(fx.store)).toEqual([]);
  });

  it('a key pasted after a Disconnect is used, and the old file key stays ignored', async () => {
    const fx = fixture();
    const linear = fakeLinear();
    await fx.runtime.oauthManager.revoke('linear');
    fx.runtime.tokenStore.setToken({
      connectorId: 'linear', accessToken: 'pasted-linear-key', tokenType: 'api_key', scope: '', scopes: [], expiresAt: null,
      obtainedAt: new Date().toISOString(), accountLabel: 'Operator', authMode: 'api_key',
    });
    fx.runtime.connectorStore.upsertConnector({ id: 'linear', tier: 'tier_b', status: 'connected', authMode: 'api_key' });
    expect(fx.runtime.connectorStore.isFileKeyIgnored('linear')).toBe(true);
    await fx.engine.syncNow(false);
    expect(linear.keys).toContain('pasted-linear-key');
    expect(linear.keys).not.toContain('file-linear-key');
  });

  it('an install that never pressed Disconnect keeps reading its settings files', async () => {
    const fx = fixture();
    const linear = fakeLinear();
    expect(fx.runtime.connectorStore.isFileKeyIgnored('linear')).toBe(false);
    await fx.engine.syncNow(false);
    expect(linear.keys).toContain('file-linear-key');
    expect(linear.keys).toContain('file-plane-key');
  });

  it('a failed read keeps the items and the card', async () => {
    const fx = fixture();
    fakeLinear();
    await fx.engine.syncNow(false);
    expect(trackerCards(fx.store)).toHaveLength(1);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('down', { status: 503 })));
    await fx.engine.syncNow(false);
    expect(fx.store.listTrackerItems().filter((t) => t.source === 'linear')).toHaveLength(1);
    expect(trackerCards(fx.store)).toHaveLength(1);
  });

  it('the choice survives a restart', () => {
    const { root } = testConfig();
    const dbFile = path.join(root, 'connectors.sqlite');
    const first = new ConnectorStore(dbFile);
    first.setFileKeyIgnored('plane', new Date().toISOString());
    first.db.close();
    const again = new ConnectorStore(dbFile);
    expect(again.isFileKeyIgnored('plane')).toBe(true);
    expect(again.isFileKeyIgnored('linear')).toBe(false);
    again.upsertConnector({ id: 'plane', tier: 'tier_b', status: 'connected', authMode: 'settings_file' });
    expect(again.isFileKeyIgnored('plane')).toBe(false);
  });

  it('collectors, card changes and the linked-key check all skip the ignored file key', async () => {
    const { config } = testConfig();
    const ignored = { ...config, trackerFileKeyIgnored: () => true };
    const linear = fakeLinear();
    expect((await collectLinearTrackers(ignored, null)).error).toMatch(/not configured|disconnected/i);
    expect((await collectPlaneTrackers(ignored, null)).error).toMatch(/not configured|disconnected/i);
    expect(await mutateLinearIssue(ignored, 'linear:lin-1', { close: true }, null)).toMatchObject({ ok: false });
    expect(await mutatePlaneIssue(ignored, 'plane:p1:i1', { close: true }, null)).toMatchObject({ ok: false });
    expect(linear.fetchMock).not.toHaveBeenCalled();
    // A linked account connected after the disconnect is used, not the file.
    await collectLinearTrackers(ignored, { authorization: 'Bearer linked' });
    expect(linear.keys.every((k) => k === 'Bearer linked')).toBe(true);
    expect(linkedTrackerKeyInUse(ignored, 'linear', { authorization: 'Bearer linked' })).toBe(true);
    expect(linkedTrackerKeyInUse(ignored, 'plane', { headers: { 'X-API-Key': 'k' } })).toBe(true);
  });

  it('Workstreams keeps nothing from a read that started before the Disconnect', async () => {
    const { createTrackerWorkstreamsService } = await import('../workstreams/service.js');
    let ignored = false;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const request = vi.fn(async () => {
      await gate;
      return Response.json({ data: { viewer: { id: 'v' }, issues: { nodes: [], pageInfo: { hasNextPage: false } } } });
    }) as unknown as typeof fetch;
    const wsConfig = {
      planeBaseUrl: '', planeWorkspaceSlug: '', planeEnvFile: 'plane.env', linearEnvVar: 'LINEAR_API_KEY', linearEnvFile: 'linear.env',
      operatorNames: [], prReviewerRules: [], workspaces: [{ id: 'b', label: 'Tools', trackerSources: ['linear' as const] }],
      trackerFileKeyIgnored: () => ignored,
    };
    const service = createTrackerWorkstreamsService({
      config: wsConfig, request, readKey: (_f, names) => (names.includes('LINEAR_API_KEY') ? 'file-key' : null),
      linkedAccess: () => null, runGh: vi.fn(async () => '[]'), warn: () => undefined,
    });
    const before = service.get();
    ignored = true;
    const after = service.reload();
    release();
    // The request that was already waiting gets the read made after the Disconnect, not the old one.
    expect((await before).configured).toEqual([]);
    expect((await after).configured).toEqual([]);
    expect((await service.get()).configured).toEqual([]);
  });

  it('a Disconnect tells open windows to take that tracker off before the read after it ends', async () => {
    const Fastify = (await import('fastify')).default;
    const { registerTrackerWorkstreamsRoutes } = await import('../workstreams/routes.js');
    let release!: () => void;
    const request = vi.fn(async () => {
      await new Promise<void>((r) => (release = r));
      return Response.json({ results: [], next_page_results: false });
    }) as unknown as typeof fetch;
    const broadcast = vi.fn();
    const app = Fastify();
    const { refreshNow } = registerTrackerWorkstreamsRoutes(app, {
      config: {
        planeBaseUrl: 'https://plane.example.test', planeWorkspaceSlug: 'studio', planeEnvFile: 'plane.env', linearEnvVar: 'LINEAR_API_KEY', linearEnvFile: 'linear.env',
        operatorNames: [], prReviewerRules: [], workspaces: [{ id: 'b', label: 'Tools', trackerSources: ['plane' as const] }],
      },
      request, readKey: (file: string) => (file === 'plane.env' ? 'file-key' : null), linkedAccess: () => null, runGh: vi.fn(async () => '[]'), warn: () => undefined,
      contexts: { assignWorkstream: vi.fn(), placeWorkstreams: (rows: unknown) => rows as never },
      broadcast,
    } as unknown as Parameters<typeof registerTrackerWorkstreamsRoutes>[1]);
    const done = refreshNow('linear');
    await vi.waitFor(() => expect(request).toHaveBeenCalled());
    expect(broadcast).toHaveBeenCalledWith({ changed: [], syncedAt: null, disconnected: ['linear'] });
    release();
    await done;
    expect(broadcast).toHaveBeenLastCalledWith(expect.objectContaining({ reload: true, disconnected: ['linear'] }));
    await app.close();
  });

  it('Workstreams skips the ignored file key', async () => {
    const { createTrackerWorkstreamsService } = await import('../workstreams/service.js');
    const request = vi.fn(async () => Response.json({ data: { viewer: { id: 'v' }, issues: { nodes: [], pageInfo: { hasNextPage: false } } } })) as unknown as typeof fetch;
    const wsConfig = {
      planeBaseUrl: 'https://plane.example.test', planeWorkspaceSlug: 'studio', planeEnvFile: 'plane.env', linearEnvVar: 'LINEAR_API_KEY', linearEnvFile: 'linear.env',
      operatorNames: [], prReviewerRules: [], workspaces: [{ id: 'b', label: 'Tools', trackerSources: ['linear' as const, 'plane' as const] }],
      trackerFileKeyIgnored: () => true,
    };
    const service = createTrackerWorkstreamsService({
      config: wsConfig, request, readKey: () => 'file-key', linkedAccess: () => null, runGh: vi.fn(async () => '[]'), warn: () => undefined,
    });
    expect((await service.get()).configured).toEqual([]);
    expect(request).not.toHaveBeenCalled();
  });

  it('the Disconnect button in a running app stops the file key for sync and card changes, and refreshes at once', async () => {
    const { config, root } = testConfig();
    const linear = fakeLinear();
    const running = await createApp({
      dbPath: ':memory:', disableTimer: true, webDistDir: path.join(root, 'no-web-build'),
      configOverride: {
        t3EnvironmentId: 'env-test', t3DataDir: root, t3HistoryBin: path.join(root, 'no-t3-history'),
        wattsonDir: '', vaultDir: '', t3WatchEntry: '',
        linearEnvFile: config.linearEnvFile, planeEnvFile: config.planeEnvFile, linearEnvVar: 'LINEAR_API_KEY',
        planeBaseUrl: config.planeBaseUrl, planeWorkspaceSlug: config.planeWorkspaceSlug,
        operatorNames: config.operatorNames, workspaces: config.workspaces,
      },
      connectors: { vaultDir: null, masterKey: crypto.randomBytes(32) },
    });
    try {
      await running.sync.syncNow(false);
      expect(running.store.listTrackerItems().filter((t) => t.source === 'linear')).toHaveLength(1);
      const res = await running.app.inject({ method: 'POST', url: '/api/connectors/linear/revoke' });
      expect(res.statusCode).toBe(200);
      linear.keys.length = 0;
      // The Disconnect started a sync of its own; waiting on another one sees its result.
      await running.sync.syncNow(false);
      expect(linear.keys).not.toContain('file-linear-key');
      expect(running.store.listTrackerItems().filter((t) => t.source === 'linear')).toEqual([]);
      expect(running.store.listCards('open').filter((c) => c.kind === 'tracker_triage')).toEqual([]);
      const change = await running.app.inject({ method: 'POST', url: '/api/trackers/linear:lin-1/mutate', payload: { close: true } });
      expect(change.statusCode).toBeGreaterThanOrEqual(400);
      expect(linear.keys).not.toContain('file-linear-key');
    } finally {
      await running.app.close();
    }
  });
});

describe('upgrading keeps an earlier Disconnect', () => {
  /** A database as a build before the Disconnect table left it: the same tables, without that one. */
  function oldDatabase(write: (store: ConnectorStore) => void): string {
    const { root } = testConfig();
    const file = path.join(root, 'old.sqlite');
    const old = new ConnectorStore(file);
    old.db.exec('DROP TABLE connector_file_key_ignored');
    write(old);
    old.db.close();
    return file;
  }
  const disconnectAt = (store: ConnectorStore, id: string, at: string) => {
    store.bumpGeneration(id, at);
    store.upsertConnector({ id, tier: 'tier_b', status: 'disconnected', authMode: null, updatedAt: at });
    store.recordHealthEvent({ connectorId: id, eventType: 'token_revoked', status: 'ok', summary: 'disconnected', createdAt: at });
  };

  it('a tracker disconnected on the old build stays disconnected, and one never disconnected is still read', () => {
    const file = oldDatabase((old) => disconnectAt(old, 'linear', '2026-12-20T10:00:00.000Z'));
    const store = new ConnectorStore(file);
    expect(store.isFileKeyIgnored('linear')).toBe(true);
    expect(store.isFileKeyIgnored('plane')).toBe(false);
  });

  it('a tracker disconnected and connected again on the old build is not held back', () => {
    const file = oldDatabase((old) => {
      disconnectAt(old, 'plane', '2026-12-20T10:00:00.000Z');
      old.upsertConnector({ id: 'plane', tier: 'tier_b', status: 'connected', authMode: 'api_key', updatedAt: '2026-12-20T11:00:00.000Z' });
      old.recordHealthEvent({ connectorId: 'plane', eventType: 'probe_ok', status: 'ok', summary: 'ok', createdAt: '2026-12-20T11:00:01.000Z' });
      // Later marked disconnected by a check, not by the person.
      old.upsertConnector({ id: 'plane', tier: 'tier_b', status: 'disconnected', updatedAt: '2026-12-20T12:00:00.000Z' });
    });
    const store = new ConnectorStore(file);
    expect(store.isFileKeyIgnored('plane')).toBe(false);
  });

  it('a status of disconnected with no Disconnect behind it is not held back', () => {
    const file = oldDatabase((old) => old.upsertConnector({ id: 'linear', tier: 'tier_b', status: 'disconnected' }));
    expect(new ConnectorStore(file).isFileKeyIgnored('linear')).toBe(false);
  });

  it('a fill that fails leaves no empty table, so the next start fills it', () => {
    const file = oldDatabase((old) => disconnectAt(old, 'linear', '2026-12-20T10:00:00.000Z'));
    const fill = vi
      .spyOn(ConnectorStore.prototype as unknown as { fillFileKeyIgnoredFromOldBuild: () => void }, 'fillFileKeyIgnoredFromOldBuild')
      .mockImplementationOnce(() => { throw new Error('database is locked'); });
    expect(() => new ConnectorStore(file)).toThrow('database is locked');
    fill.mockRestore();
    expect(new ConnectorStore(file).isFileKeyIgnored('linear')).toBe(true);
  });

  it('fills the table once: a database that already has it is left as it is', () => {
    const { root } = testConfig();
    const file = path.join(root, 'new.sqlite');
    const first = new ConnectorStore(file);
    disconnectAt(first, 'linear', '2026-12-20T10:00:00.000Z');
    first.clearFileKeyIgnored('linear');
    first.db.close();
    expect(new ConnectorStore(file).isFileKeyIgnored('linear')).toBe(false);
  });
});

describe('a task stops when the account changes between its requests', () => {
  for (const source of ['linear', 'plane'] as const) {
    it(`${source}: a Disconnect while the state lookup is out sends no write`, async () => {
      const fx = fixture();
      let calls = 0;
      vi.stubGlobal('fetch', vi.fn(async () => {
        calls++;
        if (calls === 1) await fx.runtime.oauthManager.revoke(source);
        return Response.json({ data: { issue: { team: { states: { nodes: [{ id: 'done', type: 'completed' }] } } } }, results: [{ id: 'done', group: 'completed' }] });
      }));
      const res = source === 'linear'
        ? await mutateLinearIssue(fx.config, 'linear:lin-1', { close: true }, null)
        : await mutatePlaneIssue(fx.config, 'plane:p1:i1', { close: true }, null);
      expect(calls).toBe(1);
      expect(res).toEqual({ ok: false, changed: true, detail: expect.stringMatching(/disconnected or connected to another account/) });
    });
  }

  it('a new account linked between requests stops a change made with the old linked key', async () => {
    const fx = fixture();
    fs.writeFileSync(fx.config.linearEnvFile, '');
    let calls = 0;
    vi.stubGlobal('fetch', vi.fn(async () => {
      calls++;
      fx.runtime.connectorStore.bumpGeneration('linear');
      return Response.json({ data: { issue: { team: { states: { nodes: [{ id: 'done', type: 'completed' }] } } } } });
    }));
    const linked = { authorization: 'Bearer old', generation: fx.runtime.connectorStore.getGeneration('linear') };
    const res = await mutateLinearIssue(fx.config, 'linear:lin-1', { close: true }, linked);
    expect([res.ok, calls]).toEqual([false, 1]);
  });

  it('a sign-in linked while a settings-file key is in use does not stop that read', async () => {
    const fx = fixture();
    const linear = fakeLinear();
    let bumped = false;
    linear.fetchMock.mockImplementation(async (url: string | URL | Request, init?: RequestInit) => {
      if (!bumped) { bumped = true; fx.runtime.connectorStore.bumpGeneration('linear'); }
      linear.keys.push(String(((init?.headers ?? {}) as Record<string, string>).Authorization));
      return Response.json({ data: { issue: { team: { states: { nodes: [{ id: 'done', type: 'completed' }] } } }, issueUpdate: { success: true } } });
    });
    const res = await mutateLinearIssue(fx.config, 'linear:lin-1', { close: true }, null);
    expect(res.ok).toBe(true);
    expect(linear.keys).toEqual(['file-linear-key', 'file-linear-key']);
  });

  it('a settings-file key that appears during a linked read stops it', async () => {
    const fx = fixture();
    fs.writeFileSync(fx.config.linearEnvFile, '');
    let calls = 0;
    vi.stubGlobal('fetch', vi.fn(async () => {
      calls++;
      fs.writeFileSync(fx.config.linearEnvFile, 'LINEAR_API_KEY=new-file-key\n');
      return Response.json({ data: { issue: { team: { states: { nodes: [{ id: 'done', type: 'completed' }] } } } } });
    }));
    const res = await mutateLinearIssue(fx.config, 'linear:lin-1', { close: true }, { authorization: 'Bearer linked' });
    expect([res.ok, calls]).toEqual([false, 1]);
  });

  it('a blank key line in linear.env falls back to the linked account for reads and changes', async () => {
    const fx = fixture();
    fs.writeFileSync(fx.config.linearEnvFile, 'LINEAR_API_KEY=\n');
    const linear = fakeLinear();
    const res = await collectLinearTrackers(fx.config, { authorization: 'Bearer linked' });
    expect(res.error).toBeNull();
    await mutateLinearIssue(fx.config, 'linear:lin-1', { dueDate: '2026-12-30' }, { authorization: 'Bearer linked' });
    expect(linear.keys.length).toBeGreaterThan(0);
    expect(linear.keys.every((k) => k === 'Bearer linked')).toBe(true);
  });

  it('a Linear read asks for no further page after a Disconnect', async () => {
    const fx = fixture();
    let calls = 0;
    vi.stubGlobal('fetch', vi.fn(async () => {
      calls++;
      if (calls === 1) await fx.runtime.oauthManager.revoke('linear');
      return Response.json({ data: {
        viewer: { id: 'v1', name: 'Operator' },
        myIssues: { nodes: [], pageInfo: { hasNextPage: true, endCursor: 'next' } },
        teamIssues: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } },
      } });
    }));
    const res = await collectLinearTrackers(fx.config, null);
    expect(calls).toBe(1);
    expect(res.items).toEqual([]);
    expect(res.error).toMatch(/connected to another account/);
  });

  it('a Plane read asks for no further page after a Disconnect', async () => {
    const fx = fixture();
    let calls = 0;
    vi.stubGlobal('fetch', vi.fn(async () => {
      calls++;
      if (calls === 1) await fx.runtime.oauthManager.revoke('plane');
      return Response.json({ results: [{ id: 'p1', name: 'Project' }], next_page_results: true, next_cursor: '100:1:0' });
    }));
    const res = await collectPlaneTrackers(fx.config, null);
    expect(calls).toBe(1);
    expect(res.error).toMatch(/connected to another account/);
  });

  it('createApp pins tasks to the connector generation', async () => {
    const { root } = testConfig();
    const running = await createApp({
      dbPath: ':memory:', disableTimer: true, webDistDir: path.join(root, 'no-web-build'),
      configOverride: { t3EnvironmentId: 'env-test', t3DataDir: root, t3HistoryBin: path.join(root, 'none'), wattsonDir: '', vaultDir: '', t3WatchEntry: '' },
      connectors: { vaultDir: null, masterKey: crypto.randomBytes(32) },
    });
    try {
      const before = running.config.trackerAccessGeneration?.('linear');
      await running.app.inject({ method: 'POST', url: '/api/connectors/linear/revoke' });
      expect(running.config.trackerAccessGeneration?.('linear')).toBe((before ?? -1) + 1);
    } finally {
      await running.app.close();
    }
  });
});


describe('Disconnect pressed while a tracker read is out', () => {
  it('a file key refused after a mid-read Disconnect raises no sign-in for the linked account', async () => {
    const fx = fixture();
    fx.runtime.tokenStore.setToken({
      connectorId: 'linear', accessToken: 'pasted-linear-key', tokenType: 'api_key', scope: '', scopes: [], expiresAt: null,
      obtainedAt: new Date().toISOString(), accountLabel: 'Operator', authMode: 'api_key',
    });
    fx.runtime.connectorStore.upsertConnector({ id: 'linear', tier: 'tier_b', status: 'connected', authMode: 'api_key' });
    const keys: string[] = [];
    let disconnected = false;
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (!String(url).includes('linear.app')) return Response.json({ results: [], next_page_results: false });
      keys.push(String(((init?.headers ?? {}) as Record<string, string>).Authorization));
      if (!disconnected) {
        disconnected = true;
        void fx.runtime.oauthManager.revoke('linear');
      }
      return new Response(JSON.stringify({ errors: [] }), { status: 401 });
    }));
    await fx.engine.syncNow(false);
    // The read used the settings-file key, so its refusal says nothing about the linked account.
    expect(keys[0]).toBe('file-linear-key');
    expect(fx.runtime.healthMonitor.listRecoveryAlertCards()).toEqual([]);
    expect(fx.store.getCardById('auto-health:linked:linear')).toBeFalsy();
    expect(fx.store.listHealthChecks().find((h) => h.id === 'connector:linear')?.summary ?? '').not.toMatch(/changed accounts/);
  });
});

describe('nothing from an account that was swapped out is kept or returned', () => {
  it('Workstreams never caches or returns account A once B is linked, even when B fails', async () => {
    const { createTrackerWorkstreamsService } = await import('../workstreams/service.js');
    let generation = 1;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const request = vi.fn(async () => {
      if (generation === 2) return new Response(null, { status: 503 });
      await gate;
      return Response.json({ data: { issues: { nodes: [{
        id: 'i1', identifier: 'ISS-1', title: 'A', state: { name: 'Open', type: 'started' }, team: { id: 't1', name: 'TeamA' },
      }], pageInfo: { hasNextPage: false } } } });
    }) as unknown as typeof fetch;
    const wsConfig = {
      planeBaseUrl: '', planeWorkspaceSlug: '', planeEnvFile: 'plane.env', linearEnvVar: 'LINEAR_API_KEY', linearEnvFile: 'linear.env',
      operatorNames: [], prReviewerRules: [], workspaces: [{ id: 'b', label: 'Tools', trackerSources: ['linear' as const] }],
    };
    const service = createTrackerWorkstreamsService({
      config: wsConfig, request, readKey: () => null, runGh: vi.fn(async () => '[]'), warn: () => undefined,
      linkedAccess: () => ({ linear: { authorization: `fake-${generation}`, generation }, plane: null }),
    });
    const waiting = service.get();
    generation = 2;
    const fresh = service.reload();
    release();
    const titles = async (p: ReturnType<typeof service.get>) => (await p).workstreams.map((w) => w.title);
    expect(await titles(waiting)).not.toContain('TeamA');
    expect((await fresh).unavailable).toContain('linear');
    expect(await titles(fresh)).not.toContain('TeamA');
    expect(await titles(service.get())).not.toContain('TeamA');
  });

  it('Workstreams drops a read whose linked account changed even without a reload', async () => {
    const { createTrackerWorkstreamsService } = await import('../workstreams/service.js');
    let generation = 1;
    const request = vi.fn(async () => {
      const team = generation === 1 ? 'TeamA' : 'TeamB';
      // Account B is linked while A's answer is on its way.
      generation = 2;
      return Response.json({ data: { issues: { nodes: [{
        id: 'i1', identifier: 'ISS-1', title: 'A', state: { name: 'Open', type: 'started' }, team: { id: 't1', name: team },
      }], pageInfo: { hasNextPage: false } } } });
    }) as unknown as typeof fetch;
    const wsConfig = {
      planeBaseUrl: '', planeWorkspaceSlug: '', planeEnvFile: 'plane.env', linearEnvVar: 'LINEAR_API_KEY', linearEnvFile: 'linear.env',
      operatorNames: [], prReviewerRules: [], workspaces: [{ id: 'b', label: 'Tools', trackerSources: ['linear' as const] }],
    };
    const service = createTrackerWorkstreamsService({
      config: wsConfig, request, readKey: () => null, runGh: vi.fn(async () => '[]'), warn: () => undefined,
      linkedAccess: () => ({ linear: { authorization: `fake-${generation}`, generation }, plane: null }),
    });
    expect((await service.get()).workstreams.map((w) => w.title)).toEqual(['TeamB']);
  });

  it('Workstreams never serves a cached read of account A once B is linked without a reload', async () => {
    const { createTrackerWorkstreamsService } = await import('../workstreams/service.js');
    let generation = 1;
    const request = vi.fn(async () => Response.json({ data: { issues: { nodes: [{
      id: 'i1', identifier: 'ISS-1', title: 'A', state: { name: 'Open', type: 'started' },
      team: { id: 't1', name: generation === 1 ? 'TeamA' : 'TeamB' },
    }], pageInfo: { hasNextPage: false } } } })) as unknown as typeof fetch;
    const wsConfig = {
      planeBaseUrl: '', planeWorkspaceSlug: '', planeEnvFile: 'plane.env', linearEnvVar: 'LINEAR_API_KEY', linearEnvFile: 'linear.env',
      operatorNames: [], prReviewerRules: [], workspaces: [{ id: 'b', label: 'Tools', trackerSources: ['linear' as const] }],
    };
    const service = createTrackerWorkstreamsService({
      config: wsConfig, request, readKey: () => null, runGh: vi.fn(async () => '[]'), warn: () => undefined,
      linkedAccess: () => ({ linear: { authorization: `fake-${generation}`, generation }, plane: null }),
    });
    expect((await service.get()).workstreams.map((w) => w.title)).toEqual(['TeamA']);
    generation = 2;
    expect((await service.get()).workstreams.map((w) => w.title)).toEqual(['TeamB']);
    expect((await service.latest()).workstreams.map((w) => w.title)).toEqual(['TeamB']);
  });

  it('a key check that finishes after Disconnect and a new account never replaces the new account', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let n = 0;
    const runtime = createConnectorRuntime({
      db: new Store(':memory:').db, masterKey: crypto.randomBytes(32), vaultDir: null, env: {},
      allowedOrigins: new Set(), defaultOrigin: 'http://localhost',
      probeTransport: { probe: async () => {
        const id = ++n;
        if (id === 1) await gate;
        return { ok: true, status: 200, body: JSON.stringify({ data: { viewer: { name: 'account' + id } } }) };
      } },
    });
    const link = (id: number) => runtime.setup.connect('linear', { method: 'api_key', values: { apiKey: 'synthetic' + id } });
    const earlier = link(1);
    await runtime.oauthManager.revoke('linear');
    await link(2);
    expect(runtime.connectorStore.getConnector('linear')?.accountLabel).toBe('account2');
    release();
    await expect(earlier).rejects.toMatchObject({ statusCode: 409 });
    expect(runtime.connectorStore.getConnector('linear')?.accountLabel).toBe('account2');
    expect(runtime.tokenStore.getToken('linear')?.accessToken).toBe('synthetic2');
  });

  it('a GitHub CLI sign-in that finishes after Disconnect is not saved', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const runtime = createConnectorRuntime({
      db: new Store(':memory:').db, masterKey: crypto.randomBytes(32), vaultDir: null, env: {},
      allowedOrigins: new Set(), defaultOrigin: 'http://localhost',
      setup: { ghSignIn: async () => { await gate; return { installed: true, login: 'octo' }; } },
    });
    const earlier = runtime.setup.connect('github', { method: 'gh_cli' });
    await runtime.oauthManager.revoke('github');
    release();
    await expect(earlier).rejects.toMatchObject({ statusCode: 409 });
    expect(runtime.connectorStore.getConnector('github')?.status).toBe('disconnected');
  });

  it('a settings-file read that a Disconnect overtakes publishes no issue and no card', async () => {
    const fx = fixture();
    fs.writeFileSync(fx.config.planeEnvFile, '');
    const { fetchMock } = fakeLinear();
    const answer = fetchMock.getMockImplementation()!;
    let disconnected = false;
    fetchMock.mockImplementation(async (...args) => {
      if (!disconnected) {
        disconnected = true;
        await fx.runtime.oauthManager.revoke('linear');
      }
      return answer(...args);
    });
    await fx.engine.syncNow(false);
    expect(fx.runtime.connectorStore.isFileKeyIgnored('linear')).toBe(true);
    expect(fx.store.listTrackerItems()).toHaveLength(0);
    expect(trackerCards(fx.store)).toHaveLength(0);
  });
});

describe('a malformed Linear issue', () => {
  it('an issue with no usable id makes the read incomplete: stored rows stay, Health shows degraded, and the next good read settles it', async () => {
    const fx = fixture();
    fs.writeFileSync(fx.config.planeEnvFile, '');
    const issue = (id: string, extra: Record<string, unknown> = {}) => ({
      id, identifier: id.toUpperCase(), title: 'Issue ' + id, dueDate: today, priority: 2,
      url: `https://linear.example.test/${id}`, updatedAt: '2026-12-01T00:00:00.000Z',
      state: { name: 'Todo', type: 'unstarted' }, assignee: { id: 'v1', name: 'Operator' },
      team: { id: 't1', key: 'APP', name: 'Platform' }, project: null, ...extra,
    });
    let nodes: unknown[] = [issue('a-1'), issue('b-1')];
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => {
      if (!String(url).includes('linear.app')) return Response.json({ results: [], next_page_results: false });
      return Response.json({ data: {
        viewer: { id: 'v1', name: 'Operator' },
        myIssues: { nodes, pageInfo: { hasNextPage: false, endCursor: null } },
        teamIssues: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } },
      } });
    }));
    const ids = () => fx.store.listTrackerItems().map((t) => t.id).sort();
    const health = () => fx.store.listHealthChecks().find((h) => h.id === 'connector:linear');
    await fx.engine.syncNow(false);
    expect(ids()).toEqual(['linear:a-1', 'linear:b-1']);

    // B comes back with no id: which stored row it is cannot be told, so none is dropped.
    nodes = [issue('a-1'), issue('b-1', { id: undefined })];
    await fx.engine.syncNow(false);
    expect(ids()).toEqual(['linear:a-1', 'linear:b-1']);
    expect(trackerCards(fx.store)).toHaveLength(1);
    expect(health()?.state).toBe('degraded');

    // A good read in which B is closed: B goes, and Health is back to ok.
    nodes = [issue('a-1')];
    await fx.engine.syncNow(false);
    expect(ids()).toEqual(['linear:a-1']);
    expect(health()?.state).toBe('ok');
  });

  function incompleteFixture() {
    const fx = fixture();
    fs.writeFileSync(fx.config.planeEnvFile, '');
    const issue = (id: string) => ({
      id, identifier: id.toUpperCase(), title: 'Issue ' + id, dueDate: today, priority: 2,
      url: `https://linear.example.test/${id}`, updatedAt: '2026-12-01T00:00:00.000Z',
      state: { name: 'Todo', type: 'unstarted' }, assignee: { id: 'v1', name: 'Operator' },
      team: { id: 't1', key: 'APP', name: 'Platform' }, project: null,
    });
    const state = { nodes: [issue('a-1'), issue('b-1')] as unknown[] };
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => {
      if (!String(url).includes('linear.app')) return Response.json({ results: [], next_page_results: false });
      return Response.json({ data: {
        viewer: { id: 'v1', name: 'Operator' },
        myIssues: { nodes: state.nodes, pageInfo: { hasNextPage: false, endCursor: null } },
        teamIssues: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } },
      } });
    }));
    const ids = () => fx.store.listTrackerItems().map((t) => t.id).sort();
    const health = () => fx.store.listHealthChecks().find((h) => h.id === 'connector:linear');
    return { fx, issue, state, ids, health };
  }

  it('a null issue makes the read incomplete rather than failing it', async () => {
    const { fx, issue, state, ids, health } = incompleteFixture();
    await fx.engine.syncNow(false);
    state.nodes = [null, issue('a-1')];
    await fx.engine.syncNow(false);
    expect(ids()).toEqual(['linear:a-1', 'linear:b-1']);
    expect(health()?.state).toBe('degraded');
    expect(health()?.summary).toBe('1 open issue. 1 more came in a form that could not be read.');
  });

  it('an incomplete read keeps no row read with an account swapped out since', async () => {
    const { fx, issue, state, ids } = incompleteFixture();
    await fx.engine.syncNow(false);
    fs.writeFileSync(fx.config.linearEnvFile, 'LINEAR_API_KEY=another-linear-key\n');
    state.nodes = [issue('a-1'), { ...issue('c-1'), id: undefined }];
    await fx.engine.syncNow(false);
    expect(ids()).toEqual(['linear:a-1']);
  });

  it('rows settle once Linear answers stay incomplete past the failure window', async () => {
    const { fx, issue, state, ids, health } = incompleteFixture();
    await fx.engine.syncNow(false);
    state.nodes = [issue('a-1'), { ...issue('b-1'), id: undefined }];
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      await fx.engine.syncNow(false);
      expect(ids()).toEqual(['linear:a-1', 'linear:b-1']);
      // B closes while the answers stay incomplete. Past the window, the rows settle anyway.
      state.nodes = [issue('a-1'), null];
      // A failed read between incomplete ones does not restart the window.
      const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
      const ok = fetchMock.getMockImplementation()!;
      fetchMock.mockImplementation(async (url: string | URL | Request) =>
        String(url).includes('linear.app') ? new Response('down', { status: 503 }) : ok(url));
      vi.setSystemTime(Date.now() + 5 * 60_000);
      await fx.engine.syncNow(false);
      fetchMock.mockImplementation(ok);
      vi.setSystemTime(Date.now() + 5 * 60_000);
      await fx.engine.syncNow(false);
      expect(ids()).toEqual(['linear:a-1', 'linear:b-1']);
      vi.setSystemTime(Date.now() + 6 * 60_000);
      await fx.engine.syncNow(false);
      expect(ids()).toEqual(['linear:a-1']);
      // By now somebody has to look at it: what is missing would never show up otherwise.
      expect(health()?.state).toBe('broken');
      expect(health()?.summary).toBe('1 open issue. 1 more came in a form that could not be read. It has been so for more than 15 minutes.');
      expect(fx.store.getCardById('auto-health:connector:linear')?.status).toBe('open');
    } finally {
      vi.useRealTimers();
    }
  });

  it('an incomplete read still keeps a listed row an older build stored without an account', async () => {
    const { fx, issue, state, ids } = incompleteFixture();
    await fx.engine.syncNow(false);
    const old = fx.store.listTrackerItems().find((t) => t.id === 'linear:b-1')!;
    fx.store.replaceTrackerItems('linear', [old], ['linear:a-1']);
    state.nodes = [issue('a-1'), { ...issue('b-1'), updatedAt: undefined }, null];
    await fx.engine.syncNow(false);
    expect(ids()).toEqual(['linear:a-1', 'linear:b-1']);
  });

  it('an incomplete answer after a window with none starts the window afresh', async () => {
    const { fx, issue, state, ids } = incompleteFixture();
    await fx.engine.syncNow(false);
    state.nodes = [issue('a-1'), null];
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      await fx.engine.syncNow(false);
      const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
      const ok = fetchMock.getMockImplementation()!;
      fetchMock.mockImplementation(async (url: string | URL | Request) =>
        String(url).includes('linear.app') ? new Response('down', { status: 503 }) : ok(url));
      vi.setSystemTime(Date.now() + 60_000);
      await fx.engine.syncNow(false);
      fetchMock.mockImplementation(ok);
      vi.setSystemTime(Date.now() + 30 * 60_000);
      await fx.engine.syncNow(false);
      expect(ids()).toEqual(['linear:a-1', 'linear:b-1']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a kept row moves from due today to overdue with the day', () => {
    const { root } = testConfig();
    const store = new Store(path.join(root, 'inbox.sqlite'));
    store.replaceTrackerItems('linear', [{
      id: 'linear:k', source: 'linear', workspace: 'tools', issueKey: 'APP-9', title: 'Kept', stateName: 'Todo', stateGroup: 'unstarted',
      priority: 'normal', assigneeName: 'Operator', ownerBucket: 'me', dueDate: '2026-12-22', isOverdue: false, isDueToday: true,
      url: null, projectName: null, updatedAt: '2026-12-01T00:00:00.000Z',
    } as never], [], '2026-12-22');
    store.replaceTrackerItems('linear', [], ['linear:k'], '2026-12-23');
    const row = store.listTrackerItems()[0];
    expect([row.isOverdue, row.isDueToday]).toEqual([true, false]);
  });

  it('an issue read before that comes back without updatedAt keeps its row and its card', async () => {
    const fx = fixture();
    fs.writeFileSync(fx.config.planeEnvFile, '');
    const issue = (id: string, extra: Record<string, unknown> = {}) => ({
      id, identifier: id.toUpperCase(), title: 'Issue ' + id, dueDate: today, priority: 2,
      url: `https://linear.example.test/${id}`, updatedAt: '2026-12-01T00:00:00.000Z',
      state: { name: 'Todo', type: 'unstarted' }, assignee: { id: 'v1', name: 'Operator' },
      team: { id: 't1', key: 'APP', name: 'Platform' }, project: null, ...extra,
    });
    let broken = false;
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => {
      if (!String(url).includes('linear.app')) return Response.json({ results: [], next_page_results: false });
      return Response.json({ data: {
        viewer: { id: 'v1', name: 'Operator' },
        myIssues: { nodes: [issue('keep-1', broken ? { updatedAt: undefined } : {})], pageInfo: { hasNextPage: false, endCursor: null } },
        teamIssues: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } },
      } });
    }));
    await fx.engine.syncNow(false);
    expect(fx.store.listTrackerItems().map((t) => t.id)).toEqual(['linear:keep-1']);
    expect(trackerCards(fx.store)).toHaveLength(1);
    broken = true;
    await fx.engine.syncNow(false);
    expect(fx.store.listTrackerItems().map((t) => t.id)).toEqual(['linear:keep-1']);
    expect(trackerCards(fx.store)).toHaveLength(1);
  });

  it('an issue without updatedAt is skipped and the rest are kept', async () => {
    const fx = fixture();
    fs.writeFileSync(fx.config.planeEnvFile, '');
    const issue = (id: string, extra: Record<string, unknown> = {}) => ({
      id, identifier: id.toUpperCase(), title: 'Issue ' + id, dueDate: today, priority: 2,
      url: `https://linear.example.test/${id}`, updatedAt: '2026-12-01T00:00:00.000Z',
      state: { name: 'Todo', type: 'unstarted' }, assignee: { id: 'v1', name: 'Operator' },
      team: { id: 't1', key: 'APP', name: 'Platform' }, project: null, ...extra,
    });
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => {
      if (!String(url).includes('linear.app')) return Response.json({ results: [], next_page_results: false });
      return Response.json({ data: {
        viewer: { id: 'v1', name: 'Operator' },
        myIssues: { nodes: [issue('good-1'), issue('bad-1', { updatedAt: undefined }), issue('no-url', { url: undefined }), issue('bad-due', { dueDate: 5 })], pageInfo: { hasNextPage: false, endCursor: null } },
        teamIssues: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } },
      } });
    }));
    await expect(fx.engine.syncNow(false)).resolves.toBeTruthy();
    expect(fx.store.listTrackerItems().map((t) => t.id).sort()).toEqual(['linear:good-1', 'linear:no-url']);
  });
});

describe('Workstreams sends nothing with an account that was disconnected during its read', () => {
  const wsConfig = (tracker: 'linear' | 'plane', extra: Record<string, unknown> = {}) => ({
    planeBaseUrl: 'https://plane.example.test', planeWorkspaceSlug: 'demo', planeEnvFile: 'plane', linearEnvVar: 'LINEAR_API_KEY',
    linearEnvFile: 'linear', operatorNames: [], prReviewerRules: [], workspaces: [{ id: 'b', label: 'Tools', trackerSources: [tracker] }],
    ...extra,
  });
  const keyOf = (init?: RequestInit) => Object.values((init?.headers ?? {}) as Record<string, string>);
  const firstPage = (tracker: 'linear' | 'plane') =>
    tracker === 'plane'
      ? Response.json([{ id: 'p', name: 'demo' }])
      : Response.json({ data: { issues: { nodes: [], pageInfo: { hasNextPage: true, endCursor: 'cursor' } } } });

  for (const tracker of ['linear', 'plane'] as const) {
    it(`${tracker}: a settings-file key is not sent again after a Disconnect mid-read`, async () => {
      const { createTrackerWorkstreamsService } = await import('../workstreams/service.js');
      let revoked = false;
      let after = 0;
      let arrived!: () => void;
      let resume!: () => void;
      const seen = new Promise<void>((r) => (arrived = r));
      const gate = new Promise<void>((r) => (resume = r));
      const service = createTrackerWorkstreamsService({
        config: wsConfig(tracker, { trackerFileKeyIgnored: () => revoked }),
        readKey: (file) => (file === tracker ? 'file-key' : null), runGh: async () => '[]', warn: () => undefined, plane: { paceMs: 0 },
        request: (async (_input: unknown, init?: RequestInit) => {
          if (!revoked) {
            arrived();
            await gate;
            return firstPage(tracker);
          }
          if (keyOf(init).includes('file-key')) after++;
          return new Response(null, { status: 403 });
        }) as typeof fetch,
      });
      const before = service.get();
      await seen;
      revoked = true;
      const reload = service.reload();
      resume();
      expect((await before).configured).toEqual([]);
      expect((await reload).configured).toEqual([]);
      expect(after).toBe(0);
    });

    it(`${tracker}: a linked key is not sent again once its account was disconnected or replaced`, async () => {
      const { createTrackerWorkstreamsService } = await import('../workstreams/service.js');
      let generation = 3;
      const sent: string[] = [];
      const linked = tracker === 'linear'
        ? { linear: { authorization: 'Bearer linked', generation: 3 }, plane: null }
        : { linear: null, plane: { headers: { 'X-API-Key': 'linked-plane' }, generation: 3, workspace: 'demo', baseUrl: 'https://plane.example.test' } };
      const service = createTrackerWorkstreamsService({
        config: wsConfig(tracker, { trackerAccessGeneration: () => generation }),
        readKey: () => null, linkedAccess: () => linked, runGh: async () => '[]', warn: () => undefined, plane: { paceMs: 0 },
        request: (async (_input: unknown, init?: RequestInit) => {
          sent.push(...keyOf(init).filter((v) => /linked/.test(v)));
          generation = 4;
          return firstPage(tracker);
        }) as typeof fetch,
      });
      await service.get();
      expect(sent).toHaveLength(1);
    });
  }

  it('plane: a rate-limit retry is not sent after a Disconnect during the wait', async () => {
    const { createTrackerWorkstreamsService } = await import('../workstreams/service.js');
    let revoked = false;
    let calls = 0;
    const service = createTrackerWorkstreamsService({
      config: wsConfig('plane', { trackerFileKeyIgnored: () => revoked }),
      readKey: (file) => (file === 'plane' ? 'file-key' : null), runGh: async () => '[]', warn: () => undefined,
      plane: { paceMs: 0, sleep: async () => { revoked = true; } },
      request: (async () => {
        calls++;
        return new Response(null, { status: 429, headers: { 'retry-after': '1' } });
      }) as typeof fetch,
    });
    await service.get();
    expect(calls).toBe(1);
  });

  it('linear: a sign-in linked while the settings-file key is in use lets the read finish', async () => {
    const { createTrackerWorkstreamsService } = await import('../workstreams/service.js');
    let generation = 1;
    let calls = 0;
    const service = createTrackerWorkstreamsService({
      config: wsConfig('linear', { trackerAccessGeneration: () => generation }),
      readKey: (file) => (file === 'linear' ? 'file-key' : null), runGh: async () => '[]', warn: () => undefined,
      request: (async () => {
        calls++;
        generation++;
        return Response.json({ data: { issues: { nodes: [], pageInfo: { hasNextPage: calls < 2, endCursor: 'next' } } } });
      }) as typeof fetch,
    });
    const snapshot = await service.get();
    expect(snapshot.unavailable).toEqual([]);
    expect(calls).toBe(2);
  });
});

describe('a Disconnect and reconnect of the same settings file stops a task started before it', () => {
  it('plane: the rate-limit retry is not sent when the file was disconnected and connected again during the wait', async () => {
    const { createTrackerWorkstreamsService } = await import('../workstreams/service.js');
    let ignored = false;
    let disconnects = 0;
    let generation = 1;
    let calls = 0;
    const service = createTrackerWorkstreamsService({
      config: {
        planeBaseUrl: 'https://plane.example.test', planeWorkspaceSlug: 'demo', planeEnvFile: 'plane', linearEnvVar: 'LINEAR_API_KEY',
        linearEnvFile: 'linear', operatorNames: [], prReviewerRules: [], workspaces: [{ id: 'b', label: 'Tools', trackerSources: ['plane' as const] }],
        trackerFileKeyIgnored: () => ignored, trackerDisconnects: () => disconnects, trackerAccessGeneration: () => generation,
      },
      readKey: (file) => (file === 'plane' ? 'file-key' : null), runGh: async () => '[]', warn: () => undefined,
      // The person disconnects Plane and connects the same plane.env again while Plane's wait runs.
      plane: { paceMs: 0, sleep: async () => { ignored = true; disconnects++; generation++; ignored = false; generation++; } },
      request: (async () => {
        calls++;
        return new Response(null, { status: 429, headers: { 'retry-after': '1' } });
      }) as typeof fetch,
    });
    await service.get();
    expect(calls).toBe(1);
  });

  it('a Disconnect is counted, survives a restart, and createApp pins file-key tasks to it', async () => {
    const { root } = testConfig();
    const file = path.join(root, 'count.sqlite');
    const first = new ConnectorStore(file);
    expect(first.getDisconnectCount('linear')).toBe(0);
    first.db.close();
    const running = await createApp({
      dbPath: ':memory:', disableTimer: true, webDistDir: path.join(root, 'no-web-build'),
      configOverride: { t3EnvironmentId: 'env-test', t3DataDir: root, t3HistoryBin: path.join(root, 'none'), wattsonDir: '', vaultDir: '', t3WatchEntry: '' },
      connectors: { vaultDir: null, masterKey: crypto.randomBytes(32) },
    });
    try {
      expect(running.config.trackerDisconnects?.('linear')).toBe(0);
      await running.app.inject({ method: 'POST', url: '/api/connectors/linear/revoke' });
      expect(running.config.trackerDisconnects?.('linear')).toBe(1);
      expect(running.config.trackerDisconnects?.('plane')).toBe(0);
    } finally {
      await running.app.close();
    }
    const store = new ConnectorStore(file);
    store.recordDisconnect('plane');
    store.db.close();
    expect(new ConnectorStore(file).getDisconnectCount('plane')).toBe(1);
  });
});


describe('a card change goes out only for the account its item was read with', () => {
  const appWith = async (config: RuntimeConfig, root: string) => createApp({
    dbPath: ':memory:', disableTimer: true, webDistDir: path.join(root, 'no-web-build'),
    configOverride: {
      t3EnvironmentId: 'env-test', t3DataDir: root, t3HistoryBin: path.join(root, 'no-t3-history'),
      wattsonDir: '', vaultDir: '', t3WatchEntry: '',
      linearEnvFile: config.linearEnvFile, planeEnvFile: config.planeEnvFile, linearEnvVar: 'LINEAR_API_KEY',
      planeBaseUrl: config.planeBaseUrl, planeWorkspaceSlug: config.planeWorkspaceSlug,
      operatorNames: config.operatorNames, workspaces: config.workspaces,
    },
    connectors: { vaultDir: null, masterKey: crypto.randomBytes(32) },
  });

  it('refuses a close when the key changed since the read, and sends nothing', async () => {
    const { config, root } = testConfig();
    const linear = fakeLinear();
    const running = await appWith(config, root);
    try {
      await running.sync.syncNow(false);
      expect(running.store.listTrackerItems().filter((t) => t.source === 'linear')).toHaveLength(1);
      fs.writeFileSync(config.linearEnvFile, 'LINEAR_API_KEY=other-linear-key\n');
      linear.keys.length = 0;
      const change = await running.app.inject({ method: 'POST', url: '/api/trackers/linear:lin-1/mutate', payload: { close: true } });
      expect(change.statusCode).toBe(409);
      expect(change.json().error).toMatch(/different Linear account/);
      expect(linear.keys.filter((key) => key === 'other-linear-key').length).toBeLessThanOrEqual(1);
      // Only the read the refusal starts may use the new key; no change was sent with it.
      const sent = linear.fetchMock.mock.calls.map(([, init]) => String((init as RequestInit | undefined)?.body ?? ''));
      expect(sent.some((body) => body.includes('issueUpdate'))).toBe(false);
    } finally {
      await running.app.close();
    }
  });

  it('a row stored by an older build is refused once, read again, and then changed', async () => {
    const { config, root } = testConfig();
    const linear = fakeLinear();
    const running = await appWith(config, root);
    try {
      await running.sync.syncNow(false);
      running.store.db.exec('UPDATE tracker_items SET read_account = NULL');
      const first = await running.app.inject({ method: 'POST', url: '/api/trackers/linear:lin-1/mutate', payload: { close: true } });
      expect(first.statusCode).toBe(409);
      await running.sync.syncNow(false);
      linear.fetchMock.mockImplementation(async (_url: string | URL | Request, init?: RequestInit) => {
        const body = String(init?.body ?? '');
        if (body.includes('issueUpdate')) return Response.json({ data: { issueUpdate: { success: true } } });
        if (body.includes('states')) return Response.json({ data: { issue: { team: { states: { nodes: [{ id: 's-done', type: 'completed' }] } } } } });
        return Response.json({ data: { viewer: { id: 'v1', name: 'Operator' }, myIssues: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } }, teamIssues: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } });
      });
      const second = await running.app.inject({ method: 'POST', url: '/api/trackers/linear:lin-1/mutate', payload: { close: true } });
      expect(second.statusCode).toBe(200);
    } finally {
      await running.app.close();
    }
  });

  it('linear: an item read with one linked sign-in is not closed with the next one', async () => {
    const { config } = testConfig();
    const noFile = { ...config, linearEnvFile: path.join(MISSING, 'linear.env'), trackerAccessGeneration: () => 2 };
    const linear = fakeLinear();
    const read = await collectLinearTrackers({ ...noFile, trackerAccessGeneration: () => 1 }, { authorization: 'Bearer account-a', generation: 1 });
    expect(read.error).toBeNull();
    linear.keys.length = 0;
    const res = await mutateLinearIssue(noFile, 'linear:lin-1', { close: true }, { authorization: 'Bearer account-b', generation: 2 }, read.account);
    expect(res).toMatchObject({ ok: false, changed: true });
    expect(linear.keys).toEqual([]);
  });
});

describe('the stored read account reveals nothing about the key', () => {
  const plainHash = (key: string) => crypto.createHash('sha256').update(JSON.stringify([key])).digest('hex').slice(0, 16);
  const keyed = (secret: string) => (value: string) => crypto.createHmac('sha256', secret).update(value).digest('hex');

  it('is keyed by the install secret and never holds the plain key hash', () => {
    const one = trackerAccountStamp({ trackerAccountHash: keyed('install-one') }, 'linear', 'file-linear-key', null);
    const two = trackerAccountStamp({ trackerAccountHash: keyed('install-two') }, 'linear', 'file-linear-key', null);
    const bare = trackerAccountStamp({}, 'linear', 'file-linear-key', null);
    for (const stamp of [one, two, bare]) {
      expect(stamp).toMatch(/^v2:/);
      expect(stamp).not.toContain(plainHash('file-linear-key'));
    }
    expect(one).not.toBe(two);
    expect(trackerAccountStamp({ trackerAccountHash: keyed('install-one') }, 'linear', 'file-linear-key', null)).toBe(one);
  });

  it('a stamp survives a restart with the same vault key, and one from another key reads as not read since', async () => {
    const { config, root } = testConfig();
    const linear = fakeLinear();
    const dbPath = path.join(root, 'inbox.sqlite');
    const start = (masterKey: Buffer) => createApp({
      dbPath, disableTimer: true, webDistDir: path.join(root, 'no-web-build'),
      configOverride: {
        t3EnvironmentId: 'env-test', t3DataDir: root, t3HistoryBin: path.join(root, 'no-t3-history'),
        wattsonDir: '', vaultDir: '', t3WatchEntry: '',
        linearEnvFile: config.linearEnvFile, planeEnvFile: config.planeEnvFile, linearEnvVar: 'LINEAR_API_KEY',
        planeBaseUrl: config.planeBaseUrl, planeWorkspaceSlug: config.planeWorkspaceSlug,
        operatorNames: config.operatorNames, workspaces: config.workspaces,
      },
      connectors: { vaultDir: null, masterKey },
    });
    const masterKey = crypto.randomBytes(32);
    let running = await start(masterKey);
    try {
      await running.sync.syncNow(false);
    } finally {
      await running.app.close();
    }
    linear.fetchMock.mockImplementation(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = String(init?.body ?? '');
      if (body.includes('issueUpdate')) return Response.json({ data: { issueUpdate: { success: true } } });
      return Response.json({ data: { issue: { team: { states: { nodes: [{ id: 's-done', type: 'completed' }] } } } } });
    });
    running = await start(masterKey);
    try {
      const change = await running.app.inject({ method: 'POST', url: '/api/trackers/linear:lin-1/mutate', payload: { dueDate: '2026-12-30' } });
      expect(change.statusCode).not.toBe(409);
    } finally {
      await running.app.close();
    }
    running = await start(crypto.randomBytes(32));
    try {
      const change = await running.app.inject({ method: 'POST', url: '/api/trackers/linear:lin-1/mutate', payload: { close: true } });
      expect(change.statusCode).toBe(409);
      expect(change.json().error).toMatch(/needs to read this item again/);
    } finally {
      await running.app.close();
    }
  });

  it('a running app stores keyed stamps, clears old ones on open, and refuses a change to such a row once', async () => {
    const { config, root } = testConfig();
    const linear = fakeLinear();
    const dbPath = path.join(root, 'inbox.sqlite');
    const options = (masterKey: Buffer) => ({
      dbPath, disableTimer: true, webDistDir: path.join(root, 'no-web-build'),
      configOverride: {
        t3EnvironmentId: 'env-test', t3DataDir: root, t3HistoryBin: path.join(root, 'no-t3-history'),
        wattsonDir: '', vaultDir: '', t3WatchEntry: '',
        linearEnvFile: config.linearEnvFile, planeEnvFile: config.planeEnvFile, linearEnvVar: 'LINEAR_API_KEY',
        planeBaseUrl: config.planeBaseUrl, planeWorkspaceSlug: config.planeWorkspaceSlug,
        operatorNames: config.operatorNames, workspaces: config.workspaces,
      },
      connectors: { vaultDir: null, masterKey },
    });
    const masterKey = crypto.randomBytes(32);
    let running = await createApp(options(masterKey));
    try {
      await running.sync.syncNow(false);
      const stored = running.store.getTrackerItemReadAccount('linear:lin-1');
      expect(stored).toMatch(/^v2:/);
      expect(stored).not.toContain(plainHash('file-linear-key'));
      // A stamp the previous build wrote: the plain hash.
      running.store.db.prepare('UPDATE tracker_items SET read_account = ?').run('file:0:' + plainHash('file-linear-key'));
    } finally {
      await running.app.close();
    }
    running = await createApp(options(masterKey));
    try {
      expect(running.store.getTrackerItemReadAccount('linear:lin-1')).toBeNull();
      running.store.db.prepare('UPDATE tracker_items SET read_account = ?').run('file:0:' + plainHash('file-linear-key'));
      linear.keys.length = 0;
      const change = await running.app.inject({ method: 'POST', url: '/api/trackers/linear:lin-1/mutate', payload: { close: true } });
      expect(change.statusCode).toBe(409);
      expect(change.json().error).toMatch(/needs to read this item again/);
    } finally {
      await running.app.close();
    }
  });
});

describe('the stamp key holds across restarts', () => {
  it('is created in the vault folder when the install has none, and read back after a restart', () => {
    const { root } = testConfig();
    const vaultDir = path.join(root, 'vault');
    fs.mkdirSync(vaultDir);
    const first = new EncryptedTokenStore({ vaultDir }).derivedHashKey('tracker-account-stamp:v2');
    expect(first).toHaveLength(32);
    expect(fs.existsSync(path.join(vaultDir, 'connectors.key'))).toBe(true);
    const again = new EncryptedTokenStore({ vaultDir }).derivedHashKey('tracker-account-stamp:v2');
    expect(again?.equals(first!)).toBe(true);
  });

  it('makes no key while a vault exists without one, so the vault keeps reporting its missing key', () => {
    const { root } = testConfig();
    const vaultDir = path.join(root, 'vault');
    fs.mkdirSync(vaultDir);
    const tokens = new EncryptedTokenStore({ vaultDir });
    tokens.setToken({ connectorId: 'linear', accessToken: 'linked-token' } as Parameters<typeof tokens.setToken>[0]);
    fs.rmSync(path.join(vaultDir, 'connectors.key'));
    expect(new EncryptedTokenStore({ vaultDir }).derivedHashKey('tracker-account-stamp:v2')).toBeNull();
    expect(fs.existsSync(path.join(vaultDir, 'connectors.key'))).toBe(false);
  });

  it('a row kept from a malformed answer takes the account of the read that listed it', () => {
    const { root } = testConfig();
    const store = new Store(path.join(root, 'inbox.sqlite'));
    const item = {
      id: 'linear:lin-1', source: 'linear' as const, workspace: 'tools', issueKey: 'APP-1', title: 'Ship the fix', stateName: 'Todo',
      stateGroup: 'unstarted', priority: 'normal' as const, assigneeName: null, ownerBucket: 'me' as const, dueDate: null,
      isOverdue: false, isDueToday: false, url: null, projectName: null, updatedAt: '2026-12-01T00:00:00.000Z',
    };
    store.replaceTrackerItems('linear', [item]);
    expect(store.getTrackerItemReadAccount('linear:lin-1')).toBeNull();
    store.replaceTrackerItems('linear', [], ['linear:lin-1'], today, 'v2:abcd1234:file:0:stamp');
    expect(store.getTrackerItemReadAccount('linear:lin-1')).toBe('v2:abcd1234:file:0:stamp');
    // A row another account read keeps that account.
    store.replaceTrackerItems('linear', [], ['linear:lin-1'], today, 'v2:abcd1234:file:0:other');
    expect(store.getTrackerItemReadAccount('linear:lin-1')).toBe('v2:abcd1234:file:0:stamp');
    store.db.close();
  });
});

describe('the connector vault key is never replaced', () => {
  const signIns = ['linear', 'plane', 'github', 'slack', 'notion'];
  const token = (connectorId: string) => ({
    connectorId, accessToken: `token-${connectorId}`, refreshToken: null, tokenType: 'Bearer', scope: '', scopes: [],
    expiresAt: null, obtainedAt: '2026-12-01T00:00:00.000Z', accountLabel: connectorId, authMode: 'oauth_pkce' as const,
  });
  /** A data folder with five saved sign-ins, as an install has it. */
  function savedSignIns() {
    const { config, root } = testConfig();
    const dataDir = path.join(root, 'data');
    const vaultDir = path.join(dataDir, 'connectors');
    const tokens = new EncryptedTokenStore({ vaultDir });
    for (const id of signIns) tokens.setToken(token(id));
    const keyFile = path.join(vaultDir, 'connectors.key');
    const vaultFile = path.join(vaultDir, 'connectors.vault.enc');
    return { config, root, dataDir, vaultDir, keyFile, vaultFile, key: fs.readFileSync(keyFile), vault: fs.readFileSync(vaultFile) };
  }
  /** Gives every folder back its execute bit, as a person fixing the chmod would, and reads the vault as a rollback would. */
  function rollBack(fx: ReturnType<typeof savedSignIns>) {
    for (const dir of [fx.dataDir, fx.vaultDir]) fs.chmodSync(dir, 0o700);
    if (fs.existsSync(fx.keyFile)) fs.chmodSync(fx.keyFile, 0o600);
    expect(fs.readFileSync(fx.keyFile).equals(fx.key)).toBe(true);
    const back = new EncryptedTokenStore({ vaultDir: fx.vaultDir });
    expect(back.listConnectorIds().sort()).toEqual([...signIns].sort());
    for (const id of signIns) expect(back.getToken(id)?.accessToken).toBe(`token-${id}`);
  }
  const chmodTree = (dir: string, mode: number) => {
    for (const name of fs.readdirSync(dir)) {
      const child = path.join(dir, name);
      if (fs.statSync(child).isDirectory()) chmodTree(child, mode);
      fs.chmodSync(child, mode);
    }
    fs.chmodSync(dir, mode);
  };

  it('chmod -R 600 on the data folder, then the first sync, then a rollback keeps every sign-in', async () => {
    const fx = savedSignIns();
    fakeLinear();
    chmodTree(fx.dataDir, 0o600);
    // The app reopens its database folder, as it always has; the connectors folder stays shut.
    fs.chmodSync(fx.dataDir, 0o700);
    const running = await createApp({
      dbPath: path.join(fx.dataDir, 'inbox.sqlite'), disableTimer: true, webDistDir: path.join(fx.root, 'no-web-build'),
      configOverride: {
        t3EnvironmentId: 'env-test', t3DataDir: fx.root, t3HistoryBin: path.join(fx.root, 'no-t3-history'),
        wattsonDir: '', vaultDir: '', t3WatchEntry: '',
        linearEnvFile: fx.config.linearEnvFile, planeEnvFile: fx.config.planeEnvFile, linearEnvVar: 'LINEAR_API_KEY',
        planeBaseUrl: fx.config.planeBaseUrl, planeWorkspaceSlug: fx.config.planeWorkspaceSlug,
        operatorNames: fx.config.operatorNames, workspaces: fx.config.workspaces,
      },
    });
    try {
      await running.sync.syncNow(false);
      expect(running.store.getTrackerItemReadAccount('linear:lin-1')).toMatch(/^v2:/);
    } finally {
      await running.app.close();
    }
    expect((fs.statSync(fx.vaultDir).mode & 0o777).toString(8)).toBe('600');
    rollBack(fx);
  });

  it('a folder without its execute bit makes no key and saves no sign-in over the vault', () => {
    const fx = savedSignIns();
    fs.chmodSync(fx.vaultDir, 0o600);
    const tokens = new EncryptedTokenStore({ vaultDir: fx.vaultDir });
    expect(() => tokens.derivedHashKey('tracker-account-stamp:v2')).toThrow();
    expect(() => tokens.setToken(token('extra'))).toThrow();
    expect(() => tokens.deleteToken('linear')).toThrow();
    expect((fs.statSync(fx.vaultDir).mode & 0o777).toString(8)).toBe('600');
    rollBack(fx);
  });

  it('an unreadable key file makes no new key', () => {
    const fx = savedSignIns();
    fs.chmodSync(fx.keyFile, 0o000);
    const tokens = new EncryptedTokenStore({ vaultDir: fx.vaultDir });
    expect(() => tokens.derivedHashKey('tracker-account-stamp:v2')).toThrow();
    expect(() => tokens.setToken(token('extra'))).toThrow();
    expect(fs.readFileSync(fx.vaultFile).equals(fx.vault)).toBe(true);
    rollBack(fx);
  });

  it('a vault with its key missing gets no new key and keeps its sign-ins', () => {
    const fx = savedSignIns();
    const moved = fx.keyFile + '.aside';
    fs.renameSync(fx.keyFile, moved);
    const tokens = new EncryptedTokenStore({ vaultDir: fx.vaultDir });
    expect(tokens.derivedHashKey('tracker-account-stamp:v2')).toBeNull();
    expect(() => tokens.setToken(token('extra'))).toThrow();
    expect(fs.existsSync(fx.keyFile)).toBe(false);
    expect(fs.readFileSync(fx.vaultFile).equals(fx.vault)).toBe(true);
    fs.renameSync(moved, fx.keyFile);
    rollBack(fx);
  });

  it('two starts at once end with one key, and a sign-in each saved under it', () => {
    const { root } = testConfig();
    const vaultDir = path.join(root, 'connectors');
    const keyFile = path.join(vaultDir, 'connectors.key');
    const first = new EncryptedTokenStore({ vaultDir });
    const second = new EncryptedTokenStore({ vaultDir });
    // The second start finds no key, and the first one makes its key just after that look.
    const read = fs.readFileSync;
    let raced = false;
    vi.spyOn(fs, 'readFileSync').mockImplementation(((file: fs.PathOrFileDescriptor, options?: unknown) => {
      if (!raced && file === keyFile) {
        raced = true;
        first.derivedHashKey('tracker-account-stamp:v2');
        throw Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' });
      }
      return read(file, options as never);
    }) as never);
    const theirs = second.derivedHashKey('tracker-account-stamp:v2');
    vi.restoreAllMocks();
    expect(theirs?.equals(first.derivedHashKey('tracker-account-stamp:v2')!)).toBe(true);
    const key = fs.readFileSync(keyFile);
    first.setToken(token('linear'));
    second.setToken(token('plane'));
    expect(new EncryptedTokenStore({ vaultDir }).listConnectorIds().sort()).toEqual(['linear', 'plane']);
    expect(fs.readFileSync(keyFile).equals(key)).toBe(true);
  });

  it('a save while another process is between reading and writing the vault waits, and drops no sign-in', () => {
    const fx = savedSignIns();
    const first = new EncryptedTokenStore({ vaultDir: fx.vaultDir, lockWaitMs: 50 });
    const second = new EncryptedTokenStore({ vaultDir: fx.vaultDir, lockWaitMs: 50 });
    const read = fs.readFileSync;
    let raced = false;
    let refused: unknown = null;
    vi.spyOn(fs, 'readFileSync').mockImplementation(((file: fs.PathOrFileDescriptor, options?: unknown) => {
      if (!raced && file === fx.vaultFile) {
        raced = true;
        // The first process tries its own save while the second one holds the vault.
        try {
          first.setToken(token('extra-one'));
        } catch (err) {
          refused = err;
        }
      }
      return read(file, options as never);
    }) as never);
    second.setToken(token('extra-two'));
    vi.restoreAllMocks();
    expect(String(refused)).toMatch(/busy in another process/);
    first.setToken(token('extra-one'));
    const back = new EncryptedTokenStore({ vaultDir: fx.vaultDir });
    expect(back.listConnectorIds().sort()).toEqual([...signIns, 'extra-one', 'extra-two'].sort());
  });

  it('a key file removed while the server runs is put back before a save, and one replaced stops it', () => {
    const fx = savedSignIns();
    const tokens = new EncryptedTokenStore({ vaultDir: fx.vaultDir });
    tokens.getToken('linear');
    fs.rmSync(fx.keyFile);
    tokens.setToken(token('extra'));
    expect(fs.readFileSync(fx.keyFile).equals(fx.key)).toBe(true);
    fs.writeFileSync(fx.keyFile, crypto.randomBytes(32).toString('base64') + '\n');
    expect(() => tokens.setToken(token('later'))).toThrow(/changed while the server ran/);
    fs.writeFileSync(fx.keyFile, fx.key);
    expect(new EncryptedTokenStore({ vaultDir: fx.vaultDir }).listConnectorIds()).toContain('extra');
  });

  it('makes the key on a file system without hard links, and never over one that is there', () => {
    const { root } = testConfig();
    const vaultDir = path.join(root, 'connectors');
    vi.spyOn(fs, 'linkSync').mockImplementation(() => {
      throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
    });
    const made = new EncryptedTokenStore({ vaultDir }).derivedHashKey('tracker-account-stamp:v2');
    const again = new EncryptedTokenStore({ vaultDir }).derivedHashKey('tracker-account-stamp:v2');
    vi.restoreAllMocks();
    expect(made).not.toBeNull();
    expect(again?.equals(made!)).toBe(true);
    expect(fs.readdirSync(vaultDir).filter((name) => name.includes('.tmp.'))).toEqual([]);
  });
});
