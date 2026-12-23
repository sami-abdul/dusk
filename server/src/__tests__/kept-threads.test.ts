import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as history from '../adapters/t3-history.js';
import { collectFromT3, forgetKeptThreads, readT3ChangeMark, T3KeptReads, withT3KeptReads } from '../collectors/t3.js';
import { collectT3RuntimeRequests } from '../collectors/t3-runtime-requests.js';
import { loadConfig } from '../config.js';
import type { RuntimeConfig } from '../types.js';
import { readFixturesInProcess } from './fixtures/in-process-reader.js';

/*
 * T3 numbers every change of a thread, and the server reads a thread's messages again only when its
 * last number changed. Each test compares a server that has read before with one that never did.
 */

const { LARGE, makeThreads, writeHistoryDatabase } =
  await import(new URL('../../../scripts/lib/large-inbox.mjs', import.meta.url).href);

const SIZE = { ...LARGE, threads: 60, own: 40, unsettled: 24, asks: 12, running: 2, ownMessages: 10, subagentMessages: 2, steps: 2, stepBytes: 40 };
const READER = `#!/usr/bin/env node
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const args = process.argv.slice(2);
const failing = require('node:path').join(__dirname, 'fail');
if (fs.existsSync(failing) && args.at(-1).includes(fs.readFileSync(failing, 'utf8'))) { process.stderr.write('database is locked'); process.exit(2); }
const db = new DatabaseSync(require('node:path').join(__dirname, 'statev2.sqlite'), { readOnly: true });
const rows = db.prepare(args.at(-1)).all();
db.close();
process.stdout.write(JSON.stringify(rows.slice(0, Number(args[args.indexOf('--max-rows') + 1]))));
if (rows.length === 0) process.exitCode = 1;
`;

let dir: string;
let t3: DatabaseSync;
let warm: RuntimeConfig;
let inbox: { threads: { id: string; state: string }[] };

const server = (): RuntimeConfig => ({
  ...loadConfig(), t3DataDir: dir, t3HistoryBin: path.join(dir, 'reader'),
  workspaces: [{ id: 'work', label: 'Work', threadTitlePatterns: ['.'], commsFilePatterns: [], trackerSources: [] }],
});
const read = async (config: RuntimeConfig) => {
  const { t3Error, cards, workstreams, draftComms, latestHumanReplyByThread, coverage } = await collectFromT3(config);
  return { t3Error, cards, workstreams, draftComms, latestHumanReplyByThread, coverage };
};
/** The threads whose messages were read while `work` ran. */
async function threadsReadBy(work: () => Promise<unknown>): Promise<string[]> {
  const runs = vi.mocked(history.runReader).mock.calls;
  const before = runs.length;
  await work();
  const queries = runs.slice(before).map(([, args]) => args.at(-1)!).filter((query) => query.includes('WITH ranked AS'));
  return inbox.threads.filter(({ id }) => queries.some((query) => query.includes(`'${id}'`))).map(({ id }) => id);
}
/** T3 changes a thread and notes it, as it does for everything it writes. */
function change(threadId: string, sql: string, ...values: string[]) {
  expect(t3.prepare(sql).run(...values).changes).toBeGreaterThan(0);
  t3.prepare(`INSERT INTO orchestration_events (event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at, actor_kind,
    payload_json, metadata_json, application_event_version) SELECT hex(randomblob(8)), 'thread', ?, MAX(stream_version) + 1, 'message.updated',
    ?, 'provider', '{}', '{}', 2 FROM orchestration_events WHERE stream_id = ?`).run(threadId, new Date().toISOString(), threadId);
}
const waiting = () => inbox.threads.filter(({ state }) => state === 'waiting').map(({ id }) => id);
const newest = (threadId: string, role: string) => t3.prepare(`SELECT message_id AS id, run_id AS run FROM orchestration_v2_projection_messages
  WHERE thread_id = ? AND role = ? ORDER BY created_at DESC, message_id DESC LIMIT 1`).get(threadId, role) as { id: string; run: string };

