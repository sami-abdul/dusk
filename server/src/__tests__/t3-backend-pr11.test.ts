import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  configureT3Thread, isValidT3Options, readT3Options, startT3Thread,
} from '../actions/t3-dispatch.js';
import { collectFromT3, hashReplyText } from '../collectors/t3.js';
import {
  activeRuntimeRequestIds, collectT3RuntimeRequests, unmaskThreadLinksViaCli,
} from '../collectors/t3-runtime-requests.js';
import { loadConfig } from '../config.js';
import { Store } from '../db.js';
import { createApp, isAuthFollowUp } from '../index.js';
import { getProviderCatalog, resolveProviderHomePath } from '../services/provider-catalog.js';
import type { RuntimeConfig } from '../types.js';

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
  process.stdout.write(args[1] === 'show'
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
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-t3-'));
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
    CREATE TABLE orchestration_v2_projection_runs (provider_instance_id TEXT, provider TEXT, status TEXT, requested_at TEXT);
  `);
  thread();
});

afterEach(async () => {
  await server?.app.close();
  server = undefined;
  projection.close();
  fs.rmSync(dir, { recursive: true, force: true });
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
    expect((await get()).json()).toEqual({ ok: true, providers: [] });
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
      missing: { driver: 'codex' },
    } });
    const home = (id: string) => resolveProviderHomePath(config, id);
    expect(home('slot-a')).toEqual({ driver: 'claudeAgent', homePath: path.join(os.homedir(), 'profile-a'),
      binaryPath: path.join(os.homedir(), 'bin/cli') });
    expect(home('slot-b')).toEqual({ driver: 'codex', homePath: file('account'), binaryPath: 'codex' });
    expect(home('slot-c')?.homePath).toMatch(/\/providers\/antigravity\/[0-9a-f]{64}$/);
    expect(home('codex')?.homePath).toBe(path.join(os.homedir(), '.codex'));
    for (const id of ['none', '../bad', 'disabled', 'traversal', 'absolute', 'relative', 'symlink', 'unsafe', 'missing']) {
      expect(home(id)).toBeNull();
    }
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

describe('runtime requests', () => {
  it('collects only active operator roots, applies both title policies and maps all three payloads', async () => {
    thread('child', { parentThreadId: threadId });
    thread('fork', { lineage: { parentThreadId: threadId } });
    thread('worker', { createdBy: 'agent' });
    thread('reserved', {}, 'Private');
    thread('regex', {}, 'Skip 42');
    thread('meta', {}, 'Meta');
    for (const id of ['archived', 'deleted', 'thread:project:a', 'thread:subagent:a', 'thread:delegated-task:a']) thread(id);
    projection.exec(`UPDATE orchestration_v2_projection_threads SET archived_at = 'earlier' WHERE thread_id = 'archived';
      UPDATE orchestration_v2_projection_threads SET deleted_at = 'earlier' WHERE thread_id = 'deleted';`);
    for (const id of ['child', 'fork', 'worker', 'reserved', 'regex', 'meta', 'archived', 'deleted', 'missing',
      'thread:project:a', 'thread:subagent:a', 'thread:delegated-task:a']) {
      request('reject-' + id, 'secret_request', 'waiting', { url: masked }, id);
    }
    request('previous', 'secret_request', 'completed', {});
    request('cancelled', 'approval_request', 'cancelled', {});
    request('ordinary', 'tool_call', 'pending', {});
    request('first', 'secret_request', 'waiting', {
      reason: 'Enter ABCD-EFGH to sign in.', url: 'https://example.com/device', label: 'Sign in',
      placeholder: 'Use the sign-in form', value: 'private-fixture', fields: [{ value: 'private-fixture' }],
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
      summary: 'Sign in', body: 'Enter ABCD-EFGH to sign in.\n\nhttps://example.com/device',
      metadata: { t3RuntimeRequest: { type: 'secret_request', turnItemId: 'first', label: 'Sign in',
        reason: 'Enter ABCD-EFGH to sign in.', url: 'https://example.com/device', deviceCode: 'ABCD-EFGH',
        placeholder: 'Use the sign-in form', status: 'waiting' } },
    });
    expect(second).toMatchObject({
      kind: 'decision', priority: 'high', reversibleDefault: false,
      items: [
        { itemNumber: 1, ask: 'Choose a color', context: 'Color\nBlue - Cool\nRed', hasDefault: false },
        { itemNumber: 2, ask: 'Choose a size', context: 'Small', reversible: false },
      ],
      metadata: { t3RuntimeRequest: { type: 'user_input_request', status: 'pending' } },
    });
    expect(third).toMatchObject({ kind: 'auth_grant', priority: 'urgent', body: 'Allow access\n\nRead a file',
      metadata: { t3RuntimeRequest: { type: 'approval_request', requestKind: 'read', status: 'in_progress' } } });
  });

  it('paginates independently of recent workstreams and handles missing question fields', async () => {
    projection.exec("UPDATE orchestration_v2_projection_threads SET updated_at = '2020-01-01'");
    for (let i = 0; i < 405; i++) request('ask-' + i, 'user_input_request', 'waiting', { questions: [null, {}] });
    const result = await collectT3RuntimeRequests(config);
    expect(result.activeRuntimeRequestIds.size).toBe(405);
    expect(result.cards[0].items).toEqual([]);
    expect(result.cards[0].summary).toBe('Input requested in T3');
  });

  it('keeps equal prompts separate, ignores generic reply inference and closes only confirmed terminal requests', async () => {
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
    const next = await sync.syncNow(false);
    expect(store.getCardById(a.id)).toMatchObject({ status: 'done', resolutionNote: 't3_request_completed' });
    expect(store.getCardById(b.id)).toMatchObject({ status: 'done', snoozedUntil: null, resolutionNote: 't3_request_cancelled' });
    expect(store.getCardById(c.id)?.status).toBe('open');
    expect(store.getCardById(d.id)).toMatchObject({ status: 'done', resolutionNote: 'manual' });
    expect(next.workstreams[0].blockedOnMeCount).toBe(1);
    expect(next.cards).toHaveLength(4);
  }, 15000);

  it('keeps recovered links and codes out of storage, push candidates and archived snapshots', async () => {
    request('login', 'secret_request', 'waiting', { label: 'Log in', reason: 'Use ABCD-EFGH', url: masked });
    show('Go to ' + publicUrl);
    const { store, sync } = await api();
    const first = await sync.syncNow(false);
    expect(first.cards[0].body).toContain(publicUrl);
    expect(first.cards[0].metadata.t3RuntimeRequest).toMatchObject({ url: publicUrl, deviceCode: 'ABCD-EFGH' });
    const saved = JSON.stringify(store.listCards());
    expect(saved).not.toContain(publicUrl);
    expect(saved).not.toContain('ABCD-EFGH');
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
    expect(requests.cards.find((card) => card.fingerprint === 't3-request:old')?.body).toBe(publicUrl);
    expect(requests.cards.find((card) => card.fingerprint === 't3-request:current')?.body).toBe(masked);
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
    for (const overrides of [{ threadId: 'different' }, { archived: true }, { createdBy: 'agent' },
      { parentThreadId: 'parent' }, { title: 'Private' }, { title: 'Meta' }]) {
      show(publicUrl, overrides);
      expect(await unmaskThreadLinksViaCli(config, threadId, masked)).toBe(masked);
    }
    show('Follow the instruction in the sign-in card.');
    expect(await unmaskThreadLinksViaCli(config, threadId, masked)).toBe(masked);
    fs.writeFileSync(file('cli-error'), '');
    expect(await unmaskThreadLinksViaCli(config, threadId, masked)).toBe(masked);
  });
});

describe('follow-up chat replies', () => {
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

  it('does not manufacture a dispatch or audit entry when the CLI fails', async () => {
    const { card, post, store } = await seeded();
    fs.writeFileSync(file('cli-error'), '');
    expect((await post({ message: 'Signed in' })).statusCode).toBe(502);
    expect(store.getCardById(card.id)?.status).toBe('open');
    expect(store.getRecentDispatchedReplies().size).toBe(0);
    expect(store.listRecentAudit(1)).toEqual([]);
  });
});
