import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BRAND } from '@dusk/shared';
import type { ConnectorSetupResponse, ConnectorSetupService, HealthCheck, TrackerItem } from '@dusk/shared/types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GhSignIn } from '../adapters/gh-cli.js';
import { ConnectorStore } from '../connectors/store.js';
import { createApp } from '../index.js';
import { linkedHealthCheck, ToolReads, type LinkedHttpResponse } from '../linked-accounts/index.js';
import { personToday } from '../person-time.js';
import type { RuntimeConfig } from '../types.js';

const tempDirs: string[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  while (tempDirs.length) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

const today = personToday();

describe('the count from what the inbox holds', () => {
  const AT = '2026-12-23T09:00:00.000Z';
  const issue = (over: Partial<TrackerItem> = {}) =>
    ({ source: 'linear', ownerBucket: 'me', isOverdue: false, isDueToday: false, ...over }) as TrackerItem;

  function counted(cards: string[], trackers: TrackerItem[] = [], health: HealthCheck[] = []) {
    const reads = new ToolReads({
      generation: () => 0,
      openFingerprints: (prefix) => cards.filter((card) => card.startsWith(prefix)),
      trackerItems: () => trackers,
    });
    for (const id of ['github', 'gitlab', 'jira', 'slack', 'missive', 'outlook-zoho', 'linear', 'plane']) {
      const row = health.find((check) => check.id === `connector:${id}`);
      reads.stored({ id, generation: 0, read: !row, health: row });
    }
    return (id: string) => {
      const read = reads.of(id);
      return read && typeof read === 'object' ? read.line : read;
    };
  }
  const pull = (n: number) => `linked:github:acme/app/pull/${n}`;

  it('names pull requests and issues on GitHub', () => {
    expect(counted([1, 2, 3, 4].map(pull))('github')).toBe('4 pull requests wait on you');
    expect(counted([pull(1)])('github')).toBe('1 pull request waits on you');
    expect(counted([pull(1), 'linked:github:acme/app/issues/2', 'linked:github:acme/app/issues/3'])('github')).toBe('1 pull request and 2 issues wait on you');
    expect(counted(['linked:github:acme/app/issues/2'])('github')).toBe('1 issue waits on you');
    expect(counted([])('github')).toBe('Nothing waits on you now');
  });

  it('names what each other tool holds, and counts no other tool with it', () => {
    const line = counted([
      pull(1), 'linked:gitlab:gitlab.com/todo-1', 'linked:gitlab:gitlab.com/todo-2', 'linked:jira:acme.atlassian.net/OPS-1',
      'linked:slack:C1:1', 'linked:slack:C1:2', 'linked:missive:c-1', 'linked:outlook-zoho:m-1',
    ]);
    expect(['gitlab', 'jira', 'slack', 'missive', 'outlook-zoho'].map(line)).toEqual([
      '2 to-dos wait on you', '1 ticket waits on you', '2 messages wait on your reply', '1 conversation waits on your reply', '1 email waits on your reply',
    ]);
  });

  it('says at least when the list was long enough to be cut short', () => {
    expect(counted(Array.from({ length: 30 }, (_, i) => pull(i + 1)))('github')).toBe('At least 30 pull requests wait on you');
  });

  it('counts the person\'s own issues in a tracker, and how many are due', () => {
    const line = counted([], [
      issue({ isOverdue: true }), issue({ isDueToday: true }), issue(), issue({ ownerBucket: 'others', isOverdue: true }),
      issue({ source: 'plane', isDueToday: true }),
    ]);
    expect(line('linear')).toBe('3 open issues are assigned to you, 2 are due');
    expect(line('plane')).toBe('1 open issue is assigned to you, 1 is due');
    expect(counted([], [issue(), issue()])('linear')).toBe('2 open issues are assigned to you');
    expect(counted([], [issue({ ownerBucket: 'others' })])('linear')).toBe('No open issues for you now');
  });

  it('does not call a key refused because one project refused it', () => {
    const plane = (summary: string): HealthCheck => ({ ...linkedHealthCheck('plane', 'broken', summary, AT), id: 'connector:plane' });
    expect(counted([], [], [plane('Plane sync failed (OPS issues refused)')])('plane')).toContain('could not read Plane');
    expect(counted([], [], [plane('Plane projects HTTP 401')])('plane')).toBe('refused');
  });

  it('has nothing to say about a tool Dusk reads nothing from', () => {
    expect(counted([])('gmail')).toBeNull();
  });
});

describe('a connected tool in a running app', () => {
  const pulls = (n: number) => Array.from({ length: n }, (_, i) => `https://github.com/acme/app/pull/${i + 1}`);
  const found = (urls: string[]): LinkedHttpResponse => ({
    status: 200, body: { items: urls.map((url) => ({ html_url: url, title: 'Fix the date picker', user: { login: 'dana-reyes' }, updated_at: '2026-12-20T10:00:00Z' })) },
  });

  /** Everything outside is faked: GitHub answers with `github()`, Linear and Plane with `tracker()`. */
  async function start(opts: {
    github?: () => LinkedHttpResponse | Promise<LinkedHttpResponse>; tracker?: (url: string) => Response | Promise<Response>;
    linearKey?: boolean; planeKey?: boolean; settings?: Partial<RuntimeConfig>;
  } = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-tool-intake-'));
    tempDirs.push(root);
    const linearEnvFile = path.join(root, 'linear.env');
    if (opts.linearKey) fs.writeFileSync(linearEnvFile, 'LINEAR_API_KEY=file-linear-key\n');
    const planeEnvFile = path.join(root, 'plane.env');
    if (opts.planeKey) fs.writeFileSync(planeEnvFile, 'PLANE_API_KEY=file-plane-key\n');
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => opts.tracker?.(String(url)) ?? new Response('', { status: 503 })));
    const running = await createApp({
      dbPath: ':memory:', disableTimer: true, webDistDir: path.join(root, 'no-web-build'),
      configOverride: {
        t3EnvironmentId: 'env-test', t3DataDir: root, t3HistoryBin: path.join(root, 'no-t3-history'),
        wattsonDir: '', vaultDir: '', t3WatchEntry: '', linearEnvFile, planeEnvFile,
        linearEnvVar: 'LINEAR_API_KEY', planeBaseUrl: '', planeWorkspaceSlug: '', ...opts.settings,
      },
      connectors: {
        vaultDir: null, masterKey: crypto.randomBytes(32), syncOnConnect: true,
        probeTransport: { probe: async () => ({ status: 200, ok: true, body: '{"data":{"viewer":{"name":"Dana Reyes"}}}' }) },
        setup: {
          ghSignIn: async (): Promise<GhSignIn> => ({ installed: true, login: 'dana-reyes' }),
          readAgentFiles: () => [], computer: () => ({ name: 'Studio', mac: true }),
        },
      },
      linkedAccounts: {
        http: async () => ({ status: 503, body: null }),
        ghApi: async (api) => (api.includes(encodeURIComponent('review-requested')) ? (opts.github?.() ?? found([])) : found([])),
      },
    });
    const list = async (): Promise<ConnectorSetupResponse> => (await running.app.inject({ method: 'GET', url: '/api/connectors/setup' })).json();
    const tool = async (id: string) => (await list()).services.find((s) => s.id === id)!;
    const connectGitHub = async (): Promise<ConnectorSetupService> =>
      (await running.app.inject({ method: 'POST', url: '/api/connectors/github/connect', payload: { method: 'gh_cli' } })).json().service;
    return { ...running, tool, connectGitHub };
  }

  it('is read as soon as it is connected, says so meanwhile, and then says how much waits', async () => {
    let answer!: () => void;
    const waiting = new Promise<void>((resolve) => (answer = resolve));
    const app = await start({ github: async () => { await waiting; return found(pulls(4)); } });
    try {
      expect((await app.connectGitHub()).intake).toEqual({ state: 'reading', line: 'Reading what waits on you…' });
      expect((await app.tool('github')).intake?.state).toBe('reading');
      answer();
      // The connect started this sync. No timer runs here and the test starts none.
      await vi.waitFor(async () => expect((await app.tool('github')).intake?.state).toBe('read'), { timeout: 5000 });
      expect((await app.tool('github')).intake?.line).toBe('4 pull requests wait on you');
      expect(app.store.listCards('open').filter((c) => c.kind === 'linked_item')).toHaveLength(4);
    } finally {
      await app.app.close();
    }
  });

  it('does not count a sync that began before the connect', async () => {
    let letLinear!: () => void;
    const linear = new Promise<void>((resolve) => (letLinear = resolve));
    let letGitHub!: () => void;
    const github = new Promise<void>((resolve) => (letGitHub = resolve));
    const app = await start({
      linearKey: true,
      tracker: async () => { await linear; return new Response('', { status: 503 }); },
      github: async () => { await github; return found(pulls(2)); },
    });
    try {
      const early = app.sync.syncNow(false);
      await app.connectGitHub();
      letLinear();
      await early;
      // That sync is over and read no GitHub, so it says nothing about it.
      expect((await app.tool('github')).intake?.state).toBe('reading');
      letGitHub();
      await vi.waitFor(async () => expect((await app.tool('github')).intake?.line).toBe('2 pull requests wait on you'), { timeout: 5000 });
    } finally {
      await app.app.close();
    }
  });

  it('says that a read failed, with no count, and counts again once one works', async () => {
    let status = 200;
    const app = await start({ github: () => (status === 200 ? found(pulls(3)) : { status, body: null }) });
    try {
      await app.connectGitHub();
      await vi.waitFor(async () => expect((await app.tool('github')).intake?.line).toBe('3 pull requests wait on you'), { timeout: 5000 });
      status = 502;
      await app.sync.syncNow(false);
      expect((await app.tool('github')).intake).toEqual({ state: 'failed', line: 'Dusk could not read GitHub just now. It tries again by itself.' });
      status = 200;
      await app.sync.syncNow(false);
      expect((await app.tool('github')).intake?.line).toBe('3 pull requests wait on you');
      // Refused is not a failed read: the row asks for a new sign-in and shows no count.
      status = 401;
      await app.sync.syncNow(false);
      expect(await app.tool('github')).toMatchObject({ status: 'expired', intake: null });
    } finally {
      await app.app.close();
    }
  });

  it('says that a read failed when no linked account could be read', async () => {
    const app = await start({ github: () => found(pulls(2)) });
    try {
      await app.connectGitHub();
      await vi.waitFor(async () => expect((await app.tool('github')).intake?.state).toBe('read'), { timeout: 5000 });
      app.sync.linkedAccounts!.collect = async () => { throw new Error('the token vault cannot be read'); };
      await app.sync.syncNow(false);
      expect((await app.tool('github')).intake?.state).toBe('failed');
    } finally {
      await app.app.close();
    }
  });

  it('keeps the issues of an account connected over the settings file when its key stops working', async () => {
    let status = 200;
    const app = await start({
      linearKey: true,
      tracker: () => status !== 200 ? new Response('', { status }) : Response.json({ data: {
        viewer: { id: 'v1', name: 'Dana Reyes' },
        myIssues: { nodes: [{
          id: 'app-1', identifier: 'APP-1', title: 'Ship the fix', dueDate: today, priority: 2, url: null, updatedAt: '2026-12-01T00:00:00.000Z',
          state: { name: 'Todo', type: 'unstarted' }, assignee: { id: 'v1', name: 'Dana Reyes' }, team: { id: 't1', key: 'APP', name: 'Platform' }, project: null,
        }], pageInfo: { hasNextPage: false, endCursor: null } },
        teamIssues: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } },
      } }),
    });
    try {
      await app.app.inject({ method: 'POST', url: '/api/connectors/linear/connect', payload: { method: 'api_key', values: { apiKey: 'lin_api_pasted_1234567890' } } });
      await vi.waitFor(async () => expect((await app.tool('linear')).intake?.state).toBe('read'), { timeout: 5000 });
      status = 401;
      await app.sync.syncNow(false);
      expect(await app.tool('linear')).toMatchObject({ status: 'expired', authMode: 'api_key' });
      // The refused key is not sent again. That is not a Disconnect, so what was read stays.
      await app.sync.syncNow(false);
      expect(app.store.listTrackerItems()).toHaveLength(1);
      await app.app.inject({ method: 'POST', url: '/api/connectors/linear/revoke' });
      await vi.waitFor(() => expect(app.store.listTrackerItems()).toHaveLength(0), { timeout: 5000 });
    } finally {
      await app.app.close();
    }
  });

  it('does not call Plane connected when the key has no address or workspace to read', async () => {
    const app = await start({ planeKey: true });
    try {
      expect(await app.tool('plane')).toMatchObject({ status: 'disconnected', methods: ['sign_in', 'api_key'] });
      const res = await app.app.inject({ method: 'POST', url: '/api/connectors/plane/connect', payload: { method: 'settings_file' } });
      expect([res.statusCode, res.json().error]).toEqual([409, expect.stringContaining('needs an address and a workspace')]);
      // Also when an earlier version stored that connection.
      new ConnectorStore(app.store.db).upsertConnector({ id: 'plane', tier: 'tier_b', status: 'connected', authMode: 'settings_file' });
      expect(await app.tool('plane')).toMatchObject({ status: 'disconnected', authMode: null, methods: ['sign_in', 'api_key'] });
    } finally {
      await app.app.close();
    }
  });

  it('counts the issues of the owner of a Plane key, and says what is missing when nobody there fits the settings', async () => {
    const tracker = (url: string) => {
      const { pathname } = new URL(url);
      if (pathname === '/api/v1/users/me/') return Response.json({ id: 'u1' });
      if (pathname.endsWith('/members/')) return Response.json([{ id: 'u1', display_name: 'Dana Reyes', email: 'dana@northwind.example' }]);
      if (pathname.endsWith('/projects/')) return Response.json({ results: [{ id: 'p1', name: 'Operations', identifier: 'OPS' }] });
      if (pathname.endsWith('/states/')) return Response.json({ results: [{ id: 's1', name: 'Todo', group: 'unstarted' }] });
      return Response.json({ results: [{ id: 'i1', sequence_id: 1, name: 'Renew the certificate', state: 's1', assignees: ['u1'] }] });
    };
    const settings = { planeBaseUrl: 'https://plane.example.test', planeWorkspaceSlug: 'team' };
    const lines = async (more: Partial<RuntimeConfig>) => {
      const app = await start({ planeKey: true, tracker, settings: { ...settings, ...more } });
      try {
        await app.sync.syncNow(false);
        return (await app.tool('plane')).intake;
      } finally {
        await app.app.close();
      }
    };
    expect(await lines({})).toEqual({ state: 'read', line: '1 open issue is assigned to you' });
    expect(await lines({ operatorEmail: 'lee@northwind.example' })).toEqual({
      state: 'failed',
      line: `Nobody in Plane has the name or email you set. Put your Plane email into workspaces.json as "operatorEmail", then start ${BRAND.name} again.`,
    });
  });

  it('reads Linear with the key in its settings file, and asks for a new one when Linear refuses it', async () => {
    const node = (id: string, dueDate: string | null) => ({
      id, identifier: id.toUpperCase(), title: 'Ship the fix', dueDate, priority: 2, url: null, updatedAt: '2026-12-01T00:00:00.000Z',
      state: { name: 'Todo', type: 'unstarted' }, assignee: { id: 'v1', name: 'Dana Reyes' }, team: { id: 't1', key: 'APP', name: 'Platform' }, project: null,
    });
    let nodes: unknown[] = [node('app-1', today), node('app-2', null)];
    let status = 200;
    const app = await start({
      linearKey: true,
      tracker: () => status !== 200 ? new Response('', { status }) : Response.json({ data: {
        viewer: { id: 'v1', name: 'Dana Reyes' },
        myIssues: { nodes, pageInfo: { hasNextPage: false, endCursor: null } },
        teamIssues: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } },
      } }),
    });
    try {
      // Nobody pressed Connect: the file is in use from the first sync.
      expect(await app.tool('linear')).toMatchObject({ status: 'connected', authMode: 'settings_file', intake: { state: 'reading' } });
      await app.sync.syncNow(false);
      expect((await app.tool('linear')).intake).toEqual({ state: 'read', line: '2 open issues are assigned to you, 1 is due' });
      // An answer with one odd issue still brought the others, and says so.
      nodes = [...nodes, { title: 'No id' }];
      await app.sync.syncNow(false);
      expect((await app.tool('linear')).intake).toEqual({ state: 'read', line: '2 open issues are assigned to you, 1 is due. 1 open issue could not be read.' });
      status = 503;
      await app.sync.syncNow(false);
      expect((await app.tool('linear')).intake?.state).toBe('failed');
      status = 401;
      await app.sync.syncNow(false);
      expect(await app.tool('linear')).toMatchObject({ status: 'expired', authMode: 'settings_file', intake: null });
    } finally {
      await app.app.close();
    }
  });
});