beforeEach(async () => {
  readFixturesInProcess();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kept-threads-'));
  fs.writeFileSync(path.join(dir, 'reader'), READER, { mode: 0o700 });
  const now = Date.now();
  inbox = makeThreads(now, SIZE);
  writeHistoryDatabase(path.join(dir, 'statev2.sqlite'), inbox, now, SIZE);
  t3 = new DatabaseSync(path.join(dir, 'statev2.sqlite'));
  warm = server();
  const first = await read(warm);
  expect(first.t3Error).toBeNull();
  expect(first.cards.length).toBeGreaterThan(5);
});
afterEach(() => {
  t3.close();
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('messages of threads T3 did not change', () => {
  it('are not read again, and the asks stay the same', async () => {
    const before = await read(warm);
    let after: unknown;
    expect(await threadsReadBy(async () => { after = await read(warm); })).toEqual([]);
    expect(after).toEqual(before);
    expect(after).toEqual(await read(server()));
  });

  it.each([
    ['an edited message', (id: string) => change(id, `UPDATE orchestration_v2_projection_messages
      SET payload_json = json_set(payload_json, '$.text', 'Changed my mind.' || char(10, 10) || 'NEEDS YOU' || char(10) || 'Needs operator: Pick a new name.' || char(10) || 'Default: none')
      WHERE message_id = ?`, newest(id, 'assistant').id)],
    ['a run rolled back', (id: string) => change(id, "UPDATE orchestration_v2_projection_runs SET status = 'rolled_back' WHERE run_id = ?", newest(id, 'user').run)],
    ['a message deleted', (id: string) => change(id, "UPDATE orchestration_v2_projection_messages SET payload_json = json_set(payload_json, '$.deletedAt', '2026-12-23T10:00:00Z') WHERE message_id = ?", newest(id, 'assistant').id)],
    ['a step cancelled', (id: string) => change(id, "UPDATE orchestration_v2_projection_turn_items SET status = 'cancelled' WHERE json_extract(payload_json, '$.messageId') = ?", newest(id, 'assistant').id)],
  ])('are not read again after %s, which only its own thread shows', async (_name, edit) => {
    const id = waiting()[3];
    const before = await read(warm);
    edit(id);
    let after: Awaited<ReturnType<typeof read>> | undefined;
    expect(await threadsReadBy(async () => { after = await read(warm); })).toEqual([id]);
    expect(after).toEqual(await read(server()));
    expect(after!.cards.find((card) => card.threadId === id)).not.toEqual(before.cards.find((card) => card.threadId === id));
  });

  it('are read again when a read failed, since nothing of that read is kept', async () => {
    const id = waiting()[0];
    change(id, "UPDATE orchestration_v2_projection_runs SET status = 'rolled_back' WHERE run_id = ?", newest(id, 'user').run);
    fs.writeFileSync(path.join(dir, 'fail'), 'queue_position');
    await read(warm);
    fs.rmSync(path.join(dir, 'fail'));
    let after: unknown;
    expect(await threadsReadBy(async () => { after = await read(warm); })).toEqual([id]);
    expect(after).toEqual(await read(server()));
  });

  it('are read again when a person presses Sync', async () => {
    forgetKeptThreads(warm);
    expect((await threadsReadBy(() => read(warm))).length).toBeGreaterThan(12);
    expect(await threadsReadBy(() => read(warm))).toEqual([]);
  });

  // While T3 writes nothing, everything is read again after an hour. The rows were read some seconds
  // into the read before, so that hour finds them a little under an hour old.
  it('are read again by the read that follows a quiet hour', async () => {
    const start = performance.now();
    const clock = vi.spyOn(performance, 'now').mockReturnValue(start + 20_000);
    forgetKeptThreads(warm);
    await read(warm);
    clock.mockReturnValue(start + 60 * 60_000);
    expect((await threadsReadBy(() => read(warm))).length).toBeGreaterThan(12);
  });

  it('are read again after T3 updated itself, which can change them without a number', async () => {
    const id = waiting()[3];
    t3.prepare(`UPDATE orchestration_v2_projection_messages SET payload_json = json_set(payload_json, '$.text', 'All done.' || char(10, 10) || 'DONE')
      WHERE message_id = ?`).run(newest(id, 'assistant').id);
    t3.exec("INSERT INTO effect_sql_migrations (migration_id, name) VALUES (180, 'ShorterTexts')");
    let after: Awaited<ReturnType<typeof read>> | undefined;
    expect((await threadsReadBy(async () => { after = await read(warm); })).length).toBeGreaterThan(12);
    expect(after!.cards.some((card) => card.threadId === id)).toBe(false);
    expect(after).toEqual(await read(server()));
  });

  it('are read as before by the very read that finds the numbers gone, so nobody hears of a broken reader', async () => {
    t3.exec('ALTER TABLE orchestration_events RENAME TO events_before; DROP INDEX idx_orchestration_events_agent_stream_sequence');
    let after: Awaited<ReturnType<typeof read>> | undefined;
    expect((await threadsReadBy(async () => { after = await read(warm); })).length).toBeGreaterThan(12);
    expect(after!.t3Error).toBeNull();
    expect(after).toEqual(await read(server()));
  });

  it('are read again when only the time of the thread moved, as for a change noted in a way Dusk does not know', async () => {
    const id = waiting()[3];
    t3.prepare("UPDATE orchestration_v2_projection_threads SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+1 seconds') WHERE thread_id = ?").run(id);
    expect(await threadsReadBy(() => read(warm))).toEqual([id]);
  });

  // A pass that reuses kept answers reads the list again when a new card or a new hour changes its
  // question. T3 can write between the two, and then the list names a change the answers do not have.
  it('are not kept under a change that only the list of threads shows', async () => {
    const id = waiting()[3];
    const kept = new T3KeptReads();
    const pass = (openThreads: string[]) => withT3KeptReads(kept, () => collectFromT3(warm, new Map(), new Set(), openThreads));
    change(id, 'UPDATE orchestration_v2_projection_threads SET title = title WHERE thread_id = ?', id);
    kept.start('first');
    expect((await pass([])).cards.some((card) => card.threadId === id)).toBe(true);
    change(id, `UPDATE orchestration_v2_projection_messages SET payload_json = json_set(payload_json, '$.text', 'All done.' || char(10, 10) || 'DONE')
      WHERE message_id = ?`, newest(id, 'assistant').id);
    expect((await pass([id])).cards.some((card) => card.threadId === id)).toBe(true);
    kept.start('second');
    expect((await pass([id])).cards.some((card) => card.threadId === id)).toBe(false);
  });

  it('are read every time from a T3 that keeps no numbers, or from another database file', async () => {
    t3.exec('DROP TABLE orchestration_events');
    fs.copyFileSync(path.join(dir, 'statev2.sqlite'), path.join(dir, 'copy'));
    fs.renameSync(path.join(dir, 'copy'), path.join(dir, 'statev2.sqlite'));
    expect((await threadsReadBy(() => read(warm))).length).toBeGreaterThan(12);
    expect((await threadsReadBy(() => read(warm))).length).toBeGreaterThan(12);
  });
});

it('goes to the steps of a thread through T3\'s indexes, never through every step of every thread', async () => {
  expect(await readT3ChangeMark(warm)).not.toBeNull();
  expect((await collectT3RuntimeRequests(warm)).error).toBeNull();
  const reads = vi.mocked(history.runReader).mock.calls.map(([, args]) => args.at(-1)!).filter((query) => query.includes('turn_items'));
  expect(reads.length).toBeGreaterThan(3);
  const plan = reads.flatMap((query) => t3.prepare(`EXPLAIN QUERY PLAN ${query}`).all().map(({ detail }) => String(detail)));
  expect(plan.filter((step) => /^SCAN (i|\S*turn_items)$/.test(step))).toEqual([]);
});
