import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as history from '../adapters/t3-history.js';
import { KeptThreads } from '../collectors/t3-kept-threads.js';
import { loadConfig } from '../config.js';
import { createApp } from '../index.js';
import type { RuntimeConfig } from '../types.js';

/*
 * Fails when a pass or the full state becomes much more work again. It counts what is done and does
 * not measure time, so a busy computer gets the same numbers as an idle one. Each limit is about
 * twice what the work costs today: a new feature fits, reading everything twice does not. When a
 * limit fails, the message names the count that grew. Raise it only when the work is worth it on a
 * laptop that runs all day.
 */

vi.mock('../collectors/health.js', () => ({
  collectHealthAndUsage: vi.fn(async () => ({ health: [], subscriptions: [], alertCards: [], failedSourcePrefixes: [] })),
  isActionableHealthIssue: () => false,
  isTrackerAuthError: () => false,
}));
vi.mock('../services/push.js', () => ({
  PushService: class {
    getPublicKey() { return null; }
    wouldNotify() { return false; }
    async notifyForCard() { return false; }
  },
}));

const { LARGE, historyWriter, makeThreads, writeHistoryDatabase, writeMonthOfUse, writeVault } =
  await import(new URL('../../../scripts/lib/large-inbox.mjs', import.meta.url).href);

/** The shape of the large inbox at a size a test can write in a moment. */
const SIZE = {
  ...LARGE, threads: 160, own: 60, unsettled: 40, asks: 24, running: 2, ownMessages: 6, subagentMessages: 1,
  steps: 1, stepBytes: 100, days: 2, answeredPerDay: 20, auditPerDay: 20, pushPerDay: 10, conversations: 60, vaultFiles: 60,
};

const nothing = () => ({
  /** Starts of T3's history reader: a program each, by far the dearest thing here. */
  historyReads: 0,
  statements: 0,
  rowsRead: 0,
  rowsWritten: 0,
  lettersParsed: 0,
  /** Threads whose messages were gone through for asks and answers. */
  threadsWorkedOut: 0,
  filesRead: 0,
  statesBuilt: 0,
});
type Cost = ReturnType<typeof nothing>;
let cost: Cost;
let counting = false;
const undo: (() => void)[] = [];

/** Puts `make(original)` in place of a function until the test ends. */
function replace<T extends object, K extends keyof T>(owner: T, name: K, make: (original: T[K]) => T[K]) {
  const original = owner[name];
  owner[name] = make(original);
  undo.push(() => { owner[name] = original; });
}

function countWork() {
  for (const name of ['all', 'get', 'run', 'iterate'] as const) {
    replace(StatementSync.prototype, name, (original) => function (this: StatementSync, ...args: never[]) {
      const answer = (original as (...rest: never[]) => unknown).apply(this, args);
      if (counting) {
        cost.statements += 1;
        if (name === 'all') cost.rowsRead += (answer as unknown[]).length;
        else if (name === 'get' && answer) cost.rowsRead += 1;
        else if (name === 'run') cost.rowsWritten += Number((answer as { changes: number }).changes);
      }
      return answer;
    } as never);
  }
  replace(JSON, 'parse', (original) => (text, reviver) => {
    if (counting) cost.lettersParsed += String(text).length;
    return original(text, reviver);
  });
  replace(KeptThreads.prototype, 'worked', (original) => function (this: KeptThreads, thread, messages, also, work) {
    return original.call(this, thread, messages, also, () => {
      if (counting && messages.length > 0) cost.threadsWorkedOut += 1;
      return work();
    });
  } as typeof original);
  replace(fs, 'readFileSync', (original) => ((...args: Parameters<typeof fs.readFileSync>) => {
    if (counting) cost.filesRead += 1;
    return original(...args);
  }) as typeof fs.readFileSync);
}

let dir: string;
let inbox: ReturnType<typeof makeThreads>;
const now = Date.now();
let projection: DatabaseSync;
let server: Awaited<ReturnType<typeof createApp>>;

