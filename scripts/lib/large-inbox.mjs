/**
 * A made-up inbox of the size of one in daily use, for measuring speed.
 *
 * It writes what the server reads: T3's history database with 5,000 threads, a vault, and Dusk's own
 * database after a month of use, and runs a stand-in T3 that answers the server over T3's interface
 * with a list of about 14 MB. Every name is invented and nothing here reads a real T3, vault or
 * account. The same seed always makes the same inbox.
 */

import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
// `ws` belongs to the server package, so it is found from there.
const { WebSocketServer } = createRequire(path.join(REPO_ROOT, 'server', 'package.json'))('ws');

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const MACHINE_ID = 'env-laptop';

/** The inbox of someone who has let agents work for a few months. */
export const LARGE = {
  /** Every thread T3 lists: the person's own, and the ones agents started under them. */
  threads: 5000,
  /** Threads the person started. The rest are subagents. */
  own: 1100,
  /** Of the person's own, how many are not settled yet. */
  unsettled: 180,
  /** Of the unsettled, how many wait for the person. */
  asks: 90,
  /** Of the unsettled, how many are at work. */
  running: 3,
  /** Messages in one of the person's threads, and in one subagent. */
  ownMessages: 40,
  subagentMessages: 6,
  /** Steps an agent took per thread, such as a command it ran, and the size of each. */
  steps: 50,
  stepBytes: 900,
  /** Days of use in Dusk's own database, and what a day leaves behind. */
  days: 30,
  answeredPerDay: 60,
  auditPerDay: 120,
  pushPerDay: 80,
  conversations: 260,
  vaultFiles: 1500,
};

/** A small random source with a fixed seed, so two runs measure the same inbox: mulberry32, which `NOTICES.md` names. */
function random(seed = 20261223) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (max) => Math.floor(next() * max);
  return { next, int, pick: (list) => list[int(list.length)] };
}

const PROJECTS = ['Atlas API', 'Harbor Web', 'Juniper Docs', 'Meadow App', 'Northwind Portal', 'Orchard Data', 'Pine Billing', 'Quarry Search'];
const VERBS = ['Fix', 'Add', 'Review', 'Plan', 'Test', 'Move', 'Clean up', 'Measure', 'Document', 'Release'];
const THINGS = ['the invoice export', 'the retry on webhooks', 'the sign-in page', 'the nightly import', 'the search index', 'the settings screen',
  'the weekly report', 'the upload limit', 'the audit log', 'the mobile layout', 'the cache of prices', 'the onboarding email'];
const PEOPLE = ['Dana Reyes', 'Kim Alder', 'Lee Marsh', 'Noor Hale', 'Pat Lowe', 'Robin Vance', 'Sasha Quill', 'Toni Beck'];
const PROSE = [
  'I read the three call sites and the change is smaller than it looked. The helper already takes the date, so only the caller changes.',
  'The tests cover the empty list, one row and a page that ends exactly on the limit. All of them pass on this branch.',
  'One thing I did not expect: the old path still runs for accounts made before spring. I kept it and added a note.',
  'Next I will run the full suite, then open the pull request and wait for the checks.',
  'The staging copy took 11 minutes, which is within the window. Nothing else was running at the time.',
  'The log shows two retries and then a clean answer, so the timeout was the cause and not the token.',
];
const ASKS = [
  ['Approve the change to the invoice export before it ships', 'I ship it with the old column order'],
  ['Pick which of the two layouts to keep for the settings screen', 'I keep the compact one'],
  ['Say whether accounts made before spring move to the new path', 'They stay on the old path'],
  ['Confirm the import may run tonight between 22:00 and 23:00', 'It runs tomorrow at 22:00'],
  ['Choose the wording for the notice on the sign-in page', 'none, I wait for you'],
  ['Check the three numbers in the weekly report', 'I send it as it is at 17:00'],
];

