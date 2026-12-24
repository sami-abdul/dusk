import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BRAND } from '@dusk/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig, STARTING_WORKSPACES } from '../config.js';
import { createConnectorRuntime } from '../connectors/index.js';
import { ConnectorStore } from '../connectors/store.js';
import { EncryptedTokenStore } from '../connectors/token-store.js';
import type { StoredOAuthToken } from '../connectors/types.js';
import { collectLinearTrackers, collectPlaneTrackers } from '../collectors/trackers.js';
import { Store } from '../db.js';
import {
  collectLinkedAccounts,
  connectorCredentialSource,
  createLinkedAccountsProvider,
  linkedItemCard,
  linkedItemWorkspace,
  readGitHub,
  readGitLab,
  readJira,
  type GhApi,
  type LinkedCredential,
  type LinkedHttp,
  type LinkedHttpRequest,
} from '../linked-accounts/index.js';
import type { PushService } from '../services/push.js';
import type { CommsItem, RuntimeConfig } from '../types.js';
import type { VoiceService } from '../services/voice.js';
import { SyncEngine } from '../sync.js';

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
    findInactiveThreadIds: vi.fn(async () => ({ settled: new Set(), nonUser: new Set(), agents: new Set() })),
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
  while (tempDirs.length) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

const MISSING = '/nonexistent/linked-accounts-test';

function testConfig() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-linked-accounts-'));
  tempDirs.push(root);
  return {
    root,
    config: {
      ...loadConfig(),
      vaultDir: path.join(MISSING, 'vault'),
      wattsonDir: path.join(MISSING, 'wattson'),
      t3WatchEntry: path.join(MISSING, 't3-watch.js'),
      linearEnvFile: path.join(MISSING, 'linear.env'),
      planeEnvFile: path.join(MISSING, 'plane.env'),
      planeBaseUrl: '',
      planeWorkspaceSlug: '',
    },
  };
}

function token(connectorId: string, over: Partial<StoredOAuthToken> = {}): StoredOAuthToken {
  return {
    connectorId,
    accessToken: `secret-${connectorId}`,
    tokenType: 'Bearer',
    scope: '',
    scopes: [],
    expiresAt: null,
    obtainedAt: new Date().toISOString(),
    accountLabel: `me@${connectorId}`,
    authMode: 'oauth_pkce',
    ...over,
  };
}

const cred = (connectorId: string, over: Partial<LinkedCredential> = {}): LinkedCredential => ({
  connectorId, via: 'oauth', token: `secret-${connectorId}`, settings: {}, account: null, ...over,
});

/** A fake service: answers by URL, records every request. */
function fakeHttp(answer: (req: LinkedHttpRequest) => { status: number; body: unknown }) {
  const calls: LinkedHttpRequest[] = [];
  const http: LinkedHttp = async (req) => {
    calls.push(req);
    return answer(req);
  };
  return { http, calls };
}

const noGh: GhApi = async () => null;

const githubSearch = (items: { url: string; title: string; login?: string }[]) => ({
  status: 200,
  body: {
    items: items.map((i) => ({ html_url: i.url, title: i.title, user: { login: i.login ?? 'reviewer' }, updated_at: '2026-12-20T10:00:00Z' })),
  },
});

describe('linked-account readers', () => {
  it('GitHub lists review requests and assigned work once each, through a bearer token', async () => {
    const pr = 'https://github.com/acme/app/pull/7';
    const { http, calls } = fakeHttp((req) =>
      req.url.includes(encodeURIComponent('review-requested:@me'))
        ? githubSearch([{ url: pr, title: 'Fix login' }])
        : githubSearch([{ url: pr, title: 'Fix login' }, { url: 'https://github.com/acme/app/issues/9', title: 'Crash on start' }])
    );
    const res = await readGitHub(cred('github'), { http, ghApi: noGh });
    expect(res.items.map((i) => [i.reason, i.title, i.where])).toEqual([
      ['Review requested', 'Fix login', 'acme/app'],
      ['Assigned', 'Crash on start', 'acme/app'],
    ]);
    expect(calls.every((c) => c.headers.Authorization === 'Bearer secret-github')).toBe(true);
  });

  it('GitHub through the GitHub CLI never sends a token of its own', async () => {
    const paths: string[] = [];
    const ghApi: GhApi = async (p) => {
      paths.push(p);
      return githubSearch([{ url: 'https://github.com/acme/app/pull/1', title: 'Bump' }]);
    };
    const { http, calls } = fakeHttp(() => ({ status: 500, body: null }));
    const res = await readGitHub(cred('github', { via: 'gh_cli', token: null }), { http, ghApi });
    expect(calls).toHaveLength(0);
    expect(paths).toHaveLength(2);
    expect(res.items).toHaveLength(1);
  });

  it('a host without the GitHub CLI shows nothing and closes nothing', async () => {
    const { http } = fakeHttp(() => ({ status: 500, body: null }));
    expect(await readGitHub(cred('github', { via: 'gh_cli', token: null }), { http, ghApi: noGh })).toEqual({ items: [], unavailable: true });
    const res = await collectLinkedAccounts(
      { workspaces: [] },
      {
        credentials: { list: () => [cred('github', { via: 'gh_cli', token: null })] },
        readers: { github: readGitHub }, knownConnectorIds: ['github'], signInAlerts: () => [],
        route: () => ({ mode: 'all', workspaceIds: [], updatedAt: null }), http, ghApi: noGh,
      }
    );
    expect(res.health).toEqual([]);
    expect(res.settledConnectorIds.size).toBe(0);
  });

  it('a success whose body is not a list is a failed read, and a cut-short list keeps cards open', async () => {
    const bad = fakeHttp(() => ({ status: 200, body: null }));
    expect((await readGitHub(cred('github'), { http: bad.http, ghApi: noGh })).error).toBeTruthy();
    const page = Array.from({ length: 100 }, (_, i) => ({ html_url: `https://github.com/a/b/pull/${i}`, title: `PR ${i}` }));
    const more = fakeHttp(() => ({ status: 200, body: { total_count: 999, items: page } }));
    expect((await readGitHub(cred('github'), { http: more.http, ghApi: noGh })).truncated).toBe(true);
  });

  it('a refused credential is reported as a sign-in failure, with no items', async () => {
    const { http } = fakeHttp(() => ({ status: 401, body: { message: 'Bad credentials' } }));
    expect(await readGitHub(cred('github'), { http, ghApi: noGh })).toEqual({ items: [], authFailed: true });
    expect(await readGitLab(cred('gitlab', { via: 'api_key' }), { http, ghApi: noGh })).toEqual({ items: [], authFailed: true });
  });

  it('a rate limit is a failed read that keeps the cards, not a sign-in failure', async () => {
    const limited = fakeHttp(() => ({ status: 403, body: { message: 'API rate limit exceeded for user ID 1.' } }));
    const res = await readGitHub(cred('github'), { http: limited.http, ghApi: noGh });
    expect(res.authFailed).toBeFalsy();
    expect(res).toMatchObject({ error: 'asks to be read less often for a while', waitMs: 60_000 });
    const tooMany = fakeHttp(() => ({ status: 429, body: null }));
    expect((await readGitHub(cred('github'), { http: tooMany.http, ghApi: noGh })).authFailed).toBeFalsy();
  });

  it('GitLab reads pending to-dos with a pasted key at the saved address', async () => {
    const { http, calls } = fakeHttp(() => ({
      status: 200,
      body: [
        { id: 5, action_name: 'review_requested', target: { title: 'Add cache' }, target_url: 'https://git.example.test/a/b/-/merge_requests/3', project: { path_with_namespace: 'a/b' }, author: { name: 'Ana' }, updated_at: '2026-12-20T09:00:00Z' },
        { id: 6, action_name: 'build_failed', target: { title: 'Main' }, target_url: null, project: {}, author: {} },
      ],
    }));
    const res = await readGitLab(cred('gitlab', { via: 'api_key', settings: { baseUrl: 'https://git.example.test/' } }), { http, ghApi: noGh });
    expect(calls[0].url).toBe('https://git.example.test/api/v4/todos?state=pending&per_page=100&page=1');
    expect(calls[0].headers['PRIVATE-TOKEN']).toBe('secret-gitlab');
    expect(res.items.map((i) => [i.externalId, i.reason, Boolean(i.urgent)])).toEqual([
      ['git.example.test/todo-5', 'Review requested', false],
      ['git.example.test/todo-6', 'Pipeline failed', true],
    ]);
  });

  it('Jira with a pasted key reads the saved site and marks overdue issues urgent', async () => {
    const { http, calls } = fakeHttp(() => ({
      status: 200,
      body: { issues: [{ key: 'OPS-1', fields: { summary: 'Renew cert', duedate: '2000-01-01', project: { name: 'Ops' }, reporter: { displayName: 'Bo' } } }] },
    }));
    const res = await readJira(
      cred('jira', { via: 'api_key', settings: { site: 'team.atlassian.net', email: 'me@example.test' } }),
      { http, ghApi: noGh }
    );
    expect(calls[0].url.startsWith('https://team.atlassian.net/rest/api/3/search/jql?')).toBe(true);
    expect(calls[0].headers.Authorization.startsWith('Basic ')).toBe(true);
    expect(res.items[0]).toMatchObject({ externalId: 'team.atlassian.net/OPS-1', legacyExternalId: 'OPS-1', reason: 'Overdue', urgent: true, url: 'https://team.atlassian.net/browse/OPS-1' });
  });
});

