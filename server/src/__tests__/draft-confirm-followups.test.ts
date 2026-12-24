import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { loadConfig } from '../config.js';
import { createApp } from '../index.js';
import { shaped, t3Id } from './t3-id-shapes.js';

vi.mock('../collectors/health.js', () => ({
  collectHealthAndUsage: vi.fn(async () => ({ health: [], subscriptions: [], alertCards: [], failedSourcePrefixes: [] })),
  isActionableHealthIssue: () => false,
  isTrackerAuthError: () => false,
}));
vi.mock('../collectors/trackers.js', () => ({
  getTodayPkt: () => '2026-12-23',
  collectLinearTrackers: vi.fn(async () => ({ items: [], error: null })),
  collectPlaneTrackers: vi.fn(async () => ({ items: [], error: null })),
}));
vi.mock('../services/push.js', () => ({
  PushService: class {
    getPublicKey() {
      return null;
    }
    wouldNotify() {
      return false;
    }
    async notifyForCard() {
      return false;
    }
  },
}));

/**
 * A stand-in for the history reader and the `t3` command, over one database shaped like T3's. The
 * reader hides long links as the real one does. A send lands as a message of the user, unless
 * send.json says otherwise: `lost` lands and loses the answer, `never` loses the answer without
 * landing, `named` does so after it gave the message an ID, and `down` finds no T3. With `waits` it can
 * also be held up: `slow` waits for the file `go` between landing and answering, and with the file `hold`
 * a sync waits before it reads the messages, and leaves the file `held`. Such a reader needs a process
 * for each read, so only a few tests take it.
 */
const fixtureCli = (waits = false) => `#!/usr/bin/env node
// Node 24.0 says on stderr that its SQLite is new, and the server takes that for a fault of the reader.
process.removeAllListeners('warning');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const file = (name) => path.join(__dirname, name);
const args = process.argv.slice(2);
if (args[0] === 'sql') {
  if (fs.existsSync(file('fail-reads'))) {
    process.stderr.write('database is locked');
    process.exit(2);
  }
  ${waits ? `while (/msg_updated_at/.test(args.at(-1)) && fs.existsSync(file('hold'))) {
    fs.writeFileSync(file('held'), '');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
  }` : ''}
  const db = new DatabaseSync(file('statev2.sqlite'), { readOnly: true });
  const rows = db.prepare(args.at(-1)).all();
  db.close();
  for (const row of rows) for (const key of Object.keys(row)) {
    if (/text/i.test(key) && typeof row[key] === 'string') row[key] = row[key].replace(/https?:\\/\\/\\S{40,}/g, '[masked]');
  }
  process.stdout.write(JSON.stringify(rows.slice(0, Number(args[args.indexOf('--max-rows') + 1]) || 400)));
  if (rows.length === 0) process.exitCode = 1;
} else {
  const threadId = args[args.length - 2];
  const text = fs.readFileSync(0, 'utf8');
  const mode = fs.existsSync(file('send.json')) ? JSON.parse(fs.readFileSync(file('send.json'), 'utf8')) : 'ok';
  fs.appendFileSync(file('sends.log'), JSON.stringify({ threadId, text, mode }) + '\\n');
  if (mode === 'down') {
    process.stderr.write('connect ECONNREFUSED 127.0.0.1');
    process.exit(1);
  }
  const messageId = 'native-item:msg_cli-' + Math.random().toString(36).slice(2) + '-' + Date.now() + '%3Atext%3A0';
  if (mode !== 'never' && mode !== 'named') {
    const at = new Date().toISOString();
    const db = new DatabaseSync(file('statev2.sqlite'));
    db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?, ?, NULL, 'user', 0, ?, ?, ?)")
      .run(messageId, threadId, at, at, JSON.stringify({ createdBy: 'agent', text, updatedAt: at }));
    db.close();
  }
  if (mode === 'named') process.stdout.write(JSON.stringify({ threadId, messageId }));
  if (['never', 'named', 'lost'].includes(mode)) {
    process.stderr.write('socket hang up');
    process.exit(1);
  }
  ${waits ? `while (mode === 'slow' && !fs.existsSync(file('go'))) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);` : ''}
  process.stdout.write(JSON.stringify({ threadId, messageId }));
}
`;

let dir: string;
let projection: DatabaseSync;
let server: Awaited<ReturnType<typeof createApp>>;
let clock: number;
/** The IDs of what the test itself said in T3. */
let said: string[];

const file = (name: string) => path.join(dir, name);
/** The next moment in T3, one second after the last one, in the last minutes before now. */
const tick = () => new Date((clock += 1000)).toISOString();
const sendMode = (mode: 'ok' | 'lost' | 'never' | 'named' | 'down' | 'slow') => fs.writeFileSync(file('send.json'), JSON.stringify(mode));
const sends = (): { threadId: string; text: string; mode: string }[] =>
  fs.existsSync(file('sends.log')) ? fs.readFileSync(file('sends.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
/** What T3 holds from this server, in the order it came. */
const inT3 = () => (projection.prepare(
  "SELECT message_id AS id, json_extract(payload_json, '$.text') AS text FROM orchestration_v2_projection_messages WHERE role = 'user' ORDER BY rowid"
).all() as { id: string; text: string }[]).filter((r) => !said.includes(r.id)).map((r) => r.text);

function touch() {
  const at = new Date(fs.statSync(file('statev2.sqlite')).mtimeMs + 5000);
  fs.utimesSync(file('statev2.sqlite'), at, at);
}

function say(id: string, role: 'user' | 'assistant', text: string, opts: { at?: string; finishedAt?: string; writing?: boolean } = {}) {
  const at = opts.at ?? tick();
  const updatedAt = opts.finishedAt ?? at;
  said.push(shaped(id));
  projection.prepare('INSERT OR REPLACE INTO orchestration_v2_projection_messages VALUES (?, ?, NULL, ?, ?, ?, ?, ?)').run(
    shaped(id), 'th-1', role, opts.writing ? 1 : 0, at, updatedAt,
    JSON.stringify({ createdBy: role === 'user' ? 'user' : 'agent', text, updatedAt, streaming: Boolean(opts.writing) })
  );
  touch();
}

/** The agent says this now: after all that was sent before it, and before all that is sent after it. */
async function sayNow(id: string, text: string) {
  const at = Date.now() + 1;
  say(id, 'assistant', text, { at: new Date(at).toISOString() });
  await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(at));
}

const draftText = (contact: string, channel: string, body: string, ask = `Send the ${channel} draft to ${contact}`) =>
  `**Draft for ${contact}, ${channel}**\n\n${body}\n\nNEEDS YOU\nNeeds operator: ${ask}\nDefault: Hold it`;
const DANA = draftText('Dana Reyes', 'WhatsApp', 'Hi Dana, the venue is booked for Friday.');
const NEWER = draftText('Dana Reyes', 'WhatsApp', 'Hi Dana, the venue is booked for Friday and Saturday.');
const MAIL = draftText('Dana Reyes', 'Email', 'Hello Dana, here is the full plan for Friday.');
/** A message whose card asks for a second thing besides the draft. */
const MAIL_AND_MENU = draftText('Dana Reyes', 'Email', 'Hello Dana, here is the full plan for Friday.',
  '1. Send the Email draft to Dana Reyes 2. Pick the menu for the evening');
const DONE = 'All set.\n\nDONE\nNeeds operator: none\nDefault: none';
const WHICH = 'This is about your WhatsApp draft that reads "Hi Dana, the venue is booked for Friday.".';

const sync = () => server.sync.syncNow(false);
const post = (url: string, payload: Record<string, unknown> = {}) => server.app.inject({ method: 'POST', url, payload });
const act = (id: string, payload: Record<string, unknown>) => post(`/api/comms/${encodeURIComponent(id)}/action`, payload);
const confirm = (id: string, extra: Record<string, unknown> = {}) => act(id, { action: 'approved_sent', ...extra });
const revise = (id: string, revisionNote: string, extra: Record<string, unknown> = {}) =>
  act(id, { action: 'request_revision', revisionNote, ...extra });
const check = async (id: string, query = '') => {
  const res = await server.app.inject(`/api/comms/${encodeURIComponent(id)}/later-activity${query}`);
  return { status: res.statusCode, ...res.json() };
};
const drafts = (state = 'pending_review') => server.store.listComms().filter((c) => c.direction === 'outbound_draft' && c.state === state);
const draftBy = (channel: string) => server.store.listComms().find((c) => c.direction === 'outbound_draft' && c.channel === channel)!;
const state = (id: string) => server.store.getCommsById(id)!.state;
const cardOf = (draftId: string) => (['open', 'snoozed', 'done', 'hidden'] as const)
  .flatMap((s) => server.store.listCards(s)).find((c) => c.metadata.draftId === draftId)!;
const onCard = (draftId: string, payload: Record<string, unknown>) =>
  post(`/api/cards/${encodeURIComponent(cardOf(draftId).id)}/reply`, payload);
const confirmOnCard = (draftId: string, extra: Record<string, unknown> = {}) =>
  onCard(draftId, { message: 'Confirmed sent.', confirmSent: true, ...extra });

/** Reads what was seeded, twice as a running server does, and returns the drafts that wait. */
async function start(dbPath = ':memory:') {
  server = await createApp({ dbPath, disableTimer: true, configOverride: config(), uploadsDir: dir });
  await sync();
  await sync();
  return drafts();
}

/**
 * This device's connection to T3, as far as a note goes. T3 takes a command ID once, in the order it got
 * them, and writes the message under the ID it came with. `next` is what becomes of the next one:
 * `answer lost` is written, `late` waits in T3 until it goes on, `lost` never reaches it, `unread` stops
 * before the send because the thread could not be read, `refused` is T3's no, and `cut` never returns.
 */
function connect() {
  const taken = new Set<string>();
  let waiting: (() => void)[] = [];
  const flush = () => { for (const write of waiting) write(); waiting = []; };
  const t3 = {
    next: 'taken' as 'taken' | 'answer lost' | 'late' | 'lost' | 'unread' | 'refused' | 'cut',
    /** Whether the connection is there, and whether T3 hangs. */
    there: true, hangs: false,
    commands: [] as string[],
    goOn() { t3.hangs = false; flush(); },
  };
  const { localReply } = server.environments;
  vi.spyOn(server.environments, 'namesReplies').mockImplementation(() => t3.there);
  vi.spyOn(server.environments, 'hangs').mockImplementation(async () => t3.hangs);
  vi.spyOn(server.environments, 'localReply').mockImplementation(async (threadId, text, { ids } = {}) => {
    if (!ids) return localReply(threadId, text);
    const what = t3.hangs ? 'unread' : t3.next;
    t3.next = 'taken';
    const failed = { ok: false, stdout: '', stderr: 'T3 did not answer.', failedBeforeDelivery: false, repeat: true };
    if (what === 'unread') return { ...failed, failedBeforeDelivery: true };
    if (what === 'refused') return { ...failed, failedBeforeDelivery: true, repeat: false, refused: true };
    if (what === 'lost') return failed;
    t3.commands.push(ids.commandId);
    waiting.push(() => {
      if (taken.has(ids.commandId)) return;
      taken.add(ids.commandId);
      const at = new Date().toISOString();
      projection.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?, ?, NULL, 'user', 0, ?, ?, ?)")
        .run(ids.messageId, threadId, at, at, JSON.stringify({ createdBy: 'user', text, updatedAt: at }));
      touch();
    });
    if (what === 'late') return failed;
    flush();
    if (what === 'cut') return new Promise<never>(() => {});
    return what === 'answer lost' ? failed : { ok: true, stdout: JSON.stringify({ messageId: ids.messageId }), stderr: '' };
  });
  return t3;
}

