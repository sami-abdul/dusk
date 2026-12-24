import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as history from '../adapters/t3-history.js';
import { readTogether, type Row } from '../collectors/t3-joined-reads.js';
import { collectFromT3, getThreadTimelineMessagesWithMeta, readT3ChangeMark } from '../collectors/t3.js';
import { collectT3RuntimeRequests } from '../collectors/t3-runtime-requests.js';
import { loadConfig } from '../config.js';
import type { RuntimeConfig } from '../types.js';

/*
 * One start of T3's history reader costs more than most of what it is asked, so the reads of one moment
 * share a start. What each read gets has to be what it gets alone.
 */

const { LARGE, makeThreads, writeHistoryDatabase } =
  await import(new URL('../../../scripts/lib/large-inbox.mjs', import.meta.url).href);
const SIZE = { ...LARGE, threads: 60, own: 40, unsettled: 24, asks: 12, running: 2, ownMessages: 10, subagentMessages: 2, steps: 2, stepBytes: 40 };

let dir: string;
let t3: DatabaseSync;
let inbox: { threads: { id: string; state: string }[] };
/** What each start of the reader was asked. */
let starts: string[];
/** Queries that hold this fail. */
let failing: string | null;
const joins = (query: string) => query.includes('UNION ALL\nSELECT 1 AS read');

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'joined-reads-'));
  fs.writeFileSync(path.join(dir, 'reader'), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
  const now = Date.now();
  inbox = makeThreads(now, SIZE);
  writeHistoryDatabase(path.join(dir, 'statev2.sqlite'), inbox, now, SIZE);
  t3 = new DatabaseSync(path.join(dir, 'statev2.sqlite'), { readOnly: true });
});
afterAll(() => {
  t3.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  starts = [];
  failing = null;
  vi.spyOn(history, 'runReader').mockImplementation(async (_config, args) => {
    const query = args.at(-1)!;
    starts.push(query);
    await new Promise((resolve) => setImmediate(resolve));
    try {
      if (failing && query.includes(failing)) throw new Error('database is locked');
      const rows = t3.prepare(query).all().slice(0, Number(args[args.indexOf('--max-rows') + 1]));
      return { code: rows.length ? 0 : 1, stdout: JSON.stringify(rows), stderr: '', failure: null };
    } catch (error) {
      return { code: 2, stdout: '', stderr: String(error), failure: null };
    }
  });
});
afterEach(() => vi.restoreAllMocks());

const server = (): RuntimeConfig => ({
  ...loadConfig(), t3DataDir: dir, t3HistoryBin: path.join(dir, 'reader'),
  workspaces: [{ id: 'work', label: 'Work', threadTitlePatterns: ['.'], commsFilePatterns: [], trackerSources: [] }],
});