describe('linked-account feed', () => {
  const route = () => ({ mode: 'all' as const, workspaceIds: [], updatedAt: null });

  it('allows a paged code host to finish several reads under its total deadline', async () => {
    vi.useFakeTimers();
    try {
      const feed = collectLinkedAccounts({ workspaces: [] }, {
        credentials: { list: () => [cred('github')] },
        readers: { github: async (_, ctx) => {
          for (let i = 0; i < 7; i++) await ctx.ghApi('fake');
          return { items: [] };
        } },
        knownConnectorIds: ['github'], signInAlerts: () => [], route,
        ghApi: async () => { await new Promise(resolve => setTimeout(resolve, 800)); return null; },
      });
      await vi.advanceTimersByTimeAsync(6000);
      expect([...(await feed).settledConnectorIds]).toEqual(['github']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('drops a timed-out read if Slack changed accounts while the history was pending', async () => {
    vi.useFakeTimers();
    const slow = Promise.withResolvers<{ items: [], authFailed: boolean }>();
    try {
      let generation = 1;
      const started = Promise.withResolvers<void>();
      const feed = collectLinkedAccounts({ workspaces: [] }, {
        credentials: { list: () => [cred('slack', { generation })] },
        readers: { slack: async () => { started.resolve(); return slow.promise; } },
        knownConnectorIds: ['slack'], signInAlerts: () => [], route, generation: () => generation,
      });
      await started.promise;
      generation++;
      // Its time, and the moment it then has to hand over what it found.
      await vi.advanceTimersByTimeAsync(4600);
      const result = await feed;
      expect(result.changedConnectorIds.has('slack')).toBe(true);
      expect(result.generations.has('slack')).toBe(false);
      expect(result.health).toEqual([]);
      expect(result.settledConnectorIds.has('slack')).toBe(false);
      expect(result.scanned?.has('slack')).toBe(false);
      slow.resolve({ items: [], authFailed: true });
      await vi.advanceTimersByTimeAsync(0);
      expect(result.alertCards).toEqual([]);
      expect(result.cards).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives the whole account one deadline, keeps its cards and lets another account succeed', async () => {
    vi.useFakeTimers();
    try {
      const http = vi.fn(async () => {
        await new Promise(resolve => setTimeout(resolve, 3000));
        return { status: 200, body: {} };
      });
      const feed = collectLinkedAccounts({ workspaces: [] }, {
        credentials: { list: () => [cred('slack'), cred('missive')] },
        readers: {
          slack: async (_, ctx) => {
            for (let i = 0; i < 5; i++) await ctx.http({ method: 'GET', url: 'https://fake.invalid/', headers: {} });
            return { items: [] };
          },
          missive: async () => ({ items: [] }),
        },
        knownConnectorIds: ['slack', 'missive'], signInAlerts: () => [], route, http, ghApi: noGh,
      });
      await vi.advanceTimersByTimeAsync(16000);
      const result = await feed;
      expect([...result.settledConnectorIds]).toEqual(['missive']);
      expect(result.health.find(h => h.id === 'linked:slack')?.summary).toContain('timed out');
      expect(http.mock.calls.length).toBeLessThan(5);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a refused account keeps its cards, raises one sign-in alert and tells the connector store', async () => {
    const failed: string[] = [];
    const { http } = fakeHttp(() => ({ status: 403, body: null }));
    const res = await collectLinkedAccounts(
      { workspaces: [] },
      {
        credentials: { list: () => [cred('github')] },
        readers: { github: readGitHub, gitlab: readGitLab },
        knownConnectorIds: ['github', 'gitlab'],
        signInAlerts: () => [],
        onAuthFailed: (id) => { failed.push(id); },
        route,
        http,
        ghApi: noGh,
      }
    );
    expect(failed).toEqual(['github']);
    expect(res.cards).toEqual([]);
    expect(res.settledConnectorIds.has('github')).toBe(false);
    expect(res.settledConnectorIds.has('gitlab')).toBe(true);
    expect([...res.signInConnectorIds]).toEqual(['github']);
    expect(res.health.find((h) => h.id === 'linked:github')?.state).toBe('broken');
    expect(res.alertCards).toHaveLength(1);
  });

  it('a failed read keeps the cards and shows the account as degraded', async () => {
    const { http } = fakeHttp(() => ({ status: 502, body: null }));
    const res = await collectLinkedAccounts(
      { workspaces: [] },
      { credentials: { list: () => [cred('github')] }, readers: { github: readGitHub }, knownConnectorIds: ['github'], signInAlerts: () => [], route, http, ghApi: noGh }
    );
    expect(res.settledConnectorIds.size).toBe(0);
    expect(res.health[0].state).toBe('degraded');
    expect(res.alertCards).toEqual([]);
  });

  it('an account waiting for a sign-in is not read, and its alert reaches Needs You even without a reader', async () => {
    const { http, calls } = fakeHttp(() => githubSearch([]));
    const res = await collectLinkedAccounts(
      { workspaces: [] },
      {
        credentials: { list: () => [cred('github')] },
        readers: { github: readGitHub },
        knownConnectorIds: ['github', 'linear'],
        signInAlerts: () => [{ connectorId: 'github', summary: 'GitHub session expired.' }, { connectorId: 'linear', summary: 'Linear session expired.' }],
        route,
        http,
        ghApi: noGh,
      }
    );
    expect(calls).toHaveLength(0);
    expect([...res.signInConnectorIds].sort()).toEqual(['github', 'linear']);
    expect(res.settledConnectorIds.has('github')).toBe(false);
  });

  it('a card files under the routed workspace and never carries the credential', () => {
    const card = linkedItemCard(
      { connectorId: 'github', externalId: 'acme/app/pull/7', reason: 'Review requested', title: 'Fix login', where: 'acme/app', url: 'https://github.com/acme/app/pull/7', from: 'ana', updatedAt: null },
      'ws-a',
      '2026-12-22T00:00:00.000Z'
    );
    expect(card).toMatchObject({ kind: 'linked_item', workspace: 'ws-a', fingerprint: 'linked:github:acme/app/pull/7', title: 'Review requested: Fix login' });
    expect(JSON.stringify(card)).not.toContain('secret');
  });

  it('an account sends its items and messages to the workspaces picked for it, as far as those are still there', async () => {
    const item = { connectorId: 'slack', externalId: 'one', reason: 'To do', title: 'Fix login', where: 'acme/app', url: null, from: null, updatedAt: null };
    const message = {
      ...item, externalId: 'two',
      comms: { id: 'two', channel: 'Slack', direction: 'inbound', contact: 'Lee Park', subject: 'Slack', preview: 'Lee Park: Can you send the invoice?', fullText: 'Can you send the invoice?', state: 'needs_reply' } as CommsItem,
    };
    const places = async (...workspaceIds: string[]) => {
      const { cards } = await collectLinkedAccounts({ workspaces: STARTING_WORKSPACES }, {
        credentials: { list: () => [cred('slack')] }, readers: { slack: async () => ({ items: [item, message] }) }, knownConnectorIds: ['slack'],
        signInAlerts: () => [], route: () => ({ mode: 'selected', workspaceIds, updatedAt: null }), http: fakeHttp(() => ({ status: 500, body: null })).http, ghApi: noGh,
      });
      return cards.map(({ workspace }) => workspace);
    };
    expect(await places('personal')).toEqual(['personal', 'personal']);
    expect(await places('removed', 'personal')).toEqual(['personal', 'personal']);
    expect(await places('removed')).toEqual(['work', 'work']);
    // The first of them that the title names comes before the others.
    expect(linkedItemWorkspace({ workspaces: STARTING_WORKSPACES }, { mode: 'selected', workspaceIds: ['work', 'personal'], updatedAt: null }, { title: 'Personal page', where: null })).toBe('personal');
  });
});

describe('credentials from the connector store', () => {
  it('lists sign-ins and pasted keys, and skips expired and turned-off accounts', () => {
    const connectorStore = new ConnectorStore(':memory:');
    const tokenStore = new EncryptedTokenStore({ vaultDir: null, masterKey: crypto.randomBytes(32) });
    tokenStore.setToken(token('github'));
    tokenStore.setToken(token('jira', { expiresAt: '2000-01-01T00:00:00Z' }));
    tokenStore.setToken(token('linear'));
    connectorStore.upsertConnector({ id: 'linear', tier: 'tier_b', status: 'disabled' });
    tokenStore.setToken({ ...token('plane'), authMode: 'api_key', settings: { workspace: 'team' } } as unknown as StoredOAuthToken);
    const list = connectorCredentialSource({ connectorStore, tokenStore }).list();
    expect(list.map((c) => [c.connectorId, c.via])).toEqual([
      ['github', 'oauth'],
      ['plane', 'api_key'],
    ]);
    expect(list[1].settings).toEqual({ workspace: 'team' });
  });

  it('tells two accounts apart by the ID or the name the service gives, and knows when it gives neither', () => {
    const tokenStore = new EncryptedTokenStore({ vaultDir: null, masterKey: crypto.randomBytes(32) });
    const connectorStore = new ConnectorStore(':memory:');
    tokenStore.setToken(token('github'));
    // Two people can have this name at GitLab.
    tokenStore.setToken(token('gitlab', { authMode: 'remote_oauth', accountLabel: 'Dana Reyes', signIn: { accountId: '7' } as StoredOAuthToken['signIn'] }));
    tokenStore.setToken(token('outlook-zoho', { accountLabel: 'Outlook OAuth' }));
    const accounts = new Map(connectorCredentialSource({ connectorStore, tokenStore }).list().map((c) => [c.connectorId, c.account]));
    expect(accounts).toEqual(new Map([['github', 'me@github'], ['gitlab', '7'], ['outlook-zoho', null]]));
  });
});

describe('Linear and Plane take a linked key only when no settings file has one', () => {
  it('Linear sends the linked authorization when its settings file is missing', async () => {
    const { config } = testConfig();
    const seen: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      seen.push(String((init.headers as Record<string, string>).Authorization));
      return new Response(JSON.stringify({ data: { viewer: { id: 'u', name: 'Me' }, myIssues: { nodes: [] }, teamIssues: { nodes: [] } } }), { status: 200 });
    }));
    const res = await collectLinearTrackers(config, { authorization: 'Bearer linked-token' });
    expect(res.error).toBeNull();
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((h) => h === 'Bearer linked-token')).toBe(true);
  });

  it('Linear prefers the settings file over a linked account', async () => {
    const { config, root } = testConfig();
    const envFile = path.join(root, 'linear.env');
    fs.writeFileSync(envFile, 'LINEAR_API_KEY=file-key\n');
    const seen: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      seen.push(String((init.headers as Record<string, string>).Authorization));
      return new Response(JSON.stringify({ data: { viewer: { id: 'u', name: 'Me' }, myIssues: { nodes: [] }, teamIssues: { nodes: [] } } }), { status: 200 });
    }));
    await collectLinearTrackers({ ...config, linearEnvFile: envFile }, { authorization: 'Bearer linked-token' });
    expect(seen.every((h) => h === 'file-key')).toBe(true);
  });

  it('Plane reads the linked workspace and key, and stays off without either', async () => {
    const { config } = testConfig();
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      urls.push(url);
      expect((init.headers as Record<string, string>)['X-API-Key']).toBe('linked-plane');
      return new Response(JSON.stringify([]), { status: 200 });
    }));
    expect((await collectPlaneTrackers(config, null)).error).toMatch(/not configured/);
    await collectPlaneTrackers(config, { headers: { 'X-API-Key': 'linked-plane' }, workspace: 'team', baseUrl: 'https://plane.example.test' });
    expect(urls[0].startsWith('https://plane.example.test/api/v1/workspaces/team/')).toBe(true);
  });
});