const config = () => ({
  ...loadConfig(),
  apiToken: null,
  t3DataDir: dir,
  t3HistoryBin: file('t3.cjs'),
  t3CliBin: file('t3.cjs'),
  vaultDir: file('no-vault'),
  wattsonDir: file('no-kit'),
  excludeThreadTitlePatterns: ['^Private$'],
  metaThreadTitlePatterns: ['^Meta$'],
  workspaces: [{ id: 'ws-studio', label: 'Studio', threadTitlePatterns: ['Studio'], commsFilePatterns: [], trackerSources: [] }],
});

beforeEach(() => {
  clock = Date.now() - 10 * 60_000;
  said = [];
  dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-drafts-')), 'userdata');
  fs.mkdirSync(dir);
  vi.stubEnv('COMMAND_INBOX_CONFIG', file('config.json'));
  fs.writeFileSync(file('config.json'), JSON.stringify({ t3EnvironmentId: 'local', t3DataDir: dir }));
  fs.writeFileSync(file('t3.cjs'), fixtureCli(), { mode: 0o700 });
  projection = new DatabaseSync(file('statev2.sqlite'));
  projection.exec(`
    CREATE TABLE orchestration_v2_projection_threads (
      thread_id TEXT PRIMARY KEY, project_id TEXT, title TEXT, provider_instance_id TEXT, default_provider TEXT,
      updated_at TEXT, payload_json TEXT, archived_at TEXT, deleted_at TEXT
    );
    CREATE TABLE orchestration_v2_projection_turn_items (
      turn_item_id TEXT PRIMARY KEY, thread_id TEXT, run_id TEXT, ordinal INTEGER, type TEXT, status TEXT,
      updated_at TEXT, payload_json TEXT
    );
    CREATE TABLE orchestration_v2_projection_messages (
      message_id TEXT PRIMARY KEY, thread_id TEXT, run_id TEXT, role TEXT, streaming INTEGER, created_at TEXT, updated_at TEXT, payload_json TEXT
    );
    CREATE TABLE orchestration_v2_projection_runs (
      run_id TEXT PRIMARY KEY, thread_id TEXT, ordinal INTEGER, provider TEXT, provider_instance_id TEXT,
      status TEXT, requested_at TEXT, completed_at TEXT, payload_json TEXT
    );
    CREATE TABLE orchestration_v2_projection_subagents (thread_id TEXT, subagent_id TEXT, payload_json TEXT, status TEXT, updated_at TEXT);
    CREATE TABLE projection_projects (project_id TEXT, title TEXT, default_model_selection_json TEXT, deleted_at TEXT, archived_at TEXT);
    INSERT INTO projection_projects VALUES ('proj-1', 'Studio', NULL, NULL, NULL);
  `);
  projection.prepare(`INSERT INTO orchestration_v2_projection_threads VALUES ('th-1', 'proj-1', 'Studio launch', 'slot', 'codex', ?, ?, NULL, NULL)`)
    .run(new Date().toISOString(), JSON.stringify({ createdBy: 'user' }));
  say('m-start', 'user', 'Write to Dana about Friday.');
});

