import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as history from '../adapters/t3-history.js';
import { collectHealthAndUsage } from '../collectors/health.js';
import { loadConfig } from '../config.js';
import { createApp } from '../index.js';

/*
 * A start of T3's history reader is a program of its own and by far the dearest thing in a sync. So a
 * sync does not ask T3 again for what T3 said a moment before.
 */

vi.mock('../collectors/health.js', () => ({
  collectHealthAndUsage: vi.fn(async () => ({ health: [], subscriptions: [], alertCards: [], failedSourcePrefixes: [] })),
  isActionableHealthIssue: () => false,
  isTrackerAuthError: () => false,
}));

const { LARGE, makeThreads, writeHistoryDatabase } =
  await import(new URL('../../../scripts/lib/large-inbox.mjs', import.meta.url).href);
const SIZE = { ...LARGE, threads: 12, own: 10, unsettled: 8, asks: 5, running: 1, ownMessages: 4, subagentMessages: 1, steps: 1, stepBytes: 40 };

let dir: string;
let t3: DatabaseSync;
let server: Awaited<ReturnType<typeof createApp>>;
/** How much later it is than the clock says, and by how much each start of the reader makes it later. */
let late: number;
let eachStart: number;
/** What each start of the reader was asked. */
let starts: string[];

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'known-a-moment-ago-'));
  fs.writeFileSync(path.join(dir, 'reader'), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
  const now = Date.now();
  writeHistoryDatabase(path.join(dir, 'statev2.sqlite'), makeThreads(now, SIZE), now, SIZE);
  t3 = new DatabaseSync(path.join(dir, 'statev2.sqlite'));
  [late, eachStart, starts] = [0, 0, []];
  const clock = performance.now.bind(performance);
  vi.spyOn(performance, 'now').mockImplementation(() => clock() + late);
  vi.spyOn(history, 'runReader').mockImplementation(async (_config, args) => {
    starts.push(args.at(-1)!);
    late += eachStart;
    const rows = t3.prepare(args.at(-1)!).all().slice(0, Number(args[args.indexOf('--max-rows') + 1]));
    return { code: rows.length ? 0 : 1, stdout: JSON.stringify(rows), stderr: '', failure: null };
  });
  server = await createApp({
    dbPath: ':memory:', disableTimer: true, webDistDir: path.join(dir, 'none'),
    configOverride: {
      ...loadConfig(dir), t3EnvironmentId: 'env-test', t3DataDir: dir, t3HistoryBin: path.join(dir, 'reader'),
      workspaces: [{ id: 'work', label: 'Work', threadTitlePatterns: ['.'], commsFilePatterns: [], trackerSources: [] }],
    },
  });
  await server.sync.syncNow(false);
  starts = [];
});
afterEach(async () => {
  await server.app.close();
  t3.close();
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('which threads are open', () => {
  const asked = () => starts.filter((query) => query.includes('AS settled_at')).length;
  const withCards = () => new Set(server.store.listCards('open').map((card) => card.threadId));

  it('is known from the list, however long the reader takes', async () => {
    expect(withCards().size).toBeGreaterThan(3);
    eachStart = 3_000;
    await server.sync.syncNow(false);
    await server.sync.syncT3Fast({ force: true });
    expect([starts.length > 1, asked()]).toEqual([true, 0]);
  });

  it('is asked again by a sync that waited for something else, so a card whose thread was settled meanwhile is closed', async () => {
    const [threadId] = withCards();
    vi.mocked(collectHealthAndUsage).mockImplementationOnce(async () => {
      late += 3_000;
      t3.prepare("UPDATE orchestration_v2_projection_threads SET payload_json = json_set(payload_json, '$.settledOverride', 'settled') WHERE thread_id = ?")
        .run(threadId);
      return { health: [], subscriptions: [], alertCards: [], failedSourcePrefixes: [] };
    });
    await server.sync.syncNow(false);
    expect(withCards().has(threadId)).toBe(false);
  });
});