describe('sync: linked accounts reach Needs You', () => {
  function fixture() {
    const { config, root } = testConfig();
    const store = new Store(path.join(root, 'inbox.sqlite'));
    const push = { getPublicKey: () => null, notifyForCard: async () => false } as unknown as PushService;
    const voice = { getStatus: () => ({ available: false, backend: 'none', model: '', detail: 'test' }) } as unknown as VoiceService;
    const engine = new SyncEngine(store, config, push, voice);
    const runtime = createConnectorRuntime({
      db: store.db, vaultDir: null, allowedOrigins: new Set(['http://127.0.0.1:8479']), defaultOrigin: 'http://127.0.0.1:8479',
      masterKey: crypto.randomBytes(32), env: {},
    });
    let answer: (req: LinkedHttpRequest) => { status: number; body: unknown } = () => githubSearch([]);
    engine.linkedAccounts = createLinkedAccountsProvider(runtime, { http: async (req) => answer(req), ghApi: noGh });
    return { store, engine, runtime, setAnswer: (a: typeof answer) => (answer = a) };
  }

  it('opens a card per item, closes it when the item is gone, and handles a refused sign-in end to end', async () => {
    const fx = fixture();
    fx.runtime.tokenStore.setToken(token('github'));
    fx.runtime.connectorStore.upsertConnector({ id: 'github', tier: 'tier_b', status: 'connected', authMode: 'oauth_pkce' });
    const pr = 'https://github.com/acme/app/pull/7';
    fx.setAnswer((req) => (req.url.includes(encodeURIComponent('review-requested:@me')) ? githubSearch([{ url: pr, title: 'Fix login' }]) : githubSearch([])));

    await fx.engine.syncNow(false);
    const open = fx.store.listCards('open').filter((c) => c.kind === 'linked_item');
    expect(open.map((c) => c.title)).toEqual(['Review requested: Fix login']);
    expect(open[0].threadLink).toBe(pr);

    // The request is gone at GitHub: the card closes.
    fx.setAnswer(() => githubSearch([]));
    await fx.engine.syncNow(false);
    expect(fx.store.listCards('open').filter((c) => c.kind === 'linked_item')).toEqual([]);

    // It comes back: the card opens again.
    fx.setAnswer((req) => (req.url.includes(encodeURIComponent('review-requested:@me')) ? githubSearch([{ url: pr, title: 'Fix login' }]) : githubSearch([])));
    await fx.engine.syncNow(false);
    expect(fx.store.listCards('open').filter((c) => c.kind === 'linked_item')).toHaveLength(1);

    // GitHub refuses the token: the card stays, one sign-in card opens, and Connectors shows the alert.
    fx.setAnswer(() => ({ status: 401, body: null }));
    await fx.engine.syncNow(false);
    await fx.engine.syncNow(false);
    const signIn = fx.store.listCards('open').filter((c) => c.id === 'auto-health:linked:github');
    expect(signIn).toHaveLength(1);
    expect(signIn[0].title).toBe('Connect GitHub again');
    expect(fx.store.listCards('open').filter((c) => c.kind === 'linked_item')).toHaveLength(1);
    expect(fx.runtime.healthMonitor.listRecoveryAlertCards().map((a) => a.connectorId)).toEqual(['github']);

    // Connecting again with a new key clears the wait, and the account is read again.
    const reconnectAt = new Date(Date.now() + 1000).toISOString();
    fx.runtime.tokenStore.setToken(token('github', { obtainedAt: reconnectAt }));
    fx.runtime.connectorStore.upsertConnector({ id: 'github', tier: 'tier_b', status: 'connected', connectedAt: reconnectAt, authMode: 'oauth_pkce' });
    fx.setAnswer((req) => (req.url.includes(encodeURIComponent('review-requested:@me')) ? githubSearch([{ url: pr, title: 'Fix login' }]) : githubSearch([])));
    await fx.engine.syncNow(false);
    expect(fx.runtime.healthMonitor.listRecoveryAlertCards()).toEqual([]);
    expect(fx.store.getCardById('auto-health:linked:github')?.status).toBe('done');
    fx.setAnswer(() => ({ status: 401, body: null }));
    await fx.engine.syncNow(false);

    // Disconnecting removes the account: its sign-in card and item cards close.
    await fx.runtime.oauthManager.revoke('github');
    await fx.engine.syncNow(false);
    expect(fx.store.getCardById('auto-health:linked:github')?.status).toBe('done');
    expect(fx.store.listCards('open').filter((c) => c.kind === 'linked_item')).toEqual([]);
  });

  it('a card the user closed opens again when its item clears and comes back', async () => {
    const fx = fixture();
    fx.runtime.tokenStore.setToken(token('github'));
    fx.runtime.connectorStore.upsertConnector({ id: 'github', tier: 'tier_b', status: 'connected', authMode: 'oauth_pkce' });
    const pr = 'https://github.com/acme/app/pull/8';
    const requested = (req: LinkedHttpRequest) =>
      req.url.includes(encodeURIComponent('review-requested:@me')) ? githubSearch([{ url: pr, title: 'Add search' }]) : githubSearch([]);
    fx.setAnswer(requested);
    await fx.engine.syncNow(false);
    const card = fx.store.listCards('open').find((c) => c.kind === 'linked_item')!;
    fx.store.updateCardStatus(card.id, 'done');

    // Still requested: it stays closed.
    await fx.engine.syncNow(false);
    expect(fx.store.getCardById(card.id)?.status).toBe('done');

    // Reviewed at GitHub, then requested again: a new ask.
    fx.setAnswer(() => githubSearch([]));
    await fx.engine.syncNow(false);
    expect(fx.store.getCardById(card.id)?.status).toBe('done');
    fx.setAnswer(requested);
    await fx.engine.syncNow(false);
    expect(fx.store.getCardById(card.id)?.status).toBe('open');
  });

  it('a linked Linear key the service refuses waits for a new sign-in', async () => {
    const fx = fixture();
    fx.runtime.tokenStore.setToken(token('linear', { authMode: 'api_key' }));
    fx.runtime.connectorStore.upsertConnector({ id: 'linear', tier: 'tier_b', status: 'connected', authMode: 'api_key' });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ errors: [] }), { status: 401 })));
    await fx.engine.syncNow(false);
    expect(fx.runtime.healthMonitor.listRecoveryAlertCards().map((a) => a.connectorId)).toEqual(['linear']);
    await fx.engine.syncNow(false);
    expect(fx.store.getCardById('auto-health:linked:linear')?.status).toBe('open');
  });
});