const iso = (ms) => new Date(ms).toISOString();
const hex = (value) => createHash('sha1').update(value).digest('hex');
/** An ID as T3 makes them: a word and a UUID-like tail. */
const idOf = (kind, n) => {
  const h = hex(`${kind}:${n}`);
  return `${kind}:${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

/** Text of about `bytes` letters. */
function prose(rng, bytes) {
  let out = '';
  while (out.length < bytes) out += (out ? (rng.int(3) === 0 ? '\n\n' : ' ') : '') + rng.pick(PROSE);
  return out;
}

function closing(rng, kind) {
  if (kind === 'done') return '\n\nDONE\nNeeds operator: none\nDefault: none';
  const [ask, fallback] = rng.pick(ASKS);
  return `\n\n${kind === 'failed' ? 'FAILED' : 'NEEDS YOU'}\nNeeds operator: ${ask}.\nDefault: ${fallback}.`;
}

/**
 * The threads of the made-up inbox, newest first in each group: at work, waiting, finished, older,
 * settled, and the subagents under them.
 */
export function makeThreads(now, size = LARGE) {
  const rng = random();
  const threads = [];
  const projects = PROJECTS.map((title, i) => ({ id: idOf('project', i), title }));
  for (let i = 0; i < size.own; i++) {
    const unsettled = i < size.unsettled;
    const state = i < size.running ? 'running' : i < size.running + size.asks ? 'waiting' : unsettled ? 'done' : 'settled';
    // Two thirds of the unsettled threads moved in the last two weeks. The settled ones are older.
    const age = state === 'running' ? 0
      : unsettled && i < size.unsettled * 0.67 ? (i / (size.unsettled * 0.67)) * 12 * DAY + rng.int(HOUR)
        : unsettled ? 15 * DAY + rng.int(20 * DAY) : 1 * DAY + rng.int(90 * DAY);
    const updatedAt = now - Math.round(age) - 5 * MINUTE;
    const project = projects[i % projects.length];
    threads.push({
      id: idOf('thread', i), own: true, state, parent: null, project,
      title: `${rng.pick(VERBS)} ${rng.pick(THINGS)} ${i + 1}`,
      failed: state === 'waiting' && i % 9 === 0, asks: state === 'waiting' && i % 7 === 0 ? 2 : 1,
      createdAt: updatedAt - 2 * DAY - rng.int(6 * DAY), updatedAt, messages: size.ownMessages, seed: rng.int(1e9),
    });
  }
  for (let i = size.own; i < size.threads; i++) {
    const parent = threads[rng.int(size.own)];
    const updatedAt = parent.updatedAt - rng.int(2 * DAY);
    threads.push({
      id: idOf('thread', i), own: false, state: 'done', parent: parent.id, project: parent.project,
      title: `${rng.pick(VERBS)} ${rng.pick(THINGS)}, part ${i % 7}`, failed: false, asks: 0,
      createdAt: updatedAt - HOUR, updatedAt, messages: size.subagentMessages, seed: rng.int(1e9),
    });
  }
  // Two of five threads opened a pull request, about 2,000 in the large inbox.
  threads.filter(({ seed }) => seed % 5 < 2).forEach((thread, i) => { thread.pull = i + 1; });
  return { threads, projects };
}

/** When message `m` of a thread was written. */
const writtenAt = (thread, m) =>
  thread.createdAt + Math.max(MINUTE, Math.floor((thread.updatedAt - thread.createdAt) / (thread.messages + 1))) * (m + 1);

/** One thread's messages, oldest first, as T3 stores them. */
export function threadMessages(thread) {
  const rng = random(thread.seed);
  const out = [];
  for (let m = 0; m < thread.messages; m++) {
    const user = m % 2 === 0;
    const fromEnd = thread.messages - 1 - m;
    // The last messages are the agent's. With two asks open, the one before last carries the first.
    const asks = thread.state === 'waiting' && !user && fromEnd <= (thread.asks - 1) * 2;
    const done = !user && !asks && (thread.state === 'done' || thread.state === 'settled') && fromEnd === 0;
    const run = idOf('run', `${thread.id}/${m >> 1}`);
    let text = user ? prose(rng, 60 + rng.int(300)) : prose(rng, 300 + rng.int(2200));
    if (asks) text += closing(rng, thread.failed ? 'failed' : 'asks');
    if (done) text += closing(rng, 'done');
    out.push({
      id: idOf('message', `${thread.id}/${m}`), threadId: thread.id, runId: run, role: user ? 'user' : 'assistant',
      createdBy: user && thread.own ? 'user' : 'agent', text, streaming: false,
      createdAt: iso(writtenAt(thread, m)), updatedAt: iso(writtenAt(thread, m)),
    });
  }
  // Two asks in one thread stay open only when no message of the person's comes between them.
  if (thread.asks > 1) {
    const between = out[out.length - 2];
    if (between) Object.assign(between, { role: 'assistant', createdBy: 'agent' });
  }
  return out;
}

const modelOf = (thread) => (thread.seed % 3 === 0 ? 'claude-sonnet-5-5' : 'claude-opus-5-5');
const providerOf = (thread) => (thread.seed % 4 === 0 ? 'codex' : 'claude-slot-a');

/** The pull request that a thread opened, as T3 lists it. Those of the person's unsettled threads are open, and the others landed. */
function pullRequest(thread) {
  const isOpen = thread.own && thread.state !== 'settled';
  const [movedAt, landedAt] = [iso(thread.updatedAt), isOpen ? null : iso(thread.updatedAt)];
  return {
    host: 'github.com', repository: 'northwind/atlas', number: thread.pull, url: `https://github.com/northwind/atlas/pull/${thread.pull}`,
    repositoryWebUrl: 'https://github.com/northwind/atlas', source: 'created', linkedAt: iso(thread.createdAt),
    snapshot: {
      state: isOpen ? 'open' : 'merged', title: thread.title, headBranch: `feat/${hex(thread.title).slice(0, 10)}`, baseBranch: 'main', isDraft: false,
      author: { login: 'dana-reyes', name: 'Dana Reyes', avatarUrl: null }, checksState: ['passing', 'failing', 'pending', null][thread.seed % 4],
      reviewDecision: 'review-required', mergeability: 'mergeable', additions: 120, deletions: 34, changedFiles: 6,
      updatedAt: movedAt, mergedAt: landedAt, closedAt: landedAt, syncedAt: movedAt,
    },
  };
}

