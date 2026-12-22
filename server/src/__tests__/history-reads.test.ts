import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { T3_CHANGE_MARK_TAG } from '../collectors/t3.js';
import { loadConfig } from '../config.js';
import { createApp } from '../index.js';
import type { RuntimeConfig } from '../types.js';

vi.mock('../collectors/health.js', () => ({
  collectHealthAndUsage: vi.fn(async () => ({
    health: [],
    subscriptions: [],
    alertCards: [],
    failedSourcePrefixes: [],
  })),
  isActionableHealthIssue: () => false,
  isTrackerAuthError: () => false,
}));
vi.mock('../collectors/trackers.js', () => ({
  getTodayPkt: () => '2026-12-19',
  collectLinearTrackers: vi.fn(async () => ({ items: [], error: null })),
  collectPlaneTrackers: vi.fn(async () => ({ items: [], error: null })),
}));
vi.mock('../services/push.js', () => ({
  PushService: class {
    getPublicKey() {
      return null;
    }
    async notifyForCard() {
      return false;
    }
  },
}));

// A stand-in reader: logs each query, answers it from the stand-in database, and fails or cuts the
// fingerprint read when a flag file says so.
const fixtureCli = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const file = (name) => path.join(__dirname, name);
const args = process.argv.slice(2);
if (args[0] === 'sql') {
  const query = args.at(-1);
  fs.appendFileSync(file('sql-calls.log'), JSON.stringify(query) + '\\n');
  const isMark = query.includes(${JSON.stringify(T3_CHANGE_MARK_TAG)});
  if (query.includes('projection_subagents') && fs.existsSync(file('fail-workers'))) {
    process.stderr.write('database is locked');
    process.exit(2);
  }
  if (isMark && fs.existsSync(file('fail-mark'))) {
    process.stderr.write('database is locked');
    process.exit(2);
  }
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(file('statev2.sqlite'), { readOnly: true });
  let rows = db.prepare(query).all();
  db.close();
  if (isMark && fs.existsSync(file('partial-mark'))) {
    rows = rows.map((row) => { const copy = { ...row }; delete copy[Object.keys(copy)[0]]; return copy; });
  }
  const maxIdx = args.indexOf('--max-rows');
  const maxRows = maxIdx !== -1 ? Number(args[maxIdx + 1]) : 400;
  process.stdout.write(JSON.stringify(rows.slice(0, maxRows)));
  if (rows.length === 0) process.exitCode = 1;
} else {
  process.stdout.write(JSON.stringify({ threadId: 'new-thread', messageId: 'msg-cli' }));
}
`;

const t0 = new Date(Date.now() - 120_000).toISOString();
const t1 = new Date(Date.now() - 90_000).toISOString();
const t2 = new Date(Date.now() - 60_000).toISOString();

let dir: string;
let config: RuntimeConfig;
let projection: DatabaseSync;
let server: Awaited<ReturnType<typeof createApp>> | undefined;

const file = (name: string) => path.join(dir, name);

function sqlCalls(): string[] {
  if (!fs.existsSync(file('sql-calls.log'))) return [];
  return fs
    .readFileSync(file('sql-calls.log'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as string);
}

/** The reads made while `fn` runs. */
async function readsDuring(fn: () => Promise<unknown>): Promise<string[]> {
  const before = sqlCalls().length;
  await fn();
  return sqlCalls().slice(before);
}

const isMark = (query: string) => query.includes(T3_CHANGE_MARK_TAG);

function seedThread(id: string, title: string, updatedAt = t0, extraPayload: Record<string, unknown> = {}) {
  projection
    .prepare(
      `INSERT OR REPLACE INTO orchestration_v2_projection_threads
       (thread_id, project_id, title, provider_instance_id, default_provider, updated_at, payload_json, archived_at, deleted_at)
       VALUES (?, 'proj-alpha', ?, 'slot-alpha', 'codex', ?, ?, NULL, NULL)`
    )
    .run(id, title, updatedAt, JSON.stringify({ createdBy: 'user', ...extraPayload }));
}

function seedMessage(
  id: string,
  threadId: string,
  role: 'user' | 'assistant',
  text: string,
  createdAt: string,
  runId: string | null = null
) {
  projection
    .prepare(
      `INSERT OR REPLACE INTO orchestration_v2_projection_messages
       (message_id, thread_id, run_id, role, streaming, created_at, updated_at, payload_json)
       VALUES (?, ?, ?, ?, 0, ?, ?, ?)`
    )
    .run(id, threadId, runId, role, createdAt, createdAt, JSON.stringify({ createdBy: role === 'user' ? 'user' : 'agent', text, runId }));
}

function seedTurnItem(
  turnItemId: string,
  threadId: string,
  type: string,
  status: string,
  updatedAt: string,
  payload: Record<string, unknown>
) {
  const runId = typeof payload.runId === 'string' ? payload.runId : null;
  projection
    .prepare(
      `INSERT OR REPLACE INTO orchestration_v2_projection_turn_items
       (turn_item_id, thread_id, run_id, ordinal, type, status, updated_at, payload_json)
       VALUES (?, ?, ?, 1, ?, ?, ?, ?)`
    )
    .run(turnItemId, threadId, runId, type, status, updatedAt, JSON.stringify(payload));
}

function seedRun(runId: string, threadId: string, status: string, requestedAt: string, completedAt: string | null) {
  projection
    .prepare(
      `INSERT OR REPLACE INTO orchestration_v2_projection_runs
       (run_id, thread_id, ordinal, provider, provider_instance_id, status, requested_at, completed_at, payload_json)
       VALUES (?, ?, 1, 'codex', 'slot-alpha', ?, ?, ?, ?)`
    )
    .run(runId, threadId, status, requestedAt, completedAt, JSON.stringify({ id: runId, threadId, status, startedAt: requestedAt }));
}

function setStatus(table: 'turn_items' | 'runs', id: string, status: string) {
  const key = table === 'runs' ? 'run_id' : 'turn_item_id';
  projection.prepare(`UPDATE orchestration_v2_projection_${table} SET status = ? WHERE ${key} = ?`).run(status, id);
}

function bumpDbMtime(offsetMs = 2000) {
  const dbPath = file('statev2.sqlite');
  const st = fs.statSync(dbPath);
  const next = new Date(st.mtimeMs + offsetMs);
  fs.utimesSync(dbPath, next, next);
}

/** What T3 writes all the time while a thread runs: a newer thread time and another tool call. */
let toolCalls = 0;
function busyThreadWrite() {
  toolCalls += 1;
  seedThread('th-run', 'Alpha Running', new Date(Date.now() - 5_000 + toolCalls).toISOString());
  seedTurnItem(`ti-tool-${toolCalls}`, 'th-run', 'tool_call', 'running', new Date().toISOString(), { runId: 'run-1' });
  bumpDbMtime(1000 + toolCalls);
}

const ASK = 'Should we switch cache backend?\n\nNEEDS YOU\nNeeds operator: Pick cache backend\nDefault: Keep current cache';

/** A running thread, a written ask, an approval and a question, all open. */
function seedOpenAsks() {
  seedThread('th-run', 'Alpha Running', t1);
  seedRun('run-1', 'th-run', 'running', t1, null);
  seedMessage('m-run-user', 'th-run', 'user', 'Run diagnostics', t1, 'run-1');

  seedThread('th-ask', 'Alpha Decision', t0);
  seedMessage('m-ask', 'th-ask', 'assistant', ASK, t0);

  seedThread('th-approve', 'Alpha Approval', t0);
  seedTurnItem('req-approve', 'th-approve', 'approval_request', 'waiting', t0, {
    requestId: 'req-approve',
    title: 'Run the migration',
    detail: 'Approve running the migration',
  });

  seedThread('th-question', 'Alpha Question', t0);
  seedTurnItem('req-question', 'th-question', 'user_input_request', 'waiting', t0, {
    requestId: 'req-question',
    questions: [{ id: 'q1', header: 'Region', question: 'Which region?', options: [{ label: 'East' }] }],
  });
}

const openCardThreads = () =>
  new Set(server!.store.listCards('open').map((card) => card.threadId).filter(Boolean) as string[]);

/** A server after two full reads: the second one reads with the asks the first one filed. */
async function startServer() {
  server = await createApp({ dbPath: ':memory:', disableTimer: true, configOverride: config, uploadsDir: dir });
  await server.sync.syncNow(false);
  await server.sync.syncNow(false);
}

beforeEach(() => {
  vi.clearAllMocks();
  toolCalls = 0;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-reads-'));
  vi.stubEnv('COMMAND_INBOX_CONFIG', file('config.json'));
  fs.writeFileSync(file('config.json'), JSON.stringify({ t3EnvironmentId: 'local', t3DataDir: dir }));
  fs.writeFileSync(file('t3.cjs'), fixtureCli, { mode: 0o700 });
  config = {
    ...loadConfig(),
    apiToken: null,
    t3DataDir: dir,
    t3HistoryBin: file('t3.cjs'),
    t3CliBin: file('t3.cjs'),
    vaultDir: path.join(dir, 'no-vault'),
    wattsonDir: path.join(dir, 'no-kit'),
    excludeThreadTitlePatterns: ['^Private$'],
    metaThreadTitlePatterns: ['^Meta$'],
    workspaces: [
      { id: 'ws-alpha', label: 'Alpha', threadTitlePatterns: ['Alpha'], commsFilePatterns: [], trackerSources: [] },
    ],
  };

  projection = new DatabaseSync(file('statev2.sqlite'));
  projection.exec(`
    CREATE TABLE orchestration_v2_projection_threads (
      thread_id TEXT PRIMARY KEY, project_id TEXT, title TEXT, provider_instance_id TEXT, default_provider TEXT,
      updated_at TEXT, payload_json TEXT, archived_at TEXT, deleted_at TEXT
    );
    CREATE TABLE orchestration_v2_projection_turn_items (
      turn_item_id TEXT PRIMARY KEY, thread_id TEXT, run_id TEXT, ordinal INTEGER, type TEXT, status TEXT,
      updated_at TEXT, payload_json TEXT
    );
    CREATE TABLE orchestration_v2_projection_messages (
      message_id TEXT PRIMARY KEY, thread_id TEXT, run_id TEXT, role TEXT, streaming INTEGER DEFAULT 0,
      created_at TEXT, updated_at TEXT, payload_json TEXT
    );
    CREATE TABLE orchestration_v2_projection_runs (
      run_id TEXT PRIMARY KEY, thread_id TEXT, ordinal INTEGER, provider TEXT, provider_instance_id TEXT,
      status TEXT, requested_at TEXT, completed_at TEXT, payload_json TEXT
    );
    CREATE TABLE orchestration_v2_projection_subagents (
      thread_id TEXT, subagent_id TEXT, payload_json TEXT, status TEXT, updated_at TEXT
    );
    CREATE TABLE projection_projects (
      project_id TEXT, title TEXT, default_model_selection_json TEXT, deleted_at TEXT, archived_at TEXT
    );
    INSERT INTO projection_projects VALUES ('proj-alpha', 'Alpha', NULL, NULL, NULL);
  `);
});

afterEach(async () => {
  if (server) {
    await server.app.close();
    server = undefined;
  }
  projection.close();
  fs.rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('reads of T3 history while threads run', () => {
  it('starts from open asks the full read found', async () => {
    seedOpenAsks();
    await startServer();
    expect(openCardThreads()).toEqual(new Set(['th-ask', 'th-approve', 'th-question']));
    expect(server!.sync.emitSnapshot().activeRunsByThread?.['th-run']).toBeTruthy();
  });

  it('reads only the fingerprint on a watch tick when T3 wrote nothing an ask depends on', async () => {
    seedOpenAsks();
    await startServer();
    for (let i = 0; i < 3; i += 1) {
      busyThreadWrite();
      let result: Awaited<ReturnType<NonNullable<typeof server>['sync']['syncT3Fast']>> | undefined;
      const reads = await readsDuring(async () => {
        result = await server!.sync.syncT3Fast();
      });
      expect(reads).toHaveLength(1);
      expect(isMark(reads[0])).toBe(true);
      expect(result).toMatchObject({ ran: false, dbChanged: true });
    }
  });

  it('still tells an open thread view that T3 changed, so its timeline refreshes', async () => {
    seedOpenAsks();
    await startServer();
    const events: { dbChanged: boolean; threadIds: string[] }[] = [];
    server!.sync.subscribeTimeline((event) => events.push(event));
    busyThreadWrite();
    await server!.sync.syncT3Fast();
    expect(events).toEqual([expect.objectContaining({ dbChanged: true, threadIds: [] })]);
  });

  it('reads nothing on a watch tick when the database file did not change', async () => {
    seedOpenAsks();
    await startServer();
    expect(await readsDuring(() => server!.sync.syncT3Fast())).toEqual([]);
  });

  it('reads everything again when a browser connects or reconnects', async () => {
    seedOpenAsks();
    await startServer();
    await server!.app.close();
    server = await createApp({
      dbPath: ':memory:',
      disableTimer: true,
      fastWatchIntervalMs: 600_000,
      configOverride: config,
      uploadsDir: dir,
    });
    await server.sync.syncNow(false);
    await server.app.listen({ port: 0, host: '127.0.0.1' });
    const addr = server.app.server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const before = sqlCalls().length;
    const fast = vi.spyOn(server.sync, 'syncT3Fast');
    const ac = new AbortController();
    const res = await fetch(`http://127.0.0.1:${port}/api/events`, { signal: ac.signal });
    expect(res.status).toBe(200);
    await vi.waitFor(() => expect(fast).toHaveBeenCalledWith({ force: true }));
    await fast.mock.results[0].value;
    expect(sqlCalls().slice(before).filter((q) => !isMark(q)).length).toBeGreaterThan(4);
    ac.abort();
  });

  it('makes only the fingerprint read on the 30-second sync when nothing an ask depends on changed', async () => {
    seedOpenAsks();
    await startServer();
    busyThreadWrite();
    const reads = await readsDuring(() => server!.sync.syncNow(true, { cached: true }));
    expect(reads.filter((query) => !isMark(query)).map((q) => q.replace(/\s+/g, ' ').slice(0, 160))).toEqual([]);
    expect(reads.filter(isMark)).toHaveLength(1);
    expect(openCardThreads()).toEqual(new Set(['th-ask', 'th-approve', 'th-question']));
  });

  it('reads everything again on a sync a person or an event asked for', async () => {
    seedOpenAsks();
    await startServer();
    const full = await readsDuring(() => server!.sync.syncNow(false));
    expect(full.filter((query) => !isMark(query)).length).toBeGreaterThan(4);
  });

  it('reads everything again on a watch tick after five minutes', async () => {
    seedOpenAsks();
    await startServer();
    const realNow = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(realNow + 5 * 60_000 + 1_000);
    busyThreadWrite();
    const reads = await readsDuring(() => server!.sync.syncT3Fast());
    expect(reads.filter((query) => !isMark(query)).length).toBeGreaterThan(4);
  });

  it('reads everything again on the 30-second sync after five minutes, even with no change at all', async () => {
    seedOpenAsks();
    await startServer();
    const realNow = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(realNow + 5 * 60_000 + 1_000);
    const reads = await readsDuring(() => server!.sync.syncNow(true, { cached: true }));
    expect(reads.filter((query) => !isMark(query)).length).toBeGreaterThan(4);
  });

  it('reads everything on the first pass of a new server', async () => {
    seedOpenAsks();
    await startServer();
    await server!.app.close();
    server = await createApp({ dbPath: ':memory:', disableTimer: true, configOverride: config, uploadsDir: dir });
    const reads = await readsDuring(() => server!.sync.syncNow(true, { cached: true }));
    expect(reads.filter((query) => !isMark(query)).length).toBeGreaterThan(4);
  });

  it('reads everything when the database file is replaced', async () => {
    seedOpenAsks();
    await startServer();
    projection.close();
    fs.copyFileSync(file('statev2.sqlite'), file('statev2.copy'));
    fs.renameSync(file('statev2.copy'), file('statev2.sqlite'));
    projection = new DatabaseSync(file('statev2.sqlite'));
    bumpDbMtime(3000);
    const reads = await readsDuring(() => server!.sync.syncT3Fast());
    expect(reads.filter((query) => !isMark(query)).length).toBeGreaterThan(4);
  });

  it('counts a fingerprint read that fails as a change', async () => {
    seedOpenAsks();
    await startServer();
    fs.writeFileSync(file('fail-mark'), '');
    busyThreadWrite();
    const reads = await readsDuring(() => server!.sync.syncT3Fast());
    expect(reads.filter((query) => !isMark(query)).length).toBeGreaterThan(4);
    // The next tick does not trust the failed read either.
    busyThreadWrite();
    const again = await readsDuring(() => server!.sync.syncT3Fast());
    expect(again.filter((query) => !isMark(query)).length).toBeGreaterThan(4);
  });

  it('reads everything again after a pass in which any read failed', async () => {
    seedOpenAsks();
    await startServer();
    fs.writeFileSync(file('fail-workers'), '');
    busyThreadWrite();
    const failing = await readsDuring(() => server!.sync.syncNow(false));
    expect(failing.some((query) => query.includes('projection_subagents'))).toBe(true);
    fs.rmSync(file('fail-workers'));
    busyThreadWrite();
    const reads = await readsDuring(() => server!.sync.syncT3Fast());
    expect(reads.filter((query) => !isMark(query)).length).toBeGreaterThan(4);
  });

  it('reads everything again after a pass that threw', async () => {
    seedOpenAsks();
    await startServer();
    const upsert = vi.spyOn(server!.store, 'upsertCard').mockImplementationOnce(() => {
      throw new Error('database is locked');
    });
    seedMessage('m-reply', 'th-ask', 'user', 'Use Redis for the cache.', new Date().toISOString());
    bumpDbMtime(9000);
    await expect(server!.sync.syncT3Fast()).rejects.toThrow('database is locked');
    upsert.mockRestore();
    busyThreadWrite();
    const reads = await readsDuring(() => server!.sync.syncT3Fast());
    expect(reads.filter((query) => !isMark(query)).length).toBeGreaterThan(4);
  });

  it('counts a fingerprint read that comes back incomplete as a change', async () => {
    seedOpenAsks();
    await startServer();
    fs.writeFileSync(file('partial-mark'), '');
    busyThreadWrite();
    const reads = await readsDuring(() => server!.sync.syncT3Fast());
    expect(reads.filter((query) => !isMark(query)).length).toBeGreaterThan(4);
  });
});

