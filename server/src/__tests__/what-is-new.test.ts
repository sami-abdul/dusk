import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as history from '../adapters/t3-history.js';
import { outOfTime } from '../collectors/t3-joined-reads.js';
import { newsQuestion } from '../collectors/t3-kept-threads.js';
import { collectFromT3, T3KeptReads, withT3KeptReads, type CollectFromT3Options } from '../collectors/t3.js';
import { loadConfig } from '../config.js';
import type { RuntimeConfig } from '../types.js';
import { readFixturesInProcess } from './fixtures/in-process-reader.js';

/*
 * T3 writes what an agent does into its tables and names each changed row in its log. The server reads
 * the rows named since its last look and nothing else. Whatever happens in T3, that has to leave it with
 * the same as a server that reads everything.
 */

const { LARGE, makeThreads, writeHistoryDatabase } =
  await import(new URL('../../../scripts/lib/large-inbox.mjs', import.meta.url).href);

const SIZE = { ...LARGE, threads: 10, own: 8, unsettled: 8, asks: 6, running: 2, ownMessages: 10, subagentMessages: 2, steps: 2, stepBytes: 40 };
const READER = `#!/usr/bin/env node
const { DatabaseSync } = require('node:sqlite');
const args = process.argv.slice(2);
const db = new DatabaseSync(require('node:path').join(__dirname, 'statev2.sqlite'), { readOnly: true });
const rows = db.prepare(args.at(-1)).all();
db.close();
process.stdout.write(JSON.stringify(rows.slice(0, Number(args[args.indexOf('--max-rows') + 1]))));
if (rows.length === 0) process.exitCode = 1;
`;

let dir: string;
let t3: DatabaseSync;
let warm: RuntimeConfig;
let inbox: { threads: { id: string; state: string; messages: number }[] };
/** The threads with a card, the first of them with 150 messages, and the ones with an agent at work. */
let waiting: string[];
let atWork: string[];

const server = (): RuntimeConfig => ({
  ...loadConfig(), t3DataDir: dir, t3HistoryBin: path.join(dir, 'reader'),
  workspaces: [{ id: 'work', label: 'Work', threadTitlePatterns: ['.'], commsFilePatterns: [], trackerSources: [] }],
});
/** What a server makes of T3's history. Threads with an open card are read far back. */
async function read(config: RuntimeConfig, open: string[] = [], options?: CollectFromT3Options) {
  // Which long threads this very pass went through again is not for a comparison.
  const { readWhole: _, ...all } = await collectFromT3(config, new Map(), new Set(), open, options);
  return all;
}
/** What `work` gave, and what each start of the reader was asked for it. */
async function during<T>(work: Promise<T> | (() => Promise<T>)): Promise<{ after: T; starts: string[] }> {
  const { calls } = vi.mocked(history.runReader).mock;
  const before = calls.length;
  const after = await (typeof work === 'function' ? work() : work);
  return { after, starts: calls.slice(before).map(([, args]) => args.at(-1)!) };
}
const asksForNews = (query: string) => query.includes('WITH changed AS');
/** The threads of which these starts read the messages anew. */
const readWhole = (starts: readonly string[]) => inbox.threads.map(({ id }) => id)
  .filter((id) => starts.some((query) => query.includes('WITH ranked AS') && query.includes(`'${id}'`)));

/* ---------- What T3 writes ---------- */

let clock: number;
const later = (ms = 1000) => new Date(clock += ms).toISOString();
let statements: Map<string, StatementSync>;
function sql(query: string): StatementSync {
  const known = statements.get(query) ?? t3.prepare(query);
  statements.set(query, known);
  return known;
}
type Payload = Record<string, unknown> & { id: string };
const payloadOf = (table: string, key: string, id: string): Payload =>
  ({ ...JSON.parse((sql(`SELECT payload_json AS json FROM ${table} WHERE ${key} = ?`).get(id) as { json: string }).json), id });