/** What T3 stores beside a thread's columns. The same fields travel in its list. */
function threadPayload(thread) {
  return {
    createdBy: thread.own ? 'user' : 'agent',
    creationSource: thread.own ? 'web' : 'mcp',
    modelSelection: { instanceId: providerOf(thread), model: modelOf(thread), options: [{ id: 'effort', value: 'high' }, { id: 'thinking', value: 'adaptive' }] },
    runtimeMode: 'full-access', interactionMode: 'default',
    branch: `feat/${hex(thread.title).slice(0, 10)}`,
    worktreePath: `/work/${hex(thread.project.id).slice(0, 8)}/worktrees/${hex(thread.id).slice(0, 16)}`,
    lineage: thread.parent
      ? { parentThreadId: thread.parent, rootThreadId: thread.parent, relationshipToParent: 'subagent' }
      : { parentThreadId: null, rootThreadId: thread.id, relationshipToParent: null },
    parentThreadId: null,
    settledAt: thread.state === 'settled' ? iso(thread.updatedAt) : null, settledOverride: null, snoozedUntil: null,
    pullRequests: thread.pull ? [pullRequest(thread)] : [],
    issues: [], pinned: false, unread: false,
    contextWindow: { usedTokens: 40_000 + (thread.seed % 120_000), maxTokens: 200_000, percentage: 20 + (thread.seed % 60) },
    checkpoints: Array.from({ length: 8 }, (_, i) => ({
      id: idOf('checkpoint', `${thread.id}/${i}`), runId: idOf('run', `${thread.id}/${i}`), files: 3 + i, additions: 20 * i, deletions: 4 * i, at: iso(thread.createdAt + i * MINUTE),
    })),
  };
}

/** The tables and columns the server's queries read, with the indexes T3 keeps on them. */
const HISTORY_SCHEMA = `
  CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL,
    default_provider TEXT NOT NULL, runtime_mode TEXT NOT NULL, interaction_mode TEXT NOT NULL, created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL, archived_at TEXT, deleted_at TEXT, payload_json TEXT NOT NULL, provider_instance_id TEXT);
  CREATE INDEX threads_project_updated ON orchestration_v2_projection_threads(project_id, updated_at);
  CREATE TABLE orchestration_v2_projection_runs (run_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, ordinal INTEGER NOT NULL,
    provider TEXT NOT NULL, status TEXT NOT NULL, requested_at TEXT NOT NULL, completed_at TEXT, payload_json TEXT NOT NULL,
    provider_instance_id TEXT);
  CREATE UNIQUE INDEX runs_thread_ordinal ON orchestration_v2_projection_runs(thread_id, ordinal);
  CREATE INDEX runs_thread_status ON orchestration_v2_projection_runs(thread_id, status);
  CREATE INDEX runs_run_status ON orchestration_v2_projection_runs(run_id, status);
  CREATE INDEX runs_recovery ON orchestration_v2_projection_runs(status, thread_id)
    WHERE status IN ('queued', 'preparing', 'starting', 'running', 'waiting');
  CREATE TABLE orchestration_v2_projection_messages (message_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, run_id TEXT, node_id TEXT,
    role TEXT NOT NULL, streaming INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, payload_json TEXT NOT NULL);
  CREATE INDEX messages_thread_created ON orchestration_v2_projection_messages(thread_id, created_at, message_id);
  CREATE INDEX messages_run ON orchestration_v2_projection_messages(run_id);
  CREATE INDEX messages_latest_user ON orchestration_v2_projection_messages(thread_id, updated_at DESC, message_id DESC) WHERE role = 'user';
  CREATE TABLE orchestration_v2_projection_turn_items (turn_item_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, run_id TEXT, node_id TEXT,
    ordinal INTEGER NOT NULL, type TEXT NOT NULL, status TEXT NOT NULL, updated_at TEXT NOT NULL, payload_json TEXT NOT NULL);
  CREATE INDEX items_thread_ordinal ON orchestration_v2_projection_turn_items(thread_id, ordinal, turn_item_id);
  CREATE INDEX items_run_ordinal ON orchestration_v2_projection_turn_items(run_id, ordinal);
  CREATE INDEX items_thread_type ON orchestration_v2_projection_turn_items(thread_id, type, status);
  CREATE INDEX items_active_ordinal ON orchestration_v2_projection_turn_items(thread_id, ordinal, turn_item_id)
    WHERE status IN ('pending', 'running', 'waiting');
  CREATE INDEX items_message_ordinal ON orchestration_v2_projection_turn_items(thread_id, json_extract(payload_json, '$.messageId'), ordinal)
    WHERE type IN ('user_message', 'assistant_message') AND json_valid(payload_json);
  CREATE TABLE orchestration_v2_projection_subagents (subagent_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, parent_node_id TEXT NOT NULL,
    provider TEXT NOT NULL, origin TEXT NOT NULL, status TEXT NOT NULL, updated_at TEXT NOT NULL, payload_json TEXT NOT NULL, child_thread_id TEXT);
  CREATE INDEX subagents_thread ON orchestration_v2_projection_subagents(thread_id, status);
  CREATE TABLE orchestration_events (sequence INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL UNIQUE,
    aggregate_kind TEXT NOT NULL, stream_id TEXT NOT NULL, stream_version INTEGER NOT NULL, event_type TEXT NOT NULL,
    occurred_at TEXT NOT NULL, actor_kind TEXT NOT NULL, payload_json TEXT NOT NULL, metadata_json TEXT NOT NULL,
    application_event_version INTEGER NOT NULL DEFAULT 1);
  CREATE UNIQUE INDEX idx_orch_events_stream_version ON orchestration_events(aggregate_kind, stream_id, stream_version);
  CREATE INDEX idx_orch_events_stream_sequence ON orchestration_events(aggregate_kind, stream_id, sequence);
  CREATE INDEX idx_orchestration_events_agent_stream_sequence ON orchestration_events(stream_id, sequence)
    WHERE application_event_version = 2 AND aggregate_kind = 'thread';
  CREATE TABLE orchestration_v2_projection_metadata (projection_name TEXT PRIMARY KEY, schema_version INTEGER NOT NULL,
    last_sequence INTEGER NOT NULL, updated_at TEXT NOT NULL);
  CREATE TABLE effect_sql_migrations (migration_id INTEGER PRIMARY KEY NOT NULL, created_at TEXT NOT NULL DEFAULT current_timestamp, name TEXT NOT NULL);
  INSERT INTO effect_sql_migrations (migration_id, name) VALUES (179, 'ContextHandoffWindowIndex');
  CREATE TABLE projection_projects (project_id TEXT PRIMARY KEY, title TEXT NOT NULL, workspace_root TEXT NOT NULL, scripts_json TEXT NOT NULL,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT, default_model_selection_json TEXT, archived_at TEXT);
`;