describe('asks closed in T3 close here on the next watch tick', () => {
  const cases: [string, () => void, (threads: Set<string>) => void][] = [
    [
      'a reply sent in T3',
      () => seedMessage('m-reply', 'th-ask', 'user', 'Use Redis for the cache.', new Date().toISOString()),
      (open) => expect(open.has('th-ask')).toBe(false),
    ],
    [
      'an approval answered',
      () => setStatus('turn_items', 'req-approve', 'completed'),
      (open) => expect(open.has('th-approve')).toBe(false),
    ],
    [
      'an approval cancelled',
      () => setStatus('turn_items', 'req-approve', 'cancelled'),
      (open) => expect(open.has('th-approve')).toBe(false),
    ],
    [
      'a question answered',
      () => setStatus('turn_items', 'req-question', 'completed'),
      (open) => expect(open.has('th-question')).toBe(false),
    ],
    [
      'a question cancelled',
      () => setStatus('turn_items', 'req-question', 'cancelled'),
      (open) => expect(open.has('th-question')).toBe(false),
    ],
  ];

  it.each(cases)('%s', async (_name, change, check) => {
    seedOpenAsks();
    await startServer();
    // Reads are kept from the tick before, so the change must show in the fingerprint.
    busyThreadWrite();
    await server!.sync.syncT3Fast();
    change();
    bumpDbMtime(9000);
    const result = await server!.sync.syncT3Fast();
    expect(result.ran).toBe(true);
    check(openCardThreads());
  });

  it.each(['failed', 'interrupted'])('a run that %s', async (status) => {
    seedOpenAsks();
    await startServer();
    busyThreadWrite();
    await server!.sync.syncT3Fast();
    setStatus('runs', 'run-1', status);
    bumpDbMtime(9000);
    const result = await server!.sync.syncT3Fast();
    expect(result.ran).toBe(true);
    expect(server!.sync.emitSnapshot().activeRunsByThread?.['th-run']).toBeUndefined();
  });

  it('a new ask written after a run ended', async () => {
    seedOpenAsks();
    await startServer();
    busyThreadWrite();
    await server!.sync.syncT3Fast();
    setStatus('runs', 'run-1', 'completed');
    seedMessage('m-run-ask', 'th-run', 'assistant', ASK.replace('cache backend', 'build target'), new Date().toISOString(), 'run-1');
    bumpDbMtime(9000);
    expect((await server!.sync.syncT3Fast()).ran).toBe(true);
    expect(openCardThreads().has('th-run')).toBe(true);
  });

  it('an ask that lands after its run was already read as ended', async () => {
    seedOpenAsks();
    await startServer();
    setStatus('runs', 'run-1', 'completed');
    bumpDbMtime(9000);
    expect((await server!.sync.syncT3Fast()).ran).toBe(true);
    seedMessage('m-late-ask', 'th-run', 'assistant', ASK.replace('cache backend', 'release day'), new Date().toISOString(), 'run-1');
    bumpDbMtime(12000);
    expect((await server!.sync.syncT3Fast()).ran).toBe(true);
    expect(openCardThreads().has('th-run')).toBe(true);
  });
});
