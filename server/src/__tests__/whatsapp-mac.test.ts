import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FULL_DISK_ACCESS_SETTINGS_URL, type FullDiskAccessHelp } from '@dusk/shared/whatsapp';
import { createWhatsAppMacAdapter, defaultWhatsAppMacPaths, type WhatsAppMacOptions, type WhatsAppMacPaths } from '../adapters/whatsapp-mac.js';
import { firstLookOfStoredItem, classifyStoredCommsItem } from '../collectors/comms.js';
import { loadConfig } from '../config.js';
import { hasUnreadVoiceNote } from '../comms/first-look.js';
import { packTurnQuestions } from '../comms/turn-question.js';
import { checkTurnAnswer } from '../comms/turn-reading.js';
import * as llm from '../services/automation-llm.js';
import { commsEventKey, Store } from '../db.js';
import { createApp } from '../index.js';
import type { CommsItem, RuntimeConfig } from '../types.js';
import { WhatsAppIntake } from '../whatsapp/intake.js';

/**
 * Every database here is a synthetic fixture built from the schema public write-ups describe for
 * the WhatsApp desktop app's `ChatStorage.sqlite`. No real WhatsApp database is read.
 */

const CORE_DATA_EPOCH_S = 978_307_200;
const coreData = (ms: number) => ms / 1000 - CORE_DATA_EPOCH_S;
const NOW = Date.parse('2026-12-20T12:00:00Z');
const minutesAgo = (minutes: number) => coreData(NOW - minutes * 60_000);

const PERSON = '15550001111@s.whatsapp.net';
const OTHER = '15550002222@s.whatsapp.net';
const GROUP = '120363000000000001@g.us';
const OLD = '15550003333@s.whatsapp.net';
const HIDDEN = '15550004444@s.whatsapp.net';

const OPTIONAL = new Set(['ZARCHIVED', 'ZHIDDEN', 'ZREMOVED', 'ZMESSAGETYPE', 'ZGROUPMEMBER', 'ZSTANZAID']);

let dir: string;
let paths: WhatsAppMacPaths;

interface FixtureOptions {
  dropColumns?: { table: string; column: string }[];
  withoutOptional?: boolean;
}

function buildFixture(options: FixtureOptions = {}): void {
  fs.mkdirSync(path.dirname(paths.dbPath), { recursive: true });
  const db = new DatabaseSync(paths.dbPath);
  db.exec('PRAGMA journal_mode = WAL');
  const drop = (table: string, column: string) =>
    options.dropColumns?.some((d) => d.table === table && d.column === column) ?? false;
  const cols = (table: string, list: [string, string][]) =>
    list.filter(([name]) => !drop(table, name)).map(([name, type]) => `${name} ${type}`).join(', ');
  const optional = !options.withoutOptional;
  db.exec(`CREATE TABLE ZWACHATSESSION (${cols('ZWACHATSESSION', [
    ['Z_PK', 'INTEGER PRIMARY KEY'], ['ZCONTACTJID', 'VARCHAR'], ['ZPARTNERNAME', 'VARCHAR'],
    ['ZLASTMESSAGEDATE', 'TIMESTAMP'], ['ZSESSIONTYPE', 'INTEGER'],
    ...(optional ? [['ZARCHIVED', 'INTEGER'], ['ZHIDDEN', 'INTEGER'], ['ZREMOVED', 'INTEGER']] as [string, string][] : []),
  ])})`);
  db.exec(`CREATE TABLE ZWAMESSAGE (${cols('ZWAMESSAGE', [
    ['Z_PK', 'INTEGER PRIMARY KEY'], ['ZCHATSESSION', 'INTEGER'], ['ZISFROMME', 'INTEGER'], ['ZTEXT', 'VARCHAR'],
    ['ZMESSAGEDATE', 'TIMESTAMP'],
    ...(optional ? [['ZMESSAGETYPE', 'INTEGER'], ['ZGROUPMEMBER', 'INTEGER'], ['ZSTANZAID', 'VARCHAR']] as [string, string][] : []),
  ])})`);
  if (optional) {
    db.exec('CREATE TABLE ZWAMESSAGEINFO (Z_PK INTEGER PRIMARY KEY, ZMESSAGE INTEGER, ZRECEIPTINFO BLOB)');
    db.exec('CREATE TABLE ZWAGROUPMEMBER (Z_PK INTEGER PRIMARY KEY, ZMEMBERJID VARCHAR, ZCONTACTNAME VARCHAR, ZFIRSTNAME VARCHAR)');
    db.exec('CREATE TABLE ZWAPROFILEPUSHNAME (Z_PK INTEGER PRIMARY KEY, ZJID VARCHAR, ZPUSHNAME VARCHAR)');
    db.exec(`INSERT INTO ZWAGROUPMEMBER VALUES (1, '15550005555@s.whatsapp.net', 'Sam Saved', 'Sam'),
      (2, '15550006666@s.whatsapp.net', NULL, NULL), (3, '15550007777@s.whatsapp.net', NULL, NULL)`);
    db.exec(`INSERT INTO ZWAPROFILEPUSHNAME VALUES (1, '15550006666@s.whatsapp.net', 'Pushy')`);
  }
  const insert = (table: string, columns: string[], rows: unknown[][]) => {
    const keep = columns.map((name, i) => [name, i] as const)
      .filter(([name]) => !drop(table, name) && (optional || !OPTIONAL.has(name)));
    const statement = db.prepare(
      `INSERT INTO ${table} (${keep.map(([name]) => name).join(', ')}) VALUES (${keep.map(() => '?').join(', ')})`
    );
    for (const row of rows) statement.run(...(keep.map(([, i]) => row[i]) as (string | number | null)[]));
  };
  insert('ZWACHATSESSION',
    ['Z_PK', 'ZCONTACTJID', 'ZPARTNERNAME', 'ZLASTMESSAGEDATE', 'ZSESSIONTYPE', 'ZARCHIVED', 'ZHIDDEN', 'ZREMOVED'], [
      [1, PERSON, 'Alex Example', minutesAgo(5), 0, 0, 0, 0],
      [2, OTHER, null, minutesAgo(30), 0, 1, 0, 0],
      [3, GROUP, 'Launch crew', minutesAgo(10), 1, 0, 0, 0],
      [4, 'status@broadcast', 'Status', minutesAgo(1), 3, 0, 0, 0],
      [5, OLD, 'Old Friend', coreData(NOW - 30 * 24 * 3600_000), 0, 0, 0, 0],
      [6, HIDDEN, 'Hidden', minutesAgo(2), 0, 0, 1, 0],
      [7, '1234@broadcast', 'List', minutesAgo(3), 2, 0, 0, 0],
    ]);
  insert('ZWAMESSAGE',
    ['Z_PK', 'ZCHATSESSION', 'ZISFROMME', 'ZTEXT', 'ZMESSAGEDATE', 'ZMESSAGETYPE', 'ZGROUPMEMBER', 'ZSTANZAID'], [
      [1, 1, 1, 'Morning, sending the deck today', minutesAgo(60), 0, null, 'S1'],
      [2, 1, 0, 'Great. Can you confirm the price by Friday?', minutesAgo(5), 0, null, 'S2'],
      [3, 2, 0, 'Thanks for the call', minutesAgo(40), 0, null, 'S3'],
      [4, 2, 1, 'Anytime, talk soon', minutesAgo(30), 0, null, 'S4'],
      [5, 3, 0, 'Who has the keys?', minutesAgo(20), 0, 1, 'S5'],
      [6, 3, 0, null, minutesAgo(15), 1, 2, 'S6'],
      [7, 3, 0, 'Sam joined', minutesAgo(14), 6, null, 'S7'],
      [8, 3, 0, 'Can someone answer?', minutesAgo(10), 0, 3, 'S8'],
      [9, 4, 0, 'Status update', minutesAgo(1), 0, null, 'S9'],
      [10, 5, 0, 'Long ago', coreData(NOW - 30 * 24 * 3600_000), 0, null, 'S10'],
      [11, 6, 0, 'Hidden chat', minutesAgo(2), 0, null, 'S11'],
    ]);
  db.close();
}