afterEach(async () => {
  await server.app.close();
  projection.close();
  fs.rmSync(path.dirname(dir), { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('a note says which draft it is about', { timeout: 60_000 }, () => {
  it('quotes the draft in a confirm and in a change, from Comms, and answers with the words it posted', async () => {
    say('m-wa', 'assistant', DANA);
    say('m-em', 'assistant', MAIL);
    await start();
    const sent = await confirm(draftBy('WhatsApp').id);
    const change = await revise(draftBy('Email').id, 'Shorter, please.');
    expect([sent.statusCode, change.statusCode]).toEqual([200, 200]);
    expect(inT3()).toEqual([
      `Sent message to Dana Reyes. ${WHICH}`,
      'Revise the draft for Dana Reyes: Shorter, please.\n\nThis is about your Email draft that reads "Hello Dana, here is the full plan for Friday.".',
    ]);
    expect([sent.json().dispatchedMessage, change.json().dispatchedMessage]).toEqual(inT3());
  });

  it('says the same from the Inbox card, and leaves other words on a card as they were typed', async () => {
    say('m-wa', 'assistant', DANA);
    say('m-em', 'assistant', MAIL);
    await start();
    const res = await confirmOnCard(draftBy('WhatsApp').id);
    expect(res.statusCode).toBe(200);
    expect(inT3()).toEqual([`Sent message to Dana Reyes. ${WHICH}`]);
    expect(res.json().dispatchedMessage).toBe(inT3()[0]);
    expect((await onCard(draftBy('Email').id, { message: 'Sent it with one more line.', confirmSent: true })).statusCode).toBe(200);
    expect(inT3()[1]).toContain('Sent it with one more line.');
    expect(inT3()[1]).not.toContain('Sent message to');
  });

  it('quotes what differs between two drafts that start the same, and says when it is not the newest', async () => {
    const mail = (hall: string) => 'Hello Dana, thank you for the quick answer about the venue, the food and the music for the evening. ' +
      `We take the ${hall} hall. Please send me the bill and the keys before Friday noon, so that we can set up the tables in time.`;
    say('m-1', 'assistant', draftText('Dana Reyes', 'Email', mail('small')));
    const [first] = await start();
    say('m-2', 'assistant', draftText('Dana Reyes', 'Email', mail('large'), 'Send the other version to Dana Reyes'));
    await sync();
    const asked = await confirm(first.id);
    expect(asked.json().laterActivity.reason).toBe('draft');
    expect((await confirm(first.id, { sendAnyway: asked.json().laterActivity.messageId })).statusCode).toBe(200);
    expect(inT3()[0]).toContain('small hall');
    expect(inT3()[0]).toMatch(/, not the newest one\.$/);
  });
});

/** The three ways to a note about a draft. */
const NOTES: [string, (id: string, extra?: object) => ReturnType<typeof confirm>][] = [
  ['a confirm', (id, extra) => confirm(id, { clientRequestId: 'try-1', ...extra })],
  ['a change', (id, extra) => revise(id, 'Shorter, please.', { clientRequestId: 'try-1', ...extra })],
  ['a confirm on the card', (id, extra) => confirmOnCard(id, { clientRequestId: 'try-1', ...extra })],
];

describe('a note reaches T3 once', { timeout: 60_000 }, () => {
  const LINK = `https://example.com/plan?key=${'a1B2c3D4'.repeat(8)}`;

  it.each([
    ['a confirm', (id: string, extra?: object) => confirm(id, { clientRequestId: 'try-1', ...extra })],
    ['a change with a long link, which the reader hides', (id: string, extra?: object) =>
      revise(id, `Add ${LINK}`, { clientRequestId: 'try-1', ...extra })],
    ['a confirm on the card', (id: string, extra?: object) => confirmOnCard(id, { clientRequestId: 'try-1', ...extra })],
  ])('finds %s that landed without an answer, so Retry posts nothing', async (_name, send) => {
    say('m-wa', 'assistant', DANA);
    const [draft] = await start();
    sendMode('lost');
    const first = await send(draft.id);
    expect(first.statusCode).toBe(502);
    expect(first.json().dispatchFailedBeforeDelivery).toBe(false);
    sendMode('ok');
    // The answer to the first one is in T3 by now, which would be later activity for a second.
    say('m-done', 'assistant', DONE, { at: new Date().toISOString() });
    await sync();
    const retry = await send(draft.id, { confirmNotDelivered: true });
    expect(retry.statusCode).toBe(200);
    expect(inT3()).toHaveLength(1);
    expect(sends()).toHaveLength(1);
  });

  it.each(NOTES)('posts %s again only when asked to, after one that never landed', async (_name, send) => {
    say('m-wa', 'assistant', DANA);
    const [draft] = await start();
    sendMode('never');
    expect((await send(draft.id)).statusCode).toBe(502);
    sendMode('ok');
    expect((await send(draft.id)).statusCode).toBe(409);
    expect(sends()).toHaveLength(1);
    expect((await send(draft.id, { confirmNotDelivered: true })).statusCode).toBe(200);
    expect(inT3()).toHaveLength(1);
  });

  describe.each(NOTES)('over the connection, %s', (_name, send) => {
    const again = { confirmNotDelivered: true };

    it('is found by its ID when the answer got lost, so Retry posts nothing', async () => {
      say('m-wa', 'assistant', DANA);
      const [draft] = await start();
      const t3 = connect();
      t3.next = 'answer lost';
      const first = await send(draft.id);
      expect([first.statusCode, first.json().dispatchFailedBeforeDelivery]).toEqual([504, false]);
      expect((await send(draft.id, again)).statusCode).toBe(200);
      expect([t3.commands, inT3()].map((l) => l.length)).toEqual([1, 1]);
    });

    it('goes out again under the same ID when T3 is late with the first one, and T3 has it once', async () => {
      say('m-wa', 'assistant', DANA);
      const [draft] = await start();
      const t3 = connect();
      t3.next = 'late';
      expect((await send(draft.id)).statusCode).toBe(504);
      expect((await send(draft.id, again)).statusCode).toBe(200);
      expect(t3.commands).toHaveLength(2);
      expect(new Set(t3.commands).size).toBe(1);
      expect(inT3()).toHaveLength(1);
    });

    it('does not go another way while T3 hangs, and T3 has it once when it goes on', async () => {
      say('m-wa', 'assistant', DANA);
      const [draft] = await start();
      const t3 = connect();
      t3.next = 'late';
      expect((await send(draft.id)).statusCode).toBe(504);
      Object.assign(t3, { hangs: true, there: false });
      const second = await send(draft.id, again);
      // The first try may still arrive, so nobody is told that nothing was sent.
      expect([second.statusCode, second.json().dispatchFailedBeforeDelivery]).toEqual([504, false]);
      expect(second.json().error).toMatch(/not known yet whether the first try arrived/);
      t3.goOn();
      expect((await send(draft.id, again)).statusCode).toBe(200);
      expect(sends()).toEqual([]);
      expect(inT3()).toHaveLength(1);
    });

    it('goes through the command when the connection stays away, T3 answers and never got the first try', async () => {
      say('m-wa', 'assistant', DANA);
      const [draft] = await start();
      const t3 = connect();
      t3.next = 'lost';
      expect((await send(draft.id)).statusCode).toBe(504);
      t3.there = false;
      expect((await send(draft.id, again)).statusCode).toBe(200);
      expect(sends()).toHaveLength(1);
      expect(inT3()).toHaveLength(1);
    });

    it('does not go another way when T3 cannot be read, and T3 has it once', async () => {
      say('m-wa', 'assistant', DANA);
      const [draft] = await start();
      const t3 = connect();
      t3.next = 'late';
      expect((await send(draft.id)).statusCode).toBe(504);
      t3.there = false;
      // The first try lands after the last look at it, and then T3's database is locked.
      vi.mocked(server.environments.hangs).mockImplementationOnce(async () => {
        t3.goOn();
        fs.writeFileSync(file('fail-reads'), '');
        return false;
      });
      const second = await send(draft.id, again);
      expect([second.statusCode, second.json().dispatchFailedBeforeDelivery]).toEqual([504, false]);
      expect(second.json().error).toMatch(/Could not read T3 .* whether the first try arrived/);
      fs.rmSync(file('fail-reads'));
      expect((await send(draft.id, again)).statusCode).toBe(200);
      expect(sends()).toEqual([]);
      expect(inT3()).toHaveLength(1);
    });

    it('goes out on a plain second press when the first try got lost, and nobody has to look first', async () => {
      say('m-wa', 'assistant', DANA);
      const [draft] = await start();
      const t3 = connect();
      t3.next = 'lost';
      expect((await send(draft.id)).statusCode).toBe(504);
      expect((await send(draft.id, { clientRequestId: 'try-2' })).statusCode).toBe(200);
      expect([t3.commands, inT3()].map((l) => l.length)).toEqual([1, 1]);
    });

    it('still goes out on a plain press when the command found no T3 in between', async () => {
      say('m-wa', 'assistant', DANA);
      const [draft] = await start();
      const t3 = connect();
      t3.next = 'lost';
      expect((await send(draft.id)).statusCode).toBe(504);
      t3.there = false;
      sendMode('down');
      const second = await send(draft.id, again);
      expect([second.statusCode, second.json().dispatchFailedBeforeDelivery]).toEqual([504, false]);
      t3.there = true;
      expect((await send(draft.id, { clientRequestId: 'try-3' })).statusCode).toBe(200);
      expect([t3.commands, inT3()].map((l) => l.length)).toEqual([1, 1]);
    });

    it('looks first when a try through the command may still arrive, also after the connection sent nothing', async () => {
      say('m-wa', 'assistant', DANA);
      const [draft] = await start();
      const t3 = connect();
      t3.there = false;
      sendMode('never');
      expect((await send(draft.id)).statusCode).toBe(502);
      Object.assign(t3, { there: true, next: 'unread' });
      const hangs = vi.mocked(server.environments.hangs);
      hangs.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
      expect((await send(draft.id, again)).statusCode).toBe(504);
      // That first try lands while the next press asks T3 for its name.
      hangs.mockImplementationOnce(async () => {
        const at = new Date().toISOString();
        projection.prepare("INSERT INTO orchestration_v2_projection_messages VALUES ('m-late', 'th-1', NULL, 'user', 0, ?, ?, ?)")
          .run(at, at, JSON.stringify({ createdBy: 'agent', text: sends()[0].text, updatedAt: at }));
        return false;
      });
      expect((await send(draft.id, again)).statusCode).toBe(200);
      expect(t3.commands).toEqual([]);
      expect([sends(), inT3()].map((l) => l.length)).toEqual([1, 1]);
    });

    it('is in T3 once after the server was killed between the send and the answer', async () => {
      say('m-wa', 'assistant', DANA);
      const [draft] = await start(file('inbox.sqlite'));
      connect().next = 'cut';
      void send(draft.id);
      await vi.waitFor(() => expect(inT3()).toHaveLength(1), { timeout: 10_000 });
      const killed = server;
      await start(file('inbox.sqlite'));
      const t3 = connect();
      expect((await send(draft.id, { ...again, clientRequestId: 'try-2' })).statusCode).toBe(200);
      expect(t3.commands).toEqual([]);
      expect(inT3()).toHaveLength(1);
      await killed.app.close();
    });
  });

  it('finds a note by its ID alone when the reader hides a link in it and other words would go out now', async () => {
    say('m-wa', 'assistant', DANA);
    const [draft] = await start();
    say('m-wa2', 'assistant', draftText('Dana Reyes', 'WhatsApp', 'Hi Dana, a newer text for Friday.'));
    const change = (extra = {}) => revise(draft.id, `Add ${LINK}`, extra);
    const { messageId } = (await change()).json().laterActivity;
    const t3 = connect();
    t3.next = 'answer lost';
    expect((await change({ sendAnyway: messageId })).statusCode).toBe(504);
    expect(inT3()).toEqual([expect.stringContaining('not the newest one')]);
    expect((await change({ sendAnyway: messageId, confirmNotDelivered: true })).statusCode).toBe(200);
    expect(t3.commands).toHaveLength(1);
  });

  it('finds a second try that landed with other words than the first', async () => {
    say('m-wa', 'assistant', DANA);
    const [draft] = await start();
    sendMode('never');
    expect((await confirm(draft.id)).statusCode).toBe(502);
    say('m-wa2', 'assistant', draftText('Dana Reyes', 'WhatsApp', 'Hi Dana, a newer text for Friday.'));
    const again = { confirmNotDelivered: true };
    const { messageId } = (await confirm(draft.id, again)).json().laterActivity;
    sendMode('lost');
    expect((await confirm(draft.id, { ...again, sendAnyway: messageId })).statusCode).toBe(502);
    expect(inT3()).toEqual([expect.stringContaining('not the newest one')]);
    sendMode('ok');
    const found = await confirm(draft.id);
    expect(found.statusCode).toBe(200);
    // The answer has the words that are there, not the ones that would go out now.
    expect(inT3()).toEqual([found.json().dispatchedMessage]);
  });

  it('leaves nothing behind when the record of a note cannot be made, so the next press sends it', async () => {
    say('m-wa', 'assistant', DANA);
    say('m-em', 'assistant', MAIL);
    await start();
    vi.spyOn(console, 'warn').mockReturnValue();
    for (const [send, id] of [[confirm, draftBy('WhatsApp').id], [NOTES[1][1], draftBy('Email').id]] as const) {
      vi.spyOn(server.store, 'recordDispatchedReply').mockImplementationOnce(() => { throw new Error('disk full'); });
      const failed = await send(id, { clientRequestId: 'try-1' });
      expect(failed.json()).toMatchObject({ dispatchFailedBeforeDelivery: true });
      expect(sends()).toHaveLength(inT3().length);
      expect((await send(id, { clientRequestId: 'try-1' })).statusCode).toBe(200);
    }
    expect(inT3()).toHaveLength(2);
  });

  it('goes through the command at once when the connection sent nothing, and not when T3 said no', async () => {
    say('m-wa', 'assistant', DANA);
    say('m-em', 'assistant', MAIL);
    await start();
    const t3 = connect();
    t3.next = 'refused';
    expect((await confirm(draftBy('WhatsApp').id)).json()).toMatchObject({ dispatchFailedBeforeDelivery: true });
    expect(sends()).toEqual([]);
    t3.next = 'unread';
    expect((await confirm(draftBy('Email').id)).statusCode).toBe(200);
    expect(sends()).toHaveLength(1);
    expect([t3.commands, inT3()].map((l) => l.length)).toEqual([0, 1]);
  });

  it('says that T3 does not answer when it hangs before anything went out, and sends on the next press', async () => {
    say('m-wa', 'assistant', DANA);
    const [draft] = await start();
    const t3 = connect();
    t3.hangs = true;
    const first = await confirm(draft.id);
    expect(first.statusCode).toBe(502);
    expect(first.json()).toMatchObject({ error: expect.stringMatching(/T3 does not answer/), dispatchFailedBeforeDelivery: true });
    t3.goOn();
    expect((await confirm(draft.id)).statusCode).toBe(200);
    expect([sends(), inT3()].map((l) => l.length)).toEqual([0, 1]);
  });

  it('gives a change that is asked for again on purpose an ID of its own', async () => {
    say('m-wa', 'assistant', DANA);
    const [draft] = await start();
    const t3 = connect();
    expect((await revise(draft.id, 'Shorter, please.')).statusCode).toBe(200);
    const { messageId } = (await revise(draft.id, 'Shorter, please.')).json().laterActivity;
    expect((await revise(draft.id, 'Shorter, please.', { sendAnyway: messageId })).statusCode).toBe(200);
    expect(new Set(t3.commands).size).toBe(2);
    expect(inT3()).toHaveLength(2);
  });

  it('gives a change asked for again on purpose the same ID when that second one gets no answer', async () => {
    say('m-wa', 'assistant', DANA);
    const [draft] = await start();
    const t3 = connect();
    expect((await revise(draft.id, 'Shorter, please.')).statusCode).toBe(200);
    const { messageId } = (await revise(draft.id, 'Shorter, please.')).json().laterActivity;
    const again = { sendAnyway: messageId, clientRequestId: 'try-2' };
    t3.next = 'late';
    expect((await revise(draft.id, 'Shorter, please.', again)).statusCode).toBe(504);
    expect((await revise(draft.id, 'Shorter, please.', again)).statusCode).toBe(200);
    expect(t3.commands).toHaveLength(3);
    expect(new Set(t3.commands).size).toBe(2);
    expect(inT3()).toHaveLength(2);
  });

  it('answers with the words of the first try when T3 takes that one late', async () => {
    say('m-wa', 'assistant', DANA);
    const [draft] = await start();
    connect().next = 'late';
    expect((await confirm(draft.id)).statusCode).toBe(504);
    say('m-wa2', 'assistant', draftText('Dana Reyes', 'WhatsApp', 'Hi Dana, a newer text for Friday.'));
    const { messageId } = (await confirm(draft.id)).json().laterActivity;
    const sent = await confirm(draft.id, { sendAnyway: messageId });
    expect(sent.statusCode).toBe(200);
    expect(inT3()).toEqual([sent.json().dispatchedMessage]);
    expect(inT3()[0]).not.toContain('not the newest one');
  });

  it('asks to look first when a command on the card failed after it named its message', async () => {
    say('m-wa', 'assistant', DANA);
    const [draft] = await start();
    const t3 = connect();
    t3.there = false;
    sendMode('named');
    expect((await confirmOnCard(draft.id)).statusCode).toBe(502);
    t3.there = true;
    const second = await confirmOnCard(draft.id);
    expect([second.statusCode, second.json().uncertainConfirmation]).toEqual([409, true]);
    expect(t3.commands).toEqual([]);
    expect((await confirmOnCard(draft.id, { confirmNotDelivered: true })).statusCode).toBe(200);
    expect(inT3()).toHaveLength(1);
  });

  it('asks to look first when a change through the command got no answer and another page asks for it', async () => {
    say('m-wa', 'assistant', DANA);
    const [draft] = await start();
    sendMode('never');
    expect((await revise(draft.id, 'Shorter, please.', { clientRequestId: 'one' })).statusCode).toBe(502);
    sendMode('ok');
    expect((await revise(draft.id, 'Shorter, please.', { clientRequestId: 'two' })).statusCode).toBe(409);
    expect(sends()).toHaveLength(1);
    expect((await revise(draft.id, 'Shorter, please.', { clientRequestId: 'two', confirmNotDelivered: true })).statusCode).toBe(200);
    expect(inT3()).toHaveLength(1);
  });

  it('leaves nothing behind when a confirm on the card cannot be reserved, so the next press sends it', async () => {
    say('m-wa', 'assistant', DANA);
    const [draft] = await start();
    vi.spyOn(server.store, 'recordT3ConfirmReceipts').mockReturnValueOnce(false);
    const failed = await confirmOnCard(draft.id);
    expect([failed.statusCode, failed.json().dispatchFailedBeforeDelivery]).toEqual([503, true]);
    expect(sends()).toEqual([]);
    expect((await confirmOnCard(draft.id)).statusCode).toBe(200);
    expect(inT3()).toHaveLength(1);
  });

  it('counts a confirm from the card that landed without an answer when the draft is confirmed in Comms', async () => {
    say('m-wa', 'assistant', DANA);
    const [draft] = await start();
    sendMode('lost');
    expect((await confirmOnCard(draft.id)).statusCode).toBe(502);
    sendMode('ok');
    expect((await confirm(draft.id)).statusCode).toBe(200);
    expect(inT3()).toHaveLength(1);
    expect([state(draft.id), cardOf(draft.id).status]).toEqual(['approved', 'done']);
  });

  it('posts nothing when the card of a draft confirmed in Comms is confirmed too', async () => {
    say('m-wa', 'assistant', DANA);
    const [draft] = await start();
    const card = cardOf(draft.id);
    expect((await confirm(draft.id)).statusCode).toBe(200);
    // The Inbox may still show the card, or open it again.
    server.store.updateCardStatus(card.id, 'open', {});
    expect((await confirmOnCard(draft.id, { expectedAskMessageId: card.askMessageId })).statusCode).toBe(200);
    expect(inT3()).toHaveLength(1);
    expect(cardOf(draft.id).status).toBe('done');
  });

  it('says that nothing was sent when T3 is not there, and sends on the next press', async () => {
    say('m-wa', 'assistant', DANA);
    const [draft] = await start();
    sendMode('down');
    const res = await confirm(draft.id, { clientRequestId: 'try-1' });
    expect(res.json().dispatchFailedBeforeDelivery).toBe(true);
    sendMode('ok');
    expect((await confirm(draft.id, { clientRequestId: 'try-1' })).statusCode).toBe(200);
    expect(inT3()).toHaveLength(1);
  });

  it('asks before the same change goes out twice, shows the first one, and lets a different change through', async () => {
    say('m-wa', 'assistant', DANA);
    const [draft] = await start();
    expect((await revise(draft.id, 'Shorter, please.', { clientRequestId: 'one' })).statusCode).toBe(200);
    const again = await revise(draft.id, 'Shorter, please.', { clientRequestId: 'two' });
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ code: 'later_activity', laterActivity: { reason: 'user' } });
    expect(again.json().laterActivity.excerpt).toContain('Shorter, please.');
    expect(inT3()).toHaveLength(1);
    expect((await revise(draft.id, 'Add the address.', { clientRequestId: 'three' })).statusCode).toBe(200);
    expect(inT3()).toHaveLength(2);
    const { messageId } = again.json().laterActivity;
    expect((await revise(draft.id, 'Shorter, please.', { clientRequestId: 'two', sendAnyway: messageId })).statusCode).toBe(200);
    expect(inT3()).toHaveLength(3);
  });

  it('reports success when the draft moves while the note is on its way', async () => {
    say('m-wa', 'assistant', DANA);
    const [draft] = await start();
    fs.writeFileSync(file('t3.cjs'), fixtureCli(true), { mode: 0o700 });
    sendMode('slow');
    const sending = confirm(draft.id);
    await vi.waitFor(() => expect(inT3()).toHaveLength(1), { timeout: 20_000 });
    server.store.updateCommsState(draft.id, 'archived');
    fs.writeFileSync(file('go'), '');
    const res = await sending;
    expect([res.statusCode, state(draft.id)]).toEqual([200, 'approved']);
  });
});

describe('a person always gets to answer', { timeout: 60_000 }, () => {
  it('keeps a draft and its card through a sync once it asked about a DONE, and then sends', async () => {
    say('m-wa', 'assistant', DANA);
    const [draft] = await start();
    say('m-done', 'assistant', DONE);
    const asked = await confirm(draft.id);
    expect(asked.json().laterActivity.reason).toBe('done');
    await sync();
    await sync();
    expect([state(draft.id), cardOf(draft.id).status]).toEqual(['pending_review', 'open']);
    expect((await confirm(draft.id, { sendAnyway: asked.json().laterActivity.messageId })).statusCode).toBe(200);
    expect(inT3()).toHaveLength(1);
    expect([state(draft.id), cardOf(draft.id).status]).toEqual(['approved', 'done']);
  });

  it('keeps a draft once the question before Copy stands on the screen, and not for a look alone', async () => {
    say('m-wa', 'assistant', DANA);
    say('m-em', 'assistant', MAIL);
    await start();
    const [wa, em] = [draftBy('WhatsApp').id, draftBy('Email').id];
    say('m-done', 'assistant', DONE);
    expect([(await check(wa)).state, (await check(em, '?asked=1')).state]).toEqual(['later', 'later']);
    await sync();
    expect([state(wa), state(em)]).toEqual(['archived', 'pending_review']);
  });

  it('keeps an older draft next to the newer one after it asked, for half an hour', async () => {
    say('m-1', 'assistant', DANA);
    const [draft] = await start();
    say('m-2', 'assistant', `Discard the previous draft.\n\n${draftText('Dana Reyes', 'WhatsApp', 'Hi Dana, the venue is confirmed for Friday.', 'Send the new version')}`);
    expect((await confirm(draft.id)).json().laterActivity.reason).toBe('draft');
    await sync();
    expect(drafts()).toHaveLength(2);
    expect(cardOf(draft.id).status).toBe('open');
    const now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now + 31 * 60_000);
    await sync();
    expect([state(draft.id), cardOf(draft.id).status]).toEqual(['archived', 'done']);
  });

  it('keeps a draft whose note failed until a try goes through', async () => {
    say('m-wa', 'assistant', DANA);
    const [draft] = await start();
    sendMode('never');
    expect((await revise(draft.id, 'Shorter, please.', { clientRequestId: 'one' })).statusCode).toBe(502);
    say('m-done', 'assistant', DONE);
    await sync();
    expect([state(draft.id), cardOf(draft.id).status]).toEqual(['pending_review', 'open']);
  });

  it('takes a confirm and a change for a draft that a sync archived', async () => {
    say('m-wa', 'assistant', DANA);
    say('m-em', 'assistant', MAIL);
    await start();
    const [wa, em] = [draftBy('WhatsApp').id, draftBy('Email').id];
    say('m-done', 'assistant', DONE);
    await sync();
    expect([state(wa), state(em)]).toEqual(['archived', 'archived']);
    const { messageId } = (await confirm(wa)).json().laterActivity;
    expect((await confirm(wa, { sendAnyway: messageId })).statusCode).toBe(200);
    expect((await revise(em, 'Shorter, please.', { sendAnyway: messageId })).statusCode).toBe(200);
    expect(inT3()).toHaveLength(2);
    expect(state(wa)).toBe('approved');
    expect((await confirm(wa)).statusCode).toBe(409);
    expect((await revise(wa, 'Longer, please.')).statusCode).toBe(409);
    expect(inT3()).toHaveLength(2);
  });

  it('asks about later activity for a draft stored without its message, and sends when no message holds it', async () => {
    say('m-wa', 'assistant', DANA);
    const [draft] = await start();
    server.store.db.prepare('UPDATE comms_items SET source_message_id = NULL').run();
    say('m-hold', 'user', 'Wait, which venue?');
    expect((await confirm(draft.id)).json().laterActivity.reason).toBe('user');
    projection.prepare('DELETE FROM orchestration_v2_projection_messages WHERE message_id = ?').run(shaped('m-wa'));
    touch();
    expect((await confirm(draft.id)).statusCode).toBe(200);
    expect(inT3()).toHaveLength(1);
  });
});

describe('a draft and its Inbox card stay together', { timeout: 60_000 }, () => {
  it('closes the card with the draft, and keeps one that asks for more', async () => {
    say('m-wa', 'assistant', DANA);
    say('m-em', 'assistant', MAIL_AND_MENU);
    await start();
    const [wa, em] = [draftBy('WhatsApp').id, draftBy('Email').id];
    expect(cardOf(em).items).toHaveLength(2);
    for (const id of [wa, em]) expect((await act(id, { action: 'archive' })).statusCode).toBe(200);
    expect([cardOf(wa).status, cardOf(em).status]).toEqual(['done', 'open']);
    await sync();
    expect([state(wa), state(em)]).toEqual(['archived', 'archived']);
    // The card still names the draft, so a confirm on it reaches the archived draft.
    expect((await confirmOnCard(em)).statusCode).toBe(200);
    expect(state(em)).toBe('approved');
  });

  it.each<[string, (id: string) => ReturnType<typeof act>, string]>([
    ['confirmed', confirm, 'approved'],
    ['sent back', (id) => revise(id, 'Shorter, please.'), 'archived'],
  ])('keeps a card that asks for more when its draft was %s in Comms and the agent is done with that', async (_how, tell, now) => {
    say('m-em', 'assistant', MAIL_AND_MENU);
    const [draft] = await start();
    expect((await tell(draft.id)).statusCode).toBe(200);
    await sayNow('m-done', DONE);
    await sync();
    await sync();
    expect([state(draft.id), cardOf(draft.id).status]).toEqual([now, 'open']);
    const message = 'The second menu.';
    const { messageId } = (await onCard(draft.id, { message })).json().laterActivity;
    expect((await onCard(draft.id, { message, sendAnyway: messageId })).statusCode).toBe(200);
    expect([cardOf(draft.id).status, inT3().at(-1)]).toEqual(['done', expect.stringContaining(message)]);
  });

  it('closes a card whose other question was answered on it when its draft is confirmed in Comms', async () => {
    say('m-em', 'assistant', MAIL_AND_MENU);
    const [draft] = await start();
    const { id, askMessageId } = cardOf(draft.id);
    const picked = await post(`/api/cards/${encodeURIComponent(id)}/decide`, { expectedAskMessageId: askMessageId,
      decisions: [{ index: 1, choice: 'override', overrideText: 'The second menu.' }] });
    expect(picked.json()).toMatchObject({ ok: true, allResolved: false });
    expect((await confirm(draft.id)).statusCode).toBe(200);
    expect([cardOf(draft.id).status, state(draft.id)]).toEqual(['done', 'approved']);
  });

  it.each([
    ['1. Send both drafts to Dana Reyes 2. Pick the menu for the evening'],
    ['1. Is this all right for Dana Reyes? 2. Pick the menu for the evening'],
  ])('keeps a card with two drafts that asks for something else too: %s', async (asks) => {
    say('m-two', 'assistant', draftText('Dana Reyes', 'Email', 'Hello Dana, here is the plan.', asks)
      .replace('NEEDS YOU', '**Draft for Dana Reyes, WhatsApp**\n\nHi Dana, see the mail.\n\nNEEDS YOU'));
    await start();
    const [em, wa] = [draftBy('Email').id, draftBy('WhatsApp').id];
    for (const id of [em, wa]) expect((await confirm(id)).statusCode).toBe(200);
    await sync();
    expect([cardOf(em).status, state(em), state(wa)]).toEqual(['open', 'approved', 'approved']);
    expect((await onCard(em, { message: 'The second menu.' })).statusCode).toBe(200);
    expect(cardOf(em).status).toBe('done');
  });

  it.each([
    ['the draft and one other question wait', '1. Send the Email draft to Dana Reyes 2. Pick the menu for the evening', false],
    ['two questions wait beside a confirmed draft',
      '1. Send the Email draft to Dana Reyes 2. Pick the menu for the evening 3. Pick the room', true],
  ])('keeps a card open after one reply in words while %s', async (_name, asks, confirmed) => {
    say('m-em', 'assistant', draftText('Dana Reyes', 'Email', 'Hello Dana, here is the full plan for Friday.', asks));
    const [draft] = await start();
    if (confirmed) expect((await confirm(draft.id)).statusCode).toBe(200);
    expect((await onCard(draft.id, { message: 'The second menu.' })).statusCode).toBe(200);
    expect(cardOf(draft.id).status).toBe('open');
  });

  it('keeps a card that asks for the two drafts of its message until the second is confirmed too', async () => {
    say('m-two', 'assistant', draftText('Dana Reyes', 'Email', 'Hello Dana, here is the plan.',
      '1. Send the Email draft to Dana Reyes 2. Send the WhatsApp draft to Dana Reyes')
      .replace('NEEDS YOU', '**Draft for Dana Reyes, WhatsApp**\n\nHi Dana, see the mail.\n\nNEEDS YOU'));
    await start();
    const [em, wa] = [draftBy('Email').id, draftBy('WhatsApp').id];
    expect(cardOf(em).items).toHaveLength(2);
    expect((await confirm(em)).statusCode).toBe(200);
    await sync();
    expect([cardOf(em).status, state(em), state(wa)]).toEqual(['open', 'approved', 'pending_review']);
    expect((await confirm(wa)).statusCode).toBe(200);
    expect([cardOf(em).status, state(wa)]).toEqual(['done', 'approved']);
  });

  it.each(['done', 'hidden'])('archives the draft when its card is marked %s, and brings it back with the card', async (status) => {
    say('m-wa', 'assistant', DANA);
    const [draft] = await start();
    const card = `/api/cards/${encodeURIComponent(cardOf(draft.id).id)}/status`;
    expect((await post(card, { status })).statusCode).toBe(200);
    expect(state(draft.id)).toBe('archived');
    await sync();
    expect(state(draft.id)).toBe('archived');
    expect((await post(card, { status: 'open' })).statusCode).toBe(200);
    expect(state(draft.id)).toBe('pending_review');
    const later = new Date(Date.now() + 3_600_000).toISOString();
    expect((await post(card, { status: 'snoozed', snoozedUntil: later })).statusCode).toBe(200);
    expect(state(draft.id)).toBe('pending_review');
  });

  it('brings the draft back with its card when the rule that hid the card is turned off', async () => {
    say('m-wa', 'assistant', DANA);
    const [draft] = await start();
    // Versions before this one hid a card and made its rule in one step.
    await post(`/api/cards/${encodeURIComponent(cardOf(draft.id).id)}/status`, { status: 'hidden', note: 'suppressed_by_rule' });
    const { rule } = (await post('/api/rules', { ruleType: 'suppress', matchField: 'thread_id', matchValue: 'th-1' })).json();
    expect([state(draft.id), cardOf(draft.id).status]).toEqual(['archived', 'hidden']);
    const off = await server.app.inject({ method: 'PATCH', url: `/api/rules/${rule.id}`, payload: { active: false } });
    expect(off.statusCode).toBe(200);
    expect([state(draft.id), cardOf(draft.id).status]).toEqual(['pending_review', 'open']);
  });

  it('does the same for many cards at once and for Undo, and never reopens a confirmed draft', async () => {
    say('m-wa', 'assistant', DANA);
    say('m-em', 'assistant', MAIL);
    await start();
    const [wa, em] = [draftBy('WhatsApp').id, draftBy('Email').id];
    expect((await confirm(em)).statusCode).toBe(200);
    const ids = [wa, em].map((id) => cardOf(id).id);
    const done = await post('/api/cards/batch-status', { ids, status: 'done' });
    expect([state(wa), state(em)]).toEqual(['archived', 'approved']);
    const undo = await post('/api/cards/batch-restore', { entries: done.json().previousStates });
    expect(undo.statusCode).toBe(200);
    expect([state(wa), state(em)]).toEqual(['pending_review', 'approved']);
  });

  describe('and a newer draft with the same ask gets a card of its own', () => {
    const waits = async () => {
      await sync();
      await sync();
      return drafts().map((d) => [d.sourceMessageId, cardOf(d.id)?.status]);
    };

    it.each<[string, (id: string) => ReturnType<typeof act>]>([
      ['confirmed in Comms', async (id) => confirm(id, { sendAnyway: (await confirm(id)).json().laterActivity.messageId })],
      ['confirmed on its card', async (id) =>
        confirmOnCard(id, { sendAnyway: (await confirmOnCard(id)).json().laterActivity.messageId })],
      ['archived in Comms', (id) => act(id, { action: 'archive' })],
      ['marked done on its card', (id) => post(`/api/cards/${encodeURIComponent(cardOf(id).id)}/status`, { status: 'done' })],
    ])('when the older one is %s before a sync reads the newer', async (_how, close) => {
      say('m-1', 'assistant', DANA);
      const [first] = await start();
      say('m-2', 'assistant', NEWER);
      expect((await close(first.id)).statusCode).toBe(200);
      expect(await waits()).toEqual([[shaped('m-2'), 'open']]);
    });

    it.each(NOTES.filter(([name]) => name !== 'a change'))('when %s of the older one lost its answer before the newer was written', async (_name, send) => {
      say('m-1', 'assistant', DANA);
      const [first] = await start();
      const card = cardOf(first.id).id;
      const t3 = connect();
      t3.next = 'answer lost';
      expect((await send(first.id)).statusCode).toBe(504);
      const at = Date.now() + 5;
      say('m-2', 'assistant', NEWER, { at: new Date(at).toISOString() });
      await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(at));
      expect((await send(first.id, { confirmNotDelivered: true })).statusCode).toBe(200);
      expect(inT3()).toHaveLength(1);
      // Closed as of when the agent was told, so whatever it asked since then is new.
      expect(Date.parse(server.store.getCardById(card)!.resolvedAt!)).toBeLessThan(at);
      expect(await waits()).toEqual([[shaped('m-2'), 'open']]);
    });

    it.each<[string, (id: string) => ReturnType<typeof act>]>([
      ['confirmed', (id) => confirm(id)],
      ['archived', (id) => act(id, { action: 'archive' })],
    ])('but not once it was %s in Comms, when the snoozed card of the older one is marked done after that', async (_how, close) => {
      say('m-1', 'assistant', DANA);
      const [first] = await start();
      const { id } = cardOf(first.id);
      const mark = (payload: Record<string, unknown>) => post(`/api/cards/${encodeURIComponent(id)}/status`, payload);
      expect((await mark({ status: 'snoozed', snoozedUntil: new Date(Date.now() + 3_600_000).toISOString() })).statusCode).toBe(200);
      say('m-2', 'assistant', NEWER);
      await sync();
      expect((await close(drafts()[0].id)).statusCode).toBe(200);
      expect((await mark({ status: 'done' })).statusCode).toBe(200);
      expect(await waits()).toEqual([]);
      expect(server.store.getCardById(id)!.status).toBe('done');
    });
  });

  it('leaves an archived draft archived when only the snooze of its open card is undone', async () => {
    say('m-em', 'assistant', MAIL_AND_MENU);
    const [draft] = await start();
    expect((await act(draft.id, { action: 'archive' })).statusCode).toBe(200);
    const snoozed = await post('/api/cards/batch-status', {
      ids: [cardOf(draft.id).id], status: 'snoozed', snoozedUntil: new Date(Date.now() + 3_600_000).toISOString(),
    });
    expect((await post('/api/cards/batch-restore', { entries: snoozed.json().previousStates })).statusCode).toBe(200);
    expect([state(draft.id), cardOf(draft.id).status]).toEqual(['archived', 'open']);
  });
});

