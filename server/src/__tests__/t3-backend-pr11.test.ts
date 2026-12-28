import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { signInOf } from '@dusk/shared/t3-sign-ins';
import {
  configureT3Thread, isValidT3Options, readT3Options, startT3Thread,
} from '../actions/t3-dispatch.js';
import * as dispatch from '../actions/t3-dispatch.js';
import * as healthCollector from '../collectors/health.js';
import { collectFromT3, hashReplyText, inferCardKindAndPriority, markOperatorMessages } from '../collectors/t3.js';
import {
  activeRuntimeRequestIds, collectT3RuntimeRequests, unmaskThreadLinksViaCli,
} from '../collectors/t3-runtime-requests.js';
import * as runtimeRequests from '../collectors/t3-runtime-requests.js';
import { loadConfig } from '../config.js';
import { Store } from '../db.js';
import { createApp, isAuthFollowUp } from '../index.js';
import { getProviderCatalog, resolveProviderHomePath } from '../services/provider-catalog.js';
import type { RuntimeConfig, ThreadMessageItem } from '../types.js';
import { withReplyContext } from '../services/reply-context.js';

vi.mock('../collectors/health.js', () => ({
  collectHealthAndUsage: async () => ({ health: [], subscriptions: [], alertCards: [], failedSourcePrefixes: [] }),
  isActionableHealthIssue: () => false,
  isTrackerAuthError: () => false,
}));
vi.mock('../collectors/trackers.js', () => ({
  getTodayPkt: () => '2026-01-01',
  collectLinearTrackers: async () => ({ items: [], error: null }),
  collectPlaneTrackers: async () => ({ items: [], error: null }),
}));
vi.mock('../services/push.js', () => ({
  PushService: class { getPublicKey() { return null; } },
}));

