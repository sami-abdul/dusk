import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { loadConfig } from '../../config.js';
import { Store } from '../../db.js';
import type { PushService } from '../../services/push.js';
import type { VoiceService } from '../../services/voice.js';
import { SyncEngine } from '../../sync.js';
import type { RuntimeConfig } from '../../types.js';

/** Answers history reads from the stand-in database, and any other command with fixed IDs. */
const historyCommand = `#!/usr/bin/env node
const path = require('node:path');
const file = (name) => path.join(__dirname, name);
const args = process.argv.slice(2);
if (args[0] === 'sql') {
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

export function minsAgo(minutes: number): string {
  return new Date(Date.now() - minutes * 60_000).toISOString();
}

/**
 * An inbox over a stand-in T3: a database with T3's tables in a folder of its own, and a command that
 * answers from it. Seed threads and messages, sync, and look at the cards. There are no other
 * machines, no trackers and no alerts, and Dusk sends nothing to T3: this folder is not laid out as a
 * T3 home, so a test about a reply puts a stand-in for the sending in place. Call `cleanup` when the
 * test ends.
 */
export function createHarness() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-harness-'));
  const file = (name: string) => path.join(dir, name);
  fs.writeFileSync(file('config.json'), JSON.stringify({ t3EnvironmentId: 'local', t3DataDir: dir }));
  fs.writeFileSync(file('t3.cjs'), historyCommand, { mode: 0o700 });

  const config: RuntimeConfig = {
    ...loadConfig(),
    apiToken: null,
    t3DataDir: dir,
    t3HistoryBin: file('t3.cjs'),
    t3CliBin: file('t3.cjs'),
    vaultDir: dir,
    wattsonDir: dir,
    excludeThreadTitlePatterns: [],
    metaThreadTitlePatterns: [],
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

  const projection = new DatabaseSync(file('statev2.sqlite'));
  // A stand-in T3 database, thrown away after the test: no fsync for each seeded row.
  projection.exec('PRAGMA synchronous = OFF');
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

  const store = new Store(file('inbox.sqlite'));
  const push = {
    getPublicKey: () => null,
    notifyForCard: async () => false,
  } as unknown as PushService;
  const voice = {
    getStatus: () => ({
      available: false,
      backend: 'none',
      model: '',
      detail: 'disabled in test',
    }),
  } as unknown as VoiceService;
  const syncEngine = new SyncEngine(store, config, push, voice);

  const seedThread = (
    id: string,
    minutesAgo = 20,
    title = `Alpha ${id}`,
    opts: { archivedAt?: string | null; deletedAt?: string | null; extraPayload?: Record<string, unknown> } = {}
  ) => {
    projection
      .prepare(
        `INSERT OR REPLACE INTO orchestration_v2_projection_threads
         (thread_id, project_id, title, provider_instance_id, default_provider, updated_at, payload_json, archived_at, deleted_at)
         VALUES (?, 'proj-alpha', ?, 'slot-alpha', 'codex', ?, ?, ?, ?)`
      )
      .run(
        id,
        title,
        minsAgo(minutesAgo),
        JSON.stringify({ createdBy: 'user', ...(opts.extraPayload ?? {}) }),
        opts.archivedAt ?? null,
        opts.deletedAt ?? null
      );
  };

  const seedMessage = (
    messageId: string,
    threadId: string,
    role: 'user' | 'assistant',
    text: string,
    createdAt: string,
    extra: Record<string, unknown> = {}
  ) => {
    const runId = typeof extra.runId === 'string' ? extra.runId : null;
    projection
      .prepare(
        `INSERT OR REPLACE INTO orchestration_v2_projection_messages
         (message_id, thread_id, run_id, role, streaming, created_at, updated_at, payload_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        messageId,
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
  };

  const seedTurnItem = (
    turnItemId: string,
    threadId: string,
    type: string,
    status: string,
    updatedAt: string,
    payload: Record<string, unknown>
  ) => {
    const runId = typeof payload.runId === 'string' ? payload.runId : null;
    projection
      .prepare(
        `INSERT OR REPLACE INTO orchestration_v2_projection_turn_items
         (turn_item_id, thread_id, run_id, ordinal, type, status, updated_at, payload_json)
         VALUES (?, ?, ?, 1, ?, ?, ?, ?)`
      )
      .run(turnItemId, threadId, runId, type, status, updatedAt, JSON.stringify(payload));
  };

  const seedRun = (
    runId: string,
    threadId: string,
    status: string,
    requestedAt: string,
    completedAt: string | null,
    payload: Record<string, unknown> = {}
  ) => {
    projection
      .prepare(
        `INSERT OR REPLACE INTO orchestration_v2_projection_runs
         (run_id, thread_id, ordinal, provider, provider_instance_id, status, requested_at, completed_at, payload_json)
         VALUES (?, ?, 1, 'codex', 'slot-alpha', ?, ?, ?, ?)`
      )
      .run(
        runId,
        threadId,
        status,
        requestedAt,
        completedAt,
        JSON.stringify({ id: runId, threadId, status, ...payload })
      );
  };

  const cleanup = () => {
    store.close();
    projection.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };

  return {
    dir,
    file,
    config,
    projection,
    store,
    syncEngine,
    seedThread,
    seedMessage,
    seedTurnItem,
    seedRun,
    cleanup,
  };
}

type Asked = { message_id: string; thread_id: string };

/**
 * A newer question of a thread takes the place of the one before it. A person who still needs that one opens its card
 * again, and then both wait side by side. This has Dusk read what the agents wrote one message after the other, and opens
 * every card that closed that way again, `at` a time before what the test does next.
 */
export async function sideBySide(
  { projection, store, syncEngine }: { projection: DatabaseSync; store: Store; syncEngine: SyncEngine }, at: string
): Promise<void> {
  const said = projection.prepare(
    "SELECT message_id, thread_id FROM orchestration_v2_projection_messages WHERE role = 'assistant' ORDER BY created_at").all() as Asked[];
  const moves = projection.prepare('UPDATE orchestration_v2_projection_messages SET thread_id = ? WHERE message_id = ?');
  const ofThread = new Map<string, Asked[]>();
  for (const message of said) ofThread.set(message.thread_id, [...(ofThread.get(message.thread_id) ?? []), message]);
  const steps = Math.max(...[...ofThread.values()].map((messages) => messages.length));
  for (const { message_id, thread_id } of said) moves.run(`not yet in ${thread_id}`, message_id);
  for (let step = 0; step < steps; step += 1) {
    for (const [threadId, messages] of ofThread) if (messages[step]) moves.run(threadId, messages[step].message_id);
    await syncEngine.syncNow(false);
  }
  const replaced = store.listCards('done').filter((card) => card.resolutionNote === 'asked_again_later');
  store.restoreCardStates(replaced.map(({ id }) => ({ id, status: 'open', snoozedUntil: null, resolvedAt: null, resolutionNote: null })));
  store.movedByHand(replaced.map(({ id }) => id));
  const opened = store.db.prepare('UPDATE cards SET reopened_at = ? WHERE id = ?');
  for (const { id } of replaced) opened.run(at, id);
  await syncEngine.syncNow(false);
}
