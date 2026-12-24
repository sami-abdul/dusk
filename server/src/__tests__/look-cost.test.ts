import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it, vi } from 'vitest';
import * as history from '../adapters/t3-history.js';
import { loadConfig } from '../config.js';
import { createApp } from '../index.js';
import type { RuntimeConfig } from '../types.js';

vi.mock('../collectors/health.js', () => ({
  collectHealthAndUsage: vi.fn(async () => ({ health: [], subscriptions: [], alertCards: [], failedSourcePrefixes: [] })),
  isActionableHealthIssue: () => false,
  isTrackerAuthError: () => false,
}));

const { LARGE, makeThreads, writeHistoryDatabase, writeVault } = await import(new URL('../../../scripts/lib/large-inbox.mjs', import.meta.url).href);
/*
 * Not a check: it prints what one look at T3's history costs while agents work, each start of the reader with
 * its time and the size of its question and its answer. It runs only with a reader of T3's history in
 * LOOK_READER, on made-up threads. LOOK_DIR keeps them for the next run.
 */
const SIZE = { ...LARGE, threads: 1500, own: 300, unsettled: 180, asks: 60, running: 24, ownMessages: 40, subagentMessages: 4, steps: 20, days: 1, vaultFiles: 60, conversations: 20 };

/** Processor seconds of the programs this one started and that ended. */
const children = () => { const f = fs.readFileSync('/proc/self/stat', 'utf8').split(') ').at(-1)!.split(' '); return (Number(f[13]) + Number(f[14])) / 100; };

it.runIf(process.env.LOOK_READER)('a look costs', async () => {
  const now = Date.now();
  const dir = process.env.LOOK_DIR ?? fs.mkdtempSync(path.join(os.tmpdir(), 'look-cost-'));
  const inbox = makeThreads(now, SIZE);
  const long = inbox.threads.slice(0, 4);
  for (const t of long) t.messages = 3000;
  const file = path.join(dir, 'statev2.sqlite');
  if (!fs.existsSync(file)) { writeHistoryDatabase(file, inbox, now, SIZE); writeVault(path.join(dir, 'vault'), now, SIZE); }
  console.log(`made in ${Date.now() - now} ms, ${(fs.statSync(file).size / 1e6).toFixed(0)} MB`);
  const actual = vi.mocked(history.runReader).getMockImplementation()!;
  let lines: string[] = [];
  vi.mocked(history.runReader).mockImplementation(async (config, args, ms) => {
    const from = performance.now();
    const run = await actual(config, args, ms);
    const query = args.at(-1)!;
    lines.push(`${String(Math.round(performance.now() - from)).padStart(5)} ms code ${run.code} ${run.failure ?? ''}${run.stderr.trim().slice(0, 200)} | ${query.replace(/\s+/g, ' ').slice(0, 80)} | ${query.length} letters, ${run.stdout.length} answered`);
    return run;
  });
  const configOverride: RuntimeConfig = {
    ...loadConfig(), apiToken: null, t3DataDir: dir, t3HistoryBin: process.env.LOOK_READER!, t3CliBin: path.join(dir, 'none'),
    vaultDir: path.join(dir, 'vault'), wattsonDir: path.join(dir, 'none'),
    workspaces: ['work', 'personal'].map((id) => ({
      id, label: id, threadTitlePatterns: id === 'work' ? ['.'] : [], commsFilePatterns: [], trackerSources: [],
    })),
  };
  const server = await createApp({ dbPath: path.join(dir, `inbox-${randomUUID()}.sqlite`), disableTimer: true, configOverride, uploadsDir: dir });
  const measured = async (what: string, act: () => Promise<unknown>) => {
    lines = [];
    const [from, own, theirs] = [performance.now(), process.cpuUsage(), children()];
    const answer = await act();
    const used = process.cpuUsage(own);
    console.log(`== ${what}: ${((performance.now() - from) / 1000).toFixed(1)} s, itself ${((used.user + used.system) / 1e6).toFixed(2)} s, its programs ${(children() - theirs).toFixed(2)} s, ${lines.length} starts ${JSON.stringify(answer) ?? ''}\n${lines.join('\n')}`);
  };
  await measured('everything', () => server.sync.syncNow(false));
  const db = new DatabaseSync(file);
  db.exec('PRAGMA busy_timeout = 2000; PRAGMA synchronous = OFF;');
  const running = inbox.threads.filter((t: { state: string }) => t.state === 'running');
  let n = 0;
  /** Each agent at work says one thing and uses four tools. */
  const work = (threads = running) => {
    const at = new Date().toISOString();
    db.exec('BEGIN IMMEDIATE');
    const event = (threadId: string, type: string, payload: object) => db.prepare(`INSERT INTO orchestration_events (event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at,
      actor_kind, payload_json, metadata_json, application_event_version) VALUES (?, 'thread', ?, 1 + COALESCE((SELECT MAX(stream_version) FROM orchestration_events WHERE aggregate_kind = 'thread' AND stream_id = ?), 0), ?, ?, 'provider', ?, '{}', 2)`)
      .run(randomUUID(), threadId, threadId, type, at, JSON.stringify(payload));
    for (const t of threads) {
      const id = `message:${randomUUID()}`;
      const run = db.prepare('SELECT run_id FROM orchestration_v2_projection_messages WHERE thread_id = ? ORDER BY created_at DESC LIMIT 1').get(t.id) as { run_id: string };
      const message = { id, text: `I looked at the page and go on with the next one. ${++n}`, createdBy: 'agent', runId: run.run_id, streaming: false, updatedAt: at };
      db.prepare(`INSERT INTO orchestration_v2_projection_messages (message_id, thread_id, run_id, role, streaming, created_at, updated_at, payload_json) VALUES (?, ?, ?, 'assistant', 0, ?, ?, ?)`)
        .run(id, t.id, run.run_id, at, at, JSON.stringify(message));
      event(t.id, 'message.updated', message);
      for (let s = 0; s < 5; s++) {
        const item = s === 0
          ? { id: `item:${randomUUID()}`, type: 'assistant_message', messageId: id, runId: run.run_id, text: message.text, startedAt: at, completedAt: at }
          : { id: `item:${randomUUID()}`, type: 'command_execution', runId: run.run_id, command: 'pnpm test', output: 'x'.repeat(900), startedAt: at, completedAt: at };
        db.prepare(`INSERT INTO orchestration_v2_projection_turn_items (turn_item_id, thread_id, run_id, ordinal, type, status, updated_at, payload_json) VALUES (?, ?, ?, ?, ?, 'completed', ?, ?)`)
          .run(item.id, t.id, run.run_id, 1_000_000 + n * 10 + s, item.type, at, JSON.stringify(item));
        event(t.id, 'turn-item.updated', item);
      }
      db.prepare('UPDATE orchestration_v2_projection_threads SET updated_at = ? WHERE thread_id = ?').run(at, t.id);
    }
    db.exec('COMMIT');
  };
  const look = () => server.sync.syncT3Fast();
  for (let i = 0; i < 2; i++) { work(); await new Promise((r) => setTimeout(r, 1500)); await measured(`a look, ${running.length} agents at work, 4 of them in a long thread`, look); }
  work(long); await new Promise((r) => setTimeout(r, 1500)); await measured('a look, only the 4 long threads', look);
  work(running.slice(10, 14)); await new Promise((r) => setTimeout(r, 1500)); await measured('a look, 4 short threads', look);
  db.close();
  await server.app.close();
  if (!process.env.LOOK_DIR) fs.rmSync(dir, { recursive: true, force: true });
  expect(1).toBe(1);
}, 600_000);