interface OddRows {
  /** Number of the row, ID of the chat, date of its last message. */
  chats?: [number | bigint, string, number | bigint | string][];
  /** Number of the row, number of its chat, text, date, 1 for one of the person's own. */
  messages?: [number | bigint, number | bigint, string, number | bigint | string, 1?][];
}

/** Rows that WhatsApp would not write, stored as they are. */
function addOddRows({ chats = [], messages = [] }: OddRows): void {
  const db = new DatabaseSync(paths.dbPath);
  const chat = db.prepare("INSERT INTO ZWACHATSESSION (Z_PK, ZCONTACTJID, ZPARTNERNAME, ZLASTMESSAGEDATE, ZSESSIONTYPE) VALUES (?, ?, 'Riley Example', ?, 0)");
  const message = db.prepare('INSERT INTO ZWAMESSAGE (Z_PK, ZCHATSESSION, ZTEXT, ZMESSAGEDATE, ZISFROMME) VALUES (?, ?, ?, ?, ?)');
  // `run` gives back the number of the new row, and Node.js 26 throws when JavaScript cannot hold it as a number.
  for (const insert of [chat, message]) insert.setReadBigInts(true);
  for (const row of chats) chat.run(...row);
  for (const [pk, session, text, date, own = 0] of messages) message.run(pk, session, text, date, own);
  db.close();
}

const adapter = (options: WhatsAppMacOptions = {}) => createWhatsAppMacAdapter({ platform: 'darwin', paths, ...options });

const TERMINAL: FullDiskAccessHelp = {
  name: 'Terminal', path: '/System/Applications/Utilities/Terminal.app', kind: 'app',
  settingsUrl: FULL_DISK_ACCESS_SETTINGS_URL, confirms: false, unlisted: false,
};
const macos = { fullDiskAccess: async () => TERMINAL };

function makeConfig(): RuntimeConfig {
  return {
    ...loadConfig(dir, {}, 'linux'),
    vaultDir: '', t3HistoryBin: path.join(dir, 'no-t3-history'), t3CliBin: path.join(dir, 'no-t3'),
    wattsonDir: path.join(dir, 'no-kit'), t3WatchEntry: path.join(dir, 'no-watch.js'),
    linearEnvFile: path.join(dir, 'no-linear.env'), planeEnvFile: path.join(dir, 'no-plane.env'),
    t3DataDir: path.join(dir, 'no-t3-data'),
  };
}