async function during(work: () => unknown): Promise<Cost> {
  cost = nothing();
  counting = true;
  try {
    await work();
  } finally {
    counting = false;
  }
  return cost;
}
const quietPass = () => {
  // A moment after the last one, or a pass that writes something anew only for the time in it would not count.
  vi.setSystemTime(Date.now() + 5);
  return during(() => server.sync.syncNow(true, { cached: true }));
};
const fullState = () => during(() => server.sync.buildSnapshot());

function expectWithin(what: string, spent: Cost, limits: Cost) {
  const over = (Object.keys(limits) as (keyof Cost)[]).filter((name) => spent[name] > limits[name])
    .map((name) => `${name}: ${spent[name]}, limit ${limits[name]}`);
  expect(over, `${what} does more work than it may: ${over.join(', ')}`).toEqual([]);
}

// The clocks stand still while work is counted, and no timer runs, so a pass that waits for one here would hang.
// A job that waits for its time, such as a look one second after a pass, would otherwise fall into the next pass on
// a slow computer and count as its work. And a pass that took two seconds there would ask T3 again what it read.
beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
});

// One inbox for all the tests here, made in steps, so a busy computer has time for each.
beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'large-inbox-'));
  inbox = makeThreads(now, SIZE);
  writeHistoryDatabase(path.join(dir, 'statev2.sqlite'), inbox, now, SIZE);
  writeVault(path.join(dir, 'vault'), now, SIZE);
  fs.writeFileSync(path.join(dir, 'reader'), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
  projection = new DatabaseSync(path.join(dir, 'statev2.sqlite'), { readOnly: true });
});

beforeAll(async () => {
  // Answers a read in this process. What the reader itself does is not counted, only its answer's text.
  vi.spyOn(history, 'runReader').mockImplementation(async (_config, args) => {
    if (counting) cost.historyReads += 1;
    const was = counting;
    counting = false;
    try {
      await new Promise((resolve) => setImmediate(resolve));
      const limit = args.indexOf('--max-rows');
      const rows = projection.prepare(args.at(-1)!).all().slice(0, limit === -1 ? 400 : Number(args[limit + 1]));
      return { code: rows.length ? 0 : 1, stdout: JSON.stringify(rows), stderr: '', failure: null };
    } catch (err) {
      return { code: 2, stdout: '', stderr: String(err), failure: null };
    } finally {
      counting = was;
    }
  });
  const configOverride: RuntimeConfig = {
    ...loadConfig(), apiToken: null, t3DataDir: dir, t3HistoryBin: path.join(dir, 'reader'), t3CliBin: path.join(dir, 'none'),
    vaultDir: path.join(dir, 'vault'), wattsonDir: path.join(dir, 'none'),
    workspaces: ['work', 'personal'].map((id) => ({
      id, label: id, threadTitlePatterns: id === 'work' ? ['.'] : [], commsFilePatterns: [], trackerSources: [],
    })),
  };
  server = await createApp({ dbPath: path.join(dir, 'inbox.sqlite'), disableTimer: true, configOverride, uploadsDir: dir });
  writeMonthOfUse(server.store.db, inbox, now, SIZE);
});

beforeAll(async () => {
  // Ten seconds on, as T3's files count as unchanged only when they were at rest for a moment. It stays at
  // that, or a pass that begins a new five minutes reads the last 24 hours again.
  vi.setSystemTime(vi.getRealSystemTime() + 10_000);
  await server.sync.syncNow(false);
});

beforeAll(async () => {
  await server.sync.syncNow(true, { cached: true });
  countWork();
  replace(server.sync, 'buildSnapshot', (original) => (options) => {
    if (counting) cost.statesBuilt += 1;
    return original.call(server.sync, options);
  });
});

