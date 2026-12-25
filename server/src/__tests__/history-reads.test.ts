import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { collectHealthAndUsage } from '../collectors/health.js';
import { T3_CHANGE_MARK_TAG } from '../collectors/t3.js';
import { loadConfig, NON_ROOT_THREAD_PREFIXES } from '../config.js';
import { createApp } from '../index.js';
import { msSinceLastRead, readsInFlight } from './fixtures/in-process-reader.js';
import { shaped } from './t3-id-shapes.js';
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
// Pushes are recorded, never delivered. A card counts as due until it was pushed once.
const pushed = vi.hoisted(() => ({
  threads: [] as (string | null)[],
  fingerprints: new Set<string>(),
  /** Cards whose push reaches no device: tried, never recorded as sent. */
  undeliverable: new Set<string>(),
  tries: [] as (string | null)[],
  /** The cards whose day has come, by their fingerprint, and the cards in each alert that told of a day. */
  ofTheDay: new Set<string>(),
  days: [] as string[][],
}));
vi.mock('../services/push.js', () => ({
  PushService: class {
    getPublicKey() {
      return null;
    }
    wouldNotify(card: { fingerprint: string }) {
      return !pushed.fingerprints.has(card.fingerprint);
    }
    sortOut<Card extends { fingerprint: string }>(cards: Card[]) {
      const ofTheDay = cards.filter((card) => pushed.ofTheDay.has(card.fingerprint));
      return { alone: cards.filter((card) => !ofTheDay.includes(card)), together: [], ofTheDay };
    }
    async notifyOfDay(cards: { fingerprint: string }[]) {
      const due = cards.map(({ fingerprint }) => fingerprint).filter((one) => !pushed.fingerprints.has(one) && !pushed.undeliverable.has(one));
      for (const one of due) pushed.fingerprints.add(one);
      if (due.length > 0) pushed.days.push(due);
      return due.length > 0;
    }
    async notifyForCard(card: { fingerprint: string; threadId: string | null }) {
      if (pushed.fingerprints.has(card.fingerprint)) return false;
      pushed.tries.push(card.threadId);
      if (pushed.undeliverable.has(card.fingerprint)) return false;
      pushed.fingerprints.add(card.fingerprint);
      pushed.threads.push(card.threadId);
      return true;
    }
  },
}));