// Exercise the real subprocess, SQL joins and stdin handling without connecting to T3.
const fixtureCli = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const file = name => path.join(__dirname, name);
const args = process.argv.slice(2);
if (args[0] === 'sql') {
  if (fs.existsSync(file('history-error'))) process.exit(2);
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(file('projection.sqlite'), {readOnly: true});
  const rows = db.prepare(args.at(-1)).all();
  db.close();
  process.stdout.write(JSON.stringify(rows.slice(0, Number(args[args.indexOf('--max-rows')+1]))));
  if (rows.length === 0) process.exitCode = 1;
} else {
  const input = args.at(-1) === '-' ? fs.readFileSync(0, 'utf8') : '';
  fs.appendFileSync(file('calls'), JSON.stringify({args, input})+'\\n');
  if (fs.existsSync(file('cli-error'))) process.exit(1);
  if (args[0] === 'mcp' && args[1] === 'url') process.stdout.write('https://example.invalid/mcp\\n');
  else process.stdout.write(args[1] === 'show'
    ? fs.readFileSync(file('show.json'), 'utf8')
    : JSON.stringify({threadId: 'new-thread', messageId: 'echo-id'}));
}
`;

const now = new Date().toISOString();
const earlier = new Date(Date.now() - 60000).toISOString();
const threadId = 'thread-a';
const baseUrl = 'https://example.com/authorize?client_id=app&response_type=code&';
const masked = baseUrl + '[masked:high-entropy]';
const publicUrl = baseUrl + 'code_challenge=example-public-challenge';
let dir: string;
let config: RuntimeConfig;
let projection: DatabaseSync;
let server: Awaited<ReturnType<typeof createApp>> | undefined;

const file = (name: string) => path.join(dir, name);
function json(name: string, data: unknown) {
  fs.writeFileSync(file(name), JSON.stringify(data));
}
function calls(): { args: string[]; input: string }[] {
  if (!fs.existsSync(file('calls'))) return [];
  return fs.readFileSync(file('calls'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
}

async function api() {
  server ??= await createApp({ dbPath: ':memory:', disableTimer: true, configOverride: config, uploadsDir: dir });
  return server;
}

function show(text: string, overrides: Record<string, unknown> = {}) {
  json('show.json', {
    thread: {
      threadId, title: 'Workspace A', createdBy: 'user', archived: false, parentThreadId: null,
      pendingRequestCount: 1, ...overrides,
    },
    messages: [{ role: 'assistant', runId: 'run-a', text }],
    error: null,
  });
}

function thread(id = threadId, payload: Record<string, unknown> = {}, title = 'Workspace A') {
  projection.prepare(`INSERT OR REPLACE INTO orchestration_v2_projection_threads
    VALUES (?, 'project-a', ?, 'slot-a', 'codex', ?, ?, NULL, NULL)`)
    .run(id, title, now, JSON.stringify({ createdBy: 'user', ...payload }));
}

function request(id: string, type: string, status: string, payload: Record<string, unknown>, parent = threadId) {
  projection.prepare('INSERT INTO orchestration_v2_projection_turn_items VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, parent, type, status, earlier, JSON.stringify(payload));
}

function message(id: string, role: string, text: string) {
  projection.prepare('INSERT INTO orchestration_v2_projection_messages VALUES (?, ?, ?, ?, ?)')
    .run(id, threadId, role, now, JSON.stringify({ createdBy: role === 'user' ? 'user' : 'agent', text }));
}

beforeEach(() => {
  // T3 keeps its data in a folder named userdata under its home, the only layout the t3 command can
  // be pointed at. This test's folder is that home, so the command takes no extra flag.
  dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-t3-')), 'userdata');
  fs.mkdirSync(dir);
  vi.stubEnv('T3CODE_HOME', path.dirname(dir));
  vi.stubEnv('COMMAND_INBOX_CONFIG', file('config.json'));
  json('config.json', { t3EnvironmentId: 'local', t3DataDir: dir });
  fs.writeFileSync(file('t3.cjs'), fixtureCli, { mode: 0o700 });
  config = {
    ...loadConfig(), apiToken: null, t3HistoryBin: file('t3.cjs'), t3CliBin: file('t3.cjs'),
    vaultDir: dir, wattsonDir: dir, excludeThreadTitlePatterns: ['^Private$', '^Skip [0-9]+$'],
    metaThreadTitlePatterns: ['^Meta$'],
    workspaces: [{ id: 'a', label: 'Workspace A', threadTitlePatterns: ['Workspace A'],
      commsFilePatterns: [], trackerSources: [] }],
  };
  projection = new DatabaseSync(file('projection.sqlite'));
  projection.exec(`
    CREATE TABLE orchestration_v2_projection_threads (
      thread_id TEXT PRIMARY KEY, project_id TEXT, title TEXT, provider_instance_id TEXT, default_provider TEXT,
      updated_at TEXT, payload_json TEXT, archived_at TEXT, deleted_at TEXT
    );
    CREATE TABLE orchestration_v2_projection_turn_items (
      turn_item_id TEXT PRIMARY KEY, thread_id TEXT, type TEXT, status TEXT, updated_at TEXT, payload_json TEXT
    );
    CREATE TABLE orchestration_v2_projection_messages (
      message_id TEXT, thread_id TEXT, role TEXT, created_at TEXT, payload_json TEXT
    );
    CREATE TABLE projection_projects (
      project_id TEXT, title TEXT, default_model_selection_json TEXT, deleted_at TEXT, archived_at TEXT
    );
    INSERT INTO projection_projects VALUES ('project-a', 'Workspace A', NULL, NULL, NULL);
    CREATE TABLE orchestration_v2_projection_subagents (
      thread_id TEXT, subagent_id TEXT, payload_json TEXT, status TEXT, updated_at TEXT
    );
    CREATE TABLE orchestration_v2_projection_runs (provider_instance_id TEXT, provider TEXT, status TEXT, requested_at TEXT, thread_id TEXT, completed_at TEXT);
  `);
  thread();
});

afterEach(async () => {
  await server?.app.close();
  server = undefined;
  projection.close();
  fs.rmSync(path.dirname(dir), { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('provider catalog', () => {
  const statuses = { listSubscriptions: () => [
    { providerId: 'slot-a', state: 'can_serve' as const },
    { providerId: 'slot-b', state: 'limited' as const },
    { providerId: 'slot-c', state: 'signed_out' as const },
  ] };

  it('projects only public fields, applies per-account preferences and joins subscription status by ID', () => {
    json('settings.json', {
      serverPassword: 'private-fixture',
      providerInstances: {
        'slot-a': { driver: 'codex', displayName: 'Workspace A', accentColor: '#abcdef', enabled: true,
          config: { homePath: '~/private-fixture', binaryPath: 'private-fixture', arbitrary: 'private-fixture',
            customModels: [{ slug: 'custom', name: 'Custom model', extra: 'private-fixture' }] } },
        'slot-b': { driver: 'claudeAgent', displayName: 'Second', enabled: false },
        'slot-c': { driver: 'antigravity', displayName: 'Workspace C' },
        'slot-d': { driver: 'other', displayName: 'D', accentColor: 'private-fixture', config: { customModels: ['a/b'] } },
      },
      providerModelPreferences: { 'slot-a': { hiddenModels: ['hidden'], modelOrder: ['custom', 'not-installed'] } },
    });
    json('model-manifest.json', { manifest: {
      currentModels: { codex: ['one', 'hidden'], claudeAgent: ['two'], antigravity: ['three'] },
      providers: { codex: { models: [{ slug: 'one', name: 'Model One' }, { slug: 'retired' }] } },
    } });
    const result = getProviderCatalog(config, statuses);
    expect(JSON.stringify(result)).not.toContain('private-fixture');
    expect(result.map((row) => row.status)).toEqual(['ok', 'limited', 'signed_out', 'unknown']);
    expect(result[0]).toMatchObject({ providerInstanceId: 'slot-a', displayName: 'Workspace A',
      shortBadge: 'WA', accentColor: '#abcdef', enabled: true });
    expect(result[1]).toMatchObject({ shortBadge: 'SE', enabled: false });
    expect(result[0].models.map((m) => m.label)).toEqual(['Custom model', 'Model One']);
    expect(result[3].models).toEqual([{ id: 'a/b', label: 'a/b', options: [] }]);
    const options = result.slice(0, 3).map((p) => p.models[0].options[0]);
    expect(options.map(({ id, label, defaultValue, values }) => [id, label, defaultValue, values.map((v) => v.value)])).toEqual([
      ['reasoningEffort', 'Reasoning Effort', 'high', ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']],
      ['effort', 'Effort', 'medium', ['low', 'medium', 'high', 'xhigh', 'max', 'ultrathink']],
      ['thought_level', 'Thinking Level', 'medium', ['low', 'medium', 'high', 'xhigh']],
    ]);
    expect(options[2].values.at(-1)).toEqual({ value: 'xhigh', label: 'Extra' });
  });

  it('reads both files afresh, handles absent and invalid JSON and never sends runner paths', async () => {
    const { app } = await api();
    const get = () => app.inject({ method: 'GET', url: '/api/providers/catalog' });
    expect((await get()).json()).toEqual({ ok: true, providers: [], profile: 'local' });
    fs.writeFileSync(file('settings.json'), '{"serverPassword":"private-fixture"');
    expect((await get()).json().providers).toEqual([]);
    json('settings.json', { providerInstances: {
      codex: { driver: 'codex', config: { binaryPath: '~/private-fixture' } },
    } });
    fs.writeFileSync(file('model-manifest.json'), '{');
    const first = await get();
    expect(first.headers['cache-control']).toContain('no-store');
    expect(first.body).not.toContain('private-fixture');
    expect(first.json().providers[0].models.length).toBeGreaterThan(0);
    json('model-manifest.json', { providers: { codex: { models: ['model-a'] } } });
    expect((await get()).json().providers[0].models[0].id).toBe('model-a');
  });

  it('selects only the requested home, expands tilde, honors shadow profiles and fails closed on traversal', () => {
    fs.symlinkSync(os.tmpdir(), file('escape'));
    json('settings.json', { providerInstances: {
      'slot-a': { driver: 'claudeAgent', config: { homePath: '~/profile-a', binaryPath: '~/bin/cli' } },
      'slot-b': { driver: 'codex', config: { homePath: file('shared'), shadowHomePath: file('account') } },
      'slot-c': { driver: 'antigravity' },
      codex: { driver: 'codex' },
      disabled: { driver: 'codex', enabled: false, config: { homePath: file('disabled') } },
      traversal: { driver: 'codex', config: { homePath: '~/profile/../outside' } },
      absolute: { driver: 'codex', config: { homePath: path.parse(dir).root } },
      relative: { driver: 'codex', config: { homePath: 'profiles/relative' } },
      symlink: { driver: 'codex', config: { homePath: file('escape/new') } },
      unsafe: { driver: 'codex', config: { homePath: file('a'), binaryPath: '~/../cli' } },
      unnamed: { driver: 'codex' },
    } });
    const home = (id: string) => resolveProviderHomePath(config, id);
    expect(home('slot-a')).toEqual({ driver: 'claudeAgent', homePath: path.join(os.homedir(), 'profile-a'),
      namedHome: path.join(os.homedir(), 'profile-a'), binaryPath: path.join(os.homedir(), 'bin/cli'), variables: {} });
    expect(home('slot-b')).toEqual({ driver: 'codex', homePath: file('account'), namedHome: file('account'), binaryPath: 'codex', variables: {} });
    expect(home('slot-c')).toMatchObject({ homePath: expect.stringMatching(/\/providers\/antigravity\/[0-9a-f]{64}$/) });
    // One that names no folder has the usual one, whatever its ID.
    for (const id of ['codex', 'unnamed']) expect(home(id)).toMatchObject({ homePath: path.join(os.homedir(), '.codex'), namedHome: null });
    const reasons = Object.fromEntries(['none', '../bad', 'disabled', 'traversal', 'absolute', 'relative', 'symlink', 'unsafe'].map((id) => [id, home(id)]));
    const unclear = { reason: "T3's settings do not say how it starts.", advice: expect.any(String) };
    const outside = { reason: 'Its folder has to be inside your home folder.', advice: expect.any(String) };
    expect(reasons).toEqual({
      none: unclear, '../bad': unclear, disabled: { reason: 'It is turned off in T3.', advice: 'Turn it on there.' },
      traversal: outside, absolute: outside, relative: outside, symlink: outside,
      unsafe: { reason: 'Its Binary path in T3 is no full path.', advice: expect.any(String) },
    });
  });
});

describe('T3 options', () => {
  it('passes repeated flags before positional launch arguments and keeps message text on stdin', async () => {
    const options = { reasoningEffort: 'xhigh', other_setting: 'value-2' };
    const flags = ['--option', 'reasoningEffort=xhigh', '--option', 'other_setting=value-2'];
    const selection = ['--provider', 'slot-a', '--model', 'model-a'];
    expect((await configureT3Thread(config, threadId, 'slot-a', 'model-a', options)).ok).toBe(true);
    expect((await startT3Thread(config, { projectId: 'project-a', message: 'Work here', providerInstanceId: 'slot-a',
      model: 'model-a', options, title: 'Work' })).threadId).toBe('new-thread');
    expect(calls()).toEqual([
      { args: ['thread', 'configure', '--json', threadId, ...selection, ...flags], input: '' },
      { args: ['thread', 'start', '--json', '--title=Work', ...selection, ...flags, 'project-a', '-'], input: 'Work here' },
    ]);
  });

  it('rejects flags, unsafe keys, nested values and option-only launches before running a CLI', async () => {
    const malformed = [
      null, [], 'high', { effort: true }, { effort: ['high'] }, { '--flag': 'yes' }, { a: 'high\n' },
      { x: '-v' }, { 'a=b': 'c' }, { x: 'a b' }, { x: 'a=b' }, { x: '$(id)' }, { x: '../a' },
      { constructor: 'one' }, JSON.parse('{"__proto__":"bad"}'), { prototype: 'no' },
      { a: 'a'.repeat(65) }, Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`a${i}`, 'v'])),
    ];
    for (const value of malformed) {
      expect(isValidT3Options(value)).toBe(false);
      const result = await configureT3Thread(config, threadId, 'slot-a', 'model-a', value);
      expect(result.ok).toBe(false);
    }
    expect((await startT3Thread(config, { projectId: 'project-a', message: 'Start', options: { effort: 'high' } })).ok).toBe(false);
    expect(calls()).toEqual([]);
  });

  it('validates both HTTP paths, returns configured options before sync and clears stale settings', async () => {
    thread(threadId, { pinned: true, modelSelection: { model: 'model-a', options: [{ id: 'effort', value: 'low' }] } });
    const { app, store, sync } = await api();
    const collected = await collectFromT3(config);
    expect(collected.t3Error).toBeNull();
    expect(collected.workstreams[0].activeOptions).toEqual({ effort: 'low' });
    store.replaceWorkstreams(collected.workstreams);
    const configure = `/api/threads/${threadId}/configure`;
    const start = '/api/threads/start';
    const body = { provider: 'slot-a', model: 'model-a', projectId: 'project-a', message: 'Go', skipSync: true };
    for (const url of [start, configure]) {
      expect((await app.inject({ method: 'POST', url, payload: { ...body, options: { effort: 'oops=bad' } } })).statusCode).toBe(400);
    }
    expect((await app.inject({ method: 'POST', url: start, payload: { projectId: 'project-a', message: 'Go',
      options: { effort: 'high' } } })).statusCode).toBe(400);
    expect(calls()).toEqual([]);
    const options = { reasoningEffort: 'ultra' };
    const changed = await app.inject({ method: 'POST', url: configure, payload: { ...body, options } });
    expect(changed.json().snapshot.workstreams[0].activeOptions).toEqual(options);
    expect(store.listWorkstreams()[0].activeOptions).toEqual(options);
    await app.inject({ method: 'POST', url: configure, payload: body });
    expect(store.listWorkstreams()[0].activeOptions).toBeUndefined();
    vi.spyOn(sync, 'syncNow').mockResolvedValue(sync.buildSnapshot());
    const started = await app.inject({ method: 'POST', url: start, payload: { ...body, options } });
    expect(started.json().threadId).toBe('new-thread');
    expect(calls().map(({ args }) => args.includes('reasoningEffort=ultra'))).toEqual([true, false, true]);
  });

  it('normalizes array and object selections without inheriting keys and migrates an existing store', async () => {
    expect(readT3Options([{ id: 'effort', value: 'max' }, null, { id: 'other', value: false }])).toEqual({ effort: 'max' });
    expect(readT3Options({ effort: 'max', constructor: 'unsafe' })).toEqual({ effort: 'max' });
    expect(readT3Options(null)).toBeUndefined();
    const options = { thought_level: 'xhigh' };
    thread(threadId, { pinned: true, modelSelection: { model: 'model-b', options } });
    const result = await collectFromT3(config);
    expect(result.workstreams[0].activeOptions).toEqual(options);
    const dbPath = file('old.sqlite');
    const old = new Store(dbPath);
    old.db.exec('ALTER TABLE workstreams DROP COLUMN active_options_json');
    old.close();
    const migrated = new Store(dbPath);
    migrated.replaceWorkstreams(result.workstreams);
    expect(migrated.listWorkstreams()[0].activeOptions).toEqual(options);
    migrated.close();
  });
});

describe('live thread state', () => {
  function run(id: string, status: string, completedAt: string | null = null) {
    projection.prepare(`INSERT INTO orchestration_v2_projection_runs
      (thread_id, status, requested_at, completed_at) VALUES (?, ?, ?, ?)`).run(id, status, earlier, completedAt);
  }

  it('filters settled roots before importing messages, workstreams and native requests', async () => {
    thread(threadId, { settledAt: now });
    message('ask', 'assistant', 'NEEDS YOU\nNeeds operator: Pick a colour.\nDefault: Wait.');
    thread('override', { settledOverride: 'settled', settledAt: earlier, unsettledAt: now });
    thread('closed', { settledAt: now, unsettledAt: earlier });
    thread('reopened', { settledAt: earlier, unsettledAt: now });
    thread('equal', { settledAt: now, unsettledAt: now });
    thread('child', { parentThreadId: 'reopened' });
    thread('auto', { createdBy: 'agent' });
    for (const id of [threadId, 'override', 'closed', 'reopened', 'equal', 'child', 'auto']) {
      run(id, 'running');
      request('request-' + id, 'approval_request', 'pending', { prompt: 'Allow access' }, id);
    }
    const collected = await collectFromT3(config);
    expect(collected.t3Error).toBeNull();
    expect(collected.workstreams.map((w) => w.threadId).sort()).toEqual(['equal', 'reopened']);
    expect(collected.cards).toEqual([]);
    const runtime = await collectT3RuntimeRequests(config);
    expect(runtime.error).toBeNull();
    // In an agent's own thread T3 waits for a person too.
    expect(runtime.activeRuntimeRequestIds).toEqual(new Set(['request-reopened', 'request-equal', 'request-auto']));
  });

  it('closes cached asks and snoozed requests on settlement, then honors reopening', async () => {
    message('ask', 'assistant', 'NEEDS YOU\nNeeds operator: Choose a theme.\nDefault: Wait.');
    request('pending', 'user_input_request', 'waiting', { questions: ['Choose a colour.'] });
    const { store, sync } = await api();
    const first = await sync.syncNow(false);
    expect(first.workstreams).toMatchObject([{ status: 'needs_you', blockedOnMeCount: 2 }]);
    const native = first.cards.find((card) => card.metadata.t3RuntimeRequest)!;
    store.updateCardStatus(native.id, 'snoozed', { snoozedUntil: new Date(Date.now() + 60000).toISOString() });
    thread(threadId, { settledOverride: 'settled' });
    const settled = await sync.syncNow(false);
    expect(settled.workstreams).toEqual([]);
    expect(settled.counts.needsYou).toBe(0);
    for (const card of first.cards) {
      expect(store.getCardById(card.id)).toMatchObject({
        status: 'done', snoozedUntil: null, resolutionNote: 'settled_in_t3', resolutionReason: 'settled_in_t3',
      });
    }
    thread(threadId, { settledAt: earlier, unsettledAt: now });
    const reopened = await sync.syncNow(false);
    expect(reopened.workstreams).toMatchObject([{ status: 'needs_you', blockedOnMeCount: 2 }]);
  }, 15000);

  it('keeps quiet roots in All and only counts unfinished running and starting runs', async () => {
    message('stale', 'assistant', 'RUNNING\nNeeds operator: none\nDefault: none');
    run(threadId, 'running', now);
    projection.prepare('INSERT INTO orchestration_v2_projection_subagents VALUES (?, ?, ?, ?, ?)')
      .run(threadId, 'worker', '{}', 'running', now);
    for (const status of ['running', 'starting', 'queued', 'failed']) {
      thread(status);
      run(status, status);
    }
    thread('quiet');
    projection.exec("UPDATE orchestration_v2_projection_threads SET updated_at = '2020-01-01' WHERE thread_id = 'quiet'");
    thread('blocked');
    run('blocked', 'running');
    request('live', 'approval_request', 'waiting', { prompt: 'Approve access' }, 'blocked');
    const { store, sync } = await api();
    const snapshot = await sync.syncNow(false);
    expect(snapshot.workstreams).toHaveLength(7);
    expect(snapshot.workstreams.filter((w) => w.status === 'running').map((w) => w.threadId).sort())
      .toEqual(['running', 'starting']);
    expect(snapshot.workstreams.find((w) => w.threadId === threadId))
      .toMatchObject({ status: 'idle', hasActiveRun: false, runningSummary: [], runningWorkersCount: 0 });
    expect(snapshot.workstreams.find((w) => w.threadId === 'blocked'))
      .toMatchObject({ status: 'needs_you', hasActiveRun: true });
    store.updateCardStatus(snapshot.cards[0].id, 'done');
    store.reconcileWorkstreamsFromOpenCards();
    expect(store.listWorkstreams().find((w) => w.threadId === 'blocked')?.status).toBe('running');
  });
});

describe('POST /api/threads/:threadId/settle', () => {
  async function settle(id = threadId) {
    return (await api()).app.inject({ method: 'POST', url: '/api/threads/' + encodeURIComponent(id) + '/settle' });
  }
  const init = () => Response.json({ jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-06-18' } });
  const ready = () => new Response(null, { status: 202 });

  it('organizes the thread through a negotiated MCP session and returns the pruned snapshot', async () => {
    request('current', 'approval_request', 'pending', { prompt: 'Allow changes' });
    thread('untouched');
    const { store, sync } = await api();
    const before = await sync.syncNow(false);
    const response = init();
    response.headers.set('Mcp-Session-Id', 'fixture-session');
    const rpc = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(response)
      .mockResolvedValueOnce(ready())
      .mockResolvedValueOnce(new Response(
        'event: message\r\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\r\n\r\n' +
        'data: {"jsonrpc":"2.0","id":2,"result":{"structuredContent":{"threadId":"thread-a","settled":true},"isError":false}}\n\n',
        { headers: { 'Content-Type': 'text/event-stream' } }
      ))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const result = await settle();
    expect(result.statusCode).toBe(200);
    expect(calls().map((c) => c.args)).toEqual([['mcp', 'url']]);
    expect(rpc.mock.calls.map(([url]) => String(url))).toEqual(Array(4).fill('https://example.invalid/mcp'));
    expect(rpc.mock.calls.slice(0, 3).map(([, req]) => JSON.parse(String(req?.body)))).toMatchObject([
      { jsonrpc: '2.0', id: 1, method: 'initialize' },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/call',
        params: { name: 't3_thread_organize', arguments: { threadId, action: 'settle' } } },
    ]);
    expect(rpc.mock.calls[2][1]).toMatchObject({
      redirect: 'error', method: 'POST', signal: expect.any(AbortSignal),
      headers: { 'Mcp-Session-Id': 'fixture-session', 'MCP-Protocol-Version': '2025-06-18' },
    });
    expect(rpc.mock.calls[3][1]?.method).toBe('DELETE');
    expect(result.json().snapshot.workstreams).toMatchObject([{ threadId: 'untouched' }]);
    expect(result.json().snapshot.counts.needsYou).toBe(0);
    expect(store.getCardById(before.cards[0].id)).toMatchObject({ status: 'done', resolutionNote: 'settled_in_t3' });
    expect(store.listRecentAudit(1)[0]).toMatchObject({ action: 'settle_thread', targetId: threadId });
  });

  it('does not let an older sync resurrect a settlement confirmed by a stateless MCP server', async () => {
    request('in-flight', 'approval_request', 'pending', { prompt: 'Allow changes' });
    message('ask', 'assistant', 'NEEDS YOU\nNeeds operator: Pick a layout.\nDefault: Wait.');
    const { store, sync } = await api();
    await sync.syncNow(false);
    const read = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    vi.spyOn(healthCollector, 'collectHealthAndUsage').mockImplementationOnce(async () => {
      read.resolve();
      await resume.promise;
      return { health: [], subscriptions: [], alertCards: [], failedSourcePrefixes: [] };
    });
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(init())
      .mockResolvedValueOnce(ready())
      .mockResolvedValueOnce(Response.json({ jsonrpc: '2.0', id: 2,
        result: { content: [{ type: 'text', text: JSON.stringify({ threadId, settled: true }) }] } }));
    const pass = sync.syncNow(false);
    await read.promise;
    try {
      expect((await settle()).statusCode).toBe(200);
    } finally {
      resume.resolve();
    }
    const refreshed = await pass;
    expect(refreshed.workstreams).toEqual([]);
    expect(store.listCards('open')).toEqual([]);
    expect(store.listCards('done').map((card) => card.resolutionNote)).toEqual(['settled_in_t3', 'settled_in_t3']);
  });

  it('rejects invalid or excluded threads, unavailable policy and read-only storage before dispatch', async () => {
    const { store } = await api();
    thread('excluded', {}, 'Private');
    expect((await settle('bad id')).statusCode).toBe(400);
    expect((await settle('excluded')).statusCode).toBe(403);
    vi.spyOn(store, 'assertWritable').mockImplementationOnce(() => { throw new Error('read-only'); });
    expect((await settle()).statusCode).toBe(503);
    fs.writeFileSync(file('history-error'), '');
    expect((await settle()).statusCode).toBe(503);
    expect(calls()).toEqual([]);
  });

  it('locks a pending settlement by thread and releases the lock on failure', async () => {
    thread('another');
    const { store, sync } = await api();
    await sync.syncNow(false);
    const pending = Promise.withResolvers<{ ok: false; error: string }>();
    const started = Promise.withResolvers<void>();
    const tool = vi.spyOn(dispatch, 'settleT3Thread').mockImplementationOnce(() => {
      started.resolve();
      return pending.promise;
    }).mockResolvedValue({ ok: true });
    const first = settle();
    await started.promise;
    try {
      expect((await settle()).statusCode).toBe(409);
      expect((await settle('another')).statusCode).toBe(200);
      expect(tool).toHaveBeenCalledTimes(2);
    } finally {
      pending.resolve({ ok: false, error: 'Temporary failure' });
    }
    expect((await first).statusCode).toBe(502);
    expect(store.listWorkstreams().map((w) => w.threadId)).toEqual([threadId]);
    expect((await settle()).statusCode).toBe(200);
  });

  it('reports an MCP timeout without changing local state', async () => {
    const { store, sync } = await api();
    await sync.syncNow(false);
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(init()).mockResolvedValueOnce(ready())
      .mockRejectedValueOnce(new DOMException('fixture timeout', 'TimeoutError'));
    const result = await settle();
    expect(result.statusCode).toBe(504);
    expect(result.json().error).toContain('timed out');
    expect(store.listWorkstreams()).toHaveLength(1);
  });

  it('leaves the local row and ask intact on discovery, HTTP, protocol or tool errors', async () => {
    request('current', 'approval_request', 'pending', { prompt: 'Allow changes' });
    const { store, sync } = await api();
    await sync.syncNow(false);
    const rpc = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected request'));
    fs.writeFileSync(file('cli-error'), '');
    expect((await settle()).statusCode).toBe(502);
    expect(rpc).not.toHaveBeenCalled();
    fs.unlinkSync(file('cli-error'));
    for (const response of [
      new Response('fixture detail', { status: 503 }),
      Response.json({ jsonrpc: '2.0', id: 2, error: { code: -1, message: 'fixture detail' } }),
      Response.json({ jsonrpc: '2.0', id: 2, result: { isError: true, content: [] } }),
      Response.json({ jsonrpc: '2.0', id: 2, result: { content: [], structuredContent: { ok: false } } }),
      Response.json({ jsonrpc: '2.0', id: 3, result: { content: [] } }),
      ...[
        {}, { content: [] }, { structuredContent: {} },
        { structuredContent: { threadId: 'other', settled: true } },
        { structuredContent: { ok: true, settled: false } },
        { content: [{ type: 'text', text: 'not JSON' }] },
        ...[{ ok: false }, { settled: false }, { isError: true }, { error: 'Denied' },
          { threadId: 'other', settled: true }].map((body) => ({
          structuredContent: { settled: true }, content: [{ type: 'text', text: JSON.stringify(body) }],
        })),
      ].map((result) => Response.json({ jsonrpc: '2.0', id: 2, result })),
    ]) {
      rpc.mockResolvedValueOnce(init()).mockResolvedValueOnce(ready()).mockResolvedValueOnce(response);
      const result = await settle();
      expect(result.statusCode).toBe(502);
      expect(result.body).not.toContain('fixture detail');
      expect(result.body).not.toContain('example.invalid');
      expect(store.listWorkstreams()).toHaveLength(1);
      expect(store.listCards('open')).toHaveLength(1);
    }
  });
});

describe('runtime requests', () => {
  it('collects only from active threads at the top, applies both title policies and maps all three payloads', async () => {
    thread('child', { parentThreadId: threadId });
    thread('fork', { lineage: { parentThreadId: threadId } });
    thread('reserved', {}, 'Private');
    thread('regex', {}, 'Skip 42');
    thread('meta', {}, 'Meta');
    for (const id of ['archived', 'deleted', 'thread:subagent:a', 'thread:delegated-task:a']) thread(id);
    projection.exec(`UPDATE orchestration_v2_projection_threads SET archived_at = 'earlier' WHERE thread_id = 'archived';
      UPDATE orchestration_v2_projection_threads SET deleted_at = 'earlier' WHERE thread_id = 'deleted';`);
    for (const id of ['child', 'fork', 'reserved', 'regex', 'meta', 'archived', 'deleted', 'missing',
      'thread:subagent:a', 'thread:delegated-task:a']) {
      request('reject-' + id, 'secret_request', 'waiting', { url: masked }, id);
    }
    request('previous', 'secret_request', 'completed', {});
    request('cancelled', 'approval_request', 'cancelled', {});
    request('ordinary', 'tool_call', 'pending', {});
    request('first', 'secret_request', 'waiting', {
      reason: 'Enter ABCD-EFGH to sign in.', url: 'https://example.com/device', label: 'Sign in',
      placeholder: 'Use the sign-in form', value: 'private-fixture', fields: [{ name: 'token', label: 'Token', value: 'private-fixture' }],
    });
    request('second', 'user_input_request', 'pending', { questions: [
      { id: 'q1', question: 'Choose a color', header: 'Color', multiSelect: true,
        options: [{ label: 'Blue', description: 'Cool' }, { label: 'Red' }], initialAnswer: 'private-fixture' },
      { id: 'q2', question: 'Choose a size', options: ['Small'] },
    ] });
    request('third', 'approval_request', 'in_progress', { prompt: 'Allow access', reason: 'Read a file', requestKind: 'read' });

    const result = await collectT3RuntimeRequests(config);
    expect(result.error).toBeNull();
    expect(result.activeRuntimeRequestIds).toEqual(new Set(['first', 'second', 'third']));
    expect(activeRuntimeRequestIds(result.cards)).toEqual(result.activeRuntimeRequestIds);
    expect(calls()).toEqual([]);
    expect(JSON.stringify(result.cards)).not.toContain('private-fixture');
    const [first, second, third] = result.cards;
    expect(first).toMatchObject({
      kind: 'auth_grant', priority: 'urgent', workspace: 'a', title: 'Workspace A: Sign in',
      summary: 'Sign in', body: 'Sign in',
      metadata: {
        t3RuntimeRequest: { type: 'secret_request', turnItemId: 'first', label: 'Sign in', status: 'waiting' },
        t3SignIn: { id: 'first', kind: 'secret', label: 'Sign in', words: {
          reason: 'Enter ABCD-EFGH to sign in.', url: 'https://example.com/device', code: 'ABCD-EFGH',
          fields: [{ name: 'token', label: 'Token', placeholder: null, isHidden: true, isOptional: false }], isWhole: true,
        } },
      },
    });
    expect(second).toMatchObject({
      kind: 'decision', priority: 'high', reversibleDefault: false,
      items: [
        { itemNumber: 1, ask: 'Choose a color', context: 'Color\nBlue - Cool\nRed', hasDefault: false },
        { itemNumber: 2, ask: 'Choose a size', context: 'Small', reversible: false },
      ],
      metadata: { t3RuntimeRequest: { type: 'user_input_request', status: 'pending' } },
    });
    // What the agent wants stays in T3, and a kind that T3 did not have before says no more than that it waits.
    expect(third).toMatchObject({ kind: 'auth_grant', priority: 'high', summary: 'Waits for your approval in T3', body: 'Waits for your approval in T3',
      metadata: { t3RuntimeRequest: { type: 'approval_request', requestKind: 'read', status: 'in_progress' } } });
    expect(JSON.stringify(third)).not.toMatch(/Allow access|Read a file/);
  });

  it('paginates independently of recent workstreams and handles missing question fields', async () => {
    projection.exec("UPDATE orchestration_v2_projection_threads SET updated_at = '2020-01-01'");
    for (let i = 0; i < 405; i++) request('ask-' + i, 'user_input_request', 'waiting', { questions: [null, {}] });
    const result = await collectT3RuntimeRequests(config);
    expect(result.activeRuntimeRequestIds.size).toBe(405);
    expect(result.cards[0].items).toEqual([]);
    expect(result.cards[0].summary).toBe('The agent asks something in T3');
    // Reading 405 requests takes 4 to 7 seconds on a busy host, past the default limit.
  }, 20_000);

  it('keeps the earliest deadline of a question, and gives an approval none, whatever its agent wrote', async () => {
    request('decision', 'user_input_request', 'waiting', {
      questions: ['Pick a date by 2099-01-04.', 'Pick a time by 2099-01-03 at 10:00 UTC.'],
    });
    request('approval', 'approval_request', 'pending', { prompt: 'Approve immediately.' });
    const { cards } = await collectT3RuntimeRequests(config);
    expect(cards.find((card) => card.kind === 'decision')).toMatchObject({
      dueAt: '2099-01-03T10:00:00.000Z', defaultDeadlinePkt: '2099-01-03 10:00 UTC',
    });
    expect(cards.find((card) => card.kind === 'auth_grant')).toMatchObject({ dueAt: null, defaultDeadlinePkt: null, recommendedDefault: null });
  });

  it('keeps equal prompts separate, ignores generic reply inference and closes only confirmed terminal or removed requests', async () => {
    request('a', 'approval_request', 'pending', { prompt: 'Allow access' });
    request('b', 'approval_request', 'pending', { prompt: 'Allow access' });
    request('c', 'secret_request', 'waiting', { label: 'Sign in' });
    request('d', 'user_input_request', 'waiting', { questions: [{ question: 'None' }] });
    const { store, sync } = await api();
    const first = await sync.syncNow(false);
    expect(first.cards).toHaveLength(4);
    expect(first.workstreams[0].blockedOnMeCount).toBe(4);
    const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((id) =>
      first.cards.find((card) => card.fingerprint === 't3-request:' + id)!);
    store.resolveAnsweredT3Cards(new Map([[threadId, now]]), new Map([[threadId, now]]));
    store.resolveNoOpOpenT3Cards(() => true);
    expect(store.listCards('open')).toHaveLength(4);
    store.updateCardStatus(b.id, 'snoozed', { snoozedUntil: new Date(Date.now() + 86400000).toISOString() });
    store.updateCardStatus(d.id, 'done', { resolutionNote: 'manual' });
    projection.exec(`UPDATE orchestration_v2_projection_turn_items SET status = 'completed' WHERE turn_item_id = 'a';
      UPDATE orchestration_v2_projection_turn_items SET status = 'cancelled' WHERE turn_item_id = 'b';
      DELETE FROM orchestration_v2_projection_turn_items WHERE turn_item_id = 'c';
      UPDATE orchestration_v2_projection_turn_items SET updated_at = '2099-01-01' WHERE turn_item_id = 'd'`);
    await sync.syncNow(false);
    expect(store.getCardById(a.id)).toMatchObject({ status: 'done', resolutionNote: 't3_request_completed' });
    // Declined by a person or stopped with its run: T3's entry says the same of both.
    expect(store.getCardById(b.id)).toMatchObject({ status: 'done', snoozedUntil: null, resolutionNote: 't3_request_completed' });
    // One read that misses a row may be a database rebuilt for a moment, so the card stays open.
    expect(store.getCardById(c.id)?.status).toBe('open');
    // A second read in a row that misses it closes the card, as a revert leaves it.
    const next = await sync.syncNow(false);
    expect(store.getCardById(c.id)).toMatchObject({ status: 'done', resolutionNote: 't3_request_removed' });
    expect(store.getCardById(d.id)).toMatchObject({ status: 'done', resolutionNote: 'manual' });
    expect(next.workstreams[0].blockedOnMeCount).toBe(0);
    expect(next.cards).toHaveLength(4);
  }, 15000);

  it('keeps recovered links and codes out of storage, push candidates and archived snapshots', async () => {
    request('login', 'secret_request', 'waiting', { label: 'Log in', reason: `Use ABCD-EFGH at ${masked}.`, url: masked });
    show('Go to ' + publicUrl);
    const { store, sync } = await api();
    const first = await sync.syncNow(false);
    expect(signInOf(first.cards[0])?.words).toMatchObject({ reason: `Use ABCD-EFGH at ${publicUrl}.`, url: publicUrl, code: 'ABCD-EFGH', isWhole: true });
    const saved = JSON.stringify(store.listCards());
    expect(saved).not.toContain(publicUrl);
    expect(saved).not.toContain('ABCD-EFGH');
    // A busy computer had no time to read the requests, which says nothing about them.
    vi.spyOn(runtimeRequests, 'collectT3RuntimeRequests').mockResolvedValueOnce({
      cards: [], activeRuntimeRequestIds: new Set(), error: 'Out of time', late: true,
    });
    expect(signInOf((await sync.syncNow(false)).cards[0])?.words).toMatchObject({ url: publicUrl, code: 'ABCD-EFGH' });
    fs.writeFileSync(file('history-error'), '');
    const failed = await sync.syncNow(false);
    expect(failed.cards.find((card) => card.id === first.cards[0].id)?.status).toBe('open');
    expect(JSON.stringify(failed)).not.toContain(publicUrl);
    fs.unlinkSync(file('history-error'));
    projection.exec("UPDATE orchestration_v2_projection_turn_items SET status = 'completed'");
    const completed = await sync.syncNow(false);
    expect(store.getCardById(first.cards[0].id)?.status).toBe('done');
    expect(JSON.stringify(completed)).not.toContain(publicUrl);
  }, 15000);
});

describe('public link recovery', () => {
  it('refuses sign-in URLs from other runs and avoids the CLI for a filtered root', async () => {
    show(publicUrl);
    request('old', 'secret_request', 'waiting', { runId: 'run-a', url: masked });
    request('current', 'secret_request', 'waiting', { runId: 'run-b', url: masked });
    const requests = await collectT3RuntimeRequests(config);
    const words = (id: string) => signInOf(requests.cards.find((card) => card.fingerprint === 't3-request:' + id)!)?.words;
    expect(words('old')).toMatchObject({ url: publicUrl, isWhole: true });
    // Parts of this link are missing, so it would lead nowhere.
    expect(words('current')).toMatchObject({ url: null, isWhole: false });
    thread(threadId, {}, 'Private');
    expect(await unmaskThreadLinksViaCli(config, threadId, masked)).toBe(masked);
    expect(calls()).toHaveLength(1);
  });

  it('matches several redacted query fields without changing visible parameters or URL encoding', async () => {
    const prefix = 'https://example.com/authorize?response_type=code&';
    const suffix = '&scopes=service%3Aaccess&code_challenge_method=S256&';
    const url = prefix + 'client_id=public-app&state=example-state' + suffix + 'code_challenge=example-challenge';
    const marker = '[masked:high-entropy]';
    const input = prefix + marker + '&' + marker + suffix + marker;
    show(url);
    expect(await unmaskThreadLinksViaCli(config, threadId, input)).toBe(url);
    const changed = input.replace('service', 'different');
    expect(await unmaskThreadLinksViaCli(config, threadId, changed)).toBe(changed);
  });

  it('uses one show per page and leaves other text, masks and user messages untouched', async () => {
    show(`Private fixture. [Continue](${publicUrl}).`);
    message('msg-a', 'assistant', `[Continue](${masked}). [masked:secret-value]`);
    message('msg-b', 'assistant', baseUrl + 'code_challenge=[masked:high-entropy]');
    message('msg-c', 'user', masked);
    const { app } = await api();
    const url = `/api/threads/${threadId}/messages`;
    const page = await app.inject({ method: 'GET', url });
    expect(page.statusCode).toBe(200);
    expect(page.body).not.toContain('Private fixture');
    expect(page.json().messages).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'msg-a', text: `[Continue](${publicUrl}). [masked:secret-value]` }),
      expect.objectContaining({ id: 'msg-b', text: publicUrl }),
      expect.objectContaining({ id: 'msg-c', text: masked }),
    ]));
    expect(calls().map((entry) => entry.args)).toEqual([['thread', 'show', '--json', '--messages', '50', threadId]]);
    expect((await app.inject({ method: 'GET', url: url + '/msg-b' })).json().message.text).toBe(publicUrl);
    fs.writeFileSync(file('history-error'), '');
    expect((await app.inject({ method: 'GET', url })).statusCode).toBe(503);
    config.excludeThreadTitlePatterns.length = 0;
    expect((await app.inject({ method: 'GET', url })).statusCode).toBe(502);
    expect(calls()).toHaveLength(2);
  });

  it('rejects ambiguous matches and URLs carrying credentials, unrelated fields or fragments', async () => {
    for (const text of [
      publicUrl + ' ' + baseUrl + 'code_challenge=different',
      baseUrl + 'access_token=private-fixture', baseUrl + 'code=private-fixture',
      baseUrl + 'code_verifier=private-fixture', baseUrl + 'state=visible#access_token=private-fixture',
      baseUrl + 'client_id=another', baseUrl + 'redirect_uri=private-fixture',
      publicUrl.replace('example.com', 'other.example.com'),
    ]) {
      show(text);
      expect(await unmaskThreadLinksViaCli(config, threadId, masked)).toBe(masked);
    }
    const ordinary = 'https://example.com/download?state=[masked:high-entropy]';
    show('https://example.com/download?state=private-fixture');
    expect(await unmaskThreadLinksViaCli(config, threadId, ordinary)).toBe(ordinary);
  });

  it('requires the same eligible thread and fails closed when the CLI only reports a pending count', async () => {
    expect(await unmaskThreadLinksViaCli(config, '--help', masked)).toBe(masked);
    expect(await unmaskThreadLinksViaCli(config, threadId, '[masked:high-entropy]')).toBe('[masked:high-entropy]');
    expect(calls()).toHaveLength(0);
    for (const overrides of [{ threadId: 'different' }, { archived: true }, { parentThreadId: 'parent' },
      { title: 'Private' }, { title: 'Meta' }]) {
      show(publicUrl, overrides);
      expect(await unmaskThreadLinksViaCli(config, threadId, masked)).toBe(masked);
    }
    show('Follow the instruction in the sign-in card.');
    expect(await unmaskThreadLinksViaCli(config, threadId, masked)).toBe(masked);
    fs.writeFileSync(file('cli-error'), '');
    expect(await unmaskThreadLinksViaCli(config, threadId, masked)).toBe(masked);
  });
});

describe('operator requests', () => {
  it.each([
    'Say "resume" to run the count. It will need an AWS sign-in.',
    'Send the reviewer the working console login from the password manager.',
    'Share the login with the team.',
    'Test cross-site login',
    'Sign-in page styling',
    'AWS SSO login page styling',
    'Should we add OAuth to the login flow?',
    'Check AWS session expiration dates',
    'Review the device code prompt and MFA setup page.',
    'Do not log in yet.',
    'Once you sign in, I can continue.',
  ])('treats incidental credential mentions as ordinary tasks: %s', (ask) => {
    expect(inferCardKindAndPriority('NEEDS YOU', ask, false).kind).toBe('decision');
  });

  it.each([
    'Sign in to the registry.',
    'Please log into the registry.',
    'Open the link and sign in.',
    'Can you please log in again?',
    'Please re-authenticate the session.',
    'Approve the AWS access grant.',
    'Approve this SSO grant.',
    'Grant read access to the workspace.',
    'Complete the OAuth login.',
    'Enter the device code.',
    'Please enter your MFA code.',
    'Run `aws sso login`.',
  ])('retains direct authentication instructions: %s', (ask) => {
    expect(inferCardKindAndPriority('NEEDS YOU', ask, false)).toEqual({ kind: 'auth_grant', priority: 'urgent' });
  });

  it('lets the collector resolve merged login PRs', async () => {
    for (const ask of ['[PR #42 login/logout]', 'PR #42: Sign in with a passkey', 'Approve the PR for access controls']) {
      expect(inferCardKindAndPriority('NEEDS YOU', ask, false).kind).toBe('pr_review');
    }
    thread(threadId, { pullRequests: [{ repository: 'org/repo', number: 42, snapshot: { state: 'MERGED', title: 'login/logout' } }] });
    message('ask-login', 'assistant', 'NEEDS YOU\nNeeds operator: Review and merge PR #42 login/logout\nDefault: none');
    const found = await collectFromT3(config);
    expect(found.cards[0]).toMatchObject({ kind: 'pr_review', status: 'done', resolutionReason: 'pr_merged' });
  });
});

describe('dispatch receipts', () => {
  const turn = (id: string, seconds: number): ThreadMessageItem => ({
    id, role: 'user', createdBy: 'agent', createdAt: new Date(seconds * 1000).toISOString(), text: 'resume',
  });
  const receipt = { cardId: 'card-a', messageHash: hashReplyText('resume'), messageId: null, createdAtMs: 5000 };

  it('reserves exact IDs even outside the window and never reuses their text for a different row', () => {
    const exact = { ...receipt, messageId: 'ours' };
    const timeline = markOperatorMessages([turn('other', 6), { ...turn('ours', 3600), text: 'masked' }], [exact]);
    expect(timeline[0].sentByOperator).toBeUndefined();
    expect(timeline[1]).toMatchObject({ sentByOperator: true, dispatchedCardId: 'card-a' });
    expect(markOperatorMessages([turn('other', 6)], [exact])[0].sentByOperator).toBeUndefined();
  });

  it('matches a single normalized agent echo and ignores scheduled, pre-send, unrelated and late turns', () => {
    const rows = [
      turn('old', 4), { ...turn('scheduled', 5), createdBy: 'scheduler' },
      { ...turn('auto', 5), role: 'assistant' as const }, { ...turn('other', 5), text: 'heartbeat' },
      { ...turn('mine', 6), text: '  resume\n ' }, turn('repeat', 7), turn('late', 700),
    ];
    expect(markOperatorMessages(rows, [receipt]).filter((m) => m.sentByOperator).map((m) => m.id)).toEqual(['mine']);
    expect(markOperatorMessages([turn('late', 700)], [receipt])[0].sentByOperator).toBeUndefined();
    expect(markOperatorMessages([turn('ambiguous', 6)], [receipt, { ...receipt, cardId: 'card-b' }])[0]
      .sentByOperator).toBeUndefined();
  });

  it('normalizes and bounds the context, preserving existing quotes and confirmations', () => {
    const ask = { title: '', summary: 'First [task]\n    ' + 'a'.repeat(320), askCreatedAt: now, buriedTurns: 2 };
    expect(withReplyContext(ask, 'resume', true)).toBe('[Re: First task ' + 'a'.repeat(289) + ']\n\nresume');
    for (const text of ['[Re: First task]\n\nresume', 'Confirmed sent.', '> Run a long count\n\nresume']) {
      expect(withReplyContext({ ...ask, summary: 'Run a long count' }, text, true)).toBe(text);
    }
  });
});

describe('follow-up chat replies', () => {
  /** A reply below the line that quotes this question and says when it was asked. */
  const about = (question: string, words: string) =>
    expect.stringMatching(new RegExp(`^\\[Re: ${question} \\| From your message of \\d{1,2} [A-Z][a-z]+, \\d\\d:\\d\\d [^\\s|\\]]+\\.\\]\\n\\n${words.replaceAll('.', '\\.')}$`));

  async function seeded(kind: 'auth_grant' | 'decision' = 'auth_grant') {
    const { app, store, sync } = await api();
    const { card } = store.upsertCard({
      fingerprint: 'ask-a', kind, workspace: 'a', priority: 'urgent', basePriority: 'urgent', score: 100,
      status: 'open', title: 'Workspace A', summary: 'Sign in', body: 'Please sign in.',
      recommendedDefault: null, defaultDeadlinePkt: null, askMessageId: 'ask-one', reversibleDefault: false,
      items: [], threadId, threadTitle: 'Workspace A', threadLink: null, sourceRef: null, sender: null,
      channel: 'T3 Thread', buriedTurns: 0, askCreatedAt: earlier, snoozedUntil: null,
      resolvedAt: null, resolutionNote: null, appliedRuleIds: [], metadata: {},
    });
    const post = (payload: Record<string, unknown>) => app.inject({
      method: 'POST', url: `/api/cards/${card.id}/reply`, payload,
    });
    return { app, store, sync, card, post };
  }

  it.each([
    'Can you resend the AWS sign-in link?', 'Send a refreshed link', 'Updated URL please',
    'I need a new link', 'That expired', 'Latest login link', 'Why is it waiting', 'Give me another code',
  ])('recognizes a follow-up: %s', (message) => {
    expect(isAuthFollowUp(message)).toBe(true);
  });

  it.each([undefined, true, false])('retains unresolved grants when markDone is %s and records each successful reply', async (markDone) => {
    const { card, post, store, sync } = await seeded();
    const text = 'Please send a fresh link';
    const result = await post({ message: text, markDone, lane: 'max', expectedAskMessageId: 'ask-one' });
    expect(result.statusCode).toBe(200);
    const dispatchedMessage = 'max lane\n\n' + text;
    expect(result.json()).toMatchObject({ ok: true, keptOpen: true, askSuperseded: false, dispatchedMessage,
      snapshot: { cards: [{ id: card.id, status: 'open' }] } });
    expect(calls()).toEqual([{ args: ['thread', 'send', '--json', threadId, '-'], input: dispatchedMessage }]);
    expect(store.getRecentDispatchedReplies().get(threadId)).toMatchObject([{
      messageHash: hashReplyText(dispatchedMessage), messageId: 'echo-id',
    }]);
    expect(store.listRecentAudit(1)[0]).toMatchObject({ action: 't3_reply', targetId: card.id, detail: null });
    message('echo-id', 'user', dispatchedMessage);
    await sync.syncNow(false);
    expect(store.getCardById(card.id)?.status).toBe('open');
  });

  it.each([
    ['gives the agent a lane', '', 'max lane\n\n'],
    ['leaves out a lane without the kit whose agents know lanes', 'no-kit', ''],
  ])('%s, in a reply, in a decision and by itself', async (_, folder, lane) => {
    config.wattsonDir = file(folder);
    const { app, card, post, store } = await seeded('decision');
    store.upsertCard({ ...card, items: [{
      ask: 'Start the count', defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null,
    }] });
    expect((await post({ message: 'Use the blue one.', markDone: false, lane: 'max' })).statusCode).toBe(200);
    const decided = await app.inject({
      method: 'POST', url: `/api/cards/${card.id}/decide`,
      payload: { decisions: [{ index: 0, choice: 'approve', expectedDefaultAction: '' }], expectedAskMessageId: 'ask-one', lane: 'max' },
    });
    expect(decided.statusCode).toBe(200);
    const alone = await app.inject({ method: 'POST', url: `/api/threads/${threadId}/lane`, payload: { lane: 'min' } });
    expect(alone.statusCode).toBe(lane ? 200 : 409);
    expect(calls().map(({ input }) => input)).toEqual([
      `${lane}Use the blue one.`, `${lane}Approved. Please proceed.`, ...(lane ? ['min lane'] : []),
    ]);
  });

  it('binds the exact sent text and CLI echo to the selected card even after closure', async () => {
    const { app, post, card, store } = await seeded('decision');
    const sibling = store.upsertCard({
      ...card, id: 'other-card', fingerprint: 'other-ask', summary: 'Choose another option',
      askMessageId: 'ask-two', askCreatedAt: now,
    }).card;
    const result = await post({ message: 'resume', clientRequestId: 'from-a', expectedAskMessageId: 'ask-one' });
    const text: string = result.json().dispatchedMessage;
    expect(result.json()).toMatchObject({ messageId: 'echo-id', dispatchedMessage: about('Sign in', 'resume'), keptOpen: false });
    expect(calls()[0].input).toBe(text);
    expect(store.getRecentDispatchedReplies().get(threadId)?.[0]).toMatchObject({
      messageHash: hashReplyText(text), cardId: card.id, askMessageId: 'ask-one', clientRequestId: 'from-a',
    });
    const add = projection.prepare('INSERT INTO orchestration_v2_projection_messages VALUES (?, ?, ?, ?, ?)');
    add.run('echo-id', threadId, 'user', now, JSON.stringify({ createdBy: 'agent', text }));
    add.run('heartbeat', threadId, 'user', now, JSON.stringify({ createdBy: 'agent', text: 'resume' }));
    const response = await app.inject({ method: 'GET', url: `/api/threads/${threadId}/messages` });
    const timeline: ThreadMessageItem[] = response.json().messages;
    expect(timeline.find((m) => m.id === 'echo-id')).toMatchObject({
      sentByOperator: true, createdBy: 'agent', dispatchedCardId: card.id,
      dispatchedAskMessageId: 'ask-one', dispatchedRequestId: 'from-a',
    });
    expect(timeline.find((m) => m.id === 'heartbeat')?.sentByOperator).toBeUndefined();
    expect(store.getCardById(sibling.id)?.status).toBe('open');
    expect(store.getCardById(card.id)?.status).toBe('done');
  });

  it('adds context for later assistant prose, including decisions, without changing confirmations', async () => {
    const { app, card, store, post } = await seeded('decision');
    store.upsertCard({ ...card, summary: 'Start the count', items: [{
      ask: 'Start the count', defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null,
    }] });
    message('newer', 'assistant', 'A separate topic');
    expect((await post({ message: 'resume', markDone: false })).json().dispatchedMessage)
      .toEqual(about('Start the count', 'resume'));
    expect((await post({ message: 'Confirmed sent.', markDone: false })).json().dispatchedMessage).toBe('Confirmed sent.');
    expect((await post({ message: 'Sent already.', confirmSent: true, markDone: false })).json().dispatchedMessage)
      .toBe('Sent already.');
    const decide = (choice: string) => app.inject({
      method: 'POST', url: `/api/cards/${card.id}/decide`,
      payload: { decisions: [{ index: 0, choice, expectedDefaultAction: '' }], expectedAskMessageId: 'ask-one' },
    });
    expect((await decide('default')).statusCode).toBe(400);
    const deferred = (await decide('hold')).json();
    expect(deferred).toMatchObject({ allResolved: false, dispatchedMessage: about('Start the count', 'Not now. Do not act on this yet.') });
    expect(store.getCardById(card.id)?.status).toBe('open');
    const approved = (await decide('approve')).json();
    expect(approved).toMatchObject({ allResolved: true, dispatchedMessage: about('Start the count', 'Approved. Please proceed.') });
    expect(calls().at(-1)?.input).toBe(approved.dispatchedMessage);
    expect(store.getRecentDispatchedReplies().get(threadId)?.at(-1)?.messageHash).toBe(hashReplyText(approved.dispatchedMessage));
  });

  it.each(['RUNNING', 'DONE'])('recovers a delayed echo for only its target, even with a subsequent %s block', async (state) => {
    const { card, store, post, sync } = await seeded('decision');
    thread(threadId, { pinned: true });
    const sibling = store.upsertCard({
      ...card, id: 'sibling', fingerprint: 'other-grant', kind: 'auth_grant', askMessageId: 'ask-two',
      summary: 'Sign in to the registry', askCreatedAt: now,
    }).card;
    const send = vi.spyOn(dispatch, 'dispatchToT3Thread').mockResolvedValueOnce({
      ok: false, timedOut: true, stdout: '', stderr: 'Timed out',
    });
    try {
      const res = await post({ message: 'resume', lane: 'min', clientRequestId: 'attempt' });
      expect(res.statusCode).toBe(504);
      expect(store.getCardById(card.id)?.status).toBe('open');
      const text = send.mock.calls[0][2];
      const add = projection.prepare('INSERT INTO orchestration_v2_projection_messages VALUES (?, ?, ?, ?, ?)');
      add.run('late-turn', threadId, 'user', new Date().toISOString(), JSON.stringify({ createdBy: 'agent', text }));
      add.run('update', threadId, 'assistant', new Date(Date.now() + 500).toISOString(),
        JSON.stringify({ createdBy: 'agent', text: `Checking.\n\n${state}\nNeeds operator: none\nDefault: none` }));
      const collected = await collectFromT3(config, store.getRecentDispatchedReplies());
      expect(collected.latestHumanReplyByThread.has(threadId)).toBe(false);
      expect(collected.latestProgressAfterReplyByThread.has(threadId)).toBe(false);
      expect(collected.latestDoneAtByThread.has(threadId)).toBe(false);
      expect(collected.workstreams[0].lane).toBe('min');
      await sync.syncNow(false);
      expect(store.getCardById(card.id)?.status).toBe('done');
      expect(store.getCardById(sibling.id)?.status).toBe('open');
      // The person opens it again, beside the newer one.
      store.updateCardStatus(card.id, 'open');
      store.movedByHand([card.id]);
      await sync.syncNow(false);
      expect(store.getCardById(card.id)?.status).toBe('open');
    } finally {
      send.mockRestore();
    }
  });

  it('keeps external actions open after plan approval or deferral until completion', async () => {
    const { app, card, store } = await seeded();
    store.upsertCard({ ...card, items: [{
      ask: 'Sign in to the registry', defaultAction: 'Grant access', hasDefault: true, reversible: false, deadlinePkt: null,
    }] });
    const decide = (choice: string, extra = {}) => app.inject({
      method: 'POST', url: `/api/cards/${card.id}/decide`,
      payload: { expectedAskMessageId: 'ask-one', decisions: [{ index: 0, choice, ...extra }] },
    });
    expect((await decide('default')).statusCode).toBe(400);
    expect((await decide('approve', { expectedDefaultAction: 'Grant access' })).statusCode).toBe(400);
    // The agent plans something else by now than the page showed.
    expect((await decide('approve', { awaitOperator: true, expectedDefaultAction: 'Grant access to one folder' })).statusCode).toBe(409);
    expect(calls()).toHaveLength(0);
    // An older page says nothing of the words that it showed.
    for (const expectedDefaultAction of ['Grant access', '']) {
      expect((await decide('approve', { awaitOperator: true, expectedDefaultAction })).json()).toMatchObject({
        allResolved: false, dispatchedMessage: 'I approve the plan. Wait for me to complete this step.',
      });
    }
    expect((await decide('defer')).json()).toMatchObject({
      allResolved: false, dispatchedMessage: 'Not now. Do not act on this yet.',
    });
    expect(store.getCardById(card.id)?.status).toBe('open');
    expect((await decide('done')).json()).toMatchObject({ allResolved: true, dispatchedMessage: 'I did it.' });
    expect(store.getCardById(card.id)?.status).toBe('done');
  });

  it('quotes the summary when one card holds multiple unanswered items', async () => {
    const { card, store, post } = await seeded('decision');
    store.upsertCard({ ...card, summary: 'Choose settings', items: ['Size', 'Region'].map((ask) => ({
      ask, defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null,
    })) });
    const response = await post({ message: 'Use the smaller size', markDone: false });
    expect(response.json().dispatchedMessage).toEqual(about('Choose settings', 'Use the smaller size'));
  });

  it('keeps an explicit chat-only prompt open on any card, then permits an ordinary answer', async () => {
    const { card, post, store } = await seeded('decision');
    expect((await post({ message: 'Please explain the options', markDone: false })).json().keptOpen).toBe(true);
    expect(store.getCardById(card.id)?.status).toBe('open');
    expect((await post({ message: 'Choose the first option' })).json().keptOpen).toBe(false);
    expect(store.getCardById(card.id)?.status).toBe('done');
  });

  it('respects markDone false even on a confirmed reply and permits explicit confirmation or manual resolution', async () => {
    const { card, post, store, app } = await seeded();
    const message = 'This expired. Send a new link?';
    expect((await post({ message, confirmSent: true, markDone: false })).json().keptOpen).toBe(true);
    expect(store.getCardById(card.id)?.status).toBe('open');
    expect((await post({ message, confirmSent: true })).json().keptOpen).toBe(false);
    expect(store.getCardById(card.id)?.status).toBe('done');
    store.updateCardStatus(card.id, 'open');
    await post({ message });
    const status = await app.inject({
      method: 'POST', url: `/api/cards/${card.id}/status`, payload: { status: 'done' },
    });
    expect(status.statusCode).toBe(200);
    expect(store.getCardById(card.id)?.status).toBe('done');
  });

  it('rejects stale replies and protects a replacement ask that arrives during dispatch', async () => {
    const { card, post, store } = await seeded();
    expect((await post({ message: 'Done', expectedAskMessageId: 'older' })).statusCode).toBe(409);
    expect(calls()).toEqual([]);
    const finalize = store.finalizeDispatchedReply.bind(store);
    vi.spyOn(store, 'finalizeDispatchedReply').mockImplementationOnce((id, messageId) => {
      finalize(id, messageId);
      store.upsertCard({ ...card, askMessageId: 'ask-two', summary: 'Another request' });
    });
    const response = await post({ message: 'Signed in', expectedAskMessageId: 'ask-one', confirmSent: true });
    expect(response.json().askSuperseded).toBe(true);
    expect(store.getCardById(card.id)).toMatchObject({ askMessageId: 'ask-two', status: 'open' });
  });

  it('retains an uncertain receipt without resolving or auditing when the CLI reads stdin and exits', async () => {
    const { card, post, store } = await seeded();
    fs.writeFileSync(file('cli-error'), '');
    const result = await post({ message: 'Signed in' });
    expect(result.statusCode).toBe(502);
    expect(result.json().dispatchFailedBeforeDelivery).toBe(false);
    expect(calls()).toMatchObject([{ input: 'Signed in' }]);
    expect(store.getCardById(card.id)?.status).toBe('open');
    expect(store.getRecentDispatchedReplies().get(threadId)).toMatchObject([{
      cardId: card.id, askMessageId: 'ask-one', messageHash: hashReplyText('Signed in'), messageId: null,
    }]);
    expect(store.listRecentAudit(1)).toEqual([]);
  });
});