/** Notes a change of a thread in T3's log of events, as T3 does for everything it writes: with the row as it is now. */
function eventLog(db) {
  const note = db.prepare(`INSERT INTO orchestration_events (event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at,
    actor_kind, payload_json, metadata_json, application_event_version) VALUES (?, 'thread', ?, 1 + COALESCE((SELECT MAX(stream_version)
    FROM orchestration_events WHERE aggregate_kind = 'thread' AND stream_id = ?), 0), ?, ?, 'provider', ?, '{}', 2)`);
  return (threadId, type, at, row = {}) => note.run(randomUUID(), threadId, threadId, type, at, JSON.stringify(row));
}

/**
 * Writes T3's history database. `template` names an empty database made by a real T3, to measure on
 * its own table layout; without it the tables above are used.
 */
export function writeHistoryDatabase(file, inbox, now, size = LARGE, template = null) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (template) fs.copyFileSync(template, file);
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = OFF; PRAGMA cache_size = -200000;');
  if (template) {
    // The search tables T3 fills with triggers are never read here.
    for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all()) db.exec(`DROP TRIGGER "${name}"`);
  } else db.exec(HISTORY_SCHEMA);
  const thread = db.prepare(`INSERT INTO orchestration_v2_projection_threads (thread_id, project_id, title, default_provider, runtime_mode,
    interaction_mode, created_at, updated_at, payload_json, provider_instance_id) VALUES (?, ?, ?, ?, 'full-access', 'default', ?, ?, ?, ?)`);
  const run = db.prepare(`INSERT INTO orchestration_v2_projection_runs (run_id, thread_id, ordinal, provider, status, requested_at, completed_at,
    payload_json, provider_instance_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const message = db.prepare(`INSERT INTO orchestration_v2_projection_messages (message_id, thread_id, run_id, role, streaming, created_at,
    updated_at, payload_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  const item = db.prepare(`INSERT INTO orchestration_v2_projection_turn_items (turn_item_id, thread_id, run_id, ordinal, type, status,
    updated_at, payload_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  const project = db.prepare(`INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at,
    default_model_selection_json) VALUES (?, ?, ?, '[]', ?, ?, ?)`);
  const subagent = db.prepare(`INSERT INTO orchestration_v2_projection_subagents (subagent_id, thread_id, parent_node_id, provider, origin,
    status, updated_at, payload_json, child_thread_id) VALUES (?, ?, 'node', ?, 'app_owned', ?, ?, ?, ?)`);
  const output = prose(random(7), size.stepBytes);
  const event = eventLog(db);
  db.exec('BEGIN');
  for (const p of inbox.projects) {
    project.run(p.id, p.title, `/work/${hex(p.id).slice(0, 8)}`, iso(now - 90 * DAY), iso(now), JSON.stringify({ instanceId: 'claude-slot-a', model: 'claude-opus-5-5' }));
  }
  for (const t of inbox.threads) {
    thread.run(t.id, t.project.id, t.title, providerOf(t), iso(t.createdAt), iso(t.updatedAt), JSON.stringify(threadPayload(t)), providerOf(t));
    if (t.parent) subagent.run(idOf('subagent', t.id), t.parent, providerOf(t), 'completed', iso(t.updatedAt), JSON.stringify({ title: t.title }), t.id);
    event(t.id, 'thread.created', iso(t.createdAt));
    const messages = threadMessages(t);
    let ordinal = 0;
    const steps = Math.max(1, Math.round(size.steps / (messages.length / 2)));
    messages.forEach((m, i) => {
      const last = i >= messages.length - 2;
      const active = t.state === 'running' && last;
      if (i % 2 === 0) {
        run.run(m.runId, t.id, i / 2, providerOf(t), active ? 'running' : 'completed', m.createdAt, active ? null : m.updatedAt,
          JSON.stringify({ userMessageId: m.id, startedAt: m.createdAt, modelSelection: { model: modelOf(t) } }), providerOf(t));
        for (let s = 0; s < steps; s++) {
          item.run(idOf('item', `${m.id}/${s}`), t.id, m.runId, ordinal + 2 + s, 'command_execution', 'completed', m.updatedAt,
            JSON.stringify({ runId: m.runId, command: 'pnpm test', exitCode: 0, output, startedAt: m.createdAt, completedAt: m.updatedAt }));
        }
      }
      const streaming = active && m.role === 'assistant';
      message.run(m.id, t.id, m.runId, m.role, streaming ? 1 : 0, m.createdAt, m.updatedAt,
        JSON.stringify({ text: m.text, createdBy: m.createdBy, runId: m.runId, streaming, status: 'sent', attachments: [] }));
      item.run(idOf('item', m.id), t.id, m.runId, ordinal + (i % 2 === 0 ? 1 : 2 + steps), m.role === 'user' ? 'user_message' : 'assistant_message',
        streaming ? 'running' : 'completed', m.updatedAt,
        JSON.stringify({ messageId: m.id, runId: m.runId, text: m.text, inputIntent: 'turn_start', startedAt: m.createdAt, completedAt: m.updatedAt }));
      event(t.id, 'message.updated', m.updatedAt, { id: m.id });
      if (i % 2 === 1) ordinal += steps + 3;
    });
  }
  db.exec('COMMIT');
  // No ANALYZE: a real T3 keeps no statistics either, and with them SQLite reads faster than it does there.
  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  db.close();
}

/** Agents at work: writes to the history database as T3 does, and says what it wrote. */
export function historyWriter(file, inbox) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA busy_timeout = 2000; PRAGMA synchronous = OFF;');
  const running = inbox.threads.filter((t) => t.state === 'running');
  const touch = db.prepare('UPDATE orchestration_v2_projection_threads SET updated_at = ? WHERE thread_id = ?');
  const item = db.prepare(`INSERT INTO orchestration_v2_projection_turn_items (turn_item_id, thread_id, run_id, ordinal, type, status,
    updated_at, payload_json) VALUES (?, ?, ?, ?, ?, 'completed', ?, ?)`);
  const last = db.prepare(`SELECT rowid AS row, * FROM orchestration_v2_projection_messages WHERE thread_id = ? AND role = 'assistant'
    ORDER BY created_at DESC LIMIT 1`);
  const text = db.prepare('UPDATE orchestration_v2_projection_messages SET payload_json = ?, updated_at = ? WHERE rowid = ?');
  const say = db.prepare(`INSERT INTO orchestration_v2_projection_messages (message_id, thread_id, run_id, role, streaming, created_at,
    updated_at, payload_json) VALUES (?, ?, ?, 'assistant', 0, ?, ?, ?)`);
  const event = eventLog(db);
  let ordinal = 1_000_000;
  let said = 0;
  const addStep = (threadId, runId, at, step) => {
    const row = { id: idOf('item', `${step.type}/${ordinal}/${at}`), ...step };
    item.run(row.id, threadId, runId, ordinal++, row.type, at, JSON.stringify(row));
    event(threadId, 'turn-item.updated', at, row);
  };
  return {
    /** One step of each running thread: a tool call and a few more words. Nothing an ask depends on. */
    step() {
      const at = iso(Date.now());
      db.exec('BEGIN IMMEDIATE');
      for (const t of running) {
        const row = last.get(t.id);
        const payload = JSON.parse(row.payload_json);
        payload.text = (payload.text + ' More words arrive.').slice(-6000);
        text.run(JSON.stringify(payload), at, row.row);
        touch.run(at, t.id);
        event(t.id, 'message.updated', at, { ...payload, id: row.message_id });
        addStep(t.id, row.run_id, at, { type: 'command_execution', command: 'pnpm test', output: 'ok' });
      }
      db.exec('COMMIT');
    },
    /** Another thread finishes a turn: the kind of write a new or closed ask comes with. */
    finish(kind = 'done', t = inbox.threads[LARGE.running + LARGE.asks + (said % 40)]) {
      const at = iso(Date.now());
      said++;
      const message = { id: idOf('message', `finish/${said}/${at}`), text: prose(random(said), 400) + closing(random(said), kind), createdBy: 'agent', streaming: false };
      say.run(message.id, t.id, null, at, at, JSON.stringify(message));
      touch.run(at, t.id);
      event(t.id, 'message.updated', at, message);
      addStep(t.id, null, at, { type: 'assistant_message', messageId: message.id, startedAt: at, completedAt: at });
      return t;
    },
    close: () => db.close(),
  };
}

/** One thread as T3 lists it, about 2.8 KB each. T3 leaves the text of messages out of its list. */
export function shellThread(t) {
  const p = threadPayload(t);
  const running = t.state === 'running';
  return {
    id: t.id, projectId: t.project.id, title: t.title, status: running ? 'running' : 'completed', providerInstanceId: providerOf(t),
    ...p, delegatedFrom: null, activeRunId: running ? idOf('run', `${t.id}/${(t.messages >> 1) - 1}`) : null,
    latestRunId: idOf('run', `${t.id}/${(t.messages >> 1) - 1}`), latestRunStartedAt: iso(t.updatedAt - MINUTE),
    latestVisibleMessage: null, pendingRuntimeRequest: null,
    // The person wrote before the agent's last message, or before its last two when each carries an ask.
    latestUserAuthoredMessageAt: iso(writtenAt(t, t.messages - (t.asks > 1 ? 4 : 2))),
    itemCount: t.messages * 4, runningSubagentCount: 0, archivedAt: null, deletedAt: null, unsettledAt: null,
    createdAt: iso(t.createdAt), updatedAt: iso(t.updatedAt),
  };
}

const SCOPES = ['orchestration:read', 'orchestration:operate'];

/**
 * A stand-in T3 on a free loopback port. It answers what the server asks at the size of a real one:
 * the whole list on every connection, a thread's messages, and live updates while agents work.
 */
export async function startStandInT3(inbox, { id = MACHINE_ID, label = 'Laptop' } = {}) {
  const token = randomUUID();
  const tickets = new Set();
  const sockets = new Map();
  const rows = inbox.threads.map(shellThread);
  const byId = new Map(inbox.threads.map((t) => [t.id, t]));
  const catalog = {
    environment: { environmentId: id },
    providers: ['claude-slot-a', 'claude-slot-b', 'codex'].map((instanceId) => ({
      instanceId, driver: instanceId.split('-')[0], enabled: true, status: 'ready',
      models: ['claude-opus-5-5', 'claude-sonnet-5-5'].map((slug) => ({ slug, name: slug })),
    })),
  };
  const stats = { sentBytes: 0, listBytes: 0, connections: 0, reads: 0, updates: 0, dispatched: [], calls: {} };

  const http = createServer((req, res) => {
    const respond = (data, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    if (req.url === '/.well-known/t3/environment') {
      return respond({ environmentId: id, label, platform: { machine: 'desktop' }, orchestrationProtocolVersion: 2 });
    }
    if (req.headers.authorization !== `Bearer ${token}`) return respond({ error: 'unauthorized' }, 401);
    if (req.url === '/api/auth/session') return respond({ authenticated: true, scopes: SCOPES, sessionId: 'session-1' });
    if (req.url === '/api/auth/websocket-ticket/rpc') {
      const ticket = randomUUID();
      tickets.add(ticket);
      return respond({ ticket, expiresAt: iso(Date.now() + MINUTE) });
    }
    return respond({ error: 'not found' }, 404);
  });
  const wss = new WebSocketServer({ server: http, path: '/ws' });

  /** What T3 leaves out when a client asks it to: idle subagents, and threads settled a while ago. */
  const listFor = (payload) => {
    const old = iso(Date.now() - 7 * DAY);
    const kept = rows.filter((r) => !(payload?.omitIdleSubagents && r.lineage.relationshipToParent === 'subagent' && !r.activeRunId)
      && !(payload?.omitOlderSettled && r.settledAt && r.settledAt < old));
    return JSON.stringify({ kind: 'snapshot', snapshot: { threads: kept } });
  };

  wss.on('connection', (socket, req) => {
    if (!tickets.delete(new URL(req.url, 'http://localhost').searchParams.get('wsTicket'))) return socket.terminate();
    stats.connections++;
    const streams = { shell: null, threads: new Map() };
    sockets.set(socket, streams);
    socket.on('close', () => sockets.delete(socket));
    const send = (text) => {
      stats.sentBytes += text.length;
      if (socket.readyState === 1) socket.send(text);
    };
    const chunk = (requestId, valueText) => send(`{"_tag":"Chunk","requestId":"${requestId}","values":[${valueText}]}`);
    streams.chunk = chunk;
    socket.on('message', (data) => {
      const frame = JSON.parse(data.toString());
      if (frame._tag === 'Ping') return send('{"_tag":"Pong"}');
      if (frame._tag === 'Interrupt') {
        for (const [thread, request] of streams.threads) if (request === frame.requestId) streams.threads.delete(thread);
        return;
      }
      if (frame._tag !== 'Request') return;
      stats.calls[frame.tag] = (stats.calls[frame.tag] ?? 0) + 1;
      const success = (value) => send(JSON.stringify({ _tag: 'Exit', requestId: frame.id, exit: { _tag: 'Success', value } }));
      const projection = (threadId) => {
        const t = byId.get(threadId);
        if (!t) return { messages: [], runtimeRequests: [], runs: [] };
        const messages = threadMessages(t).slice(-60);
        if (t.state === 'running') messages.at(-1).streaming = true;
        return { messages, runtimeRequests: [], runs: t.state === 'running' ? [{ id: messages.at(-1).runId, status: 'running' }] : [] };
      };
      if (frame.tag === 'orchestration.subscribeShell') {
        streams.shell = frame.id;
        const list = listFor(frame.payload);
        stats.listBytes = list.length;
        return chunk(frame.id, list);
      }
      if (frame.tag === 'subscribeServerConfig') return chunk(frame.id, JSON.stringify({ type: 'snapshot', config: catalog }));
      if (frame.tag === 'server.getConfig') return success(catalog);
      if (frame.tag === 'orchestration.subscribeThread') {
        streams.threads.set(frame.payload.threadId, frame.id);
        return chunk(frame.id, JSON.stringify({ kind: 'snapshot', projection: projection(frame.payload.threadId) }));
      }
      if (frame.tag === 'orchestration.getThreadProjection') {
        stats.reads++;
        return success(projection(frame.payload.threadId));
      }
      if (frame.tag === 'orchestration.dispatchCommand') {
        stats.dispatched.push(frame.payload);
        return success({ sequence: stats.dispatched.length });
      }
      return send(JSON.stringify({ _tag: 'Exit', requestId: frame.id, exit: { _tag: 'Failure', cause: { _tag: 'Fail' } } }));
    });
  });
  await new Promise((resolve) => http.listen(0, '127.0.0.1', resolve));
  const { port } = http.address();
  const running = rows.filter((r) => r.activeRunId);
  let words = 0;
  const each = (fn) => { for (const streams of sockets.values()) fn(streams); };

  return {
    id, port, token, origin: `http://127.0.0.1:${port}`, stats,
    /** The words an agent at work adds, and once in a while its line in the list. */
    stream() {
      words++;
      const at = iso(Date.now());
      for (const row of running) {
        const t = byId.get(row.id);
        const text = `${prose(random(t.seed), 1200)} ${'More words arrive. '.repeat(words % 120)}`;
        const message = { ...threadMessages(t).at(-1), text, streaming: true, updatedAt: at };
        const event = JSON.stringify({ kind: 'event', event: { type: 'message.updated', payload: message } });
        each((s) => { if (s.threads.has(row.id)) { s.chunk(s.threads.get(row.id), event); stats.updates++; } });
        if (words % 5 === 0) {
          Object.assign(row, { updatedAt: at, itemCount: row.itemCount + 1 });
          const update = JSON.stringify({ kind: 'thread.updated', thread: row });
          each((s) => { if (s.shell) { s.chunk(s.shell, update); stats.updates++; } });
        }
      }
    },
    /** Any thread's line in the list changes, as when a turn ends elsewhere. */
    touch(threadId) {
      const row = rows.find((r) => r.id === threadId);
      Object.assign(row, { updatedAt: iso(Date.now()) });
      const update = JSON.stringify({ kind: 'thread.updated', thread: row });
      each((s) => { if (s.shell) { s.chunk(s.shell, update); stats.updates++; } });
    },
    /** Drops every connection, as a sleeping laptop or a lost network does. */
    drop() { for (const socket of sockets.keys()) socket.terminate(); },
    async stop() {
      for (const socket of wss.clients) socket.terminate();
      wss.close();
      await new Promise((resolve) => http.close(resolve));
    },
  };
}

