import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as history from '../adapters/t3-history.js';
import { asOne, outOfTime, readTogether, type Row, type T3Answer } from '../collectors/t3-joined-reads.js';
import { collectActiveRunsByThread, collectFromT3, forgetKeptThreads, getThreadTimelineMessagesWithMeta, readT3ChangeMark } from '../collectors/t3.js';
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
/** How many reads share a start. What is new in T3 is one of them, made of five questions. */
const readsIn = (query: string) => (query.match(/ AS read,/g)?.length ?? 1) - (query.includes('WITH changed AS') ? 5 : 0) || 1;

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
  const ask = async (query: string, maxRows: number): Promise<T3Answer> => {
    starts.push(query);
    try {
      if (failing && query.includes(failing)) throw new Error('database is locked');
      return { rows: t3.prepare(query).all().slice(0, maxRows) as Row[], error: null, stderr: '' };
    } catch (error) {
      return { rows: [], error: 'failed', stderr: String(error) };
    }
  };
  /** The rows of a read, what stopped it, or null when it has to go alone. */
  const together = async (...asked: Parameters<typeof readTogether>) => {
    const answer = await readTogether(...asked);
    return answer && (answer.error ?? answer.rows);
  };
  const read = (config: RuntimeConfig, query: string, columns: string[], maxRows = 5) => together(config, { query, columns, maxRows }, ask);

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

  it('leave the rows they do not need to one that takes what is left, which goes alone when it needs more', async () => {
    const config = server();
    const some = (rows: number) => `WITH RECURSIVE up(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM up WHERE n < ${rows}) SELECT n FROM up`;
    for (const [rows, answered] of [[989, 989], [990, null], [2000, null]] as const) {
      starts = [];
      const answers = await Promise.all([
        together(config, { query: some(rows), columns: ['n'], maxRows: 1000, rest: true }, ask),
        read(config, some(5), ['n'], 600),
        read(config, some(5), ['n'], 400),
      ]);
      expect(answers.map((answer) => answer?.length ?? null)).toEqual([answered, 5, 5]);
      expect(starts).toHaveLength(1);
    }
  });

  it('can each be several questions, which T3 then answers from one moment', async () => {
    const config = server();
    const several = asOne([
      { query: "SELECT 'x' AS name, NULL AS none", columns: ['name', 'none'] },
      { query: 'SELECT 1 AS n WHERE 0', columns: ['n'] },
      { query: 'SELECT 1 AS n UNION ALL SELECT 2', columns: ['n'] },
    ]);
    const answers = [[{ name: 'x', none: null }], [], [{ n: 1 }, { n: 2 }]];
    expect(several.answers((await ask(several.query, several.maxRows)).rows)).toEqual(answers);
    const [along] = await Promise.all([readTogether(config, { ...several, rest: true }, ask), read(config, 'SELECT 5 AS n', ['n'])]);
    expect(several.answers(along!.rows)).toEqual(answers);
  });

  it('answer what speaks of all of them only when one start answers them all', async () => {
    const config = server();
    const mark = () => together(config, { query: 'SELECT 7 AS mark', columns: ['mark'], maxRows: 1, ofAll: true }, ask);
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
    // Two starts of which one waits for the other bring it too, with the first.
    vi.spyOn(console, 'warn').mockReturnValue();
    vi.mocked(history.runReader).mockResolvedValueOnce({ code: null, stdout: '', stderr: '', failure: 'timeout' });
    starts = [];
    expect(await Promise.all([readT3ChangeMark(config, undefined, true), ...others(900)])).toEqual([alone, [{ n: 1 }]]);
    expect(starts.map((query) => query.includes('newest_run'))).toEqual([true, false]);
  });

  it.each([
    ['one of them cannot be answered', ['SELECT n FROM nothing']],
    ['the reader answers something else', ["SELECT 1 AS n UNION ALL SELECT 2"]],
  ])('go alone for a while when %s, longer each time, and take no others with them', async (what, [query]) => {
    const config = server();
    const other = async () => ({ rows: [{ ok: 1 }], error: null, stderr: '' });
    const both = async () => {
      const warnings = warned.mock.calls.length;
      expect(await Promise.all([
        together(config, { query: 'SELECT 5 AS n', columns: ['n'], maxRows: 1 }, what.startsWith('the reader') ? other : ask),
        together(config, { query, columns: ['n'], maxRows: 2 }, ask),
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
      return outOfTime();
    };
    const one = { query: 'SELECT 1 AS n', columns: ['n'], maxRows: 1 };
    expect(await Promise.all([together(config, one, closes), together(config, one, closes)])).toEqual([null, null]);
    expect(warned).not.toHaveBeenCalled();
  });

  describe('on a busy computer', () => {
    const SIX = [1, 2, 3, 4, 5, 6];
    /**
     * Asks six questions of one moment, of which the fourth speaks of all. The computer needs `seconds`
     * for each and for ever for one that `never` finds, and a start ends after twelve. Gives how many each
     * start had, and for each question its number when it was answered, `?` when there was no time for it,
     * and `!` when it failed for another reason.
     */
    function busy(seconds: number, { never = /^$/, maxRows = 1, insists = false } = {}) {
      const config = server();
      const computer = { seconds, never };
      let clock = 0;
      let running = 0;
      vi.spyOn(performance, 'now').mockImplementation(() => clock);
      const warned = vi.spyOn(console, 'warn').mockReturnValue();
      const slow = async (query: string, rows: number) => {
        const questions = readsIn(query);
        running += 1;
        // One after the other, unless the rows of all are too many for one start.
        if (maxRows === 1) expect(running).toBe(1);
        await new Promise((resolve) => setImmediate(resolve));
        running -= 1;
        const needs = computer.never.test(query) ? Infinity : questions * computer.seconds;
        clock += Math.min(needs, 12) * 1000;
        const answer = await ask(query, rows);
        return needs > 12 ? outOfTime() : answer;
      };
      const moment = async () => {
        starts = [];
        const got = await Promise.all(SIX.map(async (n) => {
          const question = { query: `SELECT ${n} AS n${n}`, columns: [`n${n}`], maxRows, ofAll: n === 4, insists: insists && n === 1 };
          const answer = await readTogether(config, question, slow);
          if (!answer || answer.error === null) return answer ? answer.rows[0][`n${n}`] : ' ';
          return answer.late ? '?' : '!';
        }));
        return { got: got.join(''), sizes: starts.map(readsIn) };
      };
      return { computer, moment, warned };
    }

    it('go in two starts, one after the other, until both are quick', async () => {
      const { computer, moment, warned } = busy(2.5);
      expect(await moment()).toEqual({ got: '123456', sizes: [6, 3, 3] });
      expect(warned).toHaveBeenCalledTimes(1);
      // What speaks of all of them was read first, so it is no newer than any of them.
      expect(starts[1]).toContain('SELECT 4 AS n4');
      expect(await moment()).toEqual({ got: '123456', sizes: [3, 3] });
      expect(starts[0]).toContain('SELECT 4 AS n4');
      computer.seconds = 1;
      expect((await moment()).sizes).toEqual([3, 3]);
      computer.seconds = 0.5;
      expect((await moment()).sizes).toEqual([3, 3]);
      expect(await moment()).toEqual({ got: '123456', sizes: [6] });
      expect(warned).toHaveBeenCalledTimes(1);
    });

    it('go in smaller parts from one moment to the next, and in one start again once the computer has time', async () => {
      const { computer, moment } = busy(7);
      expect(await moment()).toEqual({ got: '??????', sizes: [6, 3] });
      expect(await moment()).toEqual({ got: '12?4??', sizes: [2, 1, 1, 1, 3] });
      expect(await moment()).toEqual({ got: '123456', sizes: [1, 1, 1, 2, 1, 1, 1] });
      expect(await moment()).toEqual({ got: '123456', sizes: [1, 1, 1, 1, 1, 1] });
      computer.seconds = 0.5;
      expect((await moment()).sizes).toEqual([1, 1, 1, 1, 1, 1]);
      expect(await moment()).toEqual({ got: '123456', sizes: [6] });
    });

    it('wait for two starts at most when there is time for none', async () => {
      const { computer, moment } = busy(13);
      for (let n = 0; n < 15; n += 1) {
        const { got, sizes } = await moment();
        expect([got, sizes.length]).toEqual(['??????', 2]);
      }
      computer.seconds = 0.5;
      expect(await moment()).toEqual({ got: '123456', sizes: [1, 1, 1, 1, 1, 1] });
    });

    it('are each asked alone, one after the other, when one of them insists', async () => {
      expect(await busy(13, { insists: true }).moment()).toEqual({ got: '??????', sizes: [6, 3, 2, 1, 1, 1, 3, 2, 1, 1, 1] });
      vi.restoreAllMocks();
      expect(await busy(0.5, { insists: true, never: /AS n[25]/ }).moment()).toEqual({ got: '1?34?6', sizes: [6, 3, 2, 1, 3, 2, 1, 1, 1] });
    });

    it.each([
      ['one that never ends', /AS n5/, '1234?6', [5, 1]],
      ['two that never end', /AS n[25]/, '1?34?6', [4, 1, 1]],
      ['three that never end', /AS n[256]/, '1?34??', [3, 1, 1]],
      ['the one that speaks of all of them and never ends', /AS n4/, '123?56', [1, 1, 1, 3]],
    ])('get their answers beside %s, which is asked again and again', async (_what, never, got, sizes) => {
      const { moment } = busy(0.5, { never });
      for (let n = 0; n < 4; n += 1) await moment();
      const asked = new Set<string>();
      for (let n = 0; n < 3; n += 1) {
        expect(await moment()).toEqual({ got, sizes });
        for (const query of starts) if (never.test(query)) asked.add(query);
      }
      expect(asked.size).toBe(got.match(/[?]/g)!.length);
    });

    it('share the time of their moment when they need several starts', async () => {
      const { moment } = busy(7, { maxRows: 400 });
      // These go to the reader at the same time, and the first that ends still gets one half.
      expect(await moment()).toEqual({ got: '??? ??', sizes: [2, 2, 2, 1] });
    });

    it('are not asked twice when one that went alone cannot be answered', async () => {
      const { computer, moment } = busy(7);
      await moment();
      await moment();
      failing = 'AS n6';
      expect(await moment()).toEqual({ got: '12345!', sizes: [1, 1, 1, 2, 1, 1, 1] });
      // The ones that work go together again. The others stay apart while one of them fails.
      computer.seconds = 0.5;
      await moment();
      expect(await moment()).toEqual({ got: '12345!', sizes: [3, 2, 1] });
    });
  });
});

describe('a pass over a large inbox', () => {
  const pass = async (config: RuntimeConfig, insists = false) => {
    const requests = collectT3RuntimeRequests(config);
    const history = await collectFromT3(config, new Map(), requests.then(({ cards }) => new Set(cards.map(({ threadId }) => threadId))), [], { insists });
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

  it.each([
    ['Dusk ends it', { code: null, stdout: '', stderr: '', failure: 'timeout' as const }],
    ['it ends itself', { code: 2, stdout: '', stderr: 'no more time', failure: null }],
  ])('finds the same when a start has time for three questions, whether %s', async (_how, end) => {
    const config = server();
    await pass(config);
    const together = await pass({ ...config });
    const { now } = performance;
    let lost = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now.call(performance) + lost);
    vi.spyOn(console, 'warn').mockReturnValue();
    const read = vi.mocked(history.runReader).getMockImplementation()!;
    const sizes: number[] = [];
    vi.mocked(history.runReader).mockImplementation(async (...asked) => {
      const questions = readsIn(asked[1].at(-1)!);
      sizes.push(questions);
      if (questions <= 3) return read(...asked);
      lost += 12_000;
      return end;
    });
    expect(await pass({ ...config })).toEqual(together);
    expect(sizes).toEqual([6, 3, 3, 3, 1, 2]);
  });

  /** Lets the starts that `late` picks run out of time, by their number and what they ask. */
  const runOut = (late: (start: number, query: string) => boolean) => {
    vi.spyOn(console, 'warn').mockReturnValue();
    const read = vi.mocked(history.runReader).getMockImplementation()!;
    let start = -1;
    vi.mocked(history.runReader).mockImplementation(async (...asked) => {
      start += 1;
      return late(start, asked[1].at(-1)!) ? { code: null, stdout: '', stderr: '', failure: 'timeout' } : read(...asked);
    });
    return { again: () => { start = -1; }, started: () => start + 1 };
  };

  // A server says that T3 cannot be read after five passes in a row without a result. What T3 wrote since the last look
  // is asked for only when there was one, so a few passes learn again how much there is time for.
  it.each([[1, 'none none none all none none all all'], [2, 'none all none all all']])('finds the same on a computer with time for %i questions in a start, or nothing at first: %s', async (most, passes) => {
    const config = server();
    await pass(config);
    const usual = await pass({ ...config });
    const { now } = performance;
    let spent = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now.call(performance) + spent);
    runOut((_start, query) => {
      const questions = readsIn(query);
      spent += Math.min(12, questions * 11 / most) * 1000;
      return questions > most;
    });
    const busy = { ...config };
    for (const found of passes.split(' ')) {
      if (found === 'all') expect(await pass(busy)).toEqual(usual);
      else expect((await pass(busy)).history).toMatchObject({ late: true, cards: [] });
    }
    // One that insists gets all of it at once, whatever that takes.
    expect(await pass({ ...config }, true)).toEqual(usual);
  });

  it('finds all of it or nothing when starts run out of time, asks no more then, and finds all of it the next time', async () => {
    const config = server();
    await pass(config);
    const usual = await pass({ ...config });
    let late: number[] = [];
    const probes: string[] = [];
    const { again, started } = runOut((start, query) => {
      if (query.includes('sqlite_master')) probes.push(query);
      return late.includes(start);
    });
    // The first start holds the list of threads and all that goes with it, the next two their messages and steps.
    for (const [outcome, ...starts] of [['all', 0], ['all', 1], ['all', 0, 3], ['nothing', 0, 1], ['nothing', 0, 2],
      ['nothing', 1, 3], ['nothing', 1, 4], ['nothing', 2]] as [string, ...number[]][]) {
      late = starts;
      again();
      const busy = { ...config };
      const { history: found, requests } = await pass(busy);
      if (outcome === 'all') {
        expect({ history: found, requests }).toEqual(usual);
        continue;
      }
      expect(found, late.join()).toMatchObject({ t3Error: outOfTime().error, late: true, cards: [], workstreams: [], projectsOk: false });
      if (requests.error) expect(requests).toMatchObject({ late: true, cards: [] });
      else expect(requests).toEqual(usual.requests);
      // Two starts go at the same time, and the first that ends may get one half.
      expect(started(), late.join()).toBeLessThanOrEqual(Math.max(...late) + 2);
      late = [];
      expect(await pass(busy)).toEqual(usual);
    }
    // A computer that was only busy still has the same T3.
    expect(probes).toEqual([]);
    // Nothing is worked out from a part of the answers.
    expect(vi.mocked(console.warn).mock.calls.flat().join()).not.toContain('metadata unavailable');
  });

  it('finds out that T3 lost an index when its threads never end', async () => {
    const config = server();
    await pass(config);
    const usual = await pass({ ...config });
    runOut((_start, query) => query.includes('MAX(e.sequence)'));
    const read = vi.mocked(history.runReader).getMockImplementation()!;
    vi.mocked(history.runReader).mockImplementation(async (...asked) =>
      (asked[1].at(-1)!.includes('sqlite_master') ? { code: 0, stdout: '[{"n":1}]', stderr: '', failure: null } : read(...asked)));
    const busy = { ...config };
    const outcomes = [];
    for (const insists of [false, false, true, false]) {
      const { history: found } = await pass(busy, insists);
      outcomes.push(found.t3Error ?? found.cards);
    }
    expect(outcomes).toEqual([...Array(3).fill(outOfTime().error), usual.history.cards]);
    forgetKeptThreads(config);
  });

  it.each<[string, { asks: string; ofSome?: boolean; error?: string | null }]>([
    ['whether T3 numbers its changes', { asks: 'sqlite_master' }],
    ['what its helpers do', { asks: 'projection_subagents' }],
    ['who wrote what in some of its threads', { asks: 'has_assistant', ofSome: true }],
    ['what some of its threads say', { asks: ' AS rn', ofSome: true, error: outOfTime().error }],
  ])('brings nothing while there is no time to ask %s, and what else there is when it insists', async (_what, { asks, ofSome, error }) => {
    const config = server();
    await pass(config);
    starts = [];
    const usual = await pass({ ...config });
    // The threads are read in two parts with the same questions, and the first part is quick.
    const [, inSecond] = starts.filter((query) => query.includes(' AS rn')).at(-1)!.match(/m.thread_id IN \('([^']+)'/)!;
    runOut((_start, query) => query.includes(asks) && (!ofSome || query.includes(inSecond)));
    const busy = { ...config };
    if (asks === 'sqlite_master') forgetKeptThreads(busy);
    const shown = ({ workstreams, cards }: typeof usual.history) => [workstreams.map(({ threadId }) => threadId), cards.map(({ fingerprint }) => fingerprint)];
    for (let n = 0; n < 3; n += 1) {
      const { history: found } = await pass(busy);
      expect([found.t3Error, found.late, ...shown(found)]).toEqual([outOfTime().error, true, [], []]);
    }
    const { history: found } = await pass(busy, true);
    expect([found.t3Error, found.late, ...shown(found)]).toEqual([error ?? null, true, ...error ? [[], []] : shown(usual.history)]);
    forgetKeptThreads(busy);
  });

  it('does not show an open thread without what there was no time for', async () => {
    const { id } = inbox.threads.find(({ state }) => state === 'running')!;
    const usual = await getThreadTimelineMessagesWithMeta(server(), id);
    const config = server();
    runOut((start) => start === 0 || start === 2);
    expect(await getThreadTimelineMessagesWithMeta(config, id)).toBeNull();
    expect(await getThreadTimelineMessagesWithMeta(config, id)).toEqual(usual);
    // Its runs never end. It is shown without them once nothing else helps.
    const read = vi.mocked(history.runReader).getMockImplementation()!;
    runOut((_start, query) => query.includes(' AS queue_held'));
    const busy = server();
    const shown = [];
    for (let n = 0; n < 4; n += 1) shown.push(await getThreadTimelineMessagesWithMeta(busy, id));
    expect(usual!.activeRun).not.toBeNull();
    expect(shown.map((found) => found && [found.messages.length, found.activeRun]))
      .toEqual([null, null, [usual!.messages.length, null], [usual!.messages.length, null]]);
    vi.mocked(history.runReader).mockImplementation(read);
    expect(await getThreadTimelineMessagesWithMeta(busy, id)).toEqual(usual);
  });

  it('knows an older T3 by the words of the reader, however long that took', async () => {
    const { now } = performance;
    let lost = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now.call(performance) + lost);
    vi.mocked(history.runReader).mockImplementation(async () => {
      lost += 12_000;
      return { code: 2, stdout: '', stderr: 'no such column: run_id', failure: null };
    });
    expect((await collectActiveRunsByThread(server())).runsMetadataError).toBeNull();
  });

  it('notes at once that a start failed, so a check of the reader meanwhile looks for itself', async () => {
    const first = server();
    await pass(first);
    const config = { ...first };
    await history.recordLocalHistoryCheck(config, async () => true);
    vi.spyOn(console, 'warn').mockReturnValue();
    const read = vi.mocked(history.runReader).getMockImplementation()!;
    const worked: boolean[] = [];
    vi.mocked(history.runReader).mockImplementation(async (...asked) => {
      worked.push(history.historyReadWithin(config, 60_000));
      return worked.length === 1 ? { code: null, stdout: '', stderr: '', failure: 'timeout' } : read(...asked);
    });
    await pass(config);
    expect(worked.slice(0, 2)).toEqual([true, false]);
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