describe('the reads of one moment', () => {
  const ask = async (query: string, maxRows: number) => {
    starts.push(query);
    try {
      return t3.prepare(query).all().slice(0, maxRows) as Row[];
    } catch {
      return null;
    }
  };
  const read = (config: RuntimeConfig, query: string, columns: string[], maxRows = 5) => readTogether(config, { query, columns, maxRows }, ask);

  it('share one start, and each gets its own rows in their order', async () => {
    const config = server();
    const later = async () => {
      await Promise.resolve();
      return read(config, "WITH two AS (SELECT 7 AS a UNION ALL SELECT 9) SELECT a FROM two ORDER BY a DESC", ['a']);
    };
    expect(await Promise.all([
      read(config, "SELECT 'x' AS name, 1.5 AS size, NULL AS none UNION ALL SELECT '2', 2, 'y'", ['name', 'size', 'none']),
      later(),
      read(config, 'SELECT 1 AS n WHERE 0', ['n']),
      read(config, 'SELECT 1 AS n UNION ALL SELECT 2 UNION ALL SELECT 3', ['n'], 2),
    ])).toEqual([
      [{ name: 'x', size: 1.5, none: null }, { name: '2', size: 2, none: 'y' }],
      [{ a: 9 }, { a: 7 }],
      [],
      [{ n: 1 }, { n: 2 }],
    ]);
    expect(starts).toHaveLength(1);
  });

  it('leave a read alone that no other came with, or that is of another server', async () => {
    expect(await read(server(), 'SELECT 1 AS n', ['n'])).toBeNull();
    expect(await Promise.all([read(server(), 'SELECT 1 AS n', ['n']), read(server(), 'SELECT 2 AS n', ['n'])])).toEqual([null, null]);
    expect(starts).toEqual([]);
  });

  it('take as many starts as their rows and their text need', async () => {
    const config = server();
    const ones = (text = '') => `SELECT 1 AS n /* ${text} */`;
    await Promise.all([600, 500, 400, 500].map((maxRows) => read(config, ones(), ['n'], maxRows)));
    expect(starts.map((query) => query.match(/LIMIT \d+/g))).toEqual([['LIMIT 600', 'LIMIT 400'], ['LIMIT 500', 'LIMIT 500']]);
    starts = [];
    await Promise.all(Array.from({ length: 4 }, () => read(config, ones('x'.repeat(48_000)), ['n'])));
    expect(starts.map((query) => query.length < 110_000)).toEqual([true, true]);
  });

  it('answer what speaks of all of them only when one start answers them all', async () => {
    const config = server();
    const mark = () => readTogether(config, { query: 'SELECT 7 AS mark', columns: ['mark'], maxRows: 1, ofAll: true }, ask);
    expect(await Promise.all([mark(), read(config, 'SELECT 1 AS n', ['n'])])).toEqual([[{ mark: 7 }], [{ n: 1 }]]);
    // Two starts look at two moments.
    const sizes = [600, 300, 600, 300];
    expect(await Promise.all([mark(), ...sizes.map((maxRows) => read(config, 'SELECT 1 AS n', ['n'], maxRows))]))
      .toEqual([null, ...sizes.map(() => [{ n: 1 }])]);
    expect(starts).toHaveLength(3);
    expect(await mark()).toBeNull();
    vi.spyOn(console, 'warn').mockReturnValue();
    expect(await Promise.all([mark(), read(config, 'SELECT n FROM nothing', ['n'])])).toEqual([null, null]);
  });

  it('bring the mark of what changed in T3 only when it is as old as all of them', async () => {
    const config = server();
    const others = (...sizes: number[]) => sizes.map((maxRows) => read(config, 'SELECT 1 AS n', ['n'], maxRows));
    const alone = await readT3ChangeMark(config);
    expect(alone).toMatch(/\w/);
    expect((await Promise.all([readT3ChangeMark(config, undefined, true), ...others(900)]))[0]).toBe(alone);
    expect((await Promise.all([readT3ChangeMark(config, undefined, true), ...others(900, 600, 300)]))[0]).toBeNull();
  });

  it.each([
    ['one of them cannot be answered', ['SELECT n FROM nothing']],
    ['the reader answers something else', ["SELECT 1 AS n UNION ALL SELECT 2"]],
  ])('go alone for a while when %s, longer each time, and take no others with them', async (what, [query]) => {
    const config = server();
    const other = async () => [{ ok: 1 }] as Row[];
    const both = async () => {
      const warnings = warned.mock.calls.length;
      expect(await Promise.all([
        readTogether(config, { query: 'SELECT 5 AS n', columns: ['n'], maxRows: 1 }, what.startsWith('the reader') ? other : ask),
        readTogether(config, { query, columns: ['n'], maxRows: 2 }, ask),
      ])).toEqual([null, null]);
      return warned.mock.calls.length > warnings;
    };
    const warned = vi.spyOn(console, 'warn').mockReturnValue();
    const clock = vi.spyOn(performance, 'now');
    let minute = 100;
    const after = (minutes: number) => clock.mockReturnValue((minute += minutes) * 60_000);
    after(0);
    expect(await both()).toBe(true);
    for (const apart of [1, 10, 60, 60]) {
      after(apart - 0.5);
      expect(await both()).toBe(false);
      expect(await Promise.all([read(config, 'SELECT 5 AS n', ['n']), read(config, 'SELECT 6 AS m', ['m'])])).toEqual([[{ n: 5 }], [{ m: 6 }]]);
      after(1);
      expect(await both()).toBe(true);
    }
    // Once they work in one start again, a new failure counts as the first one.
    after(61);
    expect(await Promise.all([read(config, 'SELECT 5 AS n', ['n']), read(config, 'SELECT 6 AS n', ['n'])])).toEqual([[{ n: 5 }], [{ n: 6 }]]);
    expect(await both()).toBe(true);
    after(1);
    expect(await both()).toBe(true);
  });

  it('say nothing of the reader when the server closes during their start', async () => {
    const config = server();
    const warned = vi.spyOn(console, 'warn').mockReturnValue();
    const closes = async () => {
      history.stopReaders(config);
      return null;
    };
    const one = { query: 'SELECT 1 AS n', columns: ['n'], maxRows: 1 };
    expect(await Promise.all([readTogether(config, one, closes), readTogether(config, one, closes)])).toEqual([null, null]);
    expect(warned).not.toHaveBeenCalled();
  });
});

describe('a pass over a large inbox', () => {
  const pass = async (config: RuntimeConfig) => {
    const requests = collectT3RuntimeRequests(config);
    const history = await collectFromT3(config, new Map(), requests.then(({ cards }) => new Set(cards.map(({ threadId }) => threadId))));
    return { requests: await requests, history };
  };

  it('finds the same in four starts of the reader as with a start for each read', async () => {
    const config = server();
    await pass(config);
    // The first pass also asks whether T3 numbers its changes. A person's Sync reads all of this again.
    const again = { ...config };
    starts = [];
    const together = await pass(again);
    expect(starts.length).toBeLessThanOrEqual(4);
    expect(together.history.t3Error).toBeNull();
    expect(together.history.cards.length).toBeGreaterThan(5);

    starts = [];
    failing = 'UNION ALL\nSELECT 1 AS read';
    const alone = await pass({ ...config });
    expect(starts.filter(joins)).toHaveLength(3);
    expect(starts.length).toBeGreaterThan(9);
    expect(alone).toEqual(together);
  });

  it('shows an open thread the same in one start as in four', async () => {
    const { id } = inbox.threads.find(({ state }) => state === 'running')!;
    const config = server();
    const together = await getThreadTimelineMessagesWithMeta(config, id);
    expect(starts).toHaveLength(1);
    expect(together?.messages.length).toBeGreaterThan(3);
    failing = 'UNION ALL\nSELECT 1 AS read';
    expect(await getThreadTimelineMessagesWithMeta({ ...config }, id)).toEqual(together);
    expect(starts).toHaveLength(1 + 1 + 4);
  });

  it('says of each read whether it worked when one of them fails', async () => {
    failing = 'projection_subagents';
    const { history, requests } = await pass(server());
    expect([history.t3Error, history.projectsOk, requests.error]).toEqual([null, true, null]);
    failing = 'projection_projects';
    expect((await pass(server())).history.projectsOk).toBe(false);
    failing = 'request_kind';
    const without = await pass(server());
    expect([without.requests.error, without.history.t3Error]).toEqual(['Could not read pending T3 requests', null]);
    expect(without.history.cards).toEqual(history.cards);
  });
});