/** The settings a server needs to find the made-up T3, history reader and vault. */
export function pairing(standIn, now) {
  return {
    environment: {
      id: standIn.id, name: 'Laptop', kind: 'desktop',
      routes: [{ kind: 'local', origin: standIn.origin, latencyMs: null, mode: 'rpc', health: 'unknown', successes: 0, checkedAt: null, lastSuccessAt: null }],
      preferredRoute: null, activeRoute: null, enabled: true, localFallback: false, linkOut: 'app', addedAt: iso(now), t3Version: null, switchedAt: 0,
    },
    session: { token: standIn.token, scopes: SCOPES, expiresAt: now + 90 * DAY },
  };
}

/** Fills Dusk's own database as a month of use leaves it: answered asks, alerts, records and chats. */
export function writeMonthOfUse(db, inbox, now, size = LARGE) {
  const rng = random(42);
  const own = inbox.threads.filter((t) => t.own);
  const card = db.prepare(`INSERT INTO cards (id, fingerprint, kind, workspace, priority, base_priority, score, status, title, summary, body,
    recommended_default, reversible_default, items_json, thread_id, thread_title, thread_link, source_ref, sender, channel, ask_created_at,
    resolved_at, resolution_note, metadata_json, updated_at, ask_message_id)
    VALUES (?, ?, 'decision', ?, 'normal', 'normal', 50, 'done', ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, 'T3 Thread', ?, ?, ?, ?, ?, ?)`);
  const reply = db.prepare('INSERT INTO dispatched_replies (id, thread_id, card_id, message_hash, message_id, ask_message_id, client_request_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const ownMessage = db.prepare('INSERT INTO own_t3_messages (thread_id, message_id, created_at) VALUES (?, ?, ?)');
  const push = db.prepare('INSERT INTO push_sent_log (dedupe_key, card_id, sent_at) VALUES (?, ?, ?)');
  const audit = db.prepare('INSERT INTO audit_log (id, action, target_type, target_id, summary, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const request = db.prepare("INSERT INTO client_request_reservations (request_key, status, created_at) VALUES (?, 'confirmed', ?)");
  const comms = db.prepare(`INSERT INTO comms_items (id, workspace, channel, direction, state, contact, subject, preview, full_text, source_file,
    created_at, updated_at, messages_json, wait_reason, conversation_key, last_activity_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const ask = db.prepare(`INSERT INTO environment_asks (id, environment_id, native_thread_id, ask_id, kind, status, ask_at, content_json,
    resolved_at, resolution_note, created_at, updated_at) VALUES (?, 'env-studio', ?, ?, 'decision', 'done', ?, ?, ?, 'answered_in_dusk', ?, ?)`);
  db.exec('BEGIN');
  for (let day = 0; day < size.days; day++) {
    for (let i = 0; i < size.answeredPerDay; i++) {
      const n = `${day}/${i}`;
      const t = own[(day * 37 + i * 11) % own.length];
      const at = now - day * DAY - Math.floor((i / size.answeredPerDay) * DAY) - HOUR;
      const [question, fallback] = rng.pick(ASKS);
      const body = `${prose(rng, 600 + rng.int(2400))}\n\nNEEDS YOU\nNeeds operator: ${question}.\nDefault: ${fallback}.`;
      const id = `card_${hex(n).slice(0, 20)}`;
      const items = JSON.stringify([{ itemNumber: 1, ask: question, defaultAction: fallback, hasDefault: true, reversible: true, deadlinePkt: null, deadlineAt: null }]);
      card.run(id, hex(`fp/${n}`), i % 5 === 0 ? 'personal' : 'work', `${t.title}: ${question}`, question, body, fallback, items, t.id, t.title,
        `t3-thread://v2/${MACHINE_ID}/${t.id}`, `t3:${t.id}`, t.title, iso(at), iso(at + 20 * MINUTE), 'answered',
        JSON.stringify({ activeProvider: 'claude-slot-a', activeModel: 'claude-opus-5-5', lane: 'max', closingState: 'NEEDS YOU', openPrCount: 0, pullRequests: [] }),
        iso(at + 20 * MINUTE), idOf('message', `closed/${n}`));
      reply.run(`dr_${hex(n).slice(0, 16)}`, t.id, id, hex(`text/${n}`), idOf('message', `reply/${n}`), idOf('message', `closed/${n}`), randomUUID(), iso(at + 20 * MINUTE));
      if (i % 6 === 0) ownMessage.run(t.id, idOf('message', `own/${n}`), iso(at));
      request.run(`reply:${hex(`req/${n}`)}`, iso(at + 20 * MINUTE));
      ask.run(`ask_${hex(`env/${n}`).slice(0, 20)}`, idOf('thread', `studio/${n}`), idOf('message', `studio/${n}`), iso(at),
        JSON.stringify({ title: question, summary: question, body, items: JSON.parse(items) }), iso(at + 30 * MINUTE), iso(at), iso(at + 30 * MINUTE));
    }
    for (let i = 0; i < size.pushPerDay; i++) push.run(`push:${day}:${i}:${hex(`${day}-${i}`)}`, `card_${i}`, iso(now - day * DAY - i * MINUTE));
    for (let i = 0; i < size.auditPerDay; i++) {
      audit.run(randomUUID(), 'reply_sent', 'card', `card_${i}`, `Replied in ${own[i % own.length].title}`, prose(rng, 200), iso(now - day * DAY - i * 5 * MINUTE));
    }
  }
  for (let i = 0; i < size.conversations; i++) {
    const at = now - rng.int(size.days * DAY);
    const who = `${rng.pick(PEOPLE)} ${i}`;
    const messages = Array.from({ length: 6 + rng.int(20) }, (_, m) => ({
      id: `m${i}-${m}`, sender: m % 2 ? 'Operator' : who, isOperator: m % 2 === 1, text: prose(rng, 60 + rng.int(400)), sentAt: iso(at - (30 - m) * MINUTE),
    }));
    const waiting = i % 9 === 0;
    comms.run(`comm_${hex(`c${i}`).slice(0, 14)}`, i % 4 === 0 ? 'personal' : 'work', i % 2 ? 'WhatsApp' : 'Email', waiting ? 'inbound' : 'waiting_external',
      waiting ? 'needs_reply' : 'waiting', who, `Chat with ${who}`, messages.at(-1).text.slice(0, 200), messages.map((m) => m.text).join('\n').slice(0, 4000),
      null, iso(at), iso(at), JSON.stringify(messages), waiting ? null : 'operator_replied', `chat:${i}`, iso(at));
  }
  db.exec('COMMIT');
}