function note(threadId: string, type: string, payload: object): void {
  sql(`INSERT INTO orchestration_events (event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at, actor_kind,
    payload_json, metadata_json, application_event_version) SELECT hex(randomblob(8)), 'thread', ?, COALESCE(MAX(stream_version), 0) + 1, ?,
    ?, 'provider', ?, '{}', 2 FROM orchestration_events WHERE aggregate_kind = 'thread' AND stream_id = ?`)
    .run(threadId, type, later(0), JSON.stringify(payload), threadId);
  sql('UPDATE orchestration_v2_projection_threads SET updated_at = ? WHERE thread_id = ?').run(later(0), threadId);
}
/** Writes a row whole, as T3 does, and names it in the log. */
const T3 = {
  message(threadId: string, message: Payload & { role: string; createdAt: string }, noted = true) {
    sql(`INSERT INTO orchestration_v2_projection_messages (message_id, thread_id, run_id, role, streaming, created_at, updated_at, payload_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (message_id) DO UPDATE SET run_id = excluded.run_id, streaming = excluded.streaming,
      created_at = excluded.created_at, updated_at = excluded.updated_at, payload_json = excluded.payload_json`)
      .run(message.id, threadId, (message.runId as string) ?? null, message.role, message.streaming ? 1 : 0, message.createdAt, later(), JSON.stringify(message));
    if (noted) note(threadId, 'message.updated', message);
  },
  step(threadId: string, step: Payload & { type: string; status: string }) {
    const known = sql('SELECT ordinal FROM orchestration_v2_projection_turn_items WHERE turn_item_id = ?').get(step.id) as { ordinal: number } | undefined;
    sql(`INSERT INTO orchestration_v2_projection_turn_items (turn_item_id, thread_id, run_id, ordinal, type, status, updated_at, payload_json)
      VALUES (?, ?, ?, COALESCE(?, (SELECT MAX(ordinal) + 1 FROM orchestration_v2_projection_turn_items WHERE thread_id = ?), 0), ?, ?, ?, ?)
      ON CONFLICT (turn_item_id) DO UPDATE SET run_id = excluded.run_id, status = excluded.status, updated_at = excluded.updated_at, payload_json = excluded.payload_json`)
      .run(step.id, threadId, (step.runId as string) ?? null, known?.ordinal ?? null, threadId, step.type, step.status, later(), JSON.stringify(step));
    note(threadId, 'turn-item.updated', step);
  },
  run(threadId: string, run: Payload & { status: string; requestedAt: string; completedAt?: string | null }) {
    const known = sql('SELECT ordinal FROM orchestration_v2_projection_runs WHERE run_id = ?').get(run.id) as { ordinal: number } | undefined;
    sql(`INSERT INTO orchestration_v2_projection_runs (run_id, thread_id, ordinal, provider, status, requested_at, completed_at, payload_json, provider_instance_id)
      VALUES (?, ?, COALESCE(?, (SELECT MAX(ordinal) + 1 FROM orchestration_v2_projection_runs WHERE thread_id = ?), 0), 'claude-slot-a', ?, ?, ?, ?, 'claude-slot-a')
      ON CONFLICT (run_id) DO UPDATE SET status = excluded.status, completed_at = excluded.completed_at, payload_json = excluded.payload_json`)
      .run(run.id, threadId, known?.ordinal ?? null, threadId, run.status, run.requestedAt, run.completedAt ?? null, JSON.stringify(run));
    note(threadId, known ? 'run.updated' : 'run.created', run);
  },
};

let ids = 0;
/** What T3 writes only at the next moment. */
let afterwards: (() => void)[] = [];
const idOf = (kind: string) => `${kind}:made-${String(++ids).padStart(5, '0')}`;
const closing = (state: string, need = 'none') => `\n\n${state}\nNeeds operator: ${need}\nDefault: none`;

/** An agent says something, with its step, as one message and one step of a run. */
function say(threadId: string, text: string, { runId = newestRun(threadId), streaming = false, id = idOf('message') } = {}): string {
  T3.message(threadId, { id, role: 'assistant', createdBy: 'agent', text, runId, streaming, createdAt: later() });
  T3.step(threadId, { id: `item:${id}`, type: 'assistant_message', status: streaming ? 'running' : 'completed', messageId: id, runId, startedAt: later(0) });
  return id;
}
/** The person writes, which starts a run or waits for one. */
function write(threadId: string, text: string, status: 'running' | 'queued' = 'running'): { id: string; runId: string } {
  const id = idOf('message');
  const runId = idOf('run');
  T3.run(threadId, { id: runId, status, userMessageId: id, requestedAt: later(), ...(status === 'queued' ? { queuePosition: 1 } : { startedAt: later(0) }) });
  T3.message(threadId, { id, role: 'user', createdBy: 'user', text, runId, createdAt: later(0), ...(status === 'queued' ? { queuePosition: 1 } : {}) });
  T3.step(threadId, {
    id: `item:${id}`, type: 'user_message', status: status === 'queued' ? 'pending' : 'completed', messageId: id, runId, inputIntent: status === 'queued' ? 'queue' : 'turn_start',
    ...(status === 'queued' ? { queuePosition: 1 } : { startedAt: later(0) }),
  });
  return { id, runId };
}
const newestRun = (threadId: string) => (sql('SELECT run_id AS id FROM orchestration_v2_projection_runs WHERE thread_id = ? ORDER BY ordinal DESC LIMIT 1')
  .get(threadId) as { id: string }).id;
const messagesOf = (threadId: string) => sql('SELECT message_id AS id, role FROM orchestration_v2_projection_messages WHERE thread_id = ? ORDER BY created_at, message_id')
  .all(threadId) as { id: string; role: string }[];
const messageOf = (id: string): Payload & { role: string; createdAt: string } => {
  const row = sql('SELECT role, created_at AS createdAt FROM orchestration_v2_projection_messages WHERE message_id = ?').get(id) as { role: string; createdAt: string };
  return { ...payloadOf('orchestration_v2_projection_messages', 'message_id', id), ...row };
};
const runOf = (id: string) => {
  const row = sql('SELECT status, requested_at AS requestedAt, completed_at AS completedAt FROM orchestration_v2_projection_runs WHERE run_id = ?').get(id) as { status: string; requestedAt: string; completedAt: string | null };
  return { ...payloadOf('orchestration_v2_projection_runs', 'run_id', id), ...row };
};

function takeOut(threadId: string, id: string): void {
  sql('DELETE FROM orchestration_v2_projection_messages WHERE message_id = ?').run(id);
  note(threadId, 'thread.visited', { id: threadId });
}