describe('a DONE that answers a note', { timeout: 60_000 }, () => {
  it('leaves the draft the operator has not answered, and its card', async () => {
    say('m-wa', 'assistant', DANA);
    say('m-em', 'assistant', MAIL);
    await start();
    const [wa, em] = [draftBy('WhatsApp').id, draftBy('Email').id];
    expect((await confirm(wa)).statusCode).toBe(200);
    say('m-running', 'assistant', 'Noting it.\n\nRUNNING\nNeeds operator: none\nDefault: none', { at: new Date().toISOString() });
    say('m-done', 'assistant', DONE, { at: new Date(Date.now() + 1000).toISOString() });
    await sync();
    await sync();
    expect([state(wa), state(em), cardOf(em).status]).toEqual(['approved', 'pending_review', 'open']);
    expect((await confirm(em)).json().laterActivity.reason).toBe('done');
  });

  it('leaves the older of two drafts with the same ask in Comms, where it can still be confirmed', async () => {
    say('m-dana', 'assistant', draftText('Dana Reyes', 'WhatsApp', 'Hi Dana, the venue is booked for Friday.', 'Send the draft'));
    say('m-lee', 'assistant', draftText('Lee Park', 'WhatsApp', 'Hi Lee, the venue is booked for Friday.', 'Send the draft'));
    await start();
    const [dana, lee] = ['Dana Reyes', 'Lee Park'].map((name) => drafts().find((d) => d.contact === name)!.id);
    // One ask is one card, and it shows the newer draft.
    expect((await confirmOnCard(lee)).statusCode).toBe(200);
    say('m-done', 'assistant', DONE, { at: new Date(Date.now() + 1000).toISOString() });
    await sync();
    await sync();
    expect([state(dana), state(lee), cardOf(dana)]).toEqual(['pending_review', 'approved', undefined]);
    const asked = await confirm(dana);
    expect((await confirm(dana, { sendAnyway: asked.json().laterActivity.messageId })).statusCode).toBe(200);
    expect(inT3().at(-1)).toContain('Hi Dana');
  });

  it('leaves it too when the note went over the connection after a try through the command, and its answer got lost', async () => {
    say('m-wa', 'assistant', DANA);
    say('m-em', 'assistant', MAIL);
    await start();
    const [wa, em] = [draftBy('WhatsApp').id, draftBy('Email').id];
    const t3 = connect();
    t3.there = false;
    sendMode('never');
    expect((await confirm(wa)).statusCode).toBe(502);
    Object.assign(t3, { there: true, next: 'answer lost' });
    expect((await confirm(wa, { confirmNotDelivered: true })).statusCode).toBe(504);
    expect(inT3()).toHaveLength(1);
    // The note is this server's own, not something the operator wrote after the other draft.
    expect((await check(em)).state).toBe('clear');
    say('m-done', 'assistant', DONE, { at: new Date(Date.now() + 1000).toISOString() });
    await sync();
    expect([state(em), cardOf(em).status]).toEqual(['pending_review', 'open']);
  });

  it('leaves it too when a second try through the command landed long after the first, and its answer got lost', async () => {
    say('m-wa', 'assistant', DANA);
    say('m-em', 'assistant', MAIL);
    await start();
    const [wa, em] = [draftBy('WhatsApp').id, draftBy('Email').id];
    sendMode('never');
    expect((await confirm(wa)).statusCode).toBe(502);
    server.store.db.prepare('UPDATE dispatched_replies SET created_at = ?').run(new Date(Date.now() - 15 * 60_000).toISOString());
    sendMode('lost');
    expect((await confirm(wa, { confirmNotDelivered: true })).statusCode).toBe(502);
    expect(inT3()).toHaveLength(1);
    say('m-done', 'assistant', DONE, { at: new Date(Date.now() + 1000).toISOString() });
    await sync();
    expect([state(em), cardOf(em).status]).toEqual(['pending_review', 'open']);
  });

  it('leaves it too when the agent writes more messages before the DONE than a sync reads at first', async () => {
    say('m-wa', 'assistant', DANA);
    say('m-em', 'assistant', MAIL);
    await start();
    const [wa, em] = [draftBy('WhatsApp').id, draftBy('Email').id];
    expect((await confirm(wa)).statusCode).toBe(200);
    const from = Date.now() + 1000;
    for (let i = 0; i < 70; i += 1) {
      say(`m-step-${i}`, 'assistant', `Step ${i} is finished.`, { at: new Date(from + i).toISOString() });
    }
    say('m-done', 'assistant', DONE, { at: new Date(from + 1000).toISOString() });
    await sync();
    await sync();
    expect([state(em), cardOf(em).status]).toEqual(['pending_review', 'open']);
  });

  it('leaves it too when the note is weeks old', async () => {
    say('m-wa', 'assistant', DANA);
    say('m-em', 'assistant', MAIL);
    await start();
    const [wa, em] = [draftBy('WhatsApp').id, draftBy('Email').id];
    expect((await confirm(wa)).statusCode).toBe(200);
    server.store.db.prepare('UPDATE dispatched_replies SET created_at = ?').run(new Date(Date.now() - 20 * 86_400_000).toISOString());
    say('m-done', 'assistant', DONE, { at: new Date(Date.now() + 1000).toISOString() });
    await sync();
    expect([state(em), cardOf(em).status]).toEqual(['pending_review', 'open']);
  });

  it('never takes a note that is weeks old for an answer to something else that waits', async () => {
    say('m-ask', 'assistant', 'Two menus fit the budget.\n\nNEEDS YOU\nNeeds operator: Pick the menu for Friday\nDefault: Menu A');
    say('m-wa', 'assistant', DANA.split('\n\nNEEDS YOU')[0]);
    const [draft] = await start();
    connect();
    expect((await confirm(draft.id)).statusCode).toBe(200);
    await sync();
    const waiting = () => server.store.listCards('open').map((c) => c.summary);
    expect(waiting()).toEqual(['Pick the menu for Friday']);
    server.store.db.prepare('UPDATE dispatched_replies SET created_at = ?').run(new Date(Date.now() - 20 * 86_400_000).toISOString());
    say('m-step', 'assistant', 'The tables are ordered.', { at: new Date(Date.now() + 1000).toISOString() });
    await sync();
    expect(waiting()).toEqual(['Pick the menu for Friday']);
  });

  it('leaves it too when a sync that began before the note reads the DONE', async () => {
    say('m-both', 'assistant', `${DANA.split('\n\nNEEDS YOU')[0]}\n\n${MAIL}`);
    await start();
    const [wa, em] = [draftBy('WhatsApp').id, draftBy('Email').id];
    fs.writeFileSync(file('t3.cjs'), fixtureCli(true), { mode: 0o700 });
    fs.writeFileSync(file('hold'), '');
    const reading = sync();
    await vi.waitFor(() => expect(fs.existsSync(file('held'))).toBe(true), { timeout: 20_000 });
    expect((await confirm(em)).statusCode).toBe(200);
    say('m-done', 'assistant', DONE, { at: new Date(Date.now() + 1000).toISOString() });
    fs.rmSync(file('hold'));
    await reading;
    expect([state(wa), state(em)]).toEqual(['pending_review', 'approved']);
    await sync();
    expect([state(wa), cardOf(wa).status]).toEqual(['pending_review', 'open']);
  });

  it('finishes a draft that was sent back, once the agent says DONE to the confirm of its new version', async () => {
    say('m-1', 'assistant', DANA);
    const [first] = await start();
    expect((await revise(first.id, 'Say confirmed.')).statusCode).toBe(200);
    const now = () => new Date(Date.now() + 1000).toISOString();
    say('m-2', 'assistant', draftText('Dana Reyes', 'WhatsApp', 'Hi Dana, the venue is confirmed for Friday.', 'Send the new version'), { at: now() });
    await sync();
    const second = drafts().find((d) => d.sourceMessageId === shaped('m-2'))!;
    expect((await confirm(second.id)).statusCode).toBe(200);
    say('m-done', 'assistant', DONE, { at: now() });
    await sync();
    expect(drafts()).toEqual([]);
    expect(server.store.listCards('open')).toEqual([]);
  });

  it.each([
    ['takes its card along', DANA, []],
    ['leaves its card open for what else that asks', DANA.replace('Send the WhatsApp draft to Dana Reyes', '1. Send the draft 2. Pick the menu'), ['open']],
    ['leaves its card open when that asks for something else', DANA.replace('Send the WhatsApp draft to Dana Reyes', 'Pick the menu'), ['open']],
  ])('%s when the new version of a draft that was sent back comes without a question', async (_what, first, left) => {
    say('m-1', 'assistant', first);
    const [draft] = await start();
    expect((await revise(draft.id, 'Say confirmed.')).statusCode).toBe(200);
    say('m-2', 'assistant', '**Draft for Dana Reyes, WhatsApp**\n\nHi Dana, the venue is confirmed for Friday.', { at: new Date(Date.now() + 1000).toISOString() });
    for (const _again of [1, 2]) {
      await sync();
      expect(drafts().map((d) => d.fullText)).toEqual(['Hi Dana, the venue is confirmed for Friday.']);
      expect(server.store.listCards('open').map((c) => c.status)).toEqual(left);
    }
  });

  it.each([
    ['with the same ask', NEWER],
    ['that tells to discard it', `Discard the previous draft.\n\n${draftText('Dana Reyes', 'WhatsApp', 'Hi Dana, Friday is on.', 'Send the new version')}`],
  ])('does not bring back the older version of the draft it finishes, when a newer one %s came before a sync', async (_how, newer) => {
    say('m-1', 'assistant', DANA);
    say('m-2', 'assistant', newer);
    const [draft] = await start();
    expect((await confirm(draft.id)).statusCode).toBe(200);
    await sayNow('m-done', DONE);
    await sync();
    expect(drafts()).toEqual([]);
  });

  it.each([[''], [' and a message in T3 asked for the newer one']])(
    'closes an older version once the time to answer about it is over%s', async (typed) => {
      say('m-1', 'assistant', DANA);
      const [older] = await start();
      if (typed) say('m-typed', 'user', 'Make it Friday and Saturday.');
      say('m-2', 'assistant', NEWER);
      expect((await confirm(older.id)).statusCode).toBe(409);
      await sync();
      const newer = drafts().find((d) => d.id !== older.id)!;
      expect((await confirm(newer.id)).statusCode).toBe(200);
      await sayNow('m-done', DONE);
      await sync();
      expect([state(older.id), state(newer.id)]).toEqual(['pending_review', 'approved']);
      const now = Date.now();
      vi.spyOn(Date, 'now').mockImplementation(() => now + 31 * 60_000);
      await sync();
      expect([state(older.id), state(newer.id)]).toEqual(['archived', 'approved']);
    });

  it('leaves an older draft with another ask that waits, also when its message is not read any more', async () => {
    say('m-1', 'assistant', DANA);
    say('m-2', 'assistant', draftText('Dana Reyes', 'WhatsApp', 'Hi Dana, can you bring the keys?', 'Send the second message'));
    await start();
    const [keys, venue] = ['m-2', 'm-1'].map((id) => drafts().find((d) => d.sourceMessageId === shaped(id))!.id);
    expect((await confirm(keys)).statusCode).toBe(200);
    await sayNow('m-done', DONE);
    await sync();
    projection.prepare('DELETE FROM orchestration_v2_projection_messages WHERE message_id = ?').run(shaped('m-1'));
    touch();
    await sync();
    expect([state(venue), state(keys)]).toEqual(['pending_review', 'approved']);
  });

  it('finishes a draft that was answered in other words on its card, once a version with another ask is confirmed', async () => {
    say('m-1', 'assistant', DANA);
    const [first] = await start();
    expect((await onCard(first.id, { message: 'Make it shorter.' })).statusCode).toBe(200);
    await sayNow('m-2', draftText('Dana Reyes', 'WhatsApp', 'Hi Dana, Friday is on.', 'Send the shorter version'));
    await sync();
    // Both can be sent until the agent is done.
    expect(drafts()).toHaveLength(2);
    expect((await confirm(drafts().find((d) => d.id !== first.id)!.id)).statusCode).toBe(200);
    await sayNow('m-done', DONE);
    await sync();
    expect(drafts()).toEqual([]);
  });

  it.each<[string, (card: string) => void]>([
    ['its card shows a draft for someone else', (card) => expect(cardOf(draftBy('Slack').id).id).toBe(card)],
    ['that was weeks ago and its card is gone', (card) => {
      server.store.db.prepare('UPDATE dispatched_replies SET created_at = ?').run(new Date(Date.now() - 40 * 86_400_000).toISOString());
      server.store.db.prepare('DELETE FROM cards WHERE id = ?').run(card);
    }],
  ])('finishes it too when %s by then', async (_what, later) => {
    const ask = 'Send the draft';
    say('m-1', 'assistant', draftText('Dana Reyes', 'WhatsApp', 'Hi Dana, the venue is booked for Friday.', ask));
    const [first] = await start();
    const card = cardOf(first.id).id;
    expect((await onCard(first.id, { message: 'No need, we spoke on the phone.' })).statusCode).toBe(200);
    await sayNow('m-2', draftText('Lee Park', 'Slack', 'Hi Lee, can you bring the keys?', ask));
    await sync();
    later(card);
    const second = draftBy('Slack').id;
    expect((await confirm(second)).statusCode).toBe(200);
    await sayNow('m-done', DONE);
    await sync();
    expect([state(first.id), state(second)]).toEqual(['archived', 'approved']);
  });

  it.each<[string, (card: { id: string; askMessageId?: string | null }) => ReturnType<typeof post>]>([
    ['in other words', (card) => post(`/api/cards/${encodeURIComponent(card.id)}/reply`, { message: 'Make it shorter.' })],
    ['with a choice of its own', (card) => post(`/api/cards/${encodeURIComponent(card.id)}/decide`, {
      decisions: [{ index: 0, choice: 'override', overrideText: 'Make it shorter.' }], expectedAskMessageId: card.askMessageId,
    })],
  ])('finishes one answered %s too when a newer version closed its card while the answer went out', async (_how, answerCard) => {
    say('m-1', 'assistant', DANA);
    const [first] = await start();
    const { localReply } = server.environments;
    vi.spyOn(server.environments, 'localReply').mockImplementationOnce(async (...answer) => {
      await sayNow('m-2', draftText('Dana Reyes', 'WhatsApp', 'Hi Dana, Friday is on.', 'Send the new version'));
      await sync();
      return localReply(...answer);
    });
    const answer = await answerCard(cardOf(first.id));
    expect(answer.json()).toMatchObject({ ok: true, askSuperseded: true });
    const second = drafts().find((d) => d.id !== first.id)!.id;
    expect((await confirm(second)).statusCode).toBe(200);
    await sayNow('m-done', DONE);
    await sync();
    expect([state(first.id), state(second)]).toEqual(['archived', 'approved']);
  });

  it('finishes it at the DONE, also when only a second try learned that the answer arrived', async () => {
    say('m-wa', 'assistant', DANA);
    say('m-em', 'assistant', MAIL);
    await start();
    const [wa, em] = [draftBy('WhatsApp').id, draftBy('Email').id];
    const t3 = connect();
    const words = { message: 'Leave this one, I will call.', clientRequestId: 'press-1' };
    t3.next = 'answer lost';
    expect((await onCard(wa, words)).statusCode).toBe(503);
    vi.spyOn(server.environments, 'holds').mockResolvedValue(true);
    expect((await onCard(wa, words)).statusCode).toBe(200);
    expect(inT3()).toHaveLength(1);
    await sayNow('m-done', DONE);
    await sync();
    expect([state(wa), state(em), cardOf(em).status]).toEqual(['archived', 'pending_review', 'open']);
  });

  it.each([[''], [', also while a sync that knew the answer reads the DONE']])('keeps a draft whose card was opened again by hand%s', async (during) => {
    say('m-wa', 'assistant', DANA);
    say('m-em', 'assistant', MAIL);
    await start();
    const [wa, em] = [draftBy('WhatsApp').id, draftBy('Email').id];
    expect((await onCard(wa, { message: 'Leave this one, I will call.' })).statusCode).toBe(200);
    expect((await confirm(em)).statusCode).toBe(200);
    if (during) {
      fs.writeFileSync(file('t3.cjs'), fixtureCli(true), { mode: 0o700 });
      fs.writeFileSync(file('hold'), '');
    }
    await sayNow('m-done', DONE);
    const reading = during ? sync() : null;
    if (reading) await vi.waitFor(() => expect(fs.existsSync(file('held'))).toBe(true), { timeout: 20_000 });
    expect((await post(`/api/cards/${encodeURIComponent(cardOf(wa).id)}/status`, { status: 'open' })).statusCode).toBe(200);
    fs.rmSync(file('hold'), { force: true });
    await reading;
    expect([state(wa), cardOf(wa).status]).toEqual(['pending_review', 'open']);
    await sync();
    expect([state(wa), cardOf(wa).status]).toEqual(['pending_review', 'open']);
  });

  it('finishes the drafts that were answered in other words on their cards while another waits', async () => {
    say('m-wa', 'assistant', DANA);
    say('m-em', 'assistant', MAIL);
    say('m-lee', 'assistant', draftText('Lee Park', 'Slack', 'Hi Lee, can you bring the keys?'));
    await start();
    const [wa, em, lee] = ['WhatsApp', 'Email', 'Slack'].map((channel) => draftBy(channel).id);
    for (const id of [wa, em]) expect((await onCard(id, { message: 'Leave this one, I will call.' })).statusCode).toBe(200);
    // Each of these names its ask, so a DONE after them says nothing about the thread.
    for (const text of inT3()) expect(text).toContain('[Re: ');
    await sayNow('m-done', DONE);
    await sync();
    expect([state(wa), state(em), state(lee), cardOf(lee).status]).toEqual(['archived', 'archived', 'pending_review', 'open']);
  });

  it.each<[string, (card: { id: string; askMessageId?: string | null }) => ReturnType<typeof post>]>([
    ['a question back', (card) => post(`/api/cards/${encodeURIComponent(card.id)}/reply`, { message: 'Which Friday do you mean?' })],
    ['a choice for its other item', (card) => post(`/api/cards/${encodeURIComponent(card.id)}/decide`, {
      decisions: [{ index: 1, choice: 'override', overrideText: 'Menu B' }], expectedAskMessageId: card.askMessageId,
    })],
  ])('leaves a draft whose card stayed open after %s', async (_what, answer) => {
    say('m-em', 'assistant', MAIL_AND_MENU);
    say('m-wa', 'assistant', DANA);
    await start();
    const [wa, em] = [draftBy('WhatsApp').id, draftBy('Email').id];
    expect((await answer(cardOf(em))).statusCode).toBe(200);
    expect((await confirm(wa)).statusCode).toBe(200);
    await sayNow('m-done', DONE);
    await sync();
    expect([state(wa), state(em), cardOf(em).status]).toEqual(['approved', 'pending_review', 'open']);
  });

  it('leaves a draft whose card was about a failure that the same message reports', async () => {
    say('m-wa', 'assistant', `${DANA.split('\n\nNEEDS YOU')[0]}\n\nFAILED\nNeeds operator: Start the import again\nDefault: Leave it`);
    say('m-em', 'assistant', MAIL);
    await start();
    const [wa, em] = [draftBy('WhatsApp').id, draftBy('Email').id];
    expect(cardOf(wa).kind).toBe('failed_run');
    expect((await onCard(wa, { message: 'Start it now.' })).statusCode).toBe(200);
    expect((await confirm(em)).statusCode).toBe(200);
    await sayNow('m-done', DONE);
    await sync();
    expect([state(wa), state(em)]).toEqual(['pending_review', 'approved']);
  });

  it('still closes everything when it answers any other message', async () => {
    say('m-wa', 'assistant', DANA);
    say('m-em', 'assistant', MAIL);
    await start();
    expect((await confirm(draftBy('WhatsApp').id)).statusCode).toBe(200);
    say('m-stop', 'user', 'Stop here, I will do the rest myself.', { at: new Date(Date.now() + 1000).toISOString() });
    say('m-done', 'assistant', DONE, { at: new Date(Date.now() + 2000).toISOString() });
    await sync();
    expect(drafts()).toEqual([]);
    expect(server.store.listCards('open')).toEqual([]);
  });
});