describe('new installs with no settings files', () => {
  it('a linked Plane key finds its user through the key, with no operator name or email set', async () => {
    const { config } = testConfig();
    const seen: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      seen.push(url);
      if (url.endsWith('/api/v1/users/me/')) return new Response(JSON.stringify({ id: 'u2' }), { status: 200 });
      if (url.includes('/members/')) {
        return new Response(JSON.stringify([{ id: 'u1', display_name: 'Someone' }, { id: 'u2', display_name: 'Key owner' }]), { status: 200 });
      }
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    }));
    const res = await collectPlaneTrackers(
      { ...config, operatorEmail: '', operatorNames: [] },
      { headers: { 'X-API-Key': 'linked-plane' }, workspace: 'team', baseUrl: 'https://plane.example.test' }
    );
    expect(res.error).toBeNull();
    expect(seen.some((u) => u.endsWith('/api/v1/users/me/'))).toBe(true);
  });

  describe('a Plane key from the settings file', () => {
    const ROBIN = { id: 'u1', display_name: 'Robin Okafor', email: 'robin@northwind.example' };
    const DANA = { id: 'u2', display_name: 'Dana Reyes', email: 'dana@northwind.example' };
    const REPAIR = `Put your Plane email into workspaces.json as "operatorEmail", then start ${BRAND.name} again.`;
    const danas = () => Response.json({ id: 'u2' });

    /** Reads one issue of Robin and one of Dana with that key. `owner` is what Plane says about whose key it is. */
    async function read(settings: Partial<RuntimeConfig>, { people = [ROBIN, DANA], owner = danas }: { people?: unknown[]; owner?: () => Response } = {}) {
      const { config, root } = testConfig();
      const planeEnvFile = path.join(root, 'plane.env');
      fs.writeFileSync(planeEnvFile, 'PLANE_API_KEY=file-key\n');
      let asked = false;
      vi.stubGlobal('fetch', vi.fn(async (url: string) => {
        const { pathname } = new URL(url);
        if (pathname === '/api/v1/users/me/') {
          asked = true;
          return owner();
        }
        if (pathname.endsWith('/members/')) return Response.json(people);
        if (pathname.endsWith('/projects/')) return Response.json({ results: [{ id: 'p1', name: 'Operations', identifier: 'OPS' }] });
        if (pathname.endsWith('/states/')) return Response.json({ results: [{ id: 's1', name: 'Todo', group: 'unstarted' }] });
        return Response.json({ results: ['u1', 'u2'].map((who, i) => ({ id: `i${i + 1}`, sequence_id: i + 1, name: 'Renew the certificate', state: 's1', assignees: [who] })) });
      }));
      const { items, error, why, repair } = await collectPlaneTrackers(
        { ...config, planeEnvFile, planeBaseUrl: 'https://plane.example.test', planeWorkspaceSlug: 'team', operatorEmail: '', ...settings }, null
      );
      return { mine: items.filter((item) => item.ownerBucket === 'me').map((item) => item.issueKey), error, why, repair, asked };
    }

    it('says itself whose it is when the settings name nobody', async () => {
      // A new install has these two words for the person, which name nobody in Plane.
      for (const operatorNames of [['me', 'you'], []]) {
        expect(await read({ operatorNames })).toMatchObject({ mine: ['OPS-2'], error: null, asked: true });
      }
    });

    it('brings the items of whom the settings name, and is never asked whose it is', async () => {
      expect(await read({ operatorNames: ['Robin'] })).toMatchObject({ mine: ['OPS-1'], error: null, asked: false });
      expect(await read({ operatorNames: ['me', 'you'], operatorEmail: ROBIN.email })).toMatchObject({ mine: ['OPS-1'], error: null, asked: false });
    });

    it('says what to set when nobody in Plane fits, and never takes the owner of the key instead', async () => {
      // A name too short to look for names somebody all the same.
      for (const settings of [{ operatorNames: ['Lee Park'] }, { operatorNames: ['Li'] }, { operatorNames: [], operatorEmail: 'lee@northwind.example' }]) {
        expect(await read(settings)).toEqual({
          mine: [], error: 'Plane operator could not be matched in members', asked: false,
          why: `Nobody in Plane has the name or email you set. ${REPAIR}`, repair: REPAIR,
        });
      }
    });

    it('says what to set when several people in Plane fit', async () => {
      const smith = { id: 'u3', display_name: 'Dana Smith', email: 'smith@northwind.example' };
      expect(await read({ operatorNames: ['Dana'] }, { people: [DANA, smith] })).toMatchObject({
        mine: [], error: 'Plane operator match is ambiguous across multiple members',
        why: `Several people in Plane have the name you set. ${REPAIR}`, repair: REPAIR,
      });
    });

    it('says what to set when Plane does not know whose key it is', async () => {
      // An older Plane has no such page, a key may not be allowed to ask, and it may belong to somebody who is not listed.
      const silent = [404, 403].map((status) => () => new Response('', { status }));
      for (const owner of [...silent, () => Response.json({}), () => Response.json({ id: 'u9' })]) {
        expect(await read({ operatorNames: [] }, { owner })).toMatchObject({
          mine: [], error: 'Plane operator could not be matched in members',
          why: `${BRAND.name} cannot tell which person in Plane you are. ${REPAIR}`, repair: REPAIR,
        });
      }
    });

    it('asks nothing of the person while Plane only fails to say whose key it is', async () => {
      const unreachable = () => { throw new TypeError('fetch failed'); };
      for (const owner of [() => new Response('', { status: 500 }), unreachable]) {
        const result = await read({ operatorNames: [] }, { owner });
        expect(result.error).toMatch(/^Plane users\/me unavailable/);
        expect([result.why, result.repair]).toEqual([undefined, undefined]);
      }
      const limited = await read({ operatorNames: [] }, { owner: () => new Response('', { status: 429, headers: { 'retry-after': '600' } }) });
      expect([limited.why, limited.repair]).toEqual([`Plane asks to be read less often for a while. ${BRAND.name} tries again by itself.`, undefined]);
    });
  });

  it('a linked Plane key whose owner cannot be read just now asks nothing of the person, also when several fit the name', async () => {
    const { config } = testConfig();
    let owner = () => new Response('', { status: 503 });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/api/v1/users/me/')) return owner();
      if (url.includes('/members/')) return Response.json([{ id: 'u1', display_name: 'Dana Smith' }, { id: 'u2', display_name: 'Dana Reyes' }]);
      return Response.json({ results: [] });
    }));
    const read = () => collectPlaneTrackers(
      { ...config, operatorEmail: '', operatorNames: ['Dana'] },
      { headers: { 'X-API-Key': 'linked-plane' }, workspace: 'team', baseUrl: 'https://plane.example.test' }
    );
    const failed = await read();
    expect(failed.error).toMatch(/^Plane users\/me unavailable/);
    expect(failed.why).toBeUndefined();
    owner = () => Response.json({ id: 'u2' });
    expect((await read()).error).toBeNull();
  });

  it('Workstreams reads with a linked Linear key when no settings file holds one, and the file wins when it does', async () => {
    const { createTrackerWorkstreamsService } = await import('../workstreams/service.js');
    const auth: string[] = [];
    const request = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      auth.push(String(new Headers(init?.headers).get('Authorization')));
      return new Response(JSON.stringify({ data: { viewer: { id: 'v' }, issues: { nodes: [], pageInfo: { hasNextPage: false } } } }), { status: 200 });
    }) as unknown as typeof fetch;
    const wsConfig = {
      planeBaseUrl: '', planeWorkspaceSlug: '', planeEnvFile: '', linearEnvVar: 'LINEAR_API_KEY', linearEnvFile: '',
      operatorNames: [], prReviewerRules: [], workspaces: [{ id: 'b', label: 'Tools', trackerSources: ['linear' as const] }],
    };
    const runGh = vi.fn(async () => '[]');
    const linkedAccess = () => ({ linear: { authorization: 'Bearer linked' }, plane: null });
    const linked = createTrackerWorkstreamsService({ config: wsConfig, request, readKey: () => null, linkedAccess, runGh, warn: () => undefined });
    expect((await linked.get()).configured).toEqual(['linear']);
    expect(auth.every((a) => a === 'Bearer linked')).toBe(true);
    auth.length = 0;
    const fileWins = createTrackerWorkstreamsService({ config: wsConfig, request, readKey: () => 'file-key', linkedAccess, runGh, warn: () => undefined });
    await fileWins.get();
    expect(auth.every((a) => a === 'file-key')).toBe(true);
    const none = createTrackerWorkstreamsService({ config: wsConfig, request, readKey: () => null, linkedAccess: () => null, runGh });
    expect((await none.get()).configured).toEqual([]);
  });

  it('a signed-out GitHub CLI reads as a refused sign-in, and one that got no answer as none', async () => {
    const { parseGhApiOutput } = await import('../adapters/gh-api.js');
    expect(parseGhApiOutput('', 'To get started with GitHub CLI, please run:  gh auth login', 4)?.status).toBe(401);
    expect(parseGhApiOutput('', 'error connecting to api.github.com', 1)).toBeNull();
    expect(parseGhApiOutput('HTTP/2.0 200 OK\r\n\r\n{"items":[]}', '', 0)).toEqual({ status: 200, body: { items: [] } });
    const ghApi: GhApi = async () => ({ status: 401, body: null });
    const res = await readGitHub(cred('github', { via: 'gh_cli', token: null }), { http: fakeHttp(() => ({ status: 500, body: null })).http, ghApi });
    expect(res.authFailed).toBe(true);
  });

  it('an account with more than 30 waiting items still closes the cards of items that are gone', async () => {
    const all = Array.from({ length: 150 }, (_, i) => ({ url: `https://github.com/acme/app/pull/${i + 1}`, title: `PR ${i + 1}` }));
    const { http, calls } = fakeHttp((req) => {
      if (!req.url.includes(encodeURIComponent('review-requested:@me'))) return githubSearch([]);
      const page = Number(new URL(req.url).searchParams.get('page'));
      const res = githubSearch(all.slice((page - 1) * 100, page * 100));
      return { status: 200, body: { ...(res.body as object), total_count: all.length } };
    });
    const res = await collectLinkedAccounts(
      { workspaces: [] },
      {
        credentials: { list: () => [cred('github')] }, readers: { github: readGitHub }, knownConnectorIds: ['github'],
        signInAlerts: () => [], route: () => ({ mode: 'all', workspaceIds: [], updatedAt: null }), http, ghApi: noGh,
      }
    );
    expect(calls.filter((c) => c.url.includes(encodeURIComponent('review-requested:@me')))).toHaveLength(2);
    expect(res.cards).toHaveLength(30);
    expect(res.seenFingerprints.size).toBe(150);
    expect(res.settledConnectorIds.has('github')).toBe(true);
    // A card for item 120, past the 30 shown, is still open at GitHub, so it stays.
    expect(res.seenFingerprints.has('linked:github:acme/app/pull/120')).toBe(true);
    expect(res.seenFingerprints.has('linked:github:acme/app/pull/151')).toBe(false);
  });
});