const now = Date.now();
let made: string;
beforeAll(() => {
  made = fs.mkdtempSync(path.join(os.tmpdir(), 'what-is-new-'));
  fs.writeFileSync(path.join(made, 'reader'), READER, { mode: 0o700 });
  inbox = makeThreads(now - 60 * 60_000, SIZE);
  inbox.threads.find(({ state }) => state === 'waiting')!.messages = 150;
  writeHistoryDatabase(path.join(made, 'statev2.sqlite'), inbox, now - 60 * 60_000, SIZE);
});
/** Lets something happen, or a start of the reader fail, right before it is asked. */
function beforeEachStart(happens: (query: string) => Partial<Awaited<ReturnType<typeof history.runReader>>> | void) {
  const answer = vi.mocked(history.runReader).getMockImplementation()!;
  vi.mocked(history.runReader).mockImplementation(async (config, args, ms) => {
    const failed = happens(args.at(-1)!);
    return failed ? { code: null, stdout: '', stderr: '', failure: null, ...failed } : answer(config, args, ms);
  });
}
/** From now on the reader prints the same for all of these IDs, as it does for what looks like a key to it. */
function masks(ids: RegExp) {
  const answer = vi.mocked(history.runReader).getMockImplementation()!;
  vi.mocked(history.runReader).mockImplementation(async (...asked) => {
    const run = await answer(...asked);
    return { ...run, stdout: run.stdout.replace(ids, 'native-item:[masked:high-entropy]') };
  });
}
const STEP_IDS = /\bitem:[\w:-]+/g;
afterAll(() => fs.rmSync(made, { recursive: true, force: true }));