describe('a draft is read once the agent has finished writing it', { timeout: 60_000 }, () => {
  it('waits for the end of the message, so no first half stays behind', async () => {
    say('m-wa', 'assistant', '**Draft for Dana Reyes, WhatsApp**\n\nHi Dana, the ven', { writing: true });
    expect(await start()).toEqual([]);
    say('m-wa', 'assistant', DANA);
    await sync();
    expect(drafts('pending_review').concat(drafts('archived')).map((d) => d.fullText)).toEqual(['Hi Dana, the venue is booked for Friday.']);
  });

  it('keeps a draft that was finished after the message of the person came, and not one they answered', async () => {
    say('m-old', 'assistant', MAIL);
    const startedAt = tick();
    say('m-other', 'user', 'I called Dana about the menu.');
    say('m-wa', 'assistant', DANA, { at: startedAt, finishedAt: tick() });
    expect((await start()).map((d) => d.channel)).toEqual(['WhatsApp']);
  });
});

describe('a draft ends where the agent closes its message', { timeout: 60_000 }, () => {
  const WORDS = 'Hi Dana, the venue is booked for Friday.';
  const HEAD = '**Draft for Dana Reyes, WhatsApp**\n\n';
  const ASKS = 'Needs operator: none\nDefault: none';

  it.each(['RUNNING', 'FAILED'])('gives the person the draft alone after %s, and the message whole', async (word) => {
    const text = `${HEAD}${WORDS}\n\n${word}\nNeeds operator: look at the export\nDefault: none`;
    say('m-wa', 'assistant', text);
    const [draft] = await start();
    expect([draft.fullText, draft.preview]).toEqual([WORDS, WORDS]);
    if (word === 'FAILED') expect(cardOf(draft.id)).toMatchObject({ body: text, metadata: { draftBody: WORDS } });
    const timeline = await server.app.inject('/api/threads/th-1/messages');
    expect(timeline.body).toContain(JSON.stringify(text).slice(1, -1));
    expect((await confirm(draft.id)).statusCode).toBe(200);
    expect(inT3()).toEqual([`Sent message to Dana Reyes. ${WHICH}`]);
  });

  it.each([
    ['the usual lines', `FAILED\n${ASKS}`, WORDS], ['a sentence of its own', 'FAILED\nI look again at 15:00.', null],
  ])('keeps the drafts an older version stored with %s', async (_name, closing, cleaned) => {
    const long = `${WORDS}\n\n${closing}`;
    say('m-wa', 'assistant', `${HEAD}${long}`);
    const dbPath = file('inbox.db');
    const [draft] = await start(dbPath);
    // The older version made the ID from these words, and stored them.
    expect(draft.id).toBe(`draft_${createHash('sha1').update(`th-1|draft|dana reyes|whatsapp|${shaped('m-wa')}|${long}`).digest('hex').slice(0, 20)}`);
    const older = () => {
      server.store.db.prepare('UPDATE comms_items SET full_text = ?, preview = ? WHERE id = ?').run(long, long, draft.id);
      server.store.db.prepare("UPDATE cards SET metadata_json = json_set(metadata_json, '$.draftBody', ?)").run(long);
    };
    const restart = async () => { await server.app.close(); await start(dbPath); };
    // One that was closed by hand stays closed when the sync reads its message again.
    server.store.updateCommsState(draft.id, 'archived');
    older();
    await restart();
    expect(server.store.getCommsById(draft.id)).toMatchObject({ state: 'archived', fullText: WORDS });
    // One that waits, in a thread that went on, is not read again. It can still be confirmed.
    server.store.updateCommsState(draft.id, 'pending_review');
    say('m-other', 'user', 'I called Dana about the menu.');
    older();
    await restart();
    expect(server.store.getCommsById(draft.id)).toMatchObject({ state: 'pending_review', fullText: cleaned ?? long });
    expect(cardOf(draft.id).metadata.draftBody).toBe(cleaned ?? long);
    expect((await confirm(draft.id, { sendAnyway: shaped('m-other') })).statusCode).toBe(200);
    expect(inT3()[0]).toContain(WHICH.slice(0, -2));
  });
});