describe('an account changed while a sync reads it', () => {
  function fixture() {
    const { config, root } = testConfig();
    const store = new Store(path.join(root, 'inbox.sqlite'));
    const push = { getPublicKey: () => null, notifyForCard: async () => false } as unknown as PushService;
    const voice = { getStatus: () => ({ available: false, backend: 'none', model: '', detail: 'test' }) } as unknown as VoiceService;
    const engine = new SyncEngine(store, config, push, voice);
    const runtime = createConnectorRuntime({
      db: store.db, vaultDir: null, allowedOrigins: new Set(['http://127.0.0.1:8479']), defaultOrigin: 'http://127.0.0.1:8479',
      masterKey: crypto.randomBytes(32), env: {},
    });
    let answer: (req: LinkedHttpRequest) => { status: number; body: unknown } = () => githubSearch([]);
    engine.linkedAccounts = createLinkedAccountsProvider(runtime, { http: async (req) => answer(req), ghApi: noGh });
    // Disconnect and link another account, as Settings, Connectors does.
    const relink = (id: string, mode: 'oauth_pkce' | 'api_key' = 'oauth_pkce') => {
      runtime.connectorStore.bumpGeneration(id);
      const at = new Date(Date.now() + 1000).toISOString();
      runtime.tokenStore.setToken(token(id, { accessToken: `second-${id}`, accountLabel: `second@${id}`, authMode: mode, obtainedAt: at }));
      runtime.connectorStore.upsertConnector({ id, tier: 'tier_b', status: 'connected', authMode: mode, connectedAt: at });
    };
    return { store, engine, runtime, relink, setAnswer: (a: typeof answer) => (answer = a) };
  }
  const pr = 'https://github.com/acme/app/pull/40';
  const requested = (req: LinkedHttpRequest) =>
    req.url.includes(encodeURIComponent('review-requested:@me')) ? githubSearch([{ url: pr, title: 'Old account' }]) : githubSearch([]);

  it('a refusal for the old account never marks the new one expired', async () => {
    const fx = fixture();
    fx.runtime.tokenStore.setToken(token('github'));
    fx.runtime.connectorStore.upsertConnector({ id: 'github', tier: 'tier_b', status: 'connected', authMode: 'oauth_pkce' });
    let relinked = false;
    fx.setAnswer(() => {
      if (!relinked) { relinked = true; fx.relink('github'); }
      return { status: 401, body: null };
    });
    await fx.engine.syncNow(false);
    expect(fx.runtime.healthMonitor.listRecoveryAlertCards()).toEqual([]);
    expect(fx.runtime.connectorStore.getConnector('github')?.status).toBe('connected');
    expect(fx.store.getCardById('auto-health:linked:github')).toBeFalsy();
    expect(fx.store.listHealthChecks().find((h) => h.id === 'linked:github')).toBeUndefined();
  });

  it('items the old account read during the change never become cards', async () => {
    const fx = fixture();
    fx.runtime.tokenStore.setToken(token('github'));
    fx.runtime.connectorStore.upsertConnector({ id: 'github', tier: 'tier_b', status: 'connected', authMode: 'oauth_pkce' });
    let relinked = false;
    fx.setAnswer((req) => {
      if (!relinked) { relinked = true; fx.relink('github'); }
      return requested(req);
    });
    await fx.engine.syncNow(false);
    expect(fx.store.listCards('open').filter((c) => c.kind === 'linked_item')).toEqual([]);
  });

  it('a change at the very end of the read drops what it brought too, and leaves earlier cards as they were', async () => {
    const fx = fixture();
    fx.runtime.tokenStore.setToken(token('github'));
    fx.runtime.connectorStore.upsertConnector({ id: 'github', tier: 'tier_b', status: 'connected', authMode: 'oauth_pkce' });
    const kept = 'https://github.com/acme/app/pull/41';
    fx.setAnswer((req) =>
      req.url.includes(encodeURIComponent('review-requested:@me')) ? githubSearch([{ url: kept, title: 'Earlier' }]) : githubSearch([]));
    await fx.engine.syncNow(false);
    expect(fx.store.listCards('open').filter((c) => c.kind === 'linked_item')).toHaveLength(1);

    const asked: string[] = [];
    fx.setAnswer((req) => {
      asked.push(req.url);
      // The reader has every answer but this one, and the account changes while it waits for it.
      if (!req.url.includes(encodeURIComponent('review-requested:@me'))) fx.relink('github');
      return requested(req);
    });
    await fx.engine.syncNow(false);
    expect(asked[0]).toContain(encodeURIComponent('review-requested:@me'));
    const open = fx.store.listCards('open').filter((c) => c.kind === 'linked_item');
    expect(open.map((c) => c.threadLink)).toEqual([kept]);
  });

  it('a linked Linear key replaced during the read is never marked refused', async () => {
    const fx = fixture();
    fx.runtime.tokenStore.setToken(token('linear', { authMode: 'api_key' }));
    fx.runtime.connectorStore.upsertConnector({ id: 'linear', tier: 'tier_b', status: 'connected', authMode: 'api_key' });
    let relinked = false;
    vi.stubGlobal('fetch', vi.fn(async () => {
      if (!relinked) { relinked = true; fx.relink('linear', 'api_key'); }
      return new Response(JSON.stringify({ errors: [] }), { status: 401 });
    }));
    await fx.engine.syncNow(false);
    expect(fx.runtime.healthMonitor.listRecoveryAlertCards()).toEqual([]);
    expect(fx.runtime.connectorStore.getConnector('linear')?.status).toBe('connected');
    expect(fx.store.listCards('open').filter((c) => c.id.startsWith('auto-health:'))).toEqual([]);
  });
  it('an account waiting for a sign-in that is connected again during the read has its card closed, not raised again', async () => {
    const fx = fixture();
    fx.runtime.tokenStore.setToken(token('github'));
    fx.runtime.connectorStore.upsertConnector({ id: 'github', tier: 'tier_b', status: 'connected', authMode: 'oauth_pkce' });
    fx.runtime.tokenStore.setToken(token('gitlab', { authMode: 'api_key' }));
    fx.runtime.connectorStore.upsertConnector({ id: 'gitlab', tier: 'tier_b', status: 'connected', authMode: 'api_key' });
    fx.setAnswer((req) => (req.url.includes('github') ? { status: 401, body: null } : { status: 200, body: [] }));
    await fx.engine.syncNow(false);
    expect(fx.store.getCardById('auto-health:linked:github')?.status).toBe('open');

    // GitHub waits. While GitLab is read, the user signs in to GitHub again.
    let again: Promise<void> | undefined;
    fx.setAnswer((req) => {
      if (!again && req.url.includes('/api/v4/')) {
        fx.relink('github');
        fx.runtime.healthMonitor.clearRecoveryAlert('github', true);
        again = fx.engine.accountChanged('github');
      }
      return req.url.includes('github') ? githubSearch([]) : { status: 200, body: [] };
    });
    await fx.engine.syncNow(false);
    await again;
    expect(fx.store.getCardById('auto-health:linked:github')?.status).toBe('done');
    expect(fx.store.listHealthChecks().find((h) => h.id === 'linked:github')?.state).not.toBe('broken');
  });

  it('a refused linked Linear key that is linked again has its sign-in card closed at once', async () => {
    const fx = fixture();
    fx.runtime.tokenStore.setToken(token('linear', { authMode: 'api_key' }));
    fx.runtime.connectorStore.upsertConnector({ id: 'linear', tier: 'tier_b', status: 'connected', authMode: 'api_key' });
    const none = { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } };
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) =>
      new Headers(init.headers).get('authorization')?.includes('second-linear')
        ? new Response(JSON.stringify({ data: { viewer: { id: 'me', name: 'Dana Reyes' }, myIssues: none, teamIssues: none } }))
        : new Response(JSON.stringify({ errors: [] }), { status: 401 })));
    await fx.engine.syncNow(false);
    expect(fx.store.getCardById('auto-health:linked:linear')?.status).toBe('open');
    fx.relink('linear', 'api_key');
    fx.runtime.healthMonitor.clearRecoveryAlert('linear', true);
    await fx.engine.accountChanged('linear');
    expect(fx.store.getCardById('auto-health:linked:linear')?.status).toBe('done');
    expect(fx.store.listHealthChecks().filter((h) => /linear/.test(h.id)).map((h) => [h.id, h.state])).toEqual([['connector:linear', 'ok']]);
  });
});

