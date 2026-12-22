import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { T3_CHANGE_MARK_TAG, t3ChangeMarkSql, userRowRetiresDraft } from '../collectors/t3.js';
import { loadConfig } from '../config.js';
import { createApp } from '../index.js';
import { shaped, t3Id } from './t3-id-shapes.js';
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
}));
vi.mock('../services/push.js', () => ({
  PushService: class {
    getPublicKey() {
      return null;
    }
    wouldNotify(card: { fingerprint: string }) {
      return !pushed.fingerprints.has(card.fingerprint);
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
// With inject.json it writes rows to T3 just before the first read that matches, as T3 would while a
// read is out. Any other command is a send: it is logged and answered as a delivered message. The
// temp folder is named userdata, so sends reach the stand-in CLI.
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
  if (query.replace(/\\s+/g, ' ').includes('WHERE i.turn_item_id IN (') && fs.existsSync(file('fail-resolve'))) {
    process.stderr.write('database is locked');
    process.exit(2);
  }
  if (query.includes('AS lineage_parent_id') && fs.existsSync(file('fail-exclusion'))) {
    process.stderr.write('database is locked');
    process.exit(2);
  }
  if (!isMark && fs.existsSync(file('inject.json'))) {
    const inject = JSON.parse(fs.readFileSync(file('inject.json'), 'utf8'));
    if (query.replace(/\\s+/g, ' ').includes(inject.match)) {
      fs.rmSync(file('inject.json'));
      const { DatabaseSync } = require('node:sqlite');
      const w = new DatabaseSync(file('statev2.sqlite'));
      for (const [sql, params] of inject.stmts) w.prepare(sql).run(...params);
      w.close();
      fs.appendFileSync(file('sql-calls.log'), JSON.stringify('-- injected before this read') + '\\n');
    }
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

/** Commands sent to T3 other than history reads. */
function sends(): string[][] {
  if (!fs.existsSync(file('cli-calls.log'))) return [];
  return fs.readFileSync(file('cli-calls.log'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as string[]);
}

/** From here on, the fingerprint keeps the answer it gives on its next read. */
async function freezeFingerprint() {
  fs.writeFileSync(file('freeze-mark'), '');
  await server!.sync.syncNow(true, { cached: true });
  fs.rmSync(file('freeze-mark'));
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

/** Waits until the pushes a sync started are done: each checks T3 before it goes. */
async function pushesSettled() {
  for (let seen = -1; seen !== pushed.tries.length; ) {
    seen = pushed.tries.length;
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  pushed.threads.length = 0;
  pushed.fingerprints.clear();
  pushed.undeliverable.clear();
  pushed.tries.length = 0;
  toolCalls = 0;
  dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-probe-')), 'userdata');
  fs.mkdirSync(dir);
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
  fs.rmSync(path.dirname(dir), { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});



const DRAFT_ONE =
  '**Draft for Alex, Email**\n\nHello Alex, the first version of the note.\n\nNEEDS YOU\nNeeds operator: Approve the note\nDefault: Hold it';
const DRAFT_TWO =
  'Discard the previous draft.\n\n**Draft for Alex, Email**\n\nHello Alex, the second version of the note.\n\nNEEDS YOU\nNeeds operator: Approve the note\nDefault: Hold it';
const DRAFT_OTHER =
  '**Draft for Sam, Email**\n\nHello Sam, a separate note about the venue.\n\nNEEDS YOU\nNeeds operator: Approve the venue note\nDefault: Hold it';
const publish = (id: string, text: string, at: string) => {
  seedMessage(id, 'th-run', 'assistant', text, at, 'run-1');
  seedTurnItem(`ti-${id}`, 'th-run', 'assistant_message', 'completed', at, { runId: 'run-1', messageId: id });
};
const pendingDrafts = () => server!.store.listComms().filter((c) => c.state === 'pending_review');
const post = (url: string, payload: Record<string, unknown>) => server!.app.inject({ method: 'POST', url, payload });
const confirm = (id: string) => post(`/api/comms/${encodeURIComponent(id)}/confirm`, { action: 'approved_sent' });
const settle = () => new Promise((r) => setTimeout(r, 1500));

/** A server holding one pending draft, m-d1 for Alex, from a running run. */
async function draftServer() {
  seedOpenAsks();
  publish('m-d1', DRAFT_ONE, t1);
  await startServer();
  const drafts = pendingDrafts();
  expect(drafts).toHaveLength(1);
  return drafts[0];
}

/** Confirms twice: the second is the retry a person makes after a refusal. */
async function expectRefusedTwice(id: string) {
  const first = await confirm(id);
  const retry = await confirm(id);
  expect([first.statusCode, retry.statusCode]).toEqual([409, 409]);
  expect(sends()).toEqual([]);
}

describe('a draft sends only while T3 still shows it as current', { timeout: 60_000 }, () => {
  it('refuses a draft whose source message was deleted, also on a retry', async () => {
    const draft = await draftServer();
    projection.prepare(`DELETE FROM orchestration_v2_projection_messages WHERE message_id = ?`).run(shaped('m-d1'));
    projection.prepare(`DELETE FROM orchestration_v2_projection_turn_items WHERE turn_item_id = ?`).run(shaped('ti-m-d1'));
    bumpDbMtime(9000);
    await server!.sync.syncT3Fast();
    await expectRefusedTwice(draft.id);
  });

  it('refuses a draft whose run was rolled back', async () => {
    const draft = await draftServer();
    projection.prepare(`DELETE FROM orchestration_v2_projection_messages WHERE run_id = 'run-1'`).run();
    projection.prepare(`DELETE FROM orchestration_v2_projection_turn_items WHERE run_id = 'run-1'`).run();
    projection.prepare(`DELETE FROM orchestration_v2_projection_runs WHERE run_id = 'run-1'`).run();
    bumpDbMtime(9000);
    await server!.sync.syncT3Fast();
    await expectRefusedTwice(draft.id);
  });

  it('refuses a draft the user told the agent to discard', async () => {
    const draft = await draftServer();
    seedMessage('m-discard', 'th-run', 'user', 'Discard that draft, do not send it.', new Date().toISOString(), 'run-1');
    bumpDbMtime(9000);
    await server!.sync.syncT3Fast();
    await expectRefusedTwice(draft.id);
  });

  it('refuses a draft replaced while the read before the send was out', async () => {
    const draft = await draftServer();
    busyThreadWrite();
    // The replacement lands while the confirm's earlier reads are out: here its exclusion lookup.
    fs.writeFileSync(
      file('inject.json'),
      JSON.stringify({
        match: 'SELECT title FROM orchestration_v2_projection_threads WHERE thread_id',
        stmts: [
          [
            `INSERT INTO orchestration_v2_projection_messages (message_id, thread_id, run_id, role, streaming, created_at, updated_at, payload_json)
             VALUES (?, 'th-run', 'run-1', 'assistant', 0, ?, ?, ?)`,
            [shaped('m-d2'), t2, t2, JSON.stringify({ createdBy: 'agent', text: DRAFT_TWO, runId: 'run-1' })],
          ],
        ],
      })
    );
    const res = await confirm(draft.id);
    expect(fs.existsSync(file('inject.json'))).toBe(false);
    expect(res.statusCode).toBe(409);
    expect(sends()).toEqual([]);
  });

  /** Moves everything in the draft's thread 16 days back, past the window the full read scans. */
  function ageDraftThread(ids: string[]) {
    const old = (ms: number) => new Date(Date.now() - 16 * 24 * 3600 * 1000 + ms).toISOString();
    ['m-run-user', ...ids].forEach((id, i) => {
      projection.prepare(`UPDATE orchestration_v2_projection_messages SET created_at = ?, updated_at = ? WHERE message_id = ?`).run(old(i * 1000), old(i * 1000), shaped(id));
    });
    projection.prepare(`UPDATE orchestration_v2_projection_turn_items SET updated_at = ? WHERE thread_id = 'th-run'`).run(old(5000));
    projection.prepare(`UPDATE orchestration_v2_projection_runs SET requested_at = ? WHERE run_id = 'run-1'`).run(old(0));
    seedThread('th-run', 'Alpha Running', old(5000));
    bumpDbMtime(9000);
  }

  it('refuses a replaced draft in a thread older than the scan window, also on a retry', async () => {
    const draft = await draftServer();
    await freezeFingerprint();
    publish('m-d2', DRAFT_TWO, t2);
    ageDraftThread(['m-d1', 'm-d2']);
    await expectRefusedTwice(draft.id);
  });

  it('still sends a current draft in a thread older than the scan window', async () => {
    const draft = await draftServer();
    ageDraftThread(['m-d1']);
    const res = await confirm(draft.id);
    expect(res.statusCode).toBe(200);
    expect(sends()).toHaveLength(1);
  });

  it('still sends a current draft in a busy thread with a later draft for someone else', async () => {
    const draft = await draftServer();
    for (let i = 0; i < 5; i += 1) busyThreadWrite();
    publish('m-other', DRAFT_OTHER, t2);
    seedMessage('m-progress', 'th-run', 'assistant', 'Still checking the venue list.', new Date().toISOString(), 'run-1');
    bumpDbMtime(12000);
    const res = await confirm(draft.id);
    expect(res.statusCode).toBe(200);
    expect(sends()).toHaveLength(1);
  });

  it('refuses a draft edited in T3 in place, with no new message or time, in a thread past the scan window', async () => {
    const draft = await draftServer();
    await freezeFingerprint();
    ageDraftThread(['m-d1']);
    projection
      .prepare(`UPDATE orchestration_v2_projection_messages SET payload_json = ? WHERE message_id = ?`)
      .run(JSON.stringify({ createdBy: 'agent', text: DRAFT_ONE.replace('first version', 'edited version'), runId: 'run-1' }), shaped('m-d1'));
    bumpDbMtime(9000);
    await expectRefusedTwice(draft.id);
  });

  it('still sends a draft after the inbox confirmed a draft for someone else in the same thread', async () => {
    const draft = await draftServer();
    seedMessage('m-sent-sam', 'th-run', 'user', 'Sent message to Sam.', new Date().toISOString(), 'run-1');
    bumpDbMtime(9000);
    const res = await confirm(draft.id);
    expect(res.statusCode).toBe(200);
    expect(sends()).toHaveLength(1);
  });

  it('still sends a draft after the operator asks a follow-up question in the thread', async () => {
    const draft = await draftServer();
    seedMessage('m-question', 'th-run', 'user', 'Can you check the venue hours?', new Date().toISOString(), 'run-1');
    bumpDbMtime(9000);
    const res = await confirm(draft.id);
    expect(res.statusCode).toBe(200);
    expect(sends()).toHaveLength(1);
  });

  it('refuses a draft the agent closed with DONE in a thread older than the scan window, also on a retry', async () => {
    const draft = await draftServer();
    await freezeFingerprint();
    seedMessage('m-done', 'th-run', 'assistant', 'Sent the note myself.\n\nDONE', t2, 'run-1');
    ageDraftThread(['m-d1', 'm-done']);
    await expectRefusedTwice(draft.id);
  });

  it('refuses a draft whose source message T3 marked deleted, also on a retry', async () => {
    const draft = await draftServer();
    projection
      .prepare(`UPDATE orchestration_v2_projection_messages SET payload_json = ? WHERE message_id = ?`)
      .run(JSON.stringify({ createdBy: 'agent', text: DRAFT_ONE, runId: 'run-1', deletedAt: new Date().toISOString() }), shaped('m-d1'));
    bumpDbMtime(9000);
    await expectRefusedTwice(draft.id);
  });

  it('refuses a revision for a draft a sync archived', async () => {
    const draft = await draftServer();
    publish('m-d2', DRAFT_TWO, t2);
    bumpDbMtime(9000);
    await server!.sync.syncNow(false);
    expect(server!.store.getCommsById(draft.id)?.state).toBe('archived');
    const res = await post(`/api/comms/${encodeURIComponent(draft.id)}/action`, {
      action: 'request_revision',
      revisionNote: 'Shorter, please.',
    });
    expect(res.statusCode).toBe(409);
    expect(sends()).toEqual([]);
  });
});

describe('an alert pushes only after a clean check of its thread', { timeout: 60_000 }, () => {
  /** An ask in the General thread whose first push is still due. */
  async function dueGeneralAsk() {
    seedOpenAsks();
    seedThread('th-general', 'General', t0);
    seedMessage('m-general', 'th-general', 'assistant', ASK.replace('cache backend', 'release day'), t0);
    await startServer();
    pushed.fingerprints.clear();
    pushed.threads.length = 0;
    for (const card of server!.store.listCards('open')) {
      if (card.threadId !== 'th-general') pushed.fingerprints.add(card.fingerprint);
    }
    expect(server!.store.listCards('open').some((c) => c.threadId === 'th-general')).toBe(true);
  }
  const generalPushes = () => pushed.threads.filter((t) => t === 'th-general').length;

  it('holds the alert of a thread renamed to an excluded title when the exclusion lookup fails', async () => {
    await dueGeneralAsk();
    seedThread('th-general', 'Private', t0);
    bumpDbMtime(9000);
    fs.writeFileSync(file('fail-exclusion'), '');
    await server!.sync.syncNow(true, { cached: true });
    await settle();
    await server!.sync.syncNow(true);
    await settle();
    expect(generalPushes()).toBe(0);
  });

  it('holds the alert when the fresh read and the next periodic read both fail', async () => {
    await dueGeneralAsk();
    // Freeze while the alert counts as sent, so the freezing sync does not push it.
    const general = server!.store.listCards('open').find((c) => c.threadId === 'th-general')!;
    pushed.fingerprints.add(general.fingerprint);
    await freezeFingerprint();
    pushed.fingerprints.delete(general.fingerprint);
    seedThread('th-general', 'Private', t0);
    bumpDbMtime(9000);
    fs.writeFileSync(file('fail-reads'), '');
    await server!.sync.syncNow(true, { cached: true });
    await settle();
    await server!.sync.syncNow(true);
    await settle();
    expect(generalPushes()).toBe(0);
  });

  it('sends a held alert on the next good read while it is still due', async () => {
    await dueGeneralAsk();
    fs.writeFileSync(file('fail-reads'), '');
    await server!.sync.syncNow(true);
    await settle();
    expect(generalPushes()).toBe(0);
    fs.rmSync(file('fail-reads'));
    bumpDbMtime(9000);
    await server!.sync.syncNow(true);
    await vi.waitFor(() => expect(generalPushes()).toBe(1));
  });

  it('does not push a waiting question whose row is gone, from the first miss', async () => {
    seedOpenAsks();
    server = await createApp({ dbPath: ':memory:', disableTimer: true, configOverride: config, uploadsDir: dir });
    await server.sync.syncNow(false);
    await server.sync.syncNow(false);
    expect(openCardThreads().has('th-question')).toBe(true);
    for (const card of server.store.listCards('open')) {
      if (card.threadId !== 'th-question') pushed.fingerprints.add(card.fingerprint);
    }
    projection.prepare(`DELETE FROM orchestration_v2_projection_turn_items WHERE turn_item_id = ?`).run(shaped('req-question'));
    bumpDbMtime(9000);
    await server.sync.syncNow(true);
    await settle();
    expect(pushed.threads.filter((t) => t === 'th-question')).toEqual([]);
  });

  it('looks up a removed request again on the next tick after the lookup failed, with no database change', async () => {
    seedOpenAsks();
    await startServer();
    projection.prepare(`DELETE FROM orchestration_v2_projection_turn_items WHERE turn_item_id = ?`).run(shaped('req-question'));
    bumpDbMtime(9000);
    fs.writeFileSync(file('fail-resolve'), '');
    expect((await server!.sync.syncT3Fast()).ran).toBe(true);
    fs.rmSync(file('fail-resolve'));
    const isLookup = (q: string) => q.replace(/\s+/g, ' ').includes('WHERE i.turn_item_id IN (');
    const reads = await readsDuring(() => server!.sync.syncT3Fast());
    expect(reads.some(isLookup)).toBe(true);
  });
});

describe('IDs in the shapes T3 really writes', { timeout: 60_000 }, () => {
  it('pushes an approval whose request ID has the real shape', async () => {
    seedOpenAsks();
    server = await createApp({ dbPath: ':memory:', disableTimer: true, configOverride: config, uploadsDir: dir });
    await server.sync.syncNow(false);
    await server.sync.syncNow(false);
    for (const card of server.store.listCards('open')) {
      if (card.threadId !== 'th-approve') pushed.fingerprints.add(card.fingerprint);
    }
    await server.sync.syncNow(true);
    await vi.waitFor(() => expect(pushed.threads).toContain('th-approve'), { timeout: 10_000 });
  });

  it('sees an open ask rewritten in place through its real message ID', async () => {
    seedOpenAsks();
    await startServer();
    busyThreadWrite();
    await server!.sync.syncT3Fast();
    projection
      .prepare(`UPDATE orchestration_v2_projection_messages SET payload_json = ? WHERE message_id = ?`)
      .run(JSON.stringify({ createdBy: 'agent', text: ASK.replace('cache backend', 'queue backend') }), shaped('m-ask'));
    bumpDbMtime(9000);
    const reads = await readsDuring(() => server!.sync.syncT3Fast());
    expect(reads.filter((q) => !q.includes(T3_CHANGE_MARK_TAG)).length).toBeGreaterThan(0);
  });

  it('keeps the fingerprint under the reader argument limit with long IDs', () => {
    const ids = (n: number, len: number) => Array.from({ length: n }, (_, i) => t3Id(`row${i}`, len));
    const sixtyOne = t3ChangeMarkSql({ turnItemIds: ids(61, 700), messageIds: ids(61, 700) });
    for (const id of ids(61, 700)) expect(sixtyOne).toContain(id);
    const most = t3ChangeMarkSql({ turnItemIds: ids(250, 700), messageIds: ids(250, 700) });
    expect(Buffer.byteLength(most)).toBeLessThan(128 * 1024);
  });

  /** Moves the draft thread 16 days back, past the window the full read scans. */
  function ageThread(ids: string[]) {
    const old = (ms: number) => new Date(Date.now() - 16 * 24 * 3600 * 1000 + ms).toISOString();
    ['m-run-user', ...ids].forEach((id, i) => {
      projection.prepare(`UPDATE orchestration_v2_projection_messages SET created_at = ?, updated_at = ? WHERE message_id = ?`).run(old(i * 1000), old(i * 1000), shaped(id));
    });
    projection.prepare(`UPDATE orchestration_v2_projection_turn_items SET updated_at = ? WHERE thread_id = 'th-run'`).run(old(5000));
    projection.prepare(`UPDATE orchestration_v2_projection_runs SET requested_at = ? WHERE run_id = 'run-1'`).run(old(0));
    seedThread('th-run', 'Alpha Running', old(5000));
    bumpDbMtime(9000);
  }

  it('confirms a good draft in a 16-day-old thread on the first try', async () => {
    const draft = await draftServer();
    ageThread(['m-d1']);
    const res = await confirm(draft.id);
    expect(res.statusCode).toBe(200);
    expect(sends()).toHaveLength(1);
  });

  it('sends a good draft in a 16-day-old thread back for revision on the first try', async () => {
    const draft = await draftServer();
    ageThread(['m-d1']);
    const res = await post(`/api/comms/${encodeURIComponent(draft.id)}/action`, {
      action: 'request_revision',
      revisionNote: 'Shorter, please.',
    });
    expect(res.statusCode).toBe(200);
    expect(sends()).toHaveLength(1);
  });

  it('refuses a replaced draft in a 16-day-old thread on every try', async () => {
    const draft = await draftServer();
    await freezeFingerprint();
    publish('m-d2', DRAFT_TWO, t2);
    ageThread(['m-d1', 'm-d2']);
    const tries = [await confirm(draft.id), await confirm(draft.id), await confirm(draft.id)];
    expect(tries.map((r) => r.statusCode)).toEqual([409, 409, 409]);
    expect(sends()).toEqual([]);
  });
});

describe('what retires a draft and what does not', { timeout: 60_000 }, () => {
  const draftFor = (contact: string, channel: string, body: string, ask: string) =>
    `**Draft for ${contact}, ${channel}**\n\n${body}\n\nNEEDS YOU\nNeeds operator: ${ask}\nDefault: Hold it`;

  it('confirms the Email draft after the WhatsApp draft for the same person was confirmed', async () => {
    seedOpenAsks();
    publish('m-wa', draftFor('Alex', 'WhatsApp', 'Hello Alex, a short note by message.', 'Approve the message'), t1);
    publish('m-em', draftFor('Alex', 'Email', 'Hello Alex, the longer note by mail.', 'Approve the mail'), t2);
    await startServer();
    const drafts = pendingDrafts();
    const wa = drafts.find((d) => /whatsapp/i.test(d.channel))!;
    const em = drafts.find((d) => /email/i.test(d.channel))!;
    expect((await confirm(wa.id)).statusCode).toBe(200);
    seedMessage('m-sent-alex', 'th-run', 'user', 'Sent message to Alex.', new Date().toISOString(), 'run-1');
    bumpDbMtime(9000);
    expect((await confirm(em.id)).statusCode).toBe(200);
    expect(sends()).toHaveLength(2);
  });

  it('confirms a good draft after 201 status pings', async () => {
    const draft = await draftServer();
    for (let i = 0; i < 201; i += 1) {
      seedMessage(`m-ping-${i}`, 'th-run', 'user', 'status?', new Date(Date.now() - 50_000 + i).toISOString(), 'run-1');
    }
    bumpDbMtime(9000);
    const res = await confirm(draft.id);
    expect(res.statusCode).toBe(200);
  });

  it('refuses a draft whose run was rolled back while its messages stay', async () => {
    const draft = await draftServer();
    setStatus('runs', 'run-1', 'rolled_back');
    bumpDbMtime(9000);
    await expectRefusedTwice(draft.id);
  });

  it('confirms a good draft after a cancellation that was itself rolled back', async () => {
    const draft = await draftServer();
    seedRun('run-2', 'th-run', 'rolled_back', t2, t2);
    seedMessage('m-cancel', 'th-run', 'user', 'Cancel that draft.', new Date().toISOString(), 'run-2');
    bumpDbMtime(9000);
    expect((await confirm(draft.id)).statusCode).toBe(200);
  });

  it('refuses a draft after "hold off"', async () => {
    const draft = await draftServer();
    seedMessage('m-hold', 'th-run', 'user', 'hold off', new Date().toISOString(), 'run-1');
    bumpDbMtime(9000);
    await expectRefusedTwice(draft.id);
  });

  it('refuses a draft a later revised version replaces, even with a reworded ask', async () => {
    const draft = await draftServer();
    publish('m-d2', `Here is the revised version of the same note.\n\n${draftFor('Alex', 'Email', 'Hello Alex, the note again, tighter.', 'Approve the tighter note')}`, t2);
    bumpDbMtime(9000);
    await expectRefusedTwice(draft.id);
  });

  it('keeps two separate drafts for one person and channel both valid', async () => {
    seedOpenAsks();
    publish('m-d1', DRAFT_ONE, t1);
    publish('m-venue', draftFor('Alex', 'Email', 'Hello Alex, a separate note about the venue.', 'Approve the venue note'), t2);
    await startServer();
    const drafts = pendingDrafts();
    expect(drafts).toHaveLength(2);
    const first = drafts.find((d) => d.preview.includes('first version'))!;
    expect((await confirm(first.id)).statusCode).toBe(200);
  });

  const stopping = [
    'Do not send it yet.', "Don't send that.", 'Stop.', 'hold off', 'Wait a moment.', 'Cancel it.',
    'Can you discard that draft?', 'Scrap that one.', 'Drop it.', 'Skip the note.', 'Delete that.',
    'Forget it.', 'Never mind.', 'No need for it.', 'Use the other one instead.', 'Better not send yet.',
    'Leave it for now.', 'Did you check the address? Don\'t send that.',
  ];
  it.each(stopping)('a later "%s" retires a draft', (text) => {
    expect(userRowRetiresDraft(text, 'user')).toBe(true);
  });

  it.each(['status?', 'max lane', 'Sent message to Alex.', 'Revise the draft for Alex: shorter'])(
    'a later "%s" leaves a draft standing', (text) => {
      expect(userRowRetiresDraft(text, 'user')).toBe(false);
    }
  );
});

describe('a request lookup that keeps failing', { timeout: 60_000 }, () => {
  it('is tried once more, then waits for the normal schedule while other rows change', async () => {
    seedOpenAsks();
    await startServer();
    projection.prepare(`DELETE FROM orchestration_v2_projection_turn_items WHERE turn_item_id = ?`).run(shaped('req-question'));
    bumpDbMtime(9000);
    fs.writeFileSync(file('fail-resolve'), '');
    await server!.sync.syncT3Fast(); // fails
    busyThreadWrite();
    await server!.sync.syncT3Fast(); // the one retry, fails again
    const later = await readsDuring(async () => {
      for (let i = 0; i < 3; i += 1) {
        busyThreadWrite();
        await server!.sync.syncT3Fast();
      }
    });
    expect(later.filter((q) => !q.includes(T3_CHANGE_MARK_TAG))).toEqual([]);
  });
});

