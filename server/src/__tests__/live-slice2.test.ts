import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  classifyUserMessageDeliveryState,
  collectFromT3,
  getT3DbChangeSignature,
  getThreadTimelineMessagesWithMeta,
} from '../collectors/t3.js';
import * as healthCollector from '../collectors/health.js';
import * as trackers from '../collectors/trackers.js';
import { loadConfig } from '../config.js';
import { createApp } from '../index.js';
import type { RuntimeConfig, TimelineUpdatedEvent } from '../types.js';
import { shaped, t3Id } from './t3-id-shapes.js';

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

const fixtureCli = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const file = (name) => path.join(__dirname, name);
const args = process.argv.slice(2);
if (args[0] === 'sql') {
  fs.appendFileSync(file('sql-calls.log'), '1\\n');
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(file('statev2.sqlite'), { readOnly: true });
  const rows = db.prepare(args.at(-1)).all();
  db.close();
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
const t3 = new Date(Date.now() - 30_000).toISOString();
const t4 = new Date(Date.now() - 10_000).toISOString();

let dir: string;
let config: RuntimeConfig;
let projection: DatabaseSync;
let server: Awaited<ReturnType<typeof createApp>> | undefined;

const file = (name: string) => path.join(dir, name);

function sqlCallCount(): number {
  if (!fs.existsSync(file('sql-calls.log'))) return 0;
  return fs.readFileSync(file('sql-calls.log'), 'utf8').trim().split('\n').filter(Boolean).length;
}

function seedThread(id: string, title = 'Alpha Workstream', updatedAt = t0, extraPayload: Record<string, unknown> = {}) {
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
  role: 'user' | 'assistant' | 'system',
  text: string,
  createdAt: string,
  extra: Record<string, unknown> = {}
) {
  const runId = typeof extra.runId === 'string' ? extra.runId : null;
  projection
    .prepare(
      `INSERT OR REPLACE INTO orchestration_v2_projection_messages
       (message_id, thread_id, run_id, role, streaming, created_at, updated_at, payload_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      id,
      threadId,
      runId,
      role,
      extra.streaming ? 1 : 0,
      createdAt,
      createdAt,
      JSON.stringify({
        createdBy: role === 'user' ? 'user' : 'agent',
        text,
        ...extra,
      })
    );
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

function seedRun(
  runId: string,
  threadId: string,
  status: string,
  requestedAt: string,
  completedAt: string | null,
  payload: Record<string, unknown> = {}
) {
  projection
    .prepare(
      `INSERT OR REPLACE INTO orchestration_v2_projection_runs
       (run_id, thread_id, ordinal, provider, provider_instance_id, status, requested_at, completed_at, payload_json)
       VALUES (?, ?, 1, 'codex', 'slot-alpha', ?, ?, ?, ?)`
    )
    .run(runId, threadId, status, requestedAt, completedAt, JSON.stringify({ id: runId, threadId, status, ...payload }));
}

function bumpDbMtime(offsetMs = 2000) {
  const dbPath = file('statev2.sqlite');
  const st = fs.statSync(dbPath);
  const next = new Date(st.mtimeMs + offsetMs);
  fs.utimesSync(dbPath, next, next);
}

beforeEach(() => {
  vi.clearAllMocks();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-slice2-'));
  vi.stubEnv('COMMAND_INBOX_CONFIG', file('config.json'));
  fs.writeFileSync(file('config.json'), JSON.stringify({ t3EnvironmentId: 'local', t3DataDir: dir }));
  fs.writeFileSync(file('t3.cjs'), fixtureCli, { mode: 0o700 });
  config = {
    ...loadConfig(),
    apiToken: null,
    t3DataDir: dir,
    t3HistoryBin: file('t3.cjs'),
    t3CliBin: file('t3.cjs'),
    vaultDir: dir,
    wattsonDir: dir,
    excludeThreadTitlePatterns: ['^Private$'],
    metaThreadTitlePatterns: ['^Meta$'],
    workspaces: [
      {
        id: 'ws-alpha',
        label: 'Alpha',
        threadTitlePatterns: ['Alpha'],
        commsFilePatterns: [],
        trackerSources: [],
      },
    ],
  };

  projection = new DatabaseSync(file('statev2.sqlite'));
  projection.exec(`
    CREATE TABLE orchestration_v2_projection_threads (
      thread_id TEXT PRIMARY KEY,
      project_id TEXT,
      title TEXT,
      provider_instance_id TEXT,
      default_provider TEXT,
      updated_at TEXT,
      payload_json TEXT,
      archived_at TEXT,
      deleted_at TEXT
    );
    CREATE TABLE orchestration_v2_projection_turn_items (
      turn_item_id TEXT PRIMARY KEY,
      thread_id TEXT,
      run_id TEXT,
      ordinal INTEGER,
      type TEXT,
      status TEXT,
      updated_at TEXT,
      payload_json TEXT
    );
    CREATE TABLE orchestration_v2_projection_messages (
      message_id TEXT PRIMARY KEY,
      thread_id TEXT,
      run_id TEXT,
      role TEXT,
      streaming INTEGER DEFAULT 0,
      created_at TEXT,
      updated_at TEXT,
      payload_json TEXT
    );
    CREATE TABLE orchestration_v2_projection_runs (
      run_id TEXT PRIMARY KEY,
      thread_id TEXT,
      ordinal INTEGER,
      provider TEXT,
      provider_instance_id TEXT,
      status TEXT,
      requested_at TEXT,
      completed_at TEXT,
      payload_json TEXT
    );
    CREATE TABLE orchestration_v2_projection_subagents (
      thread_id TEXT,
      subagent_id TEXT,
      payload_json TEXT,
      status TEXT,
      updated_at TEXT
    );
    CREATE TABLE projection_projects (
      project_id TEXT,
      title TEXT,
      default_model_selection_json TEXT,
      deleted_at TEXT,
      archived_at TEXT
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

describe('Slice 2 — classifyUserMessageDeliveryState (QA queued-turn accuracy)', () => {
  it('marks queued_turn with startedAt != null or completed/running run as sent (NEVER dotted/queued)', () => {
    // Persistent inputIntent = 'queued_turn' after run completed
    expect(
      classifyUserMessageDeliveryState({
        turnItem: {
          inputIntent: 'queued_turn',
          status: 'completed',
          startedAt: t1,
          completedAt: t2,
          queuePosition: null,
        },
        run: {
          status: 'completed',
          startedAt: t1,
          completedAt: t2,
          queuePosition: null,
        },
        threadHasActiveRun: false,
      })
    ).toBe('sent');

    // Persistent inputIntent = 'queued_turn' while its own run is actively running
    expect(
      classifyUserMessageDeliveryState({
        turnItem: {
          inputIntent: 'queued_turn',
          status: 'completed',
          startedAt: t2,
          queuePosition: null,
        },
        run: {
          status: 'running',
          startedAt: t2,
          completedAt: null,
          queuePosition: null,
        },
        threadHasActiveRun: true,
      })
    ).toBe('sent');

    // Even if queuePosition lingered on a turnItem once startedAt is populated -> sent
    expect(
      classifyUserMessageDeliveryState({
        turnItem: {
          inputIntent: 'queued_turn',
          startedAt: t2,
          queuePosition: 1,
        },
        run: null,
        threadHasActiveRun: true,
      })
    ).toBe('sent');

    // Promoted to steering -> sent
    expect(
      classifyUserMessageDeliveryState({
        turnItem: {
          inputIntent: 'promoted_queued_to_steer',
          startedAt: null,
          queuePosition: 1,
        },
        threadHasActiveRun: true,
      })
    ).toBe('sent');
  });

  it('marks unstarted user message with queuePosition or queued run as queued', () => {
    // Unstarted turn_item with queuePosition != null
    expect(
      classifyUserMessageDeliveryState({
        turnItem: {
          inputIntent: 'queued_turn',
          status: 'queued',
          startedAt: null,
          queuePosition: 1,
        },
        run: {
          status: 'queued',
          startedAt: null,
          completedAt: null,
          queuePosition: 1,
        },
        threadHasActiveRun: true,
      })
    ).toBe('queued');

    // Live T3 pattern: message + queued run before turn_item exists
    expect(
      classifyUserMessageDeliveryState({
        turnItem: null,
        run: {
          status: 'queued',
          startedAt: null,
          completedAt: null,
          queuePosition: 2,
        },
        threadHasActiveRun: true,
      })
    ).toBe('queued');

    // Unstarted queued_turn waiting behind an active run even without queuePosition
    expect(
      classifyUserMessageDeliveryState({
        turnItem: {
          inputIntent: 'queued_turn',
          startedAt: null,
          queuePosition: null,
        },
        run: null,
        threadHasActiveRun: true,
      })
    ).toBe('queued');

    // Without active run and without queuePosition -> sent
    expect(
      classifyUserMessageDeliveryState({
        turnItem: {
          inputIntent: 'queued_turn',
          startedAt: null,
          queuePosition: null,
        },
        run: null,
        threadHasActiveRun: false,
      })
    ).toBe('sent');
  });
});

describe('Slice 2 — activeRun detection, queued -> running -> completed lifecycle, and deletion', () => {
  it('tracks active runs (running/starting vs completed) on timeline, workstream, and snapshot without leaking excluded threads', async () => {
    seedThread('th-run', 'Alpha Running', t2);
    seedThread('th-start', 'Alpha Starting', t2);
    seedThread('th-done', 'Alpha Done', t2);
    seedThread('th-priv', 'Private', t2);

    seedRun('run-active', 'th-run', 'running', t1, null, { startedAt: t2, userMessageId: 'u-1' });
    seedRun('run-starting', 'th-start', 'starting', t2, null, { startedAt: null, userMessageId: 'u-2' });
    seedRun('run-done', 'th-done', 'completed', t0, t1, { startedAt: t0, userMessageId: 'u-3' });
    seedRun('run-priv', 'th-priv', 'running', t1, null, { startedAt: t2, userMessageId: 'u-4' });

    seedMessage('u-1', 'th-run', 'user', 'Check the build', t1, { runId: 'run-active' });
    seedTurnItem('ti-u1', 'th-run', 'user_message', 'completed', t1, {
      messageId: 'u-1',
      runId: 'run-active',
      inputIntent: 'turn_start',
      startedAt: t1,
    });
    seedMessage('u-2', 'th-start', 'user', 'Start tests', t2, { runId: 'run-starting' });
    seedTurnItem('ti-u2', 'th-start', 'user_message', 'completed', t2, {
      messageId: 'u-2',
      runId: 'run-starting',
      inputIntent: 'turn_start',
      startedAt: t2,
    });
    seedMessage('u-3', 'th-done', 'user', 'Finished task', t0, { runId: 'run-done' });
    seedTurnItem('ti-u3', 'th-done', 'user_message', 'completed', t0, {
      messageId: 'u-3',
      runId: 'run-done',
      inputIntent: 'queued_turn',
      startedAt: t0,
    });

    server = await createApp({ dbPath: ':memory:', disableTimer: true, configOverride: config, uploadsDir: dir });
    const snap = await server.sync.syncNow(false);

    // Active runs exposed cleanly on snapshot (excluded private thread omitted)
    expect(snap.activeRunsByThread).toEqual({
      'th-run': { runId: 'run-active', status: 'running', startedAt: t2, provider: 'codex' },
      'th-start': { runId: 'run-starting', status: 'starting', startedAt: t2, provider: 'codex' },
    });
    expect(snap.activeRunsByThread?.['th-priv']).toBeUndefined();
    expect(snap.activeRunsByThread?.['th-done']).toBeUndefined();

    // Workstreams reflect active running state
    const wsRun = snap.workstreams.find((w) => w.threadId === 'th-run');
    const wsStart = snap.workstreams.find((w) => w.threadId === 'th-start');
    expect(wsRun).toMatchObject({
      status: 'running',
      activeRun: { runId: 'run-active', status: 'running', startedAt: t2 },
    });
    expect(wsStart).toMatchObject({
      status: 'running',
      activeRun: { runId: 'run-starting', status: 'starting', startedAt: t2 },
    });

    // Timeline endpoints expose accurate activeRun and sent state for completed queued_turn
    const resRun = await server.app.inject({ method: 'GET', url: '/api/threads/th-run/messages' });
    expect(resRun.statusCode).toBe(200);
    expect(resRun.headers['cache-control']).toContain('no-store');
    expect(resRun.json().activeRun).toMatchObject({ runId: 'run-active', status: 'running', startedAt: t2 });

    const resStart = await server.app.inject({ method: 'GET', url: '/api/threads/th-start/messages' });
    expect(resStart.json().activeRun).toMatchObject({ runId: 'run-starting', status: 'starting', startedAt: t2 });

    const resDone = await server.app.inject({ method: 'GET', url: '/api/threads/th-done/messages' });
    expect(resDone.json().activeRun).toBeNull();
    expect(resDone.json().messages).toEqual([
      expect.objectContaining({ id: 'u-3', deliveryState: 'sent' }),
    ]);
  });

  it('pages across tied timestamps and a gap of 20 deleted turn items without losing live rows', async () => {
    const id = 'th-pages';
    const stamp = '2026-12-19T03:04:05.123456Z';
    seedThread(id);
    const visible: string[] = [];
    for (let i = 0; i < 40; i++) {
      // A person's message carries the longest ID that T3 writes, an agent's a shorter one.
      const name = `row-${String(i).padStart(2, '0')}`;
      const messageId = i % 2 ? t3Id(name, 563) : shaped(name);
      seedMessage(messageId, id, 'assistant', name, stamp);
      if (i >= 12 && i < 32) continue;
      visible.push(messageId);
      seedTurnItem('turn-' + messageId, id, 'assistant_message', 'completed', t1, { messageId });
    }
    server = await createApp({ dbPath: ':memory:', disableTimer: true, configOverride: config, uploadsDir: dir });
    const url = '/api/threads/th-pages/messages?limit=16';
    const latest = await server.app.inject({ method: 'GET', url });
    expect(latest.statusCode).toBe(200);
    const page = latest.json().messages.map((m: { id: string }) => m.id);
    expect(page).toEqual(visible.slice(-16));
    for (const [before, rest] of [[page[0], visible.slice(0, -16)], [visible[3], visible.slice(0, 3)]] as const) {
      const older = await server.app.inject({ method: 'GET', url: `${url}&before=${stamp}&beforeId=${encodeURIComponent(before)}` });
      expect(older.statusCode).toBe(200);
      expect(older.json().messages.map((m: { id: string }) => m.id)).toEqual(rest);
      const one = await server.app.inject({ method: 'GET', url: `/api/threads/th-pages/messages/${encodeURIComponent(before)}` });
      expect(one.json().message).toMatchObject({ id: before, text: /row-\d\d/.exec(before)![0] });
    }
    for (const cursor of ['&beforeId=missing-clock', `&before=${t1}&beforeId=bad%00`]) {
      expect((await server.app.inject({ method: 'GET', url: url + cursor })).statusCode).toBe(400);
    }
  });

  it('transitions a queued user message through queued -> running -> completed and immediately drops messages removed from turn_items or cancelled', async () => {
    seedThread('th-life', 'Alpha Lifecycle', t2);
    // Active run 1 in progress
    seedRun('run-1', 'th-life', 'running', t0, null, { startedAt: t0, userMessageId: 'm-u1' });
    seedMessage('m-u1', 'th-life', 'user', 'First prompt', t0, { runId: 'run-1' });
    seedTurnItem('ti-u1', 'th-life', 'user_message', 'completed', t0, {
      messageId: 'm-u1',
      runId: 'run-1',
      inputIntent: 'turn_start',
      startedAt: t0,
    });
    seedMessage('m-a1', 'th-life', 'assistant', 'Working on step 1...', t1, { runId: 'run-1' });
    seedTurnItem('ti-a1', 'th-life', 'assistant_message', 'completed', t1, {
      messageId: 'm-a1',
      runId: 'run-1',
    });

    // Queued follow-up 2 (waiting behind run-1, with unstarted turn_item + queued run)
    seedRun('run-2', 'th-life', 'queued', t2, null, {
      startedAt: null,
      queuePosition: 1,
      userMessageId: 'm-u2',
    });
    seedMessage('m-u2', 'th-life', 'user', 'Follow-up after step 1', t2, { runId: 'run-2' });
    seedTurnItem('ti-u2', 'th-life', 'user_message', 'queued', t2, {
      messageId: 'm-u2',
      runId: 'run-2',
      inputIntent: 'queued_turn',
      startedAt: null,
      queuePosition: 1,
    });

    // Queued follow-up 3 (live T3 shape: no turn_item yet, run is queued)
    seedRun('run-3', 'th-life', 'queued', t3, null, {
      startedAt: null,
      queuePosition: 2,
      userMessageId: 'm-u3',
    });
    seedMessage('m-u3', 'th-life', 'user', 'Cancel me before running', t3, { runId: 'run-3' });

    server = await createApp({ dbPath: ':memory:', disableTimer: true, configOverride: config, uploadsDir: dir });

    // Phase 1: run-1 active, m-u1 sent, m-u2 queued, m-u3 queued
    const p1 = (await server.app.inject({ method: 'GET', url: '/api/threads/th-life/messages' })).json();
    expect(p1.activeRun).toMatchObject({ runId: 'run-1', status: 'running' });
    expect(p1.messages.map((m: { id: string; deliveryState?: string }) => [m.id, m.deliveryState])).toEqual([
      ['m-u1', 'sent'],
      ['m-a1', undefined],
      ['m-u2', 'queued'],
      ['m-u3', 'queued'],
    ]);

    // Phase 2: m-u3 cancelled (run-3 cancelled, never started), m-a1 deleted from turn_items,
    // run-1 completes, run-2 starts running (keeping persistent inputIntent = 'queued_turn'!)
    projection
      .prepare(`UPDATE orchestration_v2_projection_runs SET status = 'cancelled', completed_at = ? WHERE run_id = 'run-3'`)
      .run(t3);
    projection.prepare(`DELETE FROM orchestration_v2_projection_turn_items WHERE turn_item_id = 'ti-a1'`).run();
    projection
      .prepare(`UPDATE orchestration_v2_projection_runs SET status = 'completed', completed_at = ? WHERE run_id = 'run-1'`)
      .run(t3);
    projection
      .prepare(
        `UPDATE orchestration_v2_projection_runs SET status = 'running', payload_json = ? WHERE run_id = 'run-2'`
      )
      .run(JSON.stringify({ id: 'run-2', threadId: 'th-life', status: 'running', startedAt: t3, queuePosition: null, userMessageId: 'm-u2' }));
    projection
      .prepare(
        `UPDATE orchestration_v2_projection_turn_items SET status = 'completed', payload_json = ? WHERE turn_item_id = 'ti-u2'`
      )
      .run(
        JSON.stringify({
          messageId: 'm-u2',
          runId: 'run-2',
          inputIntent: 'queued_turn',
          startedAt: t3,
          queuePosition: null,
        })
      );

    const p2 = (await server.app.inject({ method: 'GET', url: '/api/threads/th-life/messages' })).json();
    expect(p2.activeRun).toMatchObject({ runId: 'run-2', status: 'running', startedAt: t3 });
    // m-a1 (deleted from turn_items) and m-u3 (cancelled queued message) disappeared immediately!
    // m-u2 is now 'sent' despite persistent inputIntent='queued_turn'!
    expect(p2.messages.map((m: { id: string; deliveryState?: string }) => [m.id, m.deliveryState])).toEqual([
      ['m-u1', 'sent'],
      ['m-u2', 'sent'],
    ]);

    // Phase 3: run-2 completes and posts final assistant reply
    projection
      .prepare(`UPDATE orchestration_v2_projection_runs SET status = 'completed', completed_at = ? WHERE run_id = 'run-2'`)
      .run(t4);
    seedMessage('m-a2', 'th-life', 'assistant', 'All done with step 2.', t4, { runId: 'run-2' });
    seedTurnItem('ti-a2', 'th-life', 'assistant_message', 'completed', t4, {
      messageId: 'm-a2',
      runId: 'run-2',
    });

    const p3 = await getThreadTimelineMessagesWithMeta(config, 'th-life', 20);
    expect(p3?.activeRun).toBeNull();
    expect(p3?.messages.map((m) => [m.id, m.deliveryState])).toEqual([
      ['m-u1', 'sent'],
      ['m-u2', 'sent'],
      ['m-a2', undefined],
    ]);
  });
});

describe('Slice 2 — Fast T3-only watch pass, immediate ask reconciliation, and SSE lifecycle', () => {
  it('skips external collectors, short-circuits when DB is unchanged, and reconciles resolved asks & sign-ins immediately while keeping PR #11 safety guards intact', async () => {
    // Thread 1: straightforward decision ask -> will be answered directly in T3
    seedThread('th-dec', 'Alpha Decision', t0);
    seedMessage(
      'm-dec-ask',
      'th-dec',
      'assistant',
      'Should we switch cache backend?\n\nNEEDS YOU\nNeeds operator: Pick cache backend\nDefault: Keep current cache',
      t0
    );

    // Thread 2: sign-in request -> will receive explicit affirmative completion directly in T3
    seedThread('th-auth-ok', 'Alpha Sign-in OK', t0);
    seedMessage(
      'm-auth-ok',
      'th-auth-ok',
      'assistant',
      'AWS session expired.\n\nNEEDS YOU\nNeeds operator: Sign in to AWS SSO\nDefault: Wait',
      t0
    );

    // Thread 3: sign-in request -> will receive NEGATIVE / prospective reply (PR #11 guard MUST keep open!)
    seedThread('th-auth-neg', 'Alpha Sign-in Neg', t0);
    seedMessage(
      'm-auth-neg',
      'th-auth-neg',
      'assistant',
      'Cloud login required.\n\nNEEDS YOU\nNeeds operator: Sign in to Cloud SSO\nDefault: Wait',
      t0
    );

    // Thread 4: native runtime secret_request -> will transition to completed
    seedThread('th-secret', 'Alpha Runtime Secret', t0);
    seedTurnItem('req-secret-1', 'th-secret', 'secret_request', 'waiting', t0, {
      label: 'Sign in to staging',
      reason: 'Approve access',
      url: 'https://sso.example.invalid/device',
    });

    server = await createApp({ dbPath: ':memory:', disableTimer: true, configOverride: config, uploadsDir: dir });

    // Initial full sync seeds all 4 open cards
    const initial = await server.sync.syncNow(false);
    expect(initial.cards.filter((c) => c.status === 'open')).toHaveLength(4);
    expect(trackers.collectLinearTrackers).toHaveBeenCalledTimes(1);
    expect(trackers.collectPlaneTrackers).toHaveBeenCalledTimes(1);
    expect(healthCollector.collectHealthAndUsage).toHaveBeenCalledTimes(1);

    // Fast watch tick with NO DB change and NO active runs -> short-circuits with ZERO SQLite subprocesses
    const callsBeforeIdle = sqlCallCount();
    const idleTick = await server.sync.syncT3Fast();
    expect(idleTick).toEqual({
      ran: false,
      changed: false,
      dbChanged: false,
      changedThreadIds: [],
    });
    expect(sqlCallCount()).toBe(callsBeforeIdle);

    // Subscribe to snapshot + timeline_updated broadcasts
    const timelineEvents: TimelineUpdatedEvent[] = [];
    server.sync.subscribeTimeline((ev) => timelineEvents.push(ev));
    const announced = vi.fn();
    server.sync.subscribe(announced);

    // Mutate T3 DB directly:
    // 1. Direct answer on decision card
    seedMessage('m-dec-ans', 'th-dec', 'user', 'Use Redis for the cache.', t2);
    seedThread('th-dec', 'Alpha Decision', t2);
    // 2. Affirmative sign-in completion
    seedMessage('m-auth-ok-ans', 'th-auth-ok', 'user', 'All done, signed in.', t2);
    seedThread('th-auth-ok', 'Alpha Sign-in OK', t2);
    // 3. Negative / prospective sign-in reply (MUST stay open!)
    seedMessage('m-auth-neg-ans', 'th-auth-neg', 'user', 'I am not signed in yet, will do it later.', t2);
    seedThread('th-auth-neg', 'Alpha Sign-in Neg', t2);
    // 4. Native secret_request completed
    projection
      .prepare(`UPDATE orchestration_v2_projection_turn_items SET status = 'completed', updated_at = ? WHERE turn_item_id = 'req-secret-1'`)
      .run(t2);
    seedThread('th-secret', 'Alpha Runtime Secret', t2);
    bumpDbMtime(5000);

    // Fast watch tick runs ONLY T3 collectors (external collectors stay at 1 call!)
    const fastRes = await server.sync.syncT3Fast();
    expect(fastRes.ran).toBe(true);
    expect(fastRes.changed).toBe(true);
    expect(fastRes.dbChanged).toBe(true);
    expect(fastRes.changedThreadIds).toEqual(
      expect.arrayContaining(['th-dec', 'th-auth-ok', 'th-auth-neg', 'th-secret'])
    );
    expect(trackers.collectLinearTrackers).toHaveBeenCalledTimes(1);
    expect(trackers.collectPlaneTrackers).toHaveBeenCalledTimes(1);
    expect(healthCollector.collectHealthAndUsage).toHaveBeenCalledTimes(1);

    // Verify immediate resolution + intact PR #11 negative-reply guard
    const cards = server.store.listCards();
    const byThread = new Map(cards.map((c) => [c.threadId, c]));
    expect(byThread.get('th-dec')?.status).toBe('done');
    expect(byThread.get('th-dec')?.resolutionNote).toBe('answered_in_t3');
    expect(byThread.get('th-auth-ok')?.status).toBe('done');
    expect(byThread.get('th-auth-ok')?.resolutionNote).toBe('answered_in_t3');
    expect(byThread.get('th-secret')?.status).toBe('done');
    expect(byThread.get('th-secret')?.resolutionNote).toBe('t3_request_completed');
    // PR #11 safety guard preserved: negative/prospective sign-in reply keeps card OPEN!
    expect(byThread.get('th-auth-neg')?.status).toBe('open');

    // Broadcasts emitted cleanly
    expect(announced).toHaveBeenCalled();
    expect(timelineEvents).toHaveLength(1);
    expect(timelineEvents[0].dbChanged).toBe(true);
    expect(timelineEvents[0].threadIds).toEqual(expect.arrayContaining(['th-dec', 'th-auth-ok']));
  });

  it('starts the fast SSE watch loop only while SSE clients are connected and stops cleanly on disconnect', async () => {
    seedThread('th-sse', 'Alpha SSE', t0);
    server = await createApp({
      dbPath: ':memory:',
      disableTimer: true,
      fastWatchIntervalMs: 80,
      configOverride: config,
      uploadsDir: dir,
    });
    const fastSpy = vi.spyOn(server.sync, 'syncT3Fast').mockResolvedValue({
      ran: false,
      changed: false,
      dbChanged: false,
      changedThreadIds: [],
    });

    await server.app.listen({ port: 0, host: '127.0.0.1' });
    const addr = server.app.server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    // No SSE clients connected -> fast watch does NOT run
    await new Promise((r) => setTimeout(r, 180));
    expect(fastSpy).not.toHaveBeenCalled();

    // Connect an SSE client -> fast watch starts ticking and receives timeline_updated events
    const ac = new AbortController();
    const res = await fetch(`http://127.0.0.1:${port}/api/events`, { signal: ac.signal });
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    const chunks: string[] = [];

    // Read initial snapshot event
    const first = await reader.read();
    chunks.push(decoder.decode(first.value));
    expect(chunks.join('')).toContain('event: snapshot');

    // Emit a timeline_updated event and confirm SSE delivery
    server.sync.emitTimelineUpdated({
      threadIds: ['th-sse'],
      dbChanged: true,
      updatedAt: t2,
    });
    const second = await reader.read();
    chunks.push(decoder.decode(second.value));
    expect(chunks.join('')).toContain('event: timeline_updated');
    expect(chunks.join('')).toContain('"th-sse"');

    // Wait for at least one fast watch interval tick while connected
    await vi.waitFor(() => expect(fastSpy.mock.calls.length).toBeGreaterThanOrEqual(1), {
      timeout: 1000,
    });

    // Disconnect SSE client -> fast watch loop stops cleanly
    ac.abort();
    await new Promise((r) => setTimeout(r, 120));
    const countAfterDisconnect = fastSpy.mock.calls.length;
    await new Promise((r) => setTimeout(r, 220));
    expect(fastSpy.mock.calls.length).toBe(countAfterDisconnect);
  });

  it('produces a deterministic change signature from T3 SQLite files when present', () => {
    const sig1 = getT3DbChangeSignature(config);
    expect(sig1).toBeTruthy();
    expect(sig1).toContain('statev2.sqlite:');
    bumpDbMtime(4000);
    const sig2 = getT3DbChangeSignature(config);
    expect(sig2).not.toBe(sig1);
  });

  it('collectFromT3 includes activeRun on Workstream and marks running workstreams accurately', async () => {
    seedThread('th-ws-run', 'Alpha Active', t2);
    seedRun('run-ws-1', 'th-ws-run', 'running', t1, null, { startedAt: t1, userMessageId: 'm-1' });
    seedMessage('m-1', 'th-ws-run', 'user', 'Run diagnostics', t1, { runId: 'run-ws-1' });

    const collected = await collectFromT3(config);
    expect(collected.t3Error).toBeNull();
    expect(collected.activeRunsByThread.get('th-ws-run')).toEqual({
      runId: 'run-ws-1',
      status: 'running',
      startedAt: t1,
      provider: 'codex',
    });
    const ws = collected.workstreams.find((w) => w.threadId === 'th-ws-run');
    expect(ws).toMatchObject({
      status: 'running',
      activeRun: { runId: 'run-ws-1', status: 'running', startedAt: t1 },
    });
  });
});