describe('one refused tracker key raises one sign-in card', () => {
  it('a refused linked Linear key files one card across passes, and it closes when a new key works', async () => {
    const { config, root } = testConfig();
    const store = new Store(path.join(root, 'inbox.sqlite'));
    const push = { getPublicKey: () => null, notifyForCard: async () => false } as unknown as PushService;
    const voice = { getStatus: () => ({ available: false, backend: 'none', model: '', detail: 'test' }) } as unknown as VoiceService;
    const engine = new SyncEngine(store, config, push, voice);
    const runtime = createConnectorRuntime({
      db: store.db, vaultDir: null, allowedOrigins: new Set(['http://127.0.0.1:8479']), defaultOrigin: 'http://127.0.0.1:8479',
      masterKey: crypto.randomBytes(32), env: {},
    });
    engine.linkedAccounts = createLinkedAccountsProvider(runtime, { http: async () => githubSearch([]), ghApi: noGh });
    runtime.tokenStore.setToken(token('linear', { authMode: 'api_key' }));
    runtime.connectorStore.upsertConnector({ id: 'linear', tier: 'tier_b', status: 'connected', authMode: 'api_key' });
    let status = 401;
    vi.stubGlobal('fetch', vi.fn(async () => status === 401
      ? new Response(JSON.stringify({ errors: [] }), { status: 401 })
      : new Response(JSON.stringify({ data: { viewer: { id: 'v', name: 'Me' }, issues: { nodes: [], pageInfo: { hasNextPage: false } } } }), { status: 200 })));
    const alerts = () => store.listCards('open').filter((c) => c.id.startsWith('auto-health:') && /linear/i.test(c.id));

    await engine.syncNow(false);
    expect(alerts().map((c) => c.id)).toEqual(['auto-health:linked:linear']);
    await engine.syncNow(false);
    expect(alerts().map((c) => c.id)).toEqual(['auto-health:linked:linear']);

    // A new key that works closes it.
    status = 200;
    const at = new Date(Date.now() + 1000).toISOString();
    runtime.tokenStore.setToken(token('linear', { accessToken: 'new-key', authMode: 'api_key', obtainedAt: at }));
    runtime.connectorStore.upsertConnector({ id: 'linear', tier: 'tier_b', status: 'connected', authMode: 'api_key', connectedAt: at });
    await engine.syncNow(false);
    expect(alerts()).toEqual([]);
  });
});

describe('Jira and GitLab cards name their site', () => {
  it('the same Jira key on two sites gives two cards', async () => {
    const issue = { key: 'OPS-1', fields: { summary: 'Rotate keys', duedate: null, priority: { name: 'High' } } };
    const { http } = fakeHttp(() => ({ status: 200, body: { issues: [issue] } }));
    const a = await readJira(cred('jira', { via: 'api_key', settings: { site: 'one.atlassian.net', email: 'me@x.test' } }), { http, ghApi: noGh });
    const b = await readJira(cred('jira', { via: 'api_key', settings: { site: 'two.atlassian.net', email: 'me@x.test' } }), { http, ghApi: noGh });
    expect(linkedItemCard(a.items[0], 'w', new Date().toISOString()).fingerprint)
      .not.toBe(linkedItemCard(b.items[0], 'w', new Date().toISOString()).fingerprint);
  });

  it('the same GitLab to-do id on two servers gives two cards', async () => {
    const todo = { id: 5, action_name: 'assigned', target: { title: 'Fix CI' }, target_url: 'x' };
    const { http } = fakeHttp(() => ({ status: 200, body: [todo] }));
    const a = await readGitLab(cred('gitlab', { via: 'api_key' }), { http, ghApi: noGh });
    const b = await readGitLab(cred('gitlab', { via: 'api_key', settings: { baseUrl: 'https://git.example.test' } }), { http, ghApi: noGh });
    expect(linkedItemCard(a.items[0], 'w', new Date().toISOString()).fingerprint)
      .not.toBe(linkedItemCard(b.items[0], 'w', new Date().toISOString()).fingerprint);
  });

  it('a Jira card closed before the upgrade stays closed, and one from another site does not carry over', async () => {
    const { config, root } = testConfig();
    const store = new Store(path.join(root, 'inbox.sqlite'));
    const push = { getPublicKey: () => null, notifyForCard: async () => false } as unknown as PushService;
    const voice = { getStatus: () => ({ available: false, backend: 'none', model: '', detail: 'test' }) } as unknown as VoiceService;
    const engine = new SyncEngine(store, config, push, voice);
    const runtime = createConnectorRuntime({
      db: store.db, vaultDir: null, allowedOrigins: new Set(['http://127.0.0.1:8479']), defaultOrigin: 'http://127.0.0.1:8479',
      masterKey: crypto.randomBytes(32), env: {},
    });
    runtime.tokenStore.setToken({ ...token('jira', { authMode: 'api_key' }), settings: { site: 'one.atlassian.net', email: 'me@x.test' } } as StoredOAuthToken);
    runtime.connectorStore.upsertConnector({ id: 'jira', tier: 'tier_b', status: 'connected', authMode: 'api_key' });
    const issues = [
      { key: 'OPS-1', fields: { summary: 'Rotate keys', priority: { name: 'High' } } },
      { key: 'OPS-2', fields: { summary: 'Renew domain', priority: { name: 'High' } } },
    ];
    engine.linkedAccounts = createLinkedAccountsProvider(runtime, { http: async () => ({ status: 200, body: { issues } }), ghApi: noGh });
    // Cards as the previous version kept them: no site in the fingerprint.
    const legacy = (key: string, site: string) => {
      const card = linkedItemCard(
        { connectorId: 'jira', externalId: key, reason: 'High priority', title: key, where: null, url: `https://${site}/browse/${key}`, from: null, updatedAt: null },
        'workspace-a', new Date(Date.now() - 60_000).toISOString());
      return store.upsertCard({ ...card, fingerprint: `linked:jira:${key}`, sourceRef: `linked:jira:${key}` });
    };
    legacy('OPS-1', 'one.atlassian.net');
    const closed = store.getCardByFingerprint('linked:jira:OPS-1')!;
    store.updateCardStatus(closed.id, 'done');
    legacy('OPS-2', 'two.atlassian.net');
    const other = store.getCardByFingerprint('linked:jira:OPS-2')!;
    store.updateCardStatus(other.id, 'done');

    await engine.syncNow(false);
    // Same site: the closed card is the item's card and stays closed.
    expect(store.getCardById(closed.id)?.status).toBe('done');
    const ops1 = store.listCards('open').filter((c) => c.kind === 'linked_item' && c.title.includes('OPS-1'));
    expect(ops1).toEqual([]);
    // Another site's closed card does not hide this site's OPS-2.
    const ops2 = store.listCards('open').filter((c) => c.kind === 'linked_item' && c.title.includes('OPS-2'));
    expect(ops2).toHaveLength(1);
    expect(ops2[0].id).not.toBe(other.id);
  });
});