// A stand-in reader: logs each query, answers it from the stand-in database, and fails or cuts the
// fingerprint read when a flag file says so. With a freeze-mark flag, the fingerprint answers as it did
// the first time after the flag was set, so a test can change T3 without the fingerprint seeing it.
// Any other command is a send: it is logged and answered as a delivered message.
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
  if (query.includes('AS request_kind') && fs.existsSync(file('fail-requests'))) {
    process.stderr.write('no such table: orchestration_v2_projection_turn_items');
    process.exit(2);
  }
  if (!isMark && fs.existsSync(file('fail-reads'))) {
    process.stderr.write('database is locked');
    process.exit(2);
  }
  if (isMark && fs.existsSync(file('frozen-mark.json'))) {
    process.stdout.write(fs.readFileSync(file('frozen-mark.json'), 'utf8'));
    process.exit(0);
  }
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(file('statev2.sqlite'), { readOnly: true });
  let rows = db.prepare(query).all();
  db.close();
  if (isMark && fs.existsSync(file('partial-mark'))) {
    rows = rows.map((row) => { const copy = { ...row }; delete copy[Object.keys(copy)[0]]; return copy; });
  }
  if (isMark && fs.existsSync(file('freeze-mark'))) fs.writeFileSync(file('frozen-mark.json'), JSON.stringify(rows));
  const maxIdx = args.indexOf('--max-rows');
  const maxRows = maxIdx !== -1 ? Number(args[maxIdx + 1]) : 400;
  process.stdout.write(JSON.stringify(rows.slice(0, maxRows)));
  if (rows.length === 0) process.exitCode = 1;
} else {
  fs.appendFileSync(file('cli-calls.log'), JSON.stringify(args) + '\\n');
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
/** Whether these reads asked for the list of threads and for messages. */
const everything = (queries: string[]) => ['total_threads', 'WITH ranked AS'].every((part) => queries.some((query) => query.includes(part)));

/** Commands sent to T3 other than history reads. */
function sends(): string[][] {
  if (!fs.existsSync(file('cli-calls.log'))) return [];
  return fs.readFileSync(file('cli-calls.log'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as string[]);
}

/** From here on, the fingerprint keeps the answer it gives on its next read. */
async function freezeFingerprint() {
  fs.writeFileSync(file('freeze-mark'), '');
  bumpDbMtime();
  await server!.sync.syncNow(true, { cached: true });
  fs.rmSync(file('freeze-mark'));
  expect(fs.existsSync(file('frozen-mark.json'))).toBe(true);
}

/** Moves the wall clock and the monotonic clock by different amounts. */
function moveClocks(wallMs: number, monotonicMs: number) {
  const wall = Date.now();
  const mono = performance.now();
  vi.spyOn(Date, 'now').mockReturnValue(wall + wallMs);
  vi.spyOn(performance, 'now').mockReturnValue(mono + monotonicMs);
}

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
    .run(shaped(id), threadId, runId, role, createdAt, createdAt, JSON.stringify({ createdBy: role === 'user' ? 'user' : 'agent', text, runId }));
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
    .run(shaped(turnItemId), threadId, runId, type, status, updatedAt, JSON.stringify(shapedPayload(payload)));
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
  projection.prepare(`UPDATE orchestration_v2_projection_${table} SET status = ? WHERE ${key} = ?`).run(status, table === 'runs' ? id : shaped(id));
}

/** A turn item's payload with the IDs it names in their real shapes. */
function shapedPayload(payload: Record<string, unknown>): Record<string, unknown> {
  const out = { ...payload };
  for (const key of ['requestId', 'messageId']) if (typeof out[key] === 'string') out[key] = shaped(out[key] as string);
  return out;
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

/**
 * A server after two full reads: the second one reads with the asks the first one filed and pushes
 * them, so no push is due when a test starts.
 */
async function startServer() {
  server = await createApp({ dbPath: ':memory:', disableTimer: true, configOverride: config, uploadsDir: dir });
  await server.sync.syncNow(false);
  await server.sync.syncNow(true);
  await pushesSettled();
}

/**
 * Waits until the pushes a sync started are done: each checks T3 before it goes. They are done when
 * no history read is in flight or answered and no push was tried for 50 ms.
 */
async function pushesSettled() {
  for (let seen = -1; seen !== pushed.tries.length || readsInFlight() > 0 || msSinceLastRead() < 50; ) {
    seen = pushed.tries.length;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  pushed.threads.length = 0;
  pushed.fingerprints.clear();
  pushed.undeliverable.clear();
  pushed.tries.length = 0;
  pushed.ofTheDay.clear();
  pushed.days.length = 0;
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
  // A stand-in T3 database, thrown away after the test: no fsync for each seeded row.
  projection.exec('PRAGMA synchronous = OFF');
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

  // Agents hand work on to threads of T3's own, hundreds in a day, and those show nothing in the inbox.
  it.each(NON_ROOT_THREAD_PREFIXES)('reads only the fingerprint while a helper works in %s', async (prefix) => {
    seedOpenAsks();
    await startServer();
    const helper = `${prefix}th-run:1`;
    const now = new Date().toISOString();
    const works: (() => void)[] = [
      () => seedThread(helper, 'Alpha Helper', now),
      () => seedRun('run-helper', helper, 'running', now, null),
      () => seedMessage('m-helper', helper, 'user', 'Read the pages', now, 'run-helper'),
      () => seedTurnItem('req-helper', helper, 'approval_request', 'waiting', now, { requestId: 'req-helper', title: 'Read them' }),
      () => seedMessage('m-helper-asks', helper, 'assistant', ASK, now, 'run-helper'),
      () => seedTurnItem('ti-helper', helper, 'assistant_message', 'running', now, { messageId: 'm-helper-asks', runId: 'run-helper' }),
      () => setStatus('runs', 'run-helper', 'completed'),
      () => seedMessage('m-helper-last', helper, 'assistant', 'I read them.', now),
      () => seedThread(helper, 'Alpha Helper, done', now, { settledAt: now }),
    ];
    for (const [at, work] of works.entries()) {
      work();
      bumpDbMtime();
      const reads = await readsDuring(() => server!.sync.syncT3Fast());
      expect([at, reads.map(isMark)]).toEqual([at, [true]]);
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
    expect(everything(sqlCalls().slice(before))).toBe(true);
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
    expect(everything(full)).toBe(true);
  });

  it('reads everything again on a watch tick after five minutes', async () => {
    seedOpenAsks();
    await startServer();
    moveClocks(5 * 60_000 + 1_000, 5 * 60_000 + 1_000);
    busyThreadWrite();
    const reads = await readsDuring(() => server!.sync.syncT3Fast());
    expect(everything(reads)).toBe(true);
  });

  it('reads everything again on the 30-second sync after five minutes, once T3 wrote anything', async () => {
    seedOpenAsks();
    await startServer();
    moveClocks(5 * 60_000 + 1_000, 5 * 60_000 + 1_000);
    busyThreadWrite();
    const reads = await readsDuring(() => server!.sync.syncNow(true, { cached: true }));
    expect(everything(reads)).toBe(true);
  });

  // The same files give the same answers, so a laptop where no agent works starts no reader. An hour
  // is the limit, for what a file's time and size could miss. What counts the last 24 hours moves on
  // every five minutes, with one start that reads the subagents and the runs.
  it('starts no reader on the 30-second sync while T3 writes nothing, for up to an hour', async () => {
    const hour = Math.ceil(Date.now() / 3_600_000) * 3_600_000;
    vi.spyOn(Date, 'now').mockReturnValue(hour);
    seedOpenAsks();
    await startServer();
    const sync = () => server!.sync.syncNow(true, { cached: true });
    expect(await readsDuring(sync)).toEqual([]);
    expect(openCardThreads()).toEqual(new Set(['th-ask', 'th-approve', 'th-question']));
    vi.spyOn(Date, 'now').mockReturnValue(hour + 5 * 60_000);
    expect(await readsDuring(sync)).toHaveLength(1);
    expect(await readsDuring(sync)).toEqual([]);
    moveClocks(0, 61 * 60_000);
    const reads = await readsDuring(sync);
    expect(everything(reads)).toBe(true);
  });

  it('reads on the next 30-second sync after T3 wrote something an ask depends on', async () => {
    seedOpenAsks();
    await startServer();
    setStatus('turn_items', 'req-approve', 'completed');
    bumpDbMtime();
    await server!.sync.syncNow(true, { cached: true });
    expect(openCardThreads()).toEqual(new Set(['th-ask', 'th-question']));
  });

  // SQLite writes a change to the file a moment before readers see it. A read in that moment gets the
  // old answer, and afterwards the file looks the same.
  it('reads once more after a write so new that the last read may have missed it', async () => {
    seedOpenAsks();
    bumpDbMtime(0);
    const written = fs.statSync(file('statev2.sqlite')).mtimeMs;
    vi.spyOn(Date, 'now').mockReturnValue(written + 500);
    await startServer();
    setStatus('turn_items', 'req-approve', 'completed');
    fs.utimesSync(file('statev2.sqlite'), new Date(written), new Date(written));
    await server!.sync.syncNow(true, { cached: true });
    expect(openCardThreads()).toEqual(new Set(['th-ask', 'th-question']));
  });

  it('reads the fingerprint once more when T3 stops writing, and not on every 30-second sync after that', async () => {
    seedOpenAsks();
    const hour = Math.floor(Date.now() / 3_600_000) * 3_600_000;
    fs.utimesSync(file('statev2.sqlite'), new Date(hour), new Date(hour));
    const clock = vi.spyOn(Date, 'now').mockReturnValue(hour + 500);
    await startServer();
    clock.mockReturnValue(hour + 30_000);
    const sync = () => server!.sync.syncNow(true, { cached: true });
    expect((await readsDuring(sync)).map(isMark)).toEqual([true]);
    expect(await readsDuring(sync)).toEqual([]);
    // What was read while T3 wrote still counts for five minutes, and not for an hour.
    moveClocks(0, 6 * 60_000);
    expect(everything(await readsDuring(sync))).toBe(true);
  });

  it('reads everything on the first pass of a new server', async () => {
    seedOpenAsks();
    await startServer();
    await server!.app.close();
    server = await createApp({ dbPath: ':memory:', disableTimer: true, configOverride: config, uploadsDir: dir });
    const reads = await readsDuring(() => server!.sync.syncNow(true, { cached: true }));
    expect(everything(reads)).toBe(true);
  });

  it('reads everything when the database file is replaced', async () => {
    seedOpenAsks();
    await startServer();
    projection.close();
    fs.copyFileSync(file('statev2.sqlite'), file('statev2.copy'));
    fs.renameSync(file('statev2.copy'), file('statev2.sqlite'));
    projection = new DatabaseSync(file('statev2.sqlite'));
    // A stand-in T3 database, thrown away after the test: no fsync for each seeded row.
    projection.exec('PRAGMA synchronous = OFF');
    bumpDbMtime(3000);
    const reads = await readsDuring(() => server!.sync.syncT3Fast());
    expect(everything(reads)).toBe(true);
  });

  it('counts a fingerprint read that fails as a change', async () => {
    seedOpenAsks();
    await startServer();
    fs.writeFileSync(file('fail-mark'), '');
    busyThreadWrite();
    const reads = await readsDuring(() => server!.sync.syncT3Fast());
    expect(everything(reads)).toBe(true);
    // The next tick does not trust the failed read either.
    busyThreadWrite();
    const again = await readsDuring(() => server!.sync.syncT3Fast());
    expect(everything(again)).toBe(true);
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
    expect(everything(reads)).toBe(true);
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
    expect(everything(reads)).toBe(true);
  });

  it('counts a fingerprint read that comes back incomplete as a change', async () => {
    seedOpenAsks();
    await startServer();
    fs.writeFileSync(file('partial-mark'), '');
    busyThreadWrite();
    const reads = await readsDuring(() => server!.sync.syncT3Fast());
    expect(everything(reads)).toBe(true);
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
    [
      'a thread moved to another machine',
      () => seedThread('th-ask', 'Alpha Decision', t0, { handoff: { state: 'departed', label: 'Studio' } }),
      (open) => expect(open.has('th-ask')).toBe(false),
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

  it("a question of T3's in the thread of a scheduled task, from when it is asked until it is answered", async () => {
    seedOpenAsks();
    const nightly = 'thread:project:nightly:1';
    seedThread(nightly, 'Alpha Nightly');
    await startServer();
    seedTurnItem('req-nightly', nightly, 'user_input_request', 'waiting', new Date().toISOString(), {
      requestId: 'req-nightly', questions: [{ id: 'q1', header: 'Day', question: 'Which day?', options: [{ label: 'Monday' }] }],
    });
    bumpDbMtime(9000);
    expect((await server!.sync.syncT3Fast()).ran).toBe(true);
    expect(openCardThreads().has(nightly)).toBe(true);
    setStatus('turn_items', 'req-nightly', 'completed');
    bumpDbMtime(12000);
    expect((await server!.sync.syncT3Fast()).ran).toBe(true);
    expect(openCardThreads().has(nightly)).toBe(false);
  });
});

describe('sends and pushes decide on a fresh read', () => {
  const DRAFT_ONE =
    '**Draft for Alex, Email**\n\nHello Alex, the first version of the note.\n\nNEEDS YOU\nNeeds operator: Approve the note\nDefault: Hold it';
  const DRAFT_TWO =
    'Discard the previous draft.\n\n**Draft for Alex, Email**\n\nHello Alex, the second version of the note.\n\nNEEDS YOU\nNeeds operator: Approve the note\nDefault: Hold it';

  /** An assistant message a running run has published: its turn item is complete. */
  const publish = (id: string, text: string, at: string) => {
    seedMessage(id, 'th-run', 'assistant', text, at, 'run-1');
    seedTurnItem(`ti-${id}`, 'th-run', 'assistant_message', 'completed', at, { runId: 'run-1', messageId: id });
  };

  const pendingDrafts = () => server!.store.listComms().filter((c) => c.state === 'pending_review');

  it('shows a draft written during a running run on the next watch tick', async () => {
    seedOpenAsks();
    publish('m-d1', DRAFT_ONE, t1);
    await startServer();
    expect(pendingDrafts().map((c) => c.preview)).toEqual([expect.stringContaining('first version')]);
    busyThreadWrite();
    await server!.sync.syncT3Fast();
    publish('m-d2', DRAFT_TWO, t2);
    bumpDbMtime(9000);
    expect((await server!.sync.syncT3Fast()).ran).toBe(true);
    expect(pendingDrafts().map((c) => c.preview)).toEqual([expect.stringContaining('second version')]);
  });

  it('refuses to confirm a draft replaced in T3 even when the fingerprint did not see it', async () => {
    seedOpenAsks();
    publish('m-d1', DRAFT_ONE, t1);
    await startServer();
    const [oldDraft] = pendingDrafts();
    await freezeFingerprint();
    publish('m-d2', DRAFT_TWO, t2);
    bumpDbMtime(9000);
    await server!.sync.syncT3Fast();
    await server!.sync.syncNow(true, { cached: true });
    expect(server!.store.getCommsById(oldDraft.id)?.state).toBe('pending_review');
    const res = await server!.app.inject({
      method: 'POST',
      url: `/api/comms/${encodeURIComponent(oldDraft.id)}/confirm`,
      payload: { action: 'approved_sent' },
    });
    expect(res.statusCode).toBe(409);
    expect(sends()).toEqual([]);
  });

  const post = (url: string, payload: Record<string, unknown>) => server!.app.inject({ method: 'POST', url, payload });

  it.each([
    ['reply', { message: 'Use Redis.' }],
    ['decide', { decisions: [{ index: 0, choice: 'default' }] }],
    ['take-default', {}],
  ] as const)('checks the ask in T3 itself before %s, past anything kept', async (route, payload) => {
    seedOpenAsks();
    await startServer();
    await freezeFingerprint();
    const card = server!.store.listCards('open').find((c) => c.threadId === 'th-ask')!;
    fs.writeFileSync(file('fail-reads'), '');
    const failing = await post(`/api/cards/${encodeURIComponent(card.id)}/${route}`, payload);
    expect(failing.statusCode).toBe(503);
    fs.rmSync(file('fail-reads'));
    // Answered in T3 meanwhile: the fingerprint cannot see it, the check before sending can.
    seedMessage('m-reply', 'th-ask', 'user', 'Use Redis for the cache.', new Date().toISOString());
    bumpDbMtime(9000);
    const res = await post(`/api/cards/${encodeURIComponent(card.id)}/${route}`, payload);
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toContain('changed or was closed');
    expect(sends()).toEqual([]);
  });

  it('refuses to send a replaced draft back for revision', async () => {
    seedOpenAsks();
    publish('m-d1', DRAFT_ONE, t1);
    await startServer();
    const [oldDraft] = pendingDrafts();
    await freezeFingerprint();
    publish('m-d2', DRAFT_TWO, t2);
    bumpDbMtime(9000);
    await server!.sync.syncNow(true, { cached: true });
    const res = await post(`/api/comms/${encodeURIComponent(oldDraft.id)}/action`, {
      action: 'request_revision',
      revisionNote: 'Shorter, please.',
    });
    expect(res.statusCode).toBe(409);
    expect(sends()).toEqual([]);
  });

  it('sends nothing for a draft when the read before it fails', async () => {
    seedOpenAsks();
    publish('m-d1', DRAFT_ONE, t1);
    await startServer();
    const [draft] = pendingDrafts();
    // T3 changed since the last read, so the confirm must read it first.
    bumpDbMtime(9000);
    fs.writeFileSync(file('fail-reads'), '');
    const res = await post(`/api/comms/${encodeURIComponent(draft.id)}/confirm`, { action: 'approved_sent' });
    expect(res.statusCode).toBe(503);
    expect(sends()).toEqual([]);
  });

  it('pushes only after a fresh read, so a thread renamed to an excluded title gets no push', async () => {
    seedOpenAsks();
    seedThread('th-general', 'General', t0);
    seedMessage('m-general', 'th-general', 'assistant', ASK.replace('cache backend', 'release day'), t0);
    // Quiet until the general ask exists, so its first push is still due.
    await startServer();
    pushed.fingerprints.clear();
    pushed.threads.length = 0;
    for (const card of server!.store.listCards('open')) {
      if (card.threadId !== 'th-general') pushed.fingerprints.add(card.fingerprint);
    }
    await freezeFingerprint();
    pushed.threads.length = 0;
    seedThread('th-general', 'Private', t0);
    bumpDbMtime(9000);
    await server!.sync.syncNow(true, { cached: true });
    await vi.waitFor(async () => {
      expect(server!.store.listCards('open').some((c) => c.threadId === 'th-general')).toBe(false);
    });
    expect(pushed.threads).not.toContain('th-general');
  });

  it('pushes a due card from a sync that reused kept answers, after a fresh read', async () => {
    seedOpenAsks();
    await startServer();
    const card = server!.store.listCards('open').find((c) => c.threadId === 'th-ask')!;
    pushed.fingerprints.delete(card.fingerprint);
    pushed.threads.length = 0;
    const reads = await readsDuring(async () => {
      await server!.sync.syncNow(true, { cached: true });
      await vi.waitFor(() => expect(pushed.threads).toContain('th-ask'));
    });
    expect(everything(reads)).toBe(true);
  });

  it('tells of all cards whose day has come at once, after a fresh read for those of this computer', async () => {
    const here = await dayHasCome();
    await server!.sync.syncNow(true, { cached: true });
    await vi.waitFor(() => expect(pushed.days.flat()).toContain(here));
    expect(pushed.days.map((cards) => [...cards].sort())).toEqual([[here, 'elsewhere'].sort()]);
  });

  it('holds up the alert of a day one minute at most for a card that reaches no device', async () => {
    const here = await dayHasCome();
    pushed.undeliverable.add(here).add('elsewhere');
    const look = async () => {
      await server!.sync.syncNow(true, { cached: true });
      await pushesSettled();
    };
    await look();
    pushed.undeliverable.delete('elsewhere');
    await look();
    expect(pushed.days).toEqual([]);
    moveClocks(61_000, 61_000);
    await look();
    expect(pushed.days).toEqual([['elsewhere']]);
  });

  /** A card of this computer, which gets its name back, and one from elsewhere are both for today, and nobody was told. */
  async function dayHasCome(): Promise<string> {
    seedOpenAsks();
    await startServer();
    const { fingerprint, ...card } = server!.store.listCards('open').find((c) => c.threadId === 'th-ask')!;
    server!.store.upsertCard({ ...card, id: 'elsewhere', fingerprint: 'elsewhere', threadId: null, askMessageId: null, metadata: {} });
    pushed.fingerprints.delete(fingerprint);
    pushed.ofTheDay.add(fingerprint).add('elsewhere');
    return fingerprint;
  }
});

describe('fresh reads stay bounded', () => {
  const DRAFT =
    '**Draft for Alex, Email**\n\nHello Alex, a short note.\n\nNEEDS YOU\nNeeds operator: Approve the note\nDefault: Hold it';

  it('confirms a draft when only the pending requests read fails, as on an older T3', async () => {
    seedOpenAsks();
    seedMessage('m-draft', 'th-run', 'assistant', DRAFT, t1, 'run-1');
    seedTurnItem('ti-m-draft', 'th-run', 'assistant_message', 'completed', t1, { runId: 'run-1', messageId: 'm-draft' });
    await startServer();
    const [draft] = server!.store.listComms().filter((c) => c.state === 'pending_review');
    fs.writeFileSync(file('fail-requests'), '');
    bumpDbMtime(9000);
    const res = await server!.app.inject({
      method: 'POST',
      url: `/api/comms/${encodeURIComponent(draft.id)}/confirm`,
      payload: { action: 'approved_sent' },
    });
    // It gets past the read to the send, which this stand-in folder cannot make.
    expect([409, 503], res.body).not.toContain(res.statusCode);
    expect(res.json().error).toMatch(/t3 command cannot reach/);
  });

  it('retries a read that keeps failing once per database change, not on every tick', async () => {
    seedOpenAsks();
    await startServer();
    fs.writeFileSync(file('fail-workers'), '');
    setStatus('turn_items', 'req-approve', 'completed');
    bumpDbMtime(9000);
    await server!.sync.syncT3Fast();
    const retry = await readsDuring(() => server!.sync.syncT3Fast());
    expect(everything(retry)).toBe(true);
    for (let i = 0; i < 3; i += 1) {
      expect(await readsDuring(() => server!.sync.syncT3Fast())).toEqual([]);
    }
  });

  it('reads once for an alert that reaches no device, not on every sync', async () => {
    seedOpenAsks();
    await startServer();
    const card = server!.store.listCards('open').find((c) => c.threadId === 'th-ask')!;
    pushed.fingerprints.delete(card.fingerprint);
    pushed.undeliverable.add(card.fingerprint);
    pushed.tries.length = 0;
    pushed.threads.length = 0;
    await server!.sync.syncNow(true, { cached: true });
    await vi.waitFor(() => expect(pushed.tries).toContain('th-ask'));
    const later = await readsDuring(async () => {
      await server!.sync.syncNow(true, { cached: true });
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    expect(later.filter((q) => !isMark(q))).toEqual([]);
    expect(pushed.threads).not.toContain('th-ask');
  });
});

describe('the fingerprint and kept answers stay honest', () => {
  it('sees a thread renamed to a title of the same length', async () => {
    seedOpenAsks();
    seedThread('th-general', 'General', t0);
    await startServer();
    busyThreadWrite();
    await server!.sync.syncT3Fast();
    seedThread('th-general', 'Private', t0);
    bumpDbMtime(9000);
    expect((await server!.sync.syncT3Fast()).ran).toBe(true);
  });

  it('closes the card of a thread that is settled while a sync waits for something else', async () => {
    seedOpenAsks();
    await startServer();
    expect(openCardThreads().has('th-ask')).toBe(true);
    vi.mocked(collectHealthAndUsage).mockImplementationOnce(async () => {
      seedThread('th-ask', 'Alpha Decision', t0, { settledOverride: 'settled' });
      moveClocks(5000, 5000);
      return { health: [], subscriptions: [], alertCards: [], failedSourcePrefixes: [] } as unknown as Awaited<ReturnType<typeof collectHealthAndUsage>>;
    });
    await server!.sync.syncNow(false);
    expect(openCardThreads().has('th-ask')).toBe(false);
  });

  it('closes a question that finished and then lost its row in T3', async () => {
    seedOpenAsks();
    seedThread('th-progress', 'Alpha Progress', t0);
    seedTurnItem('req-progress', 'th-progress', 'user_input_request', 'in_progress', t0, {
      requestId: 'req-progress',
      questions: [{ id: 'q1', header: 'Size', question: 'Which size?', options: [{ label: 'Small' }] }],
    });
    await startServer();
    expect(openCardThreads().has('th-progress')).toBe(true);
    busyThreadWrite();
    await server!.sync.syncT3Fast();
    setStatus('turn_items', 'req-progress', 'completed');
    projection.prepare(`DELETE FROM orchestration_v2_projection_turn_items WHERE turn_item_id = ?`).run(shaped('req-progress'));
    bumpDbMtime(9000);
    expect((await server!.sync.syncT3Fast()).ran).toBe(true);
    await server!.sync.syncNow(false);
    expect(openCardThreads().has('th-progress')).toBe(false);
  });

  it('opens a removed question again when T3 lists it as waiting again', async () => {
    seedOpenAsks();
    await startServer();
    const card = server!.store.listCards('open').find((c) => c.threadId === 'th-question')!;
    projection.prepare(`DELETE FROM orchestration_v2_projection_turn_items WHERE turn_item_id = ?`).run(shaped('req-question'));
    await server!.sync.syncNow(false);
    expect(server!.store.getCardById(card.id)?.status).toBe('open');
    await server!.sync.syncNow(false);
    expect(server!.store.getCardById(card.id)).toMatchObject({ status: 'done', resolutionNote: 't3_request_removed' });
    seedTurnItem('req-question', 'th-question', 'user_input_request', 'waiting', t0, {
      requestId: 'req-question',
      questions: [{ id: 'q1', header: 'Region', question: 'Which region?', options: [{ label: 'East' }] }],
    });
    await server!.sync.syncNow(false);
    expect(server!.store.getCardById(card.id)?.status).toBe('open');
  });

  it('returns a removed question to the snooze or the hidden state it had when T3 lists it again', async () => {
    seedOpenAsks();
    await startServer();
    const card = server!.store.listCards('open').find((c) => c.threadId === 'th-question')!;
    const until = new Date(Date.now() + 24 * 3_600_000).toISOString();
    const drop = async () => {
      projection.prepare(`DELETE FROM orchestration_v2_projection_turn_items WHERE turn_item_id = ?`).run(shaped('req-question'));
      await server!.sync.syncNow(false);
      await server!.sync.syncNow(false);
      expect(server!.store.getCardById(card.id)).toMatchObject({ status: 'done', resolutionNote: 't3_request_removed' });
    };
    const list = async (question: string) => {
      seedTurnItem('req-question', 'th-question', 'user_input_request', 'waiting', t0, {
        requestId: 'req-question', questions: [{ id: 'q1', header: 'Region', question, options: [{ label: 'East' }] }],
      });
      await server!.sync.syncNow(false);
      return server!.store.getCardById(card.id);
    };
    server!.store.updateCardStatus(card.id, 'snoozed', { snoozedUntil: until });
    await drop();
    expect(await list('Which region?')).toMatchObject({ status: 'snoozed', snoozedUntil: until, resolvedAt: null });
    server!.store.updateCardStatus(card.id, 'hidden', { resolutionNote: 'hidden_by_operator' });
    await drop();
    expect(await list('Which region?')).toMatchObject({ status: 'hidden', resolutionNote: 'hidden_by_operator' });
    // A snooze without a time lasts until the person opens the card.
    server!.store.updateCardStatus(card.id, 'snoozed', { snoozedUntil: null });
    await drop();
    expect(await list('Which region?')).toMatchObject({ status: 'snoozed', snoozedUntil: null });
    // Another question under the same item is news, and shows at once.
    server!.store.updateCardStatus(card.id, 'snoozed', { snoozedUntil: until });
    await drop();
    expect(await list('Which country?')).toMatchObject({ status: 'open', snoozedUntil: null });
    // A rule hides it while the rule is there, and no longer.
    const rule = server!.store.addRule({
      ruleType: 'suppress', matchField: 'keyword', matchValue: 'Which country', priorityOverride: null, reason: 'Not mine', active: true,
    });
    server!.sync.reapplyRules();
    expect(server!.store.getCardById(card.id)?.status).toBe('hidden');
    await drop();
    expect(await list('Which country?')).toMatchObject({ status: 'hidden', resolutionNote: 'suppressed_by_rule' });
    // What the person hid stays theirs, also while a rule matches it.
    server!.store.updateCardStatus(card.id, 'hidden', { resolutionNote: 'hidden_by_operator' });
    await drop();
    expect(await list('Which country?')).toMatchObject({ status: 'hidden', resolutionNote: 'hidden_by_operator' });
    server!.store.updateCardStatus(card.id, 'hidden', { resolutionNote: 'suppressed_by_rule' });
    await drop();
    server!.store.deleteRule(rule.id);
    server!.sync.reapplyRules();
    expect(await list('Which country?')).toMatchObject({ status: 'open', resolutionNote: null });
  });

  it('opens a question, also a hidden one, when its thread comes back from the archive', async () => {
    seedOpenAsks();
    await startServer();
    const card = server!.store.listCards('open').find((c) => c.threadId === 'th-question')!;
    const archive = (at: string | null) =>
      projection.prepare(`UPDATE orchestration_v2_projection_threads SET archived_at = ? WHERE thread_id = 'th-question'`).run(at);
    for (const status of ['open', 'hidden'] as const) {
      server!.store.updateCardStatus(card.id, status);
      archive(new Date().toISOString());
      await server!.sync.syncNow(false);
      expect(server!.store.getCardById(card.id)?.status).toBe('done');
      archive(null);
      await server!.sync.syncNow(false);
      expect(server!.store.getCardById(card.id)?.status).toBe('open');
    }
  });

  it('opens a removed question whose snooze ended while T3 did not list it', async () => {
    seedOpenAsks();
    await startServer();
    const card = server!.store.listCards('open').find((c) => c.threadId === 'th-question')!;
    server!.store.updateCardStatus(card.id, 'snoozed', { snoozedUntil: new Date(Date.now() + 24 * 3_600_000).toISOString() });
    projection.prepare(`DELETE FROM orchestration_v2_projection_turn_items WHERE turn_item_id = ?`).run(shaped('req-question'));
    await server!.sync.syncNow(false);
    await server!.sync.syncNow(false);
    seedTurnItem('req-question', 'th-question', 'user_input_request', 'waiting', t0, {
      requestId: 'req-question',
      questions: [{ id: 'q1', header: 'Region', question: 'Which region?', options: [{ label: 'East' }] }],
    });
    moveClocks(25 * 3_600_000, 25 * 3_600_000);
    await server!.sync.syncNow(false);
    expect(server!.store.getCardById(card.id)).toMatchObject({ status: 'open', snoozedUntil: null });
  });

  it('lets kept answers expire five minutes after they were read when the wall clock moves back', async () => {
    seedOpenAsks();
    await startServer();
    moveClocks(-55 * 60_000, 5 * 60_000 + 1_000);
    busyThreadWrite();
    const reads = await readsDuring(() => server!.sync.syncT3Fast());
    expect(everything(reads)).toBe(true);
  });

  it('reads on the next watch tick after a failed read, with no database change', async () => {
    seedOpenAsks();
    await startServer();
    fs.writeFileSync(file('fail-workers'), '');
    // A change the fingerprint sees, so the tick reads, and one of its reads fails.
    setStatus('turn_items', 'req-approve', 'completed');
    bumpDbMtime(9000);
    const failing = await readsDuring(() => server!.sync.syncT3Fast());
    expect(failing.some((query) => query.includes('projection_subagents'))).toBe(true);
    fs.rmSync(file('fail-workers'));
    const reads = await readsDuring(() => server!.sync.syncT3Fast());
    expect(everything(reads)).toBe(true);
  });

  it('reads on the next watch tick after the reader was replaced, with no database change', async () => {
    seedOpenAsks();
    await startServer();
    fs.rmSync(file('t3.cjs'));
    fs.writeFileSync(file('t3.cjs'), fixtureCli + '\n// replaced\n', { mode: 0o700 });
    const reads = await readsDuring(() => server!.sync.syncT3Fast());
    expect(everything(reads)).toBe(true);
  });
});