/** A vault with months of day files, a seventh of them from the last week. */
export function writeVault(dir, now, size = LARGE) {
  const rng = random(99);
  const meetings = path.join(dir, 'meetings');
  fs.mkdirSync(meetings, { recursive: true });
  fs.mkdirSync(path.join(dir, '_index'), { recursive: true });
  fs.writeFileSync(path.join(dir, '_index', 'source-sync-state.json'), JSON.stringify({ sources: {
    'gmail:main': { status: 'ok', last_attempt_at: iso(now), last_successful_ingestion: iso(now) },
    'whatsapp:main': { status: 'ok', last_attempt_at: iso(now), last_successful_ingestion: iso(now) },
  } }));
  for (let i = 0; i < size.vaultFiles; i++) {
    const at = i < size.vaultFiles / 7 ? now - rng.int(6 * DAY) : now - 8 * DAY - rng.int(100 * DAY);
    const date = iso(at).slice(0, 10);
    const who = `${rng.pick(PEOPLE)} ${i % 60}`;
    const slug = who.toLowerCase().replace(/ /g, '-');
    let file;
    if (i % 3 === 0) {
      const lines = Array.from({ length: 10 + rng.int(60) }, (_, m) =>
        `[${date} ${String(8 + (m >> 3)).padStart(2, '0')}:${String((m * 7) % 60).padStart(2, '0')}:00 +05:00] [id ${slug}-${i}-${m}] ${m % 2 ? 'Operator' : who}: ${rng.pick(PROSE)}`);
      file = `${date}-${slug}-whatsapp.md`;
      fs.writeFileSync(path.join(meetings, file), `---\ntitle: "${who} on WhatsApp, ${date}"\n---\n# ${who} on WhatsApp\n\n\`\`\`text\n${lines.join('\n')}\n\`\`\`\n`);
    } else {
      file = `${date}-team-zoho-inbox-${date.replace(/-/g, '')}T${String(i % 24).padStart(2, '0')}${String(i % 60).padStart(2, '0')}${String(i % 59).padStart(2, '0')}.md`;
      fs.writeFileSync(path.join(meetings, file),
        `---\nsource: zoho-mail\ntitle: Team Inbox\n---\n- Sender: ${who} <${slug}@client.example>\n- Subject: ${rng.pick(VERBS)} ${rng.pick(THINGS)} ${i % 90}\n\n${prose(rng, 300 + rng.int(4000))}\n`);
    }
    fs.utimesSync(path.join(meetings, file), new Date(at), new Date(at));
  }
}