describe('T3 asks and their alerts never wait for tracker or linked-account reads', () => {
  it('a slow linked account does not hold back a new T3 ask or its phone alert', async () => {
    const { config, root } = testConfig();
    const store = new Store(path.join(root, 'inbox.sqlite'));
    const pushed: string[] = [];
    const push = {
      getPublicKey: () => null,
      notifyForCard: async (card: { title: string }) => { pushed.push(card.title); return true; },
    } as unknown as PushService;
    const voice = { getStatus: () => ({ available: false, backend: 'none', model: '', detail: 'test' }) } as unknown as VoiceService;
    const engine = new SyncEngine(store, config, push, voice);
    const runtime = createConnectorRuntime({
      db: store.db, vaultDir: null, allowedOrigins: new Set(['http://127.0.0.1:8479']), defaultOrigin: 'http://127.0.0.1:8479',
      masterKey: crypto.randomBytes(32), env: {},
    });
    runtime.tokenStore.setToken(token('github'));
    runtime.connectorStore.upsertConnector({ id: 'github', tier: 'tier_b', status: 'connected', authMode: 'oauth_pkce' });
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    engine.linkedAccounts = createLinkedAccountsProvider(runtime, {
      http: async () => { await gate; return githubSearch([]); }, ghApi: noGh,
    });
    const ask = {
      ...linkedItemCard(
        { connectorId: 'github', externalId: 'x', reason: 'Review', title: 'Pick a database', where: null, url: null, from: null, updatedAt: null },
        'workspace-a', new Date().toISOString()),
      kind: 'decision' as const, fingerprint: 't3:thread-1:ask-1', sourceRef: 't3:thread-1', threadId: 'thread-1',
      title: 'Pick a database', priority: 'urgent' as const, basePriority: 'urgent' as const, metadata: {},
    };
    const t3 = await import('../collectors/t3.js');
    const base = await vi.mocked(t3.collectFromT3).getMockImplementation()!(...([] as unknown as Parameters<typeof t3.collectFromT3>));
    vi.mocked(t3.collectFromT3).mockImplementation(async () => ({ ...base, cards: [ask] }) as Awaited<ReturnType<typeof t3.collectFromT3>>);
    try {
      const pass = engine.syncNow(true);
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline && !pushed.includes('Pick a database')) await new Promise((r) => setTimeout(r, 20));
      // GitHub has not answered yet, and the ask is already in Needs You and on the phone.
      expect(store.listCards('open').map((c) => c.title)).toContain('Pick a database');
      expect(pushed).toContain('Pick a database');
      release();
      await pass;
    } finally {
      release();
      vi.mocked(t3.collectFromT3).mockImplementation(async () => base);
    }
  });
});

describe('T3 asks raised during a slow account read', () => {
  it('a T3 read that started during the account reads alerts even if they end first', async () => {
    const { config, root } = testConfig();
    const store = new Store(path.join(root, 'inbox.sqlite'));
    const pushed: string[] = [];
    const push = {
      getPublicKey: () => null,
      notifyForCard: async (card: { title: string }) => { pushed.push(card.title); return true; },
    } as unknown as PushService;
    const voice = { getStatus: () => ({ available: false, backend: 'none', model: '', detail: 'test' }) } as unknown as VoiceService;
    const engine = new SyncEngine(store, config, push, voice);
    const runtime = createConnectorRuntime({
      db: store.db, vaultDir: null, allowedOrigins: new Set(['http://127.0.0.1:8479']), defaultOrigin: 'http://127.0.0.1:8479',
      masterKey: crypto.randomBytes(32), env: {},
    });
    runtime.tokenStore.setToken(token('github'));
    runtime.connectorStore.upsertConnector({ id: 'github', tier: 'tier_b', status: 'connected', authMode: 'oauth_pkce' });
    const gates = [0, 1, 2].map(() => { let open: () => void = () => undefined; const p = new Promise<void>((r) => { open = r; }); return { p, open }; });
    engine.linkedAccounts = createLinkedAccountsProvider(runtime, { http: async () => { await gates[0].p; return githubSearch([]); }, ghApi: noGh });
    const ask = {
      ...linkedItemCard(
        { connectorId: 'github', externalId: 'x', reason: 'Review', title: 'Straddling ask', where: null, url: null, from: null, updatedAt: null },
        'workspace-a', new Date().toISOString()),
      kind: 'decision' as const, fingerprint: 't3:thread-4:ask-1', sourceRef: 't3:thread-4', threadId: 'thread-4',
      title: 'Straddling ask', metadata: {},
    };
    const t3 = await import('../collectors/t3.js');
    const base = await vi.mocked(t3.collectFromT3).getMockImplementation()!(...([] as unknown as Parameters<typeof t3.collectFromT3>));
    let reads = 0;
    let started: () => void = () => undefined;
    const firstReadStarted = new Promise<void>((r) => { started = r; });
    // The early read waits on gate 1, the pass's own read on gate 2.
    vi.mocked(t3.collectFromT3).mockImplementation(async () => {
      const n = ++reads;
      if (n === 1) { started(); await gates[1].p; }
      else await gates[2].p;
      return { ...base, cards: [ask] } as Awaited<ReturnType<typeof t3.collectFromT3>>;
    });
    try {
      const pass = engine.syncNow(true);
      await firstReadStarted;
      gates[0].open(); // the account reads end while the early T3 read is out
      await new Promise((r) => setTimeout(r, 50));
      gates[1].open();
      const deadline = Date.now() + 2000;
      while (Date.now() < deadline && !pushed.includes('Straddling ask')) await new Promise((r) => setTimeout(r, 25));
      expect(pushed).toContain('Straddling ask');
      gates[2].open();
      await pass;
    } finally {
      gates.forEach((g) => g.open());
      vi.mocked(t3.collectFromT3).mockImplementation(async () => base);
    }
  });

  it('a dashboard watcher pass that finds an ask during the account reads alerts at once', async () => {
    const { config, root } = testConfig();
    const store = new Store(path.join(root, 'inbox.sqlite'));
    const pushed: string[] = [];
    const push = {
      getPublicKey: () => null,
      notifyForCard: async (card: { title: string }) => { pushed.push(card.title); return true; },
    } as unknown as PushService;
    const voice = { getStatus: () => ({ available: false, backend: 'none', model: '', detail: 'test' }) } as unknown as VoiceService;
    const engine = new SyncEngine(store, config, push, voice);
    const runtime = createConnectorRuntime({
      db: store.db, vaultDir: null, allowedOrigins: new Set(['http://127.0.0.1:8479']), defaultOrigin: 'http://127.0.0.1:8479',
      masterKey: crypto.randomBytes(32), env: {},
    });
    runtime.tokenStore.setToken(token('github'));
    runtime.connectorStore.upsertConnector({ id: 'github', tier: 'tier_b', status: 'connected', authMode: 'oauth_pkce' });
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    engine.linkedAccounts = createLinkedAccountsProvider(runtime, { http: async () => { await gate; return githubSearch([]); }, ghApi: noGh });
    const ask = {
      ...linkedItemCard(
        { connectorId: 'github', externalId: 'x', reason: 'Review', title: 'Watcher ask', where: null, url: null, from: null, updatedAt: null },
        'workspace-a', new Date().toISOString()),
      kind: 'decision' as const, fingerprint: 't3:thread-3:ask-1', sourceRef: 't3:thread-3', threadId: 'thread-3',
      title: 'Watcher ask', metadata: {},
    };
    const t3 = await import('../collectors/t3.js');
    const base = await vi.mocked(t3.collectFromT3).getMockImplementation()!(...([] as unknown as Parameters<typeof t3.collectFromT3>));
    // T3 does not change after the watcher's read, so the pass's own polls find nothing new.
    vi.mocked(t3.getT3DbChangeSignature).mockImplementation(() => 'sig-steady');
    vi.mocked(t3.collectFromT3).mockImplementation(async () => ({ ...base, cards: [ask] }) as Awaited<ReturnType<typeof t3.collectFromT3>>);
    try {
      const pass = engine.syncNow(true);
      await new Promise((r) => setTimeout(r, 50));
      // The dashboard's watcher reads T3 while the pass waits on GitHub.
      await engine.syncT3Fast();
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline && !pushed.includes('Watcher ask')) await new Promise((r) => setTimeout(r, 50));
      expect(pushed).toContain('Watcher ask');
      release();
      await pass;
    } finally {
      release();
      vi.mocked(t3.collectFromT3).mockImplementation(async () => base);
      vi.mocked(t3.getT3DbChangeSignature).mockImplementation(() => null);
    }
  });

  it('an ask that appears while an account is still being read reaches Needs You on the next round', async () => {
    const { config, root } = testConfig();
    const store = new Store(path.join(root, 'inbox.sqlite'));
    const push = { getPublicKey: () => null, notifyForCard: async () => true } as unknown as PushService;
    const voice = { getStatus: () => ({ available: false, backend: 'none', model: '', detail: 'test' }) } as unknown as VoiceService;
    const engine = new SyncEngine(store, config, push, voice);
    const runtime = createConnectorRuntime({
      db: store.db, vaultDir: null, allowedOrigins: new Set(['http://127.0.0.1:8479']), defaultOrigin: 'http://127.0.0.1:8479',
      masterKey: crypto.randomBytes(32), env: {},
    });
    runtime.tokenStore.setToken(token('github'));
    runtime.connectorStore.upsertConnector({ id: 'github', tier: 'tier_b', status: 'connected', authMode: 'oauth_pkce' });
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    engine.linkedAccounts = createLinkedAccountsProvider(runtime, { http: async () => { await gate; return githubSearch([]); }, ghApi: noGh });
    const ask = {
      ...linkedItemCard(
        { connectorId: 'github', externalId: 'x', reason: 'Review', title: 'Late ask', where: null, url: null, from: null, updatedAt: null },
        'workspace-a', new Date().toISOString()),
      kind: 'decision' as const, fingerprint: 't3:thread-2:ask-1', sourceRef: 't3:thread-2', threadId: 'thread-2',
      title: 'Late ask', metadata: {},
    };
    const t3 = await import('../collectors/t3.js');
    const base = await vi.mocked(t3.collectFromT3).getMockImplementation()!(...([] as unknown as Parameters<typeof t3.collectFromT3>));
    let reads = 0;
    let signature = 0;
    vi.mocked(t3.getT3DbChangeSignature).mockImplementation(() => `sig-${++signature}`);
    // The ask shows up in T3 only after the first read. The next round finds it, GitHub still out.
    vi.mocked(t3.collectFromT3).mockImplementation(async () => ({ ...base, cards: ++reads >= 2 ? [ask] : [] }) as Awaited<ReturnType<typeof t3.collectFromT3>>);
    try {
      const passes: Promise<unknown>[] = [engine.syncNow(true)];
      await vi.waitFor(() => expect(reads).toBe(1));
      await new Promise((r) => setTimeout(r, 20));
      passes.push(engine.syncNow(true, { cached: true }));
      await vi.waitFor(() => expect(store.listCards('open').map((c) => c.title)).toContain('Late ask'));
      release();
      await Promise.all(passes);
    } finally {
      release();
      vi.mocked(t3.collectFromT3).mockImplementation(async () => base);
      vi.mocked(t3.getT3DbChangeSignature).mockImplementation(() => null);
    }
  });
});