beforeEach(async () => {
  readFixturesInProcess();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'what-is-new-'));
  for (const file of fs.readdirSync(made)) fs.copyFileSync(path.join(made, file), path.join(dir, file));
  // No time in T3 lies in the future, also after everything a test lets happen.
  clock = now - 30 * 60_000;
  ids = 0;
  afterwards = [];
  t3 = new DatabaseSync(path.join(dir, 'statev2.sqlite'));
  statements = new Map();
  t3.exec('PRAGMA synchronous = OFF');
  warm = server();
  const { cards, t3Error } = await read(warm);
  expect(t3Error).toBeNull();
  const threadsIn = (state: string) => inbox.threads.filter((thread) => thread.state === state).map(({ id }) => id);
  waiting = threadsIn('waiting').filter((id) => cards.some((card) => card.threadId === id));
  atWork = threadsIn('running');
  expect(waiting.length).toBeGreaterThan(3);
});
afterEach(() => {
  t3.close();
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** A small random source with a fixed seed, so a run that fails fails again. */
function random(seed: number) {
  const next = () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { chance: (part: number) => next() < part, one: <T>(of: readonly T[]): T => of[Math.floor(next() * of.length)] };
}

/** Everything that happens to the messages, steps and runs of a thread in T3. */
const HAPPENINGS: Record<string, (id: string, r: ReturnType<typeof random>) => void> = {
  'an agent asks': (id) => { say(id, `Three names are ready.${closing('NEEDS YOU', `Pick name ${ids} for the shop.`)}`); },
  'an agent is done': (id) => { say(id, `That is done.${closing('DONE')}`); },
  'an agent goes on': (id) => { say(id, 'I look at the next page.', { streaming: true }); },
  'a message grows': (id, r) => {
    const { id: last } = messagesOf(id).filter(({ role }) => role === 'assistant').at(-1)!;
    const before = messageOf(last);
    const over = r.chance(0.5);
    T3.message(id, { ...before, text: `${String(before.text)} A few more words.${over ? closing('NEEDS YOU', 'Say which door to paint.') : ''}`, streaming: !over });
  },
  'the person answers': (id) => { write(id, 'Take the second one.'); },
  'the person writes for later': (id) => { write(id, 'And then the windows.', 'queued'); },
  'what waited is sent': (id) => {
    for (const { id: message, role } of messagesOf(id).slice(-8)) {
      const row = messageOf(message);
      if (role !== 'user' || !row.queuePosition) continue;
      T3.run(id, { ...runOf(String(row.runId)), status: 'running', queuePosition: null, startedAt: later() });
      // T3 puts it behind what was said meanwhile.
      T3.message(id, { ...row, queuePosition: null, createdAt: later() });
      T3.step(id, { ...payloadOf('orchestration_v2_projection_turn_items', 'turn_item_id', `item:${message}`), type: 'user_message', status: 'completed', queuePosition: null, startedAt: later() });
    }
  },
  'a run ends': (id, r) => { T3.run(id, { ...runOf(newestRun(id)), status: r.one(['completed', 'failed', 'cancelled', 'rolled_back']), completedAt: later() }); },
  'a message is deleted': (id, r) => { T3.message(id, { ...messageOf(r.one(messagesOf(id).slice(-12)).id), deletedAt: later() }); },
  'an old message is edited': (id, r) => { T3.message(id, { ...messageOf(r.one(messagesOf(id)).id), text: `Another word for it.${closing('NEEDS YOU', 'Say it again.')}` }); },
  'a step is cancelled': (id, r) => {
    const step = `item:${r.one(messagesOf(id).slice(-6)).id}`;
    const row = t3.prepare('SELECT type FROM orchestration_v2_projection_turn_items WHERE turn_item_id = ?').get(step) as { type: string } | undefined;
    if (row) T3.step(id, { ...payloadOf('orchestration_v2_projection_turn_items', 'turn_item_id', step), type: row.type, status: 'cancelled' });
  },
  'a message gets one more step': (id, r) => {
    const { id: message, role } = r.one(messagesOf(id).slice(r.one([0, -6])));
    T3.step(id, { id: idOf('item'), type: `${role}_message`, status: r.one(['completed', 'cancelled', 'pending']), messageId: message, runId: newestRun(id) });
  },
  'a message starts one more run': (id, r) => {
    const { id: message } = r.one(messagesOf(id).slice(r.one([0, -6])));
    T3.run(id, { id: idOf('run'), status: r.one(['running', 'failed', 'rolled_back']), userMessageId: message, requestedAt: later(r.one([0, 1000])) });
  },
  'an agent uses a tool': (id) => {
    T3.step(id, { id: idOf('item'), type: 'command_execution', status: 'completed', runId: newestRun(id), command: 'git log', output: 'a "commit_message" and no more' });
  },
  'a message without a step': (id) => {
    T3.message(id, { id: idOf('message'), role: 'user', createdBy: 'agent', text: 'A helper is back.', runId: newestRun(id), createdAt: later() });
  },
  'a step that comes later': (id) => {
    const message = idOf('message');
    T3.message(id, { id: message, role: 'assistant', createdBy: 'agent', text: `Two doors left.${closing('NEEDS YOU', 'Pick a door.')}`, runId: newestRun(id), createdAt: later() });
    afterwards.push(() => T3.step(id, { id: `item:${message}`, type: 'assistant_message', status: 'completed', messageId: message, runId: newestRun(id), startedAt: later(0) }));
  },
  'a message the log does not name': (id) => {
    T3.message(id, { id: idOf('message'), role: 'assistant', createdBy: 'agent', text: `Not in the log.${closing('NEEDS YOU', 'Pick a door.')}`, createdAt: later() }, false);
  },
  'a message is taken out': (id, r) => { takeOut(id, r.one(messagesOf(id)).id); },
  'the thread is seen': (id) => { note(id, 'thread.visited', { id }); },
  'nothing Dusk knows': (id) => { note(id, 'thread.painted', { id }); },
};

/**
 * T3 names each change in its log. By the number of messages a look still finds one that has no name there. One message
 * less and another one more look like none, until everything is read again.
 */
const UNNAMED = ['a message the log does not name', 'a message is taken out'];

describe('what T3 wrote since the last look', () => {
  /** A look of the server that read before, which finds the same as one that never did. */
  async function look(open: string[] = [], what?: string) {
    const { after, starts } = await during(() => read(warm, open));
    expect(after.t3Error).toBeNull();
    expect(after, what).toEqual(await read(server(), open));
    return { after, starts, whole: readWhole(starts) };
  }

  it('comes with the list, in one start of the reader for agents at work in every thread', async () => {
    const [answered, ...others] = waiting;
    for (const id of [...atWork, ...others]) say(id, `Still at it.${closing('NEEDS YOU', 'Pick a colour for the shop.')}`);
    write(answered, 'Take the first one.');
    const { after, starts } = await look();
    expect(starts).toHaveLength(1);
    for (const id of [...atWork, ...others]) expect(after.cards.some((card) => card.threadId === id)).toBe(true);
    expect(after.cards.some((card) => card.threadId === answered)).toBe(false);
  });

  it.each<[seed: number, masked?: RegExp]>([
    [1], [2], [3, STEP_IDS], [4, /\b(?:item:)?message:made-\d*[13579]\b/g],
  ])('leaves the server with the same as one that reads everything, whatever it was (%i)', async (seed, masked) => {
    const r = random(seed);
    const threads = [...waiting, ...atWork];
    let open: string[] = [];
    if (masked) masks(masked);
    // Then the long thread is not read far back.
    if (seed % 2 === 0) say(threads[0], `All of that is done.${closing('DONE')}`);
    await read(warm = server());
    for (let round = 0; round < 6; round++) {
      for (const act of afterwards.splice(0)) act();
      const unnamed = new Map<string, string>();
      const names = Array.from({ length: 1 + round }, () => {
        let [name, id] = [r.one(Object.keys(HAPPENINGS)), r.one(threads)];
        if (UNNAMED.includes(name)) {
          if (!unnamed.has(id)) unnamed.set(id, name);
          name = unnamed.get(id)!;
        }
        HAPPENINGS[name](id, r);
        return `${name} in ${id}`;
      });
      const { after } = await look(open, names.join(', '));
      open = [...new Set(after.cards.map((card) => card.threadId!))].filter(() => r.chance(0.7));
    }
  });

  it('is all that is read of a long thread, which keeps its newest 500 messages', async () => {
    const [long] = waiting;
    say(long, `One question more.${closing('NEEDS YOU', 'Pick a colour for the door.')}`);
    const pages = async (more: number) => {
      t3.exec('BEGIN');
      for (let n = 0; n < more; n++) say(long, 'I look at the next page.');
      t3.exec('COMMIT');
      const { starts, after } = await look([long]);
      expect(starts).toHaveLength(1);
      return after.cards.some((card) => card.threadId === long);
    };
    // The question goes out of reach with the last page.
    expect([await pages(250), await pages(249), await pages(1)]).toEqual([true, true, false]);
  });

  it('is not all of a long thread whose card needs what lies further back, which is read once', async () => {
    const [long] = waiting;
    say(long, `All of that is done.${closing('DONE')}`);
    warm = server();
    await read(warm);
    // Far behind that DONE, so nobody asks for it now.
    T3.message(long, { ...messageOf(messagesOf(long)[20].id), text: `An old one.${closing('NEEDS YOU', 'Say it again.')}` });
    say(long, `The next one.${closing('NEEDS YOU', 'Pick a colour for the door.')}`);
    expect((await look()).starts).toHaveLength(1);
    for (let n = 0; n < 61; n++) say(long, 'I look at the next page.');
    expect((await look([long])).whole).toEqual([long]);
    say(long, 'I look at the last page.');
    expect((await look([long])).starts).toHaveLength(1);
  });

  describe('says little of a message further back', () => {
    /** Leaves nothing in these threads that asks for a person, so only their newest messages are read. */
    const calm = (...threads: string[]) => {
      for (const id of threads) for (const { id: message } of messagesOf(id)) T3.message(id, { ...messageOf(message), text: 'All is well.' });
    };
    const goesOn = (id: string) => {
      const runId = idOf('run');
      t3.exec('BEGIN');
      T3.run(id, { id: runId, status: 'completed', requestedAt: later(), completedAt: later(0) });
      for (let n = 0; n < 70; n++) say(id, 'I look at the next page.', { runId });
      t3.exec('COMMIT');
    };
    /** Makes a question of a message, for which the thread is read further back. */
    const asks = (id: string, message: string) => T3.message(id, { ...messageOf(message), text: `An old one.${closing('NEEDS YOU', 'Say it again.')}` });
    const isOpen = (id: string, { after }: Awaited<ReturnType<typeof look>>) => after.cards.some((card) => card.threadId === id);

    it('neither what other steps nor what other runs it has', async () => {
      const [, first, second] = waiting;
      calm(first, second);
      // One was cancelled long ago, and T3 completes another step of it.
      const cancelled = say(first, 'I look at the first page.');
      T3.step(first, { ...payloadOf('orchestration_v2_projection_turn_items', 'turn_item_id', `item:${cancelled}`), type: 'assistant_message', status: 'cancelled' });
      // One was answered by what a person wrote, and T3 cancels another run of that.
      const answered = say(second, 'I look at the first page.');
      const answer = { id: idOf('message'), role: 'user', createdBy: 'user', text: 'Take the second one.', createdAt: later() };
      T3.message(second, answer);
      T3.step(second, { id: `item:${answer.id}`, type: 'user_message', status: 'completed', messageId: answer.id });
      T3.run(second, { id: 'run:sent', status: 'completed', userMessageId: answer.id, requestedAt: later(), completedAt: later(0) });
      for (const id of [first, second]) goesOn(id);
      await read(warm = server());
      T3.step(first, { id: 'item:one-more', type: 'assistant_message', status: 'completed', messageId: cancelled });
      T3.run(second, { id: 'run:one-more', status: 'cancelled', userMessageId: answer.id, requestedAt: later(), completedAt: later(0) });
      expect((await look()).starts).toHaveLength(1);
      asks(first, cancelled);
      asks(second, answered);
      const now = await look();
      expect([isOpen(first, now), isOpen(second, now)]).toEqual([false, false]);
    });

    it('which is looked up again when that failed once', async () => {
      vi.spyOn(console, 'warn').mockReturnValue();
      const [, id] = waiting;
      calm(id);
      const old = say(id, 'I look at the first page.');
      goesOn(id);
      await read(warm = server());
      asks(id, old);
      let fails = true;
      beforeEachStart((query) => (fails && query.includes(`turn_item_id IN ('`) ? { code: 2, stderr: 'database is locked' } : undefined));
      await read(warm);
      fails = false;
      expect(isOpen(id, await look())).toBe(true);
    });
  });

  it('keeps the steps apart whose IDs the reader masks', async () => {
    const [, id] = waiting;
    const plain = await read(warm = server());
    masks(STEP_IDS);
    expect(await read(warm = server())).toEqual(plain);
    write(id, 'Take the second one.');
    say(id, `One question more.${closing('NEEDS YOU', 'Pick a colour for the door.')}`);
    const { after, starts } = await look();
    expect([starts.length, after.cards.some((card) => card.threadId === id)]).toEqual([1, true]);
  });

  it('is asked for in parts when one answer cannot hold it, and a thread with too much of it is read whole', async () => {
    const [, much, ...others] = [...waiting, ...atWork];
    t3.exec('BEGIN');
    for (const id of others) {
      const said = messagesOf(id).filter(({ role }) => role === 'assistant');
      for (let n = 0; n < 260; n++) {
        T3.step(id, { id: idOf('item'), type: 'assistant_message', status: 'completed', messageId: said[n % said.length].id, runId: newestRun(id) });
      }
    }
    t3.exec('COMMIT');
    const first = await look();
    expect(first.whole).toEqual([]);
    // Along with the list, alone, and in two parts.
    expect(first.starts.filter(asksForNews)).toHaveLength(4);
    t3.exec('BEGIN');
    for (let n = 0; n < 1000; n++) T3.run(much, { id: idOf('run'), status: 'completed', requestedAt: later(), completedAt: later(0) });
    t3.exec('COMMIT');
    say(others[0], `The rest is done.${closing('DONE')}`);
    expect((await look()).whole).toEqual([much]);
  });

  it('leaves no gap in a long thread of which T3 changed more than was read', async () => {
    const [long] = waiting;
    t3.exec('BEGIN');
    // The question it has goes out of reach, so only the newest 60 messages are read.
    for (let n = 0; n < 530; n++) {
      if (n === 450) T3.run(long, { ...runOf(write(long, 'Only the front, please.').runId), status: 'completed', completedAt: later() });
      say(long, 'I look at the next page.');
    }
    t3.exec('COMMIT');
    await read(warm = server());
    t3.exec('BEGIN');
    for (const { id } of messagesOf(long).slice(0, 450)) T3.message(long, { ...messageOf(id), text: 'I looked at a page.' });
    t3.exec('COMMIT');
    expect((await look()).starts).toHaveLength(1);
    // Now a person has it open, and what they wrote is among the newest 500 messages.
    expect((await look([long])).whole).toEqual([long]);
  });

  it('comes alone again once T3 was asked for a run it does not have, and for the one of a message without any', async () => {
    const [, id] = waiting;
    say(id, 'I look at the next page.', { runId: 'run:unknown' });
    T3.message(id, { id: idOf('message'), role: 'user', createdBy: 'agent', text: 'A helper is back.', createdAt: later() });
    expect((await look()).starts).toHaveLength(2);
    say(id, 'I look at the last page.');
    expect((await look()).starts).toHaveLength(1);
  });

  it('decides between two steps, and between two runs, of one message as one that reads everything', async () => {
    const [, first, second] = waiting;
    const answer = (id: string) => ({ id: idOf('message'), role: 'user', createdBy: 'user', text: 'Take the second one.', createdAt: later() });
    const isOpen = (id: string, { after }: Awaited<ReturnType<typeof look>>) => after.cards.some((card) => card.threadId === id);
    const steps = answer(first);
    T3.message(first, steps);
    T3.run(first, { id: 'run:taken-back', status: 'rolled_back', requestedAt: later(), completedAt: later(0) });
    T3.run(first, { id: 'run:done', status: 'completed', requestedAt: later(), completedAt: later(0) });
    const older = { id: 'item:older', type: 'user_message', status: 'running', messageId: steps.id, runId: 'run:taken-back' };
    T3.step(first, older);
    T3.step(first, { id: 'item:newer', type: 'user_message', status: 'completed', messageId: steps.id, runId: 'run:done' });
    await read(warm = server());
    expect(isOpen(first, await look())).toBe(false);
    T3.step(first, { ...older, status: 'completed' });
    expect(isOpen(first, await look())).toBe(true);
    // Two runs that began in the same moment, of which one still waits.
    const runs = answer(second);
    T3.message(second, runs);
    T3.step(second, { id: `item:${runs.id}`, type: 'user_message', status: 'completed', messageId: runs.id });
    const requestedAt = later();
    T3.run(second, { id: 'run:z', status: 'completed', userMessageId: runs.id, requestedAt, completedAt: later(0) });
    T3.run(second, { id: 'run:a', status: 'queued', userMessageId: runs.id, requestedAt, queuePosition: 1 });
    expect(isOpen(second, await look())).toBe(false);
  });

  it('has its texts shortened like any other', async () => {
    const [, id] = waiting;
    say(id, `Two doors.${closing('NEEDS YOU', `Pick a door.${' '.repeat(5_000)}Or two.`)}`);
    const { after } = await look();
    expect(after.cards.find((card) => card.threadId === id)?.body.length).toBeLessThan(1_000);
  });

  it('says when T3 begins to keep the steps of what agents say', async () => {
    const [, id] = waiting;
    t3.prepare("DELETE FROM orchestration_v2_projection_turn_items WHERE thread_id = ? AND type = 'assistant_message'").run(id);
    expect((await read(warm = server())).cards.some((card) => card.threadId === id)).toBe(true);
    say(id, 'I look at the next page.');
    const { after, starts } = await look();
    expect([starts.length, after.cards.some((card) => card.threadId === id)]).toEqual([1, false]);
  });

  it('is not asked for while an earlier answer stands for the list', async () => {
    const kept = new T3KeptReads();
    kept.start('now');
    say(waiting[1], 'I look at the next page.');
    await withT3KeptReads(kept, () => read(warm));
    expect((await during(withT3KeptReads(kept, () => read(warm)))).starts).toEqual([]);
  });

  it('is found by the index T3 has for it', () => {
    const { query } = newsQuestion(100, [...waiting, ...atWork]);
    const plan = t3.prepare(`EXPLAIN QUERY PLAN ${query}`).all() as { detail: string }[];
    const tables = plan.map(({ detail }) => detail).filter((detail) => /^(SCAN|SEARCH) (e|m|orchestration\w+)\b/.test(detail));
    expect(tables.length).toBeGreaterThan(5);
    for (const detail of tables) expect(detail).toMatch(/^SEARCH (?:e USING INDEX \w+ \(.*sequence>\?\)|m .*message_id=\?|orchestration_\w+)/);
  });

  describe('is not enough, and a thread is read whole', () => {
    const saysMore = (id: string, noted = true) =>
      T3.message(id, { id: idOf('message'), role: 'assistant', createdBy: 'agent', text: `Two doors.${closing('NEEDS YOU', 'Pick a door.')}`, createdAt: later() }, noted);
    const calmsDown = (id: string, noted = true) => T3.message(id, { ...messageOf(messagesOf(id).at(-1)!.id), text: 'All is well.' }, noted);

    it.each<[string, number, (id: string) => void]>([
      ['a message that T3 wrote without a word in its log', 1, (id) => { saysMore(id, false); }],
      ['the newest message, which the log does not name', 0, (id) => { saysMore(id, false); note(id, 'thread.visited', { id }); }],
      ['an older message, which the log does not name', 1, (id) => { saysMore(id, false); say(id, 'I look at the next page.'); }],
      ['a change of a kind that is not known', 1, (id) => { calmsDown(id, false); note(id, 'message.rewritten', { id }); }],
      ['a change that names no row', 1, (id) => { calmsDown(id, false); note(id, 'message.updated', {}); }],
      ['a log of which T3 trimmed the part that names it', 1, (id) => {
        calmsDown(id);
        note(id, 'thread.visited', { id });
        const { last } = t3.prepare('SELECT MAX(sequence) AS last FROM orchestration_events').get() as { last: number };
        t3.prepare("INSERT INTO orchestration_v2_projection_metadata VALUES ('event-log-pruned-through', 1, ?, ?)").run(last - 1, later());
        t3.prepare('DELETE FROM orchestration_events WHERE sequence < ? AND sequence NOT IN (SELECT MAX(sequence) FROM orchestration_events GROUP BY stream_id)').run(last);
      }],
      ['a number from before, as after T3 was put back to an earlier copy', 1, (id) => {
        calmsDown(id);
        t3.prepare('DELETE FROM orchestration_events WHERE stream_id = ? AND sequence < (SELECT MAX(sequence) FROM orchestration_events)').run(id);
        t3.prepare('UPDATE orchestration_events SET sequence = 0 WHERE stream_id = ?').run(id);
      }],
    ])('for %s', async (_what, which, happens) => {
      const id = waiting[which];
      await look();
      happens(id);
      expect((await look()).whole).toEqual([id]);
      say(id, `Done with that.${closing('DONE')}`);
      expect((await look()).starts).toHaveLength(1);
    });

    it.each<[string, (id: string, done: string) => void]>([
      ['a message that the log does not name', (id) => { saysMore(id, false); }],
      ['one that T3 took out', (id, done) => { takeOut(id, done); }],
    ])('for %s in a long thread of which only the newest messages were read', async (_what, happens) => {
      const [long] = waiting;
      const done = say(long, `All of that is done.${closing('DONE')}`);
      await read(warm = server());
      happens(long, done);
      say(long, 'I look at the next page.');
      expect((await look()).whole).toEqual([long]);
      say(long, 'I look at the last page.');
      expect((await look()).starts).toHaveLength(1);
    });

    it('for messages whose IDs the reader masks', async () => {
      const [, id] = waiting;
      const masked = say(id, `Two doors.${closing('NEEDS YOU', 'Pick a door.')}`);
      masks(new RegExp(`\\b${masked}\\b`, 'g'));
      await read(warm = server());
      for (const text of ['I look at the next page.', 'I look at the last page.']) {
        say(id, text);
        expect((await look()).whole).toEqual([id]);
      }
    });

    it('for the first step T3 keeps of it', async () => {
      const [, id] = waiting;
      t3.prepare('DELETE FROM orchestration_v2_projection_turn_items WHERE thread_id = ?').run(id);
      await read(warm = server());
      say(id, 'I look at the next page.');
      expect((await look()).whole).toEqual([id]);
    });

    it('for what T3 wrote after it was asked, when the list comes later in a start of its own', async () => {
      vi.spyOn(console, 'warn').mockReturnValue();
      const [, id] = waiting;
      say(id, 'I look at the next page.');
      const answer = vi.mocked(history.runReader).getMockImplementation()!;
      const asked: string[] = [];
      vi.mocked(history.runReader).mockImplementation(async (config, args, ms) => {
        const query = args.at(-1)!;
        const list = query.includes('AS log_end');
        if (list && asksForNews(query)) return { code: 2, stdout: '', stderr: 'database is locked', failure: null };
        if (list && asked.length === 0) {
          await vi.waitUntil(() => asked.length > 0);
          say(id, `All of it is done.${closing('DONE')}`);
        }
        const run = await answer(config, args, ms);
        if (asksForNews(query)) asked.push(query);
        return run;
      });
      expect((await look()).whole).toEqual([id]);
    });

    it('for what is left of the hour once T3 could not say it three times in a row, and then it is asked again', async () => {
      const warned = vi.spyOn(console, 'warn').mockReturnValue();
      const { now } = performance;
      let minutes = 0;
      vi.spyOn(performance, 'now').mockImplementation(() => now.call(performance) + minutes * 60_000);
      /** One more look, after T3 wrote: how often it asked what is new, whether the thread was read whole, and how often it said so. */
      const next = async () => {
        say(waiting[1], 'I look at the next page.');
        const { after, starts } = await during(() => read(warm));
        expect(after.t3Error).toBeNull();
        return [starts.filter(asksForNews).length, readWhole(starts).length, warned.mock.calls.filter(([line]) => String(line).includes('what it wrote')).length];
      };
      const [there, away] = ['orchestration_v2_projection_metadata', 'metadata_that_is_away'];
      t3.exec(`ALTER TABLE ${there} RENAME TO ${away}`);
      // The first start that fails is followed by one for each question.
      expect([await next(), await next()]).toEqual([[2, 1, 0], [1, 1, 0]]);
      t3.exec(`ALTER TABLE ${away} RENAME TO ${there}`);
      expect(await next()).toEqual([1, 0, 0]);
      t3.exec(`ALTER TABLE ${there} RENAME TO ${away}`);
      expect([await next(), await next(), await next(), await next()]).toEqual([[1, 1, 0], [1, 1, 0], [1, 1, 1], [0, 1, 1]]);
      t3.exec(`ALTER TABLE ${away} RENAME TO ${there}`);
      expect(await next()).toEqual([0, 1, 1]);
      for (const hour of [1, 2]) {
        minutes = hour * 61;
        const all = [...waiting, ...atWork].length;
        // Every thread is read again, so what is new is not asked for.
        const [asked, whole] = await next();
        expect([asked, whole >= all]).toEqual([0, true]);
        expect(await next()).toEqual([1, 0, 1]);
      }
      await look();
    });
  });

  describe('where the list of threads has several pages', () => {
    let threads: { id: string }[];
    beforeEach(async () => {
      const size = { ...SIZE, threads: 205, own: 205, unsettled: 205, asks: 0, running: 1, ownMessages: 2, subagentMessages: 0, steps: 0 };
      ({ threads } = makeThreads(now - 60 * 60_000, size));
      const file = path.join(dir, 'statev2.sqlite');
      t3.close();
      fs.rmSync(file);
      writeHistoryDatabase(file, { ...inbox, threads }, now - 60 * 60_000, size);
      t3 = new DatabaseSync(file);
      statements = new Map();
      // Pinned ones come after a question and before the rest, so these are the first page while nobody asks.
      const pin = t3.prepare("UPDATE orchestration_v2_projection_threads SET updated_at = ?, payload_json = json_set(payload_json, '$.pinned', json('true')) WHERE thread_id = ?");
      for (const { id } of threads.slice(0, 200)) pin.run(later(0), id);
    });
    const says = (id: string, text: string) => T3.message(id, { ...messageOf(messagesOf(id).at(-1)!.id), text });
    /** Two looks at a thread that T3 writes to between the two pages of the first one: whether it has a card, and whether it was read whole. */
    async function twoLooks(id: string, before: string, between: string): Promise<[boolean, boolean][]> {
      says(id, before);
      await read(warm = server());
      let happens = () => { says(id, between); };
      beforeEachStart((query) => {
        if (!query.includes('OFFSET 200')) return;
        happens();
        happens = () => {};
      });
      const found = ({ after, starts }: { after: Awaited<ReturnType<typeof read>>; starts: string[] }): [boolean, boolean] =>
        [after.cards.some((card) => card.threadId === id), starts.some((query) => query.includes('WITH ranked AS') && query.includes(`'${id}'`))];
      return [found(await during(() => read(warm))), found(await look())];
    }
    const asks = `Two doors.${closing('NEEDS YOU', 'Pick a door.')}`;

    it('is asked from the first page on', async () => {
      expect(await twoLooks(threads[0].id, 'All is well.', asks)).toEqual([[false, false], [true, false]]);
    });

    it('is not enough for a thread that comes on two pages, and the second time with something newer', async () => {
      expect(await twoLooks(threads[200].id, asks, 'All is well.')).toEqual([[false, true], [false, false]]);
    });
  });

  it('is asked for again after a look in which a part of it could not be looked up', async () => {
    vi.spyOn(console, 'warn').mockReturnValue();
    const [, id] = waiting;
    // A run that no message names, so the server does not know it.
    T3.run(id, { id: 'run:taken-back', status: 'rolled_back', requestedAt: later(), completedAt: later() });
    await read(warm = server());
    const said = 'message:said-without-a-run';
    T3.message(id, { id: said, role: 'assistant', createdBy: 'agent', text: `Two doors.${closing('NEEDS YOU', 'Pick a door.')}`, createdAt: later() });
    T3.step(id, { id: `item:${said}`, type: 'assistant_message', status: 'completed', messageId: said, runId: 'run:taken-back' });
    let fails = true;
    beforeEachStart((query) => (fails && query.includes("run_id IN ('run:taken-back')") ? { code: 2, stderr: 'database is locked' } : undefined));
    const shown = async () => (await read(warm)).cards.some((card) => card.askMessageId === said);
    expect(await shown()).toBe(true);
    fails = false;
    expect(await shown()).toBe(false);
    await look();
  });

  describe('on a busy computer', () => {
    beforeEach(() => { vi.spyOn(console, 'warn').mockReturnValue(); });

    it.each([
      ['it', 1, asksForNews],
      // More often than T3 may fail to say it.
      ['anything', 4, () => true],
    ])('costs no card while there is no time for %s, and the next look reads only what all of them would have', async (_what, looks, slow) => {
      let busy = true;
      beforeEachStart((query) => (busy && slow(query) ? { failure: 'timeout' } : undefined));
      for (let n = 0; n < looks; n++) {
        say(waiting[1], `Again.${closing('NEEDS YOU', `Pick a number above ${n}.`)}`);
        const { after, starts } = await during(() => read(warm));
        expect([after.t3Error, after.late, readWhole(starts)]).toEqual([outOfTime().error, true, []]);
      }
      busy = false;
      expect((await look()).whole).toEqual([]);
    });

    it('has threads read whole by a look that goes on without it, and by every look after three', async () => {
      beforeEachStart((query) => (asksForNews(query) ? { failure: 'timeout' } : undefined));
      const ask = (n: number) => say(waiting[1], `Again.${closing('NEEDS YOU', `Pick a number above ${n}.`)}`);
      const found: string[][] = [];
      for (let n = 0; n < 5; n++) {
        ask(n);
        const { after, starts } = await during(() => read(warm));
        found.push(readWhole(starts));
        expect(after.t3Error).toBe(n < 3 ? outOfTime().error : null);
        if (n > 2) expect(after).toEqual(await read(server()));
      }
      expect(found).toEqual([[], [], [], [waiting[1]], [waiting[1]]]);
      warm = server();
      await read(warm);
      ask(5);
      const { after: { late, ...after }, starts } = await during(() => read(warm, [], { insists: true }));
      expect([late, readWhole(starts)]).toEqual([true, [waiting[1]]]);
      expect(after).toEqual(await read(server()));
    });
  });
});