afterAll(async () => {
  for (const back of undo.splice(0).reverse()) back();
  vi.restoreAllMocks();
  vi.useRealTimers();
  await server.app.close();
  projection.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('the work a large inbox takes', () => {
  it('stays small for a pass that finds nothing new', async () => {
    expect(server.store.listCards('open').length).toBeGreaterThan(20);
    expectWithin('A pass that finds nothing new', await quietPass(), {
      historyReads: 0, statements: 700, rowsRead: 1900, rowsWritten: 20, lettersParsed: 800_000, threadsWorkedOut: 0, filesRead: 75, statesBuilt: 0,
    });
  });

  it('stays small for the full state when nothing changed', async () => {
    await fullState();
    expectWithin('The full state', await fullState(), {
      historyReads: 0, statements: 45, rowsRead: 450, rowsWritten: 0, lettersParsed: 18_000, threadsWorkedOut: 0, filesRead: 0, statesBuilt: 1,
    });
  });

  describe('after months of use', () => {
    let before: { pass: Cost; state: Cost };

    beforeAll(async () => {
      before = { pass: await quietPass(), state: await fullState() };
      for (const table of ['cards', 'audit_log', 'push_sent_log', 'dispatched_replies', 'own_t3_messages', 'client_request_reservations', 'environment_asks']) {
        addOlderDays(table, 13);
      }
    });

    beforeAll(async () => {
      // The first closes the copies of open questions, which no thread asks. That is news for the second.
      await quietPass();
      await quietPass();
      await fullState();
    });

    // Fourteen times as many closed asks, records and replies.
    it('stays the same for a pass, which reads short rows of closed asks to know them again', async () => {
      expectWithin('A pass after a month of use', await quietPass(), { ...before.pass, rowsRead: before.pass.rowsRead * 3 });
    });

    it('stays the same for the full state', async () => {
      expectWithin('The full state after a month of use', await fullState(), { ...before.state, rowsRead: before.state.rowsRead + 60 });
    });
  });

  it('stays small for a pass that finds agents at work and one of them done, and reads no thread again', async () => {
    const { calls } = vi.mocked(history.runReader).mock;
    const from = calls.length;
    const done = inbox.threads.find(({ state }: { state: string }) => state === 'waiting');
    const waits = () => server.store.listCards('open').some(({ threadId }) => threadId === done.id);
    expect(waits()).toBe(true);
    const writer = historyWriter(path.join(dir, 'statev2.sqlite'), inbox);
    writer.step();
    writer.finish('done', done);
    writer.close();
    // Whether T3 changed, and the list of threads with all that goes with it.
    expectWithin('A pass while agents work', await quietPass(), {
      historyReads: 2, statements: 700, rowsRead: 5300, rowsWritten: 100, lettersParsed: 900_000, threadsWorkedOut: 3, filesRead: 20, statesBuilt: 0,
    });
    expect(calls.slice(from).filter(([, args]) => args.at(-1)!.includes('WITH ranked AS'))).toEqual([]);
    expect(waits()).toBe(false);
  });
});

/** Copies what two days of use left in a table to the days before them, each row with IDs of its own. */
function addOlderDays(table: string, times: number) {
  const { db } = server.store;
  const names = (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(({ name }) => name);
  const own = new Set(['id', 'fingerprint', 'dedupe_key', 'request_key', 'message_id', 'client_request_id', 'ask_id', 'native_thread_id']);
  const rows = (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  expect(rows, table).toBeGreaterThan(0);
  for (let i = 1; i <= times; i++) {
    const copy = names.map((name) => own.has(name) ? `'${i}-' || ${name}`
      : name.endsWith('_at') ? `strftime('%Y-%m-%dT%H:%M:%fZ', ${name}, '-${i * 2} days')` : name);
    db.exec(`INSERT INTO ${table} (${names.join(', ')}) SELECT ${copy.join(', ')} FROM ${table} ORDER BY rowid LIMIT ${rows}`);
  }
}