const sha = (file: string) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'whatsapp-mac-'));
  paths = {
    dbPath: path.join(dir, 'Library', 'Group Containers', 'group.net.whatsapp.WhatsApp.shared', 'ChatStorage.sqlite'),
    settingsPath: path.join(dir, 'settings.plist'),
    appPaths: [path.join(dir, 'Applications', 'WhatsApp.app')],
  };
  for (const name of ['T3_DATA_DIR', 'T3CODE_HOME', 'T3_CLI_BIN', 'COMMAND_INBOX_CONFIG']) vi.stubEnv(name, undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  try {
    fs.chmodSync(paths.dbPath, 0o600);
  } catch {
    // No fixture.
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('WhatsApp desktop reader', () => {
  it('lists people and groups, newest first, without Status, broadcast lists or hidden chats', async () => {
    buildFixture();
    const result = await adapter().listChats();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.map((chat) => chat.id)).toEqual([PERSON, GROUP, OTHER, OLD]);
    expect(result.value[0]).toMatchObject({ name: 'Alex Example', kind: 'person', archived: false });
    expect(result.value[1]).toMatchObject({ name: 'Launch crew', kind: 'group' });
    // A chat with no name shows its number; archived chats are listed and marked.
    expect(result.value[2]).toMatchObject({ name: '+15550002222', archived: true });
    expect(result.value[0].lastMessageAt).toBe(new Date(NOW - 5 * 60_000).toISOString());
  });

  it('reads the chosen chats in the window, with group senders and media labels', async () => {
    buildFixture();
    const result = await adapter().readConversations([PERSON, GROUP, OLD], NOW - 7 * 24 * 3600_000, 40);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.map((c) => c.chat.id)).toEqual([PERSON, GROUP]);
    const [person, group] = result.value;
    expect(person.messages.map((m) => [m.sender, m.fromMe, m.text])).toEqual([
      ['You', true, 'Morning, sending the deck today'],
      ['Alex Example', false, 'Great. Can you confirm the price by Friday?'],
    ]);
    expect(person.messages[1].id).toBe('wa:S2');
    // Saved name, then the name they gave themselves, then number; group events are skipped.
    expect(group.messages.map((m) => [m.sender, m.text])).toEqual([
      ['Sam Saved', 'Who has the keys?'],
      ['~Pushy', '[Photo]'],
      ['+15550007777', 'Can someone answer?'],
    ]);
  });

  it('keeps only the newest messages of a chat', async () => {
    buildFixture();
    const result = await adapter().readConversations([PERSON], NOW - 7 * 24 * 3600_000, 1);
    expect(result.ok && result.value[0].messages.map((m) => m.text)).toEqual(['Great. Can you confirm the price by Friday?']);
  });

  it('keeps a recent chat\'s older messages, so a sliding window does not change it', async () => {
    buildFixture();
    const db = new DatabaseSync(paths.dbPath);
    db.prepare('INSERT INTO ZWAMESSAGE (Z_PK, ZCHATSESSION, ZISFROMME, ZTEXT, ZMESSAGEDATE, ZMESSAGETYPE) VALUES (?, ?, ?, ?, ?, ?)')
      .run(20, 1, 0, 'Last week', coreData(NOW - 8 * 24 * 3600_000), 0);
    db.close();
    const result = await adapter().readConversations([PERSON], NOW - 7 * 24 * 3600_000, 40);
    expect(result.ok && result.value[0].messages.map((m) => m.text)[0]).toBe('Last week');
  });

  /** More chats, each `[id, name, session type]`, and the names people gave themselves. */
  function addChats(chats: [string, string | null, number][], ownNames: [string, string][] = []) {
    const db = new DatabaseSync(paths.dbPath);
    const chat = db.prepare('INSERT INTO ZWACHATSESSION (Z_PK, ZCONTACTJID, ZPARTNERNAME, ZLASTMESSAGEDATE, ZSESSIONTYPE) VALUES (?, ?, ?, ?, ?)');
    chats.forEach(([id, name, type], index) => chat.run(30 + index, id, name, minutesAgo(1), type));
    const own = db.prepare('INSERT INTO ZWAPROFILEPUSHNAME VALUES (?, ?, ?)');
    ownNames.forEach(([id, name], index) => own.run(30 + index, id, name));
    db.close();
  }
  async function shown(id: string) {
    const result = await adapter().listChats();
    const chat = result.ok ? result.value.find((entry) => entry.id === id) : undefined;
    return [chat?.name, chat?.alias];
  }

  it('never shows a linked ID as a phone number, and tells nameless chats apart', async () => {
    buildFixture();
    addChats([['987654321@lid', null, 0], ['120363000000000042@g.us', '', 1]]);
    expect(await shown('987654321@lid')).toEqual(['Unknown contact 4321', null]);
    expect(await shown('120363000000000042@g.us')).toEqual(['Unnamed group 0042', null]);
  });

  it('marks the name people gave themselves, and shows it only where nobody saved one', async () => {
    buildFixture();
    const number = '15550008888@s.whatsapp.net';
    const hyphen = '15550009999@s.whatsapp.net';
    addChats(
      // WhatsApp keeps a number it shows as a name between invisible marks.
      [['987654321@lid', null, 0], [number, '\u202a+1 (555) 000-8888\u202c', 0], [hyphen, '+1\u00a0(555)\u00a0000\u20119999', 0]],
      [['987654321@lid', 'Riley Example'], [number, 'Casey Example'], [hyphen, 'Robin Example'], [PERSON, 'Lexi'], [GROUP, 'No person']],
    );
    expect(await shown('987654321@lid')).toEqual(['~Riley Example', null]);
    expect(await shown(number)).toEqual(['+1 (555) 000-8888', '~Casey Example']);
    expect(await shown(hyphen)).toEqual(['+1\u00a0(555)\u00a0000\u20119999', '~Robin Example']);
    expect(await shown(PERSON)).toEqual(['Alex Example', null]);
    expect(await shown(GROUP)).toEqual(['Launch crew', null]);
  });

  // SQLite puts the first six behind every other date and the last two before them. JavaScript cannot hold the larger ones.
  it.each<[string, number | bigint | string, 'late' | 'early']>([
    ['far beyond every calendar', 1e300, 'late'],
    ['a little beyond every calendar', 8.7e12, 'late'],
    ['in a year of five digits', 252_423_993_600, 'late'],
    ['years ahead', minutesAgo(-3 * 365 * 24 * 60), 'late'],
    ['too large for a number', 9_223_372_036_854_775_807n, 'late'],
    ['no date at all', 'some day', 'late'],
    ['before every calendar', -1e300, 'early'],
    ['that stands for none', 0, 'early'],
  ])('keeps every chat and message, and the newest one last, when one has a date %s', async (_, date, sorted) => {
    buildFixture();
    const odd = '15550009999@s.whatsapp.net';
    addOddRows({
      chats: [[40, odd, date]],
      messages: [
        [40, 40, 'Did you get the plan?', minutesAgo(3)],
        [0, 1, 'An old thing', date], [41, 1, 'And one more thing', date], [42, 1, 'Can you call me today?', minutesAgo(1)],
      ],
    });
    const chats = await adapter().listChats();
    expect(chats.ok && chats.value.map((chat) => [chat.id, chat.lastMessageAt !== null])).toEqual(
      expect.arrayContaining([[PERSON, true], [GROUP, true], [OTHER, true], [OLD, true], [odd, false]]),
    );
    const read = async (perChat = 40) => {
      const result = await adapter().readConversations(null, NOW - 7 * 24 * 3600_000, perChat);
      return (id: string) => result.ok ? result.value.find((c) => c.chat.id === id)?.messages.map((m) => m.text) : null;
    };
    const texts = await read();
    expect(texts(GROUP)).toEqual(['Who has the keys?', '[Photo]', 'Can someone answer?']);
    // The chat with the odd date is read by the dates of its messages.
    expect(texts(odd)).toEqual(['Did you get the plan?']);
    const [old, more, morning, price, call] =
      ['An old thing', 'And one more thing', 'Morning, sending the deck today', 'Great. Can you confirm the price by Friday?', 'Can you call me today?'];
    expect(texts(PERSON)).toEqual(sorted === 'late' ? [old, morning, price, more, call] : [old, more, morning, price, call]);
    // The oldest is not among the newest four, whatever its date says.
    expect((await read(4))(PERSON)).toEqual(sorted === 'late' ? [price, more, call] : [more, morning, price, call]);
  });

  it('leaves a quiet chat out when an older message in it has a broken date', async () => {
    buildFixture();
    const [weeksAgo, today] = [60 * 24 * 60, 3];
    addOddRows({
      // Somebody joined today, which is no message.
      chats: [[40, '15550009999@s.whatsapp.net', minutesAgo(today)]],
      messages: [[40, 40, 'Shall we meet?', 0], [41, 40, 'On Monday?', 1e300], [42, 40, 'Or on Tuesday?', minutesAgo(weeksAgo)]],
    });
    const read = await adapter().readConversations(null, NOW - 7 * 24 * 3600_000, 40);
    expect(read.ok && read.value.map((c) => c.chat.id)).toEqual([PERSON, GROUP, OTHER]);
  });

  it('says that nothing can be read when no date in the file is one', async () => {
    buildFixture();
    const db = new DatabaseSync(paths.dbPath);
    db.exec('UPDATE ZWACHATSESSION SET ZLASTMESSAGEDATE = ZLASTMESSAGEDATE * 1000; UPDATE ZWAMESSAGE SET ZMESSAGEDATE = ZMESSAGEDATE * 1000');
    db.close();
    // Also in a chat that has more messages than are read.
    for (const perChat of [40, 1]) {
      expect(await adapter().readConversations(null, NOW - 7 * 24 * 3600_000, perChat)).toMatchObject({ ok: false, reason: 'unreadable' });
    }
  });

  it('keeps every chat and message when the number of one is too large for JavaScript', async () => {
    buildFixture();
    const odd = '15550009999@s.whatsapp.net';
    const large = 9_007_199_254_740_993n;
    addOddRows({
      chats: [[large, odd, minutesAgo(3)]],
      messages: [[large, large, 'Did you get the plan?', minutesAgo(3)], [large + 2n, large + 1n, 'Of no chat', minutesAgo(3)]],
    });
    const read = await adapter().readConversations(null, NOW - 7 * 24 * 3600_000, 40);
    expect(read.ok && read.value.map((c) => c.chat.id)).toEqual([odd, PERSON, GROUP, OTHER]);
    expect(read.ok && read.value[0].messages).toMatchObject([{ id: 'wa:9007199254740993', text: 'Did you get the plan?' }]);
  });

  it('reads an older schema without the optional tables and columns', async () => {
    buildFixture({ withoutOptional: true });
    const result = await adapter().readConversations(null, NOW - 7 * 24 * 3600_000, 40);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const group = result.value.find((c) => c.chat.id === GROUP)!;
    // Without group members, a group sender has no name.
    expect(group.messages.map((m) => m.sender)).toContain('Group member');
  });

  it('reads nothing and names what is missing when the schema differs', async () => {
    buildFixture({ dropColumns: [{ table: 'ZWAMESSAGE', column: 'ZTEXT' }] });
    expect(await adapter().check()).toEqual({ ok: false, reason: 'schema_mismatch', missing: ['ZWAMESSAGE.ZTEXT'] });
    expect(await adapter().readConversations(null, 0, 40)).toEqual({
      ok: false, reason: 'schema_mismatch', missing: ['ZWAMESSAGE.ZTEXT'],
    });
  });

  it('names a missing table', async () => {
    fs.mkdirSync(path.dirname(paths.dbPath), { recursive: true });
    const db = new DatabaseSync(paths.dbPath);
    db.exec('CREATE TABLE ZOTHER (Z_PK INTEGER)');
    db.close();
    expect(await adapter().check()).toEqual({ ok: false, reason: 'schema_mismatch', missing: ['ZWACHATSESSION', 'ZWAMESSAGE'] });
  });

  it('never writes to the database or changes its journal mode', async () => {
    buildFixture();
    const before = sha(paths.dbPath);
    const wal = `${paths.dbPath}-wal`;
    const walSize = () => (fs.existsSync(wal) ? fs.statSync(wal).size : 0);
    const reader = adapter();
    await reader.listChats();
    await reader.readConversations(null, 0, 40);
    expect(sha(paths.dbPath)).toBe(before);
    // SQLite may create an empty log when a reader opens the file; nothing is written to it.
    expect(walSize()).toBe(0);
    expect(fs.existsSync(`${paths.dbPath}-journal`)).toBe(false);
    const db = new DatabaseSync(paths.dbPath, { readOnly: true });
    expect((db.prepare('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode).toBe('wal');
    db.close();
  });

  it('reuses the last read while the database is unchanged, and reads again when it changes', async () => {
    buildFixture();
    const reader = adapter();
    const first = await reader.readConversations([PERSON], 0, 40);
    expect(first.ok).toBe(true);
    if (isRoot) return;
    // A change of mode does not change the size or the modification time.
    fs.chmodSync(paths.dbPath, 0o000);
    expect(await reader.readConversations([PERSON], 0, 40)).toEqual(first);
    fs.chmodSync(paths.dbPath, 0o600);
    const db = new DatabaseSync(paths.dbPath);
    db.prepare('INSERT INTO ZWAMESSAGE VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(20, 1, 0, 'One more thing', minutesAgo(1), 0, null, 'S20');
    db.close();
    const third = await reader.readConversations([PERSON], 0, 40);
    expect(third.ok && third.value[0].messages.at(-1)?.text).toBe('One more thing');
  });

  it.skipIf(isRoot)('reports a refused read as missing Full Disk Access', async () => {
    buildFixture();
    fs.chmodSync(paths.dbPath, 0o000);
    expect(await adapter().check()).toEqual({ ok: false, reason: 'needs_full_disk_access' });
  });

  it('says that nobody signed in to WhatsApp while its file, or anything in it, is not there yet', async () => {
    fs.mkdirSync(paths.appPaths[0], { recursive: true });
    expect(await adapter().check()).toEqual({ ok: false, reason: 'not_opened' });
    fs.mkdirSync(path.dirname(paths.dbPath), { recursive: true });
    fs.writeFileSync(paths.dbPath, '');
    expect(await adapter().check()).toEqual({ ok: false, reason: 'not_opened' });
    buildFixture();
    expect(await adapter().check()).toEqual({ ok: true, value: true });
  });

  it('says that WhatsApp is busy while it has locked its file, and reads it after', async () => {
    buildFixture();
    const writer = new DatabaseSync(paths.dbPath);
    writer.exec('PRAGMA journal_mode = DELETE');
    writer.exec('BEGIN EXCLUSIVE');
    const reader = adapter();
    expect(await reader.check()).toEqual({ ok: false, reason: 'busy' });
    writer.exec('COMMIT');
    writer.close();
    expect(await reader.check()).toEqual({ ok: true, value: true });
  });

  it('reads the made-up WhatsApp a throwaway Mac gets, which never goes over a real one', async () => {
    const { putWhatsApp } = await import(new URL('../../../scripts/lib/made-up-whatsapp.mjs', import.meta.url).href);
    const home = path.join(dir, 'home');
    putWhatsApp(home, 40);
    const mac = adapter({ paths: defaultWhatsAppMacPaths(home) });
    expect(mac.installed()).toBe(true);
    const chats = await mac.listChats();
    expect(chats.ok && chats.value.length).toBe(40);
    const read = await mac.readConversations(null, Date.now() - 24 * 3600_000, 40);
    expect(read.ok && read.value[0].messages.map((m) => m.fromMe)).toEqual([false, true, false]);
    expect(() => putWhatsApp(home, 40)).toThrow('WhatsApp is on this computer already');
  });

  it('reports a missing database as WhatsApp not installed', async () => {
    expect(await adapter().check()).toEqual({ ok: false, reason: 'not_installed' });
    expect(adapter().installed()).toBe(false);
    fs.mkdirSync(paths.appPaths[0], { recursive: true });
    expect(adapter().installed()).toBe(true);
  });
});

describe('WhatsApp intake', () => {
  let store: Store;
  beforeEach(() => {
    store = new Store(':memory:');
  });

  const intake = (options: WhatsAppMacOptions = {}) => new WhatsAppIntake(store, makeConfig(), adapter(options), macos);

  it('says it needs the Mac on another system and reads nothing', async () => {
    buildFixture();
    const linux = intake({ platform: 'linux' });
    expect((await linux.status()).state).toBe('not_mac');
    expect((await linux.connect()).state).toBe('not_mac');
    expect(await linux.collect(NOW)).toEqual({ items: [], ok: false });
  });

  it.skipIf(isRoot)('does not open the database before the user connects', async () => {
    buildFixture();
    // A refused read would show if the status opened the file.
    fs.chmodSync(paths.dbPath, 0o000);
    const mac = intake();
    expect(await mac.status()).toMatchObject({ state: 'not_connected', fullDiskAccess: null });
    expect((await mac.collect(NOW)).items).toEqual([]);
    expect(await mac.connect()).toMatchObject({ state: 'needs_full_disk_access', connected: true, fullDiskAccess: TERMINAL });
  });

  it('says that macOS asks while it holds the file, and goes on once the user allowed it', async () => {
    buildFixture();
    let allow = () => {};
    const open = vi.fn(() => new Promise<void>((resolve) => { allow = resolve; }));
    const mac = intake({ open });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      const connecting = mac.connect();
      await vi.advanceTimersByTimeAsync(1_500);
      expect(await connecting).toMatchObject({ state: 'asking', connected: true, fullDiskAccess: TERMINAL });
      const choosing = mac.setSelection({ allChats: true, chatIds: [] });
      await vi.advanceTimersByTimeAsync(0);
      expect(await choosing).toMatchObject({ state: 'asking', selection: { allChats: true } });
      const collecting = mac.collect(NOW);
      await vi.advanceTimersByTimeAsync(0);
      expect(await collecting).toEqual({ items: [], ok: false });
      expect(open).toHaveBeenCalledTimes(1);
      allow();
      open.mockResolvedValue();
      await vi.advanceTimersByTimeAsync(0);
    } finally {
      vi.useRealTimers();
    }
    expect(await mac.chats()).toMatchObject({ status: { state: 'ready', fullDiskAccess: null }, chats: { length: 4 } });
    expect((await mac.collect(NOW)).items).toHaveLength(3);
  });

  it('gives nothing from a read that was under way when the user disconnected', async () => {
    buildFixture();
    let allow = () => {};
    const open = vi.fn(async () => {});
    const mac = intake({ open });
    await mac.connect();
    await mac.setSelection({ allChats: true, chatIds: [] });
    open.mockImplementation(() => new Promise<void>((resolve) => { allow = resolve; }));
    const reads = Promise.all([mac.status(), mac.chats(), mac.collect(NOW)]);
    await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(3));
    await mac.disconnect();
    allow();
    const [status, listed, collected] = await reads;
    expect(status).toMatchObject({ state: 'not_connected', connected: false, lastReadAt: null });
    expect(listed).toMatchObject({ status: { state: 'not_connected' }, chats: [] });
    expect(collected).toEqual({ items: [], ok: false });
    expect(await mac.status()).toMatchObject({ lastReadAt: null });
  });

  it('keeps the choice and the stored chats when the permission is taken away later', async () => {
    buildFixture();
    const open = vi.fn(async () => {});
    const mac = intake({ open });
    await mac.connect();
    await mac.setSelection({ allChats: false, chatIds: [PERSON, GROUP] });
    for (const item of (await mac.collect(NOW)).items) store.upsertCommsItem(item);
    open.mockRejectedValue(Object.assign(new Error('Operation not permitted'), { code: 'EPERM' }));
    expect(await mac.status()).toMatchObject({
      state: 'needs_full_disk_access', connected: true, selection: { allChats: false, chatIds: [PERSON, GROUP] },
    });
    // Nothing changed in the file, so what was read last still stands. A later change needs a new read.
    fs.appendFileSync(`${paths.dbPath}-wal`, 'x');
    expect(await mac.collect(NOW)).toEqual({ items: [], ok: false });
    expect(store.listComms().filter((item) => item.conversationKey?.startsWith('whatsapp-mac:'))).toHaveLength(2);
  });

  it('says WhatsApp is not installed when neither the app nor its data exists', async () => {
    expect((await intake().status()).state).toBe('not_installed');
  });

  it('connects, lists chats, and feeds only the chosen chats into Comms', async () => {
    buildFixture();
    const mac = intake();
    expect(await mac.connect()).toMatchObject({ state: 'ready', connected: true });
    expect((await mac.chats()).chats.map((chat) => chat.id)).toEqual([PERSON, GROUP, OTHER, OLD]);
    // Connected with nothing chosen: nothing is read.
    expect(await mac.collect(NOW)).toEqual({ items: [], ok: true });

    await mac.setSelection({ allChats: false, chatIds: [PERSON, OTHER] });
    const { items, ok } = await mac.collect(NOW);
    expect(ok).toBe(true);
    expect(items.map((item) => item.contact).sort()).toEqual(['+15550002222', 'Alex Example']);
    const waiting = items.find((item) => item.contact === 'Alex Example')!;
    expect(waiting).toMatchObject({
      channel: 'WhatsApp', direction: 'inbound', state: 'needs_reply',
      conversationKey: `whatsapp-mac:${PERSON}`, sourceFile: null, threadId: null,
    });
    expect(waiting.preview).toBe('Alex Example: Great. Can you confirm the price by Friday?');
    const replied = items.find((item) => item.contact === '+15550002222')!;
    expect(replied).toMatchObject({ state: 'waiting', waitReason: 'operator_replied' });
  });

  it.each([
    ['its own time', minutesAgo(3), 10 * 24 * 60, 3],
    ['the time of the message before it when its own is odd too', 1e300, 60, 60],
    ['the time of the message before it, also weeks later', 1e300, 30 * 24 * 60, 30 * 24 * 60],
  ])('gives a chat whose newest message has an odd date %s', async (_, chatAt, before, shown) => {
    buildFixture();
    addOddRows({
      chats: [[40, '15550009999@s.whatsapp.net', chatAt]],
      messages: [[40, 40, 'Here is the plan', minutesAgo(before), 1], [41, 40, 'Can you send the price list too?', 1e300]],
    });
    const mac = intake();
    await mac.connect();
    await mac.setSelection({ allChats: true, chatIds: [] });
    const { items, ok } = await mac.collect(NOW);
    expect(ok).toBe(true);
    expect(items).toHaveLength(4);
    expect(items.find((item) => item.contact === 'Riley Example')).toMatchObject({
      state: 'needs_reply', preview: 'Riley Example: Can you send the price list too?',
      updatedAt: new Date(NOW - shown * 60_000).toISOString(),
    });
  });

  it('keeps an archived chat closed when its newest message has an odd date and the person writes something else', async () => {
    buildFixture();
    addOddRows({
      chats: [[40, '15550009999@s.whatsapp.net', minutesAgo(3)]],
      messages: [[40, 40, 'Here is the plan', minutesAgo(60), 1], [41, 40, 'Can you send the price list too?', 1e300]],
    });
    const mac = intake();
    await mac.connect();
    await mac.setSelection({ allChats: true, chatIds: [] });
    const pass = async () => {
      for (const item of (await mac.collect(NOW)).items) store.upsertCommsItem(item);
      return store.listComms().find((item) => item.contact === 'Riley Example')!;
    };
    store.updateCommsState((await pass()).id, 'archived');
    addOddRows({ messages: [[42, 40, 'One moment', minutesAgo(1), 1]] });
    expect(await pass()).toMatchObject({ state: 'archived', lastInboundAt: new Date(NOW - 60 * 60_000).toISOString() });
  });

  it('select all covers chats that start later', async () => {
    buildFixture();
    const mac = intake();
    await mac.connect();
    await mac.setSelection({ allChats: true, chatIds: [] });
    expect((await mac.collect(NOW)).items.map((item) => item.conversationKey).sort()).toEqual(
      [`whatsapp-mac:${GROUP}`, `whatsapp-mac:${OTHER}`, `whatsapp-mac:${PERSON}`].sort()
    );
    const db = new DatabaseSync(paths.dbPath);
    db.prepare('INSERT INTO ZWACHATSESSION VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(9, '15550009999@s.whatsapp.net', 'New Person', minutesAgo(1), 0, 0, 0, 0);
    db.prepare('INSERT INTO ZWAMESSAGE VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(30, 9, 0, 'Hello there', minutesAgo(1), 0, null, 'S30');
    db.close();
    expect((await mac.collect(NOW)).items.map((item) => item.contact)).toContain('New Person');
  });

  it('removes stored chats that are no longer chosen, and all of them on disconnect', async () => {
    buildFixture();
    const mac = intake();
    await mac.connect();
    await mac.setSelection({ allChats: false, chatIds: [PERSON, GROUP] });
    for (const item of (await mac.collect(NOW)).items) store.upsertCommsItem(item);
    const stored = () => store.listComms().filter((item: CommsItem) => item.conversationKey?.startsWith('whatsapp-mac:'));
    expect(stored()).toHaveLength(2);

    await mac.setSelection({ allChats: false, chatIds: [GROUP] });
    expect(stored().map((item) => item.conversationKey)).toEqual([`whatsapp-mac:${GROUP}`]);

    const after = await mac.disconnect();
    expect(after).toMatchObject({ state: 'not_connected', connected: false, selection: { allChats: false, chatIds: [] } });
    expect(stored()).toEqual([]);
    expect((await mac.collect(NOW)).items).toEqual([]);
  });

  it('waits on the user when the person last sent a voice note or a photo', async () => {
    buildFixture();
    const db = new DatabaseSync(paths.dbPath);
    db.prepare('INSERT INTO ZWAMESSAGE VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(31, 2, 0, null, minutesAgo(1), 3, null, 'S31');
    db.close();
    const mac = intake();
    await mac.connect();
    await mac.setSelection({ allChats: false, chatIds: [OTHER] });
    const [item] = (await mac.collect(NOW)).items;
    expect(item.messages?.at(-1)?.text).toBe('[Voice note]');
    expect(item).toMatchObject({ direction: 'inbound', state: 'needs_reply', waitReason: null });

    // The tidy-up reads the stored item with the same rule, while a vault log's stub still waits on nobody.
    expect(classifyStoredCommsItem(item)).toMatchObject({ state: 'needs_reply', waitReason: null });
    const fromVault = { ...item, conversationKey: 'whatsapp:2026-12-20-example-contact', sourceFile: '2026-12-20-example-contact-whatsapp.md' };
    expect(classifyStoredCommsItem(fromVault)).toMatchObject({ state: 'waiting', waitReason: 'bridge_stub' });
  });

  it('keeps the media note in front of a caption', async () => {
    buildFixture();
    const db = new DatabaseSync(paths.dbPath);
    db.prepare('INSERT INTO ZWAMESSAGE VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(32, 2, 0, 'the receipt', minutesAgo(1), 1, null, 'S32');
    db.close();
    const mac = intake();
    await mac.connect();
    await mac.setSelection({ allChats: false, chatIds: [OTHER] });
    const [item] = (await mac.collect(NOW)).items;
    expect(item.messages?.at(-1)?.text).toBe('[Photo] the receipt');
  });

  it('keeps a chat archived, or cleared, before the update that put the note in front of a caption', async () => {
    buildFixture();
    const db = new DatabaseSync(paths.dbPath);
    db.prepare('INSERT INTO ZWAMESSAGE VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(32, 2, 0, 'the receipt', minutesAgo(1), 1, null, 'S32');
    db.close();
    const mac = intake();
    await mac.connect();
    await mac.setSelection({ allChats: false, chatIds: [OTHER] });
    const [item] = (await mac.collect(NOW)).items;
    // The same chat as the build before this one stored it: the caption with no note.
    const strip = (text: string) => text.replace('[Photo] the receipt', 'the receipt');
    const before: CommsItem = {
      ...item,
      preview: strip(item.preview),
      fullText: strip(item.fullText),
      messages: item.messages?.map((message) => ({ ...message, text: strip(message.text) })),
    };
    store.upsertCommsItem(before);
    store.updateCommsState(before.id, 'archived');
    store.upsertCommsItem(item);
    expect(store.getCommsById(item.id)?.state).toBe('archived');

    store.updateCommsState(before.id, 'needs_reply');
    store.upsertCommsItem(before);
    expect(store.resolveCommsEvent(store.getCommsById(before.id)!, 'resolved_by_reconciler')).toBe(true);
    store.upsertCommsItem(item);
    expect(store.getCommsById(item.id)).toMatchObject({ state: 'waiting', waitReason: 'resolved_by_reconciler' });
  });

  it('keeps a chat archived, or cleared, on the build that stored the note in its key', async () => {
    buildFixture();
    const db = new DatabaseSync(paths.dbPath);
    db.prepare('INSERT INTO ZWAMESSAGE VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(32, 2, 0, 'the receipt', minutesAgo(1), 1, null, 'S32');
    db.close();
    const mac = intake();
    await mac.connect();
    await mac.setSelection({ allChats: false, chatIds: [OTHER] });
    const [item] = (await mac.collect(NOW)).items;
    const noted = commsEventKey(item, true);
    expect(noted).not.toBe(commsEventKey(item));
    store.upsertCommsItem(item);
    store.updateCommsState(item.id, 'archived');
    // As the earlier build saved it: the key with the note in it.
    store.db.prepare('UPDATE comms_items SET event_key = ? WHERE id = ?').run(noted, item.id);
    store.upsertCommsItem(item);
    expect(store.getCommsById(item.id)?.state).toBe('archived');

    store.updateCommsState(item.id, 'needs_reply');
    expect(store.resolveCommsEvent(store.getCommsById(item.id)!, 'resolved_by_reconciler')).toBe(true);
    store.db.prepare("UPDATE kv_meta SET value = ? WHERE key LIKE 'comms_suppression:%'").run(noted);
    store.db.prepare('UPDATE comms_items SET event_key = ? WHERE id = ?').run(noted, item.id);
    store.upsertCommsItem(item);
    expect(store.getCommsById(item.id)).toMatchObject({ state: 'waiting', waitReason: 'resolved_by_reconciler' });
  });

  it('reads a chat that holds only what the user sent', async () => {
    buildFixture();
    const db = new DatabaseSync(paths.dbPath);
    db.prepare('INSERT INTO ZWACHATSESSION VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(9, '15550009999@s.whatsapp.net', 'New Person', minutesAgo(1), 0, 0, 0, 0);
    db.prepare('INSERT INTO ZWAMESSAGE VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(40, 9, 1, null, minutesAgo(1), 15, null, 'S40');
    db.close();
    const mac = intake();
    await mac.connect();
    await mac.setSelection({ allChats: false, chatIds: ['15550009999@s.whatsapp.net'] });
    const [item] = (await mac.collect(NOW)).items;
    expect(item).toMatchObject({ contact: 'New Person' });
    expect(item.state).not.toBe('needs_reply');
  });

  it('drops conversations read before a Disconnect or a changed choice', async () => {
    buildFixture();
    const mac = intake();
    await mac.connect();
    await mac.setSelection({ allChats: false, chatIds: [PERSON, GROUP] });
    const read = (await mac.collect(NOW)).items;
    expect(read).toHaveLength(2);
    await mac.setSelection({ allChats: false, chatIds: [GROUP] });
    expect(mac.keepChosen(read).map((item) => item.conversationKey)).toEqual([`whatsapp-mac:${GROUP}`]);
    await mac.setSelection({ allChats: true, chatIds: [] });
    expect(mac.keepChosen(read)).toHaveLength(2);
    await mac.disconnect();
    expect(mac.keepChosen(read)).toEqual([]);
  });

  it('keeps stored chats and reads nothing when the schema differs', async () => {
    buildFixture();
    const mac = intake();
    await mac.connect();
    await mac.setSelection({ allChats: true, chatIds: [] });
    for (const item of (await mac.collect(NOW)).items) store.upsertCommsItem(item);
    fs.rmSync(paths.dbPath);
    fs.rmSync(`${paths.dbPath}-wal`, { force: true });
    fs.rmSync(`${paths.dbPath}-shm`, { force: true });
    buildFixture({ dropColumns: [{ table: 'ZWACHATSESSION', column: 'ZSESSIONTYPE' }] });
    expect(await mac.status()).toMatchObject({ state: 'schema_mismatch', missing: ['ZWACHATSESSION.ZSESSIONTYPE'] });
    expect(await mac.collect(NOW)).toEqual({ items: [], ok: false });
    expect(store.listComms().filter((item) => item.conversationKey?.startsWith('whatsapp-mac:'))).toHaveLength(3);
  });

  it('has a row for Health only while the chosen chats cannot be read, with the reason and no column name', async () => {
    buildFixture();
    const mac = intake();
    await mac.connect();
    expect(mac.health()).toEqual([]);
    await mac.setSelection({ allChats: true, chatIds: [] });
    await mac.collect(NOW);
    expect(mac.health()).toEqual([]);

    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${paths.dbPath}${suffix}`, { force: true });
    buildFixture({ dropColumns: [{ table: 'ZWACHATSESSION', column: 'ZSESSIONTYPE' }] });
    await mac.collect(NOW + 60_000);
    const [row, ...more] = mac.health();
    expect(more).toEqual([]);
    expect(row).toMatchObject({
      id: 'connector:whatsapp', category: 'connector', state: 'broken', detail: 'schema_mismatch',
      lastCheckedAt: new Date(NOW + 60_000).toISOString(), lastSuccessAt: new Date(NOW).toISOString(),
    });
    expect(JSON.stringify(row)).not.toMatch(/ZWACHAT/);

    // Without a chosen chat there is nothing that could be read, so nothing is wrong either.
    await mac.setSelection({ allChats: false, chatIds: [] });
    expect(mac.health()).toEqual([]);
    await mac.setSelection({ allChats: true, chatIds: [] });
    await mac.disconnect();
    expect(mac.health()).toEqual([]);
  });
});

describe('WhatsApp routes', () => {
  let running: Awaited<ReturnType<typeof createApp>> | undefined;
  afterEach(async () => {
    await running?.app.close();
    running = undefined;
  });

  async function start(platform: NodeJS.Platform, options: WhatsAppMacOptions = {}) {
    running = await createApp({
      dbPath: ':memory:', disableTimer: true, webDistDir: path.join(dir, 'no-web'),
      configOverride: makeConfig(), onboardingAutoStart: false,
      whatsapp: { platform, paths, macos, ...options },
    });
    return running.app;
  }

  it('reports the Mac requirement on Linux', async () => {
    const app = await start('linux');
    const res = await app.inject({ method: 'GET', url: '/api/whatsapp' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ state: 'not_mac', connected: false });
    const chats = await app.inject({ method: 'GET', url: '/api/whatsapp/chats' });
    expect(chats.json()).toMatchObject({ status: { state: 'not_mac' }, chats: [] });
  });

  it('connects, picks chats and puts the waiting chat in Comms', async () => {
    buildFixture();
    const app = await start('darwin');
    expect((await app.inject({ method: 'GET', url: '/api/whatsapp' })).json()).toMatchObject({ state: 'not_connected' });
    expect((await app.inject({ method: 'POST', url: '/api/whatsapp/connect' })).json()).toMatchObject({ state: 'ready' });
    const chats = (await app.inject({ method: 'GET', url: '/api/whatsapp/chats' })).json() as { chats: { id: string }[] };
    expect(chats.chats.length).toBe(4);
    const bad = await app.inject({ method: 'PUT', url: '/api/whatsapp/selection', payload: { allChats: 'yes' } });
    expect(bad.statusCode).toBe(400);
    const saved = await app.inject({
      method: 'PUT', url: '/api/whatsapp/selection', payload: { allChats: false, chatIds: [PERSON] },
    });
    expect(saved.json()).toMatchObject({ selection: { allChats: false, chatIds: [PERSON] } });
    // The fixture's messages are from a fixed day, so the sync's own window is moved there.
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    try {
      await (await app.inject({ method: 'POST', url: '/api/sync' })).json();
    } finally {
      vi.useRealTimers();
    }
    const snapshot = (await app.inject({ method: 'GET', url: '/api/snapshot' })).json() as { comms: CommsItem[] };
    const whatsapp = snapshot.comms.filter((item) => item.conversationKey?.startsWith('whatsapp-mac:'));
    expect(whatsapp.map((item) => [item.contact, item.state])).toEqual([['Alex Example', 'needs_reply']]);

    const off = await app.inject({ method: 'POST', url: '/api/whatsapp/disconnect' });
    expect(off.json()).toMatchObject({ state: 'not_connected' });
    const after = (await app.inject({ method: 'GET', url: '/api/snapshot' })).json() as { comms: CommsItem[] };
    expect(after.comms.filter((item) => item.conversationKey?.startsWith('whatsapp-mac:'))).toEqual([]);
  });

  it('opens the file again right away only for a check the user pressed for', async () => {
    buildFixture();
    // The user presses Don't Allow after a moment.
    const open = vi.fn(async () => {
      await vi.advanceTimersByTimeAsync(1_200);
      throw Object.assign(new Error('Operation not permitted'), { code: 'EPERM' });
    });
    const app = await start('darwin', { open });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      const get = async (url: string) => (await app.inject({ method: 'GET', url })).json();
      expect((await app.inject({ method: 'POST', url: '/api/whatsapp/connect' })).json()).toMatchObject({ state: 'needs_full_disk_access' });
      expect(await get('/api/whatsapp/chats')).toMatchObject({ status: { state: 'needs_full_disk_access' }, chats: [] });
      expect(await get('/api/whatsapp')).toMatchObject({ state: 'needs_full_disk_access', fullDiskAccess: TERMINAL });
      expect(open).toHaveBeenCalledTimes(1);
      await get('/api/whatsapp?now=1');
      await get('/api/whatsapp/chats?now=1');
      expect(open).toHaveBeenCalledTimes(3);
      expect((await app.inject({ method: 'GET', url: '/api/whatsapp?now=soon' })).statusCode).toBe(400);
    } finally {
      vi.useRealTimers();
    }
  });

  it('syncs everything else while macOS holds the file', async () => {
    buildFixture();
    const app = await start('darwin', { open: () => new Promise(() => {}) });
    await app.inject({ method: 'POST', url: '/api/whatsapp/connect' });
    await app.inject({ method: 'PUT', url: '/api/whatsapp/selection', payload: { allChats: true, chatIds: [] } });
    expect((await app.inject({ method: 'POST', url: '/api/sync' })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/whatsapp' })).json()).toMatchObject({ state: 'asking' });
  });

  it('takes a choice of tens of thousands of chats', async () => {
    buildFixture();
    const app = await start('darwin');
    await app.inject({ method: 'POST', url: '/api/whatsapp/connect' });
    const chatIds = Array.from({ length: 50_000 }, (_, index) => `1203630${String(index).padStart(11, '0')}@g.us`);
    const choose = (ids: string[]) =>
      app.inject({ method: 'PUT', url: '/api/whatsapp/selection', payload: { allChats: false, chatIds: ids } });
    const saved = await choose(chatIds);
    expect(saved.statusCode).toBe(200);
    expect(saved.json().selection.chatIds).toHaveLength(50_000);
    expect((await choose([...chatIds, PERSON])).statusCode).toBe(400);
  });

  it('lets only the person who sent media withdraw it in a group', () => {
    const msg = (id: string, sender: string, text: string) => ({ id, sender, isOperator: false, sentAt: null, text });
    const group = (messages: ReturnType<typeof msg>[]) =>
      ({ conversationKey: `whatsapp-mac:${GROUP}`, channel: 'WhatsApp', contact: 'Launch crew', preview: '', fullText: '',
        direction: 'inbound', state: 'needs_reply', messages }) as unknown as CommsItem;
    const other = group([msg('1', 'Sam Example', '[Voice note]'), msg('2', 'Riley Example', 'Never mind, found the link')]);
    expect(classifyStoredCommsItem(other)).toMatchObject({ state: 'needs_reply' });
    const own = group([msg('1', 'Sam Example', '[Voice note]'), msg('2', 'Sam Example', 'Never mind, sorted')]);
    expect(classifyStoredCommsItem(own)).toMatchObject({ state: 'waiting', waitReason: 'acknowledged' });
  });

  it('treats an own voice note as an answer and an own sticker as leaving the chat open', () => {
    const item = (messages: { isOperator: boolean; text: string }[]) =>
      ({
        conversationKey: `whatsapp-mac:${PERSON}`, channel: 'WhatsApp', contact: 'Alex Example', preview: '', fullText: '',
        direction: 'inbound', state: 'needs_reply',
        messages: messages.map((m, i) => ({
          id: String(i), sender: m.isOperator ? 'You' : 'Alex Example', sentAt: '2026-12-20T11:50:00Z', ...m,
        })),
      }) as unknown as CommsItem;
    const voice = item([{ isOperator: false, text: 'Can you explain the invoice?' }, { isOperator: true, text: '[Voice note]' }]);
    expect(classifyStoredCommsItem(voice)).toMatchObject({ state: 'waiting', waitReason: 'operator_replied' });
    const [voiceBatch] = packTurnQuestions([{
      id: `whatsapp-mac:${PERSON}`, channel: 'WhatsApp', conversationKey: `whatsapp-mac:${PERSON}`, isGroup: false,
      contact: 'Alex Example', subject: null, messages: voice.messages!, team: [], operatorNames: ['You'],
      newestAtMs: NOW, firstLookWaits: false,
    }], { now: NOW, deterministic: true });
    expect(voiceBatch.chats[0].hasUnreadVoiceOrMedia).toBe(false);

    const sticker = item([{ isOperator: false, text: 'Can we meet at 5?' }, { isOperator: true, text: '[Sticker]' }]);
    expect(classifyStoredCommsItem(sticker)).toMatchObject({ state: 'needs_reply' });
    const [stickerBatch] = packTurnQuestions([{
      id: `whatsapp-mac:${PERSON}`, channel: 'WhatsApp', conversationKey: `whatsapp-mac:${PERSON}`, isGroup: false,
      contact: 'Alex Example', subject: null, messages: sticker.messages!, team: [], operatorNames: ['You'],
      newestAtMs: NOW, firstLookWaits: true,
    }], { now: NOW, deterministic: true });
    expect(stickerBatch.chats[0].hasUnreadVoiceOrMedia).toBe(true);
    expect(stickerBatch.chats[0].isSolitaryDirectQuestion).toBe(true);
    const stickerChecked = checkTurnAnswer(stickerBatch, {
      chats: [{ id: stickerBatch.chats[0].promptId, waits: 'no', since: 0, wants: '', why: 'done', youAuthors: [] }],
    }).get(`whatsapp-mac:${PERSON}`);
    expect(stickerChecked).toMatchObject({ waits: true, override: 'voice_note' });
  });

  it('keeps an unread voice note from ever being cleared by the plan, while a trailing sticker is a stub', () => {
    const msg = (id: string, isOperator: boolean, text: string) =>
      ({ id, sender: isOperator ? 'You' : 'Alex Example', isOperator, sentAt: '2026-12-20T11:50:00Z', text });
    const voiceMsgs = [msg('1', false, '[Voice note]')];
    expect(hasUnreadVoiceNote(voiceMsgs)).toBe(true);
    const [batch] = packTurnQuestions([{
      id: `whatsapp-mac:${PERSON}`, channel: 'WhatsApp', isGroup: false, contact: 'Alex Example',
      subject: null, messages: voiceMsgs, team: [], operatorNames: ['You'], newestAtMs: NOW, firstLookWaits: true,
    }], { now: NOW, deterministic: true });
    const checked = checkTurnAnswer(batch, {
      chats: [{ id: batch.chats[0].promptId, waits: 'no', since: 0, wants: '', why: 'done', youAuthors: [] }],
    });
    expect(checked.get(`whatsapp-mac:${PERSON}`)).toMatchObject({ waits: true, override: 'voice_note' });

    const answered = [msg('1', false, '[Voice note]'), msg('2', true, 'Got it, thanks'), msg('3', false, 'Great')];
    expect(hasUnreadVoiceNote(answered)).toBe(false);

    // A sticker after the user's answer is a reaction stub: it waits on nobody.
    const sticker = [msg('1', false, 'Can you send it?'), msg('2', true, 'Sent'), msg('3', false, '[Sticker]')];
    expect(firstLookOfStoredItem({
      conversationKey: `whatsapp-mac:${PERSON}`, channel: 'WhatsApp', preview: '', fullText: '',
      contact: 'Alex Example', direction: 'inbound', state: 'needs_reply', messages: sticker,
    } as CommsItem)).toMatchObject({ state: 'waiting', waitReason: 'bridge_stub' });
  });

  it('never lets the model clear a chat waiting on a voice note it cannot hear', async () => {
    buildFixture();
    const db = new DatabaseSync(paths.dbPath);
    db.prepare('INSERT INTO ZWAMESSAGE VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(31, 2, 0, null, minutesAgo(1), 3, null, 'S31');
    db.close();
    const app = await start('darwin');
    await app.inject({ method: 'POST', url: '/api/whatsapp/connect' });
    await app.inject({ method: 'PUT', url: '/api/whatsapp/selection', payload: { allChats: false, chatIds: [OTHER] } });
    const settings = await app.inject({
      method: 'PATCH', url: '/api/automation/settings',
      payload: { provider: 'slot', model: 'model-a', effort: 'high', profile: (await app.inject({ method: 'GET', url: '/api/automation/settings' })).json().settings.profile },
    });
    expect(settings.statusCode).toBe(200);
    const voiceNote = async () => {
      const snapshot = (await app.inject({ method: 'GET', url: '/api/snapshot' })).json() as { comms: CommsItem[] };
      return snapshot.comms.find((item) => item.conversationKey === `whatsapp-mac:${OTHER}`);
    };
    const sync = async () => {
      vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
      try {
        await (await app.inject({ method: 'POST', url: '/api/sync' })).json();
      } finally {
        vi.useRealTimers();
      }
    };
    await sync();
    const before = await voiceNote();
    expect(before).toMatchObject({ state: 'needs_reply' });
    const model = vi.spyOn(llm, 'runStructuredLlm').mockImplementation(async (_cfg, _settings, promptText) => {
      const ids = [...promptText.matchAll(/"id":"(k_[0-9a-f]+)"/g)].map((m) => m[1]);
      return {
        ok: true,
        data: { chats: ids.map((id) => ({ id, waits: 'no', since: 0, wants: '', why: 'Cleared.', youAuthors: [] })) },
      };
    });
    try {
      await app.inject({ method: 'POST', url: '/api/automation/run', payload: { taskId: 'reconcile_comms' } });
      expect(await voiceNote()).toMatchObject({ state: 'needs_reply' });
      await sync();
      expect(await voiceNote()).toMatchObject({ state: 'needs_reply' });
    } finally {
      model.mockRestore();
    }
  });

  it('keeps a voice note waiting on the user through the tidy-up and the next read', async () => {
    buildFixture();
    const db = new DatabaseSync(paths.dbPath);
    db.prepare('INSERT INTO ZWAMESSAGE VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(31, 2, 0, null, minutesAgo(1), 3, null, 'S31');
    db.close();
    const app = await start('darwin');
    await app.inject({ method: 'POST', url: '/api/whatsapp/connect' });
    await app.inject({ method: 'PUT', url: '/api/whatsapp/selection', payload: { allChats: false, chatIds: [OTHER] } });
    const voiceNote = async () => {
      const snapshot = (await app.inject({ method: 'GET', url: '/api/snapshot' })).json() as { comms: CommsItem[] };
      return snapshot.comms.find((item) => item.conversationKey === `whatsapp-mac:${OTHER}`);
    };
    const sync = async () => {
      vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
      try {
        await (await app.inject({ method: 'POST', url: '/api/sync' })).json();
      } finally {
        vi.useRealTimers();
      }
    };
    await sync();
    expect(await voiceNote()).toMatchObject({ state: 'needs_reply', preview: expect.stringContaining('[Voice note]') });

    const tidy = await app.inject({ method: 'POST', url: '/api/automation/run', payload: { taskId: 'reconcile_comms' } });
    expect(tidy.statusCode).toBe(200);
    expect(await voiceNote()).toMatchObject({ state: 'needs_reply', waitReason: null });

    // The next read must not bring back a cleared state either.
    await sync();
    expect(await voiceNote()).toMatchObject({ state: 'needs_reply', waitReason: null });
  });
});