describe('what the screens call', { timeout: 60_000 }, () => {
  it('answers the check of a confirm without sending anything', async () => {
    say('m-wa', 'assistant', DANA);
    const [draft] = await start();
    expect(await check(draft.id)).toEqual({ status: 200, state: 'clear', laterActivity: null });
    say('m-hold', 'user', 'Wait, which venue?');
    expect(await check(draft.id)).toMatchObject({
      status: 200, state: 'later', laterActivity: { reason: 'user', messageId: shaped('m-hold'), excerpt: 'Wait, which venue?' },
    });
    fs.writeFileSync(file('fail-reads'), '');
    expect(await check(draft.id)).toEqual({ status: 200, state: 'unknown', laterActivity: null });
    fs.rmSync(file('fail-reads'));
    expect(sends()).toEqual([]);
    expect((await confirm(draft.id, { sendAnyway: shaped('m-hold') })).statusCode).toBe(200);
    expect(await check(draft.id)).toEqual({ status: 200, state: 'sent', laterActivity: null });
    expect((await check('no-such-draft')).status).toBe(404);
  });

  it('does not call a draft clear while a confirm through the command may still arrive', async () => {
    say('m-wa', 'assistant', DANA);
    const [draft] = await start();
    sendMode('never');
    expect((await confirm(draft.id)).statusCode).toBe(502);
    expect(await check(draft.id)).toEqual({ status: 200, state: 'unknown', laterActivity: null });
  });

  it('answers sent for a confirm that landed without an answer, gone for a deleted draft and 403 for a private thread', async () => {
    say('m-wa', 'assistant', DANA);
    say('m-em', 'assistant', MAIL);
    await start();
    sendMode('lost');
    expect((await confirm(draftBy('WhatsApp').id)).statusCode).toBe(502);
    expect((await check(draftBy('WhatsApp').id)).state).toBe('sent');
    projection.prepare('DELETE FROM orchestration_v2_projection_messages WHERE message_id = ?').run(shaped('m-em'));
    touch();
    expect((await check(draftBy('Email').id)).state).toBe('gone');
    projection.prepare("UPDATE orchestration_v2_projection_threads SET title = 'Private'").run();
    touch();
    expect((await check(draftBy('Email').id)).status).toBe(403);
  });

  it('takes the IDs that T3 really makes', async () => {
    say('m-wa', 'assistant', DANA);
    const [draft] = await start();
    // Too long an ID was turned away as a bad request. Now it is only the wrong one.
    expect((await confirm(draft.id, { expectedEventId: t3Id('other', 574) })).statusCode).toBe(409);
    expect((await confirmOnCard(draft.id, { expectedAskMessageId: t3Id('other', 574) })).statusCode).toBe(409);
    expect((await confirm(draft.id, { expectedEventId: draft.sourceMessageId })).statusCode).toBe(200);
  });
});