describe('follow-ups from the account-swap review', () => {
  it('a Linear alert left by an older version closes once the linked account has its sign-in card', async () => {
    const { config, root } = testConfig();
    const store = new Store(path.join(root, 'inbox.sqlite'));
    const push = { getPublicKey: () => null, notifyForCard: async () => false } as unknown as PushService;
    const voice = { getStatus: () => ({ available: false, backend: 'none', model: '', detail: 'test' }) } as unknown as VoiceService;
    const engine = new SyncEngine(store, config, push, voice);
    const runtime = createConnectorRuntime({
      db: store.db, vaultDir: null, allowedOrigins: new Set(['http://127.0.0.1:8479']), defaultOrigin: 'http://127.0.0.1:8479',
      masterKey: crypto.randomBytes(32), env: {},
    });
    engine.linkedAccounts = createLinkedAccountsProvider(runtime, { http: async () => githubSearch([]), ghApi: noGh });
    const old = 'auto-health:connector:linear';
    store.upsertCard({
      ...linkedItemCard({ connectorId: 'linear', externalId: '1', reason: 'Sign in', title: 'Linear', where: null, url: null, from: null, updatedAt: null },
        'workspace-a', new Date().toISOString()),
      id: old, fingerprint: old, kind: 'auth_grant', metadata: { checkId: 'connector:linear' },
    });
    runtime.tokenStore.setToken(token('linear', { authMode: 'api_key' }));
    runtime.connectorStore.upsertConnector({ id: 'linear', tier: 'tier_b', status: 'connected', authMode: 'api_key' });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 401 })));
    await engine.syncNow(false);
    await engine.syncNow(false);
    const open = store.listCards('open').map((c) => c.id).filter((id) => /linear/.test(id));
    expect(open).toEqual(['auto-health:linked:linear']);
  });

  it('a Jira card the user closed on site A stays closed after a full read on site B and a switch back', () => {
    const { root } = testConfig();
    const store = new Store(path.join(root, 'inbox.sqlite'));
    const mk = (site: string) => linkedItemCard(
      { connectorId: 'jira', externalId: `${site}/T-1`, reason: 'Due', title: 'T-1', where: null, url: `https://${site}/browse/T-1`, from: null, updatedAt: null },
      'workspace-a', new Date().toISOString(), 'dana');
    const a = mk('a.test');
    const b = mk('b.test');
    const first = store.upsertCard(a).card;
    store.updateCardStatus(first.id, 'done');
    store.upsertCard(b);
    // A full read of site B says nothing about site A's items.
    store.resolveStaleLinkedItems(new Set([b.fingerprint]), new Set(['jira']), new Map([['jira', { scope: 'b.test/', account: 'dana' }]]));
    expect(store.upsertCard(a).card.status).toBe('done');
  });

  it('a closed card on a GitLab server under a path stays closed after reading the root server on the same host', () => {
    const { root } = testConfig();
    const store = new Store(path.join(root, 'inbox.sqlite'));
    const card = linkedItemCard(
      { connectorId: 'gitlab', externalId: 'git.example.test/sub/todo-1', reason: 'To do', title: 't', where: null, url: 'https://git.example.test/sub/x', from: null, updatedAt: null },
      'workspace-a', new Date().toISOString(), 'dana');
    const stored = store.upsertCard(card).card;
    store.updateCardStatus(stored.id, 'done');
    store.resolveStaleLinkedItems(new Set(), new Set(['gitlab']), new Map([['gitlab', { scope: 'git.example.test/', account: 'dana' }]]));
    expect(store.upsertCard(card).card.status).toBe('done');
  });

  it('a GitLab card closed under the lower-case id of the version before keeps its state', async () => {
    const { root } = testConfig();
    const store = new Store(path.join(root, 'inbox.sqlite'));
    const base = 'https://example.test/GitLab';
    const todo = { id: 7, target: { title: 'Fix CI' }, target_url: `${base}/a/-/issues/1` };
    const res = await collectLinkedAccounts({ workspaces: [] }, {
      credentials: { list: () => [cred('gitlab', { via: 'api_key', settings: { baseUrl: base } })] },
      readers: { gitlab: readGitLab }, knownConnectorIds: ['gitlab'], signInAlerts: () => [],
      route: () => ({ mode: 'all' as const, workspaceIds: [], updatedAt: null }),
      http: async () => ({ status: 200, body: [todo] }), ghApi: noGh,
    });
    const current = res.cards[0];
    const before = store.upsertCard({ ...current, fingerprint: 'linked:gitlab:example.test/gitlab/todo-7', sourceRef: 'linked:gitlab:example.test/gitlab/todo-7' }).card;
    store.updateCardStatus(before.id, 'done');
    store.adoptLegacyLinkedCards(res.legacyFingerprints);
    expect(store.upsertCard(current).card.id).toBe(before.id);
    expect(store.getCardById(before.id)?.status).toBe('done');
  });

  it('GitLab servers whose paths differ only in letter case keep separate cards', async () => {
    const id = async (baseUrl: string) => linkedItemCard((await readGitLab(
      cred('gitlab', { via: 'api_key', settings: { baseUrl } }),
      { http: async () => ({ status: 200, body: [{ id: 1, target: { title: 't' }, target_url: baseUrl + '/item' }] }), ghApi: noGh },
    )).items[0], 'w', new Date().toISOString()).fingerprint;
    expect(await id('https://git.example.test/A')).not.toBe(await id('https://git.example.test/a'));
    expect(await id('https://GIT.example.test/a')).toBe(await id('https://git.example.test/a'));
  });
});
