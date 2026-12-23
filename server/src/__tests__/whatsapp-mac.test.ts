import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWhatsAppMacAdapter, type WhatsAppMacPaths } from '../adapters/whatsapp-mac.js';
import { classifyStoredCommsItem } from '../collectors/comms.js';
import { loadConfig } from '../config.js';
import { buildReconcileCommsEvidence } from '../services/automation.js';
import * as llm from '../services/automation-llm.js';
import { commsEventKey, Store } from '../db.js';
import { createApp } from '../index.js';
import type { CommsItem, RuntimeConfig } from '../types.js';
import { fullDiskAccessHelp, WhatsAppIntake } from '../whatsapp/intake.js';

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

const adapter = (platform: NodeJS.Platform = 'darwin') => createWhatsAppMacAdapter({ platform, paths });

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
  it('lists people and groups, newest first, without Status, broadcast lists or hidden chats', () => {
    buildFixture();
    const result = adapter().listChats();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.map((chat) => chat.id)).toEqual([PERSON, GROUP, OTHER, OLD]);
    expect(result.value[0]).toMatchObject({ name: 'Alex Example', kind: 'person', archived: false });
    expect(result.value[1]).toMatchObject({ name: 'Launch crew', kind: 'group' });
    // A chat with no name shows its number; archived chats are listed and marked.
    expect(result.value[2]).toMatchObject({ name: '+15550002222', archived: true });
    expect(result.value[0].lastMessageAt).toBe(new Date(NOW - 5 * 60_000).toISOString());
  });

  it('reads the chosen chats in the window, with group senders and media labels', () => {
    buildFixture();
    const result = adapter().readConversations([PERSON, GROUP, OLD], NOW - 7 * 24 * 3600_000, 40);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.map((c) => c.chat.id)).toEqual([PERSON, GROUP]);
    const [person, group] = result.value;
    expect(person.messages.map((m) => [m.sender, m.fromMe, m.text])).toEqual([
      ['You', true, 'Morning, sending the deck today'],
      ['Alex Example', false, 'Great. Can you confirm the price by Friday?'],
    ]);
    expect(person.messages[1].id).toBe('wa:S2');
    // Saved name, then push name, then number; group events are skipped.
    expect(group.messages.map((m) => [m.sender, m.text])).toEqual([
      ['Sam Saved', 'Who has the keys?'],
      ['Pushy', '[Photo]'],
      ['+15550007777', 'Can someone answer?'],
    ]);
  });

  it('keeps only the newest messages of a chat', () => {
    buildFixture();
    const result = adapter().readConversations([PERSON], NOW - 7 * 24 * 3600_000, 1);
    expect(result.ok && result.value[0].messages.map((m) => m.text)).toEqual(['Great. Can you confirm the price by Friday?']);
  });

  it('keeps a recent chat\'s older messages, so a sliding window does not change it', () => {
    buildFixture();
    const db = new DatabaseSync(paths.dbPath);
    db.prepare('INSERT INTO ZWAMESSAGE (Z_PK, ZCHATSESSION, ZISFROMME, ZTEXT, ZMESSAGEDATE, ZMESSAGETYPE) VALUES (?, ?, ?, ?, ?, ?)')
      .run(20, 1, 0, 'Last week', coreData(NOW - 8 * 24 * 3600_000), 0);
    db.close();
    const result = adapter().readConversations([PERSON], NOW - 7 * 24 * 3600_000, 40);
    expect(result.ok && result.value[0].messages.map((m) => m.text)[0]).toBe('Last week');
  });

  it('never shows a linked ID as a phone number', () => {
    buildFixture();
    const db = new DatabaseSync(paths.dbPath);
    db.prepare('INSERT INTO ZWACHATSESSION (Z_PK, ZCONTACTJID, ZPARTNERNAME, ZLASTMESSAGEDATE, ZSESSIONTYPE) VALUES (?, ?, ?, ?, ?)')
      .run(30, '987654321@lid', null, minutesAgo(1), 0);
    db.close();
    const result = adapter().listChats();
    expect(result.ok && result.value.find((chat) => chat.id === '987654321@lid')?.name).toBe('987654321@lid');
  });

  it('reads an older schema without the optional tables and columns', () => {
    buildFixture({ withoutOptional: true });
    const result = adapter().readConversations(null, NOW - 7 * 24 * 3600_000, 40);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const group = result.value.find((c) => c.chat.id === GROUP)!;
    // Without group members, a group sender has no name.
    expect(group.messages.map((m) => m.sender)).toContain('Group member');
  });

  it('reads nothing and names what is missing when the schema differs', () => {
    buildFixture({ dropColumns: [{ table: 'ZWAMESSAGE', column: 'ZTEXT' }] });
    expect(adapter().check()).toEqual({ ok: false, reason: 'schema_mismatch', missing: ['ZWAMESSAGE.ZTEXT'] });
    expect(adapter().readConversations(null, 0, 40)).toEqual({
      ok: false, reason: 'schema_mismatch', missing: ['ZWAMESSAGE.ZTEXT'],
    });
  });

  it('names a missing table', () => {
    fs.mkdirSync(path.dirname(paths.dbPath), { recursive: true });
    const db = new DatabaseSync(paths.dbPath);
    db.exec('CREATE TABLE ZOTHER (Z_PK INTEGER)');
    db.close();
    expect(adapter().check()).toEqual({ ok: false, reason: 'schema_mismatch', missing: ['ZWACHATSESSION', 'ZWAMESSAGE'] });
  });

  it('never writes to the database or changes its journal mode', () => {
    buildFixture();
    const before = sha(paths.dbPath);
    const wal = `${paths.dbPath}-wal`;
    const walSize = () => (fs.existsSync(wal) ? fs.statSync(wal).size : 0);
    const reader = adapter();
    reader.listChats();
    reader.readConversations(null, 0, 40);
    expect(sha(paths.dbPath)).toBe(before);
    // SQLite may create an empty log when a reader opens the file; nothing is written to it.
    expect(walSize()).toBe(0);
    expect(fs.existsSync(`${paths.dbPath}-journal`)).toBe(false);
    const db = new DatabaseSync(paths.dbPath, { readOnly: true });
    expect((db.prepare('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode).toBe('wal');
    db.close();
  });

  it('reuses the last read while the database is unchanged, and reads again when it changes', () => {
    buildFixture();
    const reader = adapter();
    const first = reader.readConversations([PERSON], 0, 40);
    expect(first.ok).toBe(true);
    if (isRoot) return;
    // A change of mode does not change the size or the modification time.
    fs.chmodSync(paths.dbPath, 0o000);
    expect(reader.readConversations([PERSON], 0, 40)).toEqual(first);
    fs.chmodSync(paths.dbPath, 0o600);
    const db = new DatabaseSync(paths.dbPath);
    db.prepare('INSERT INTO ZWAMESSAGE VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(20, 1, 0, 'One more thing', minutesAgo(1), 0, null, 'S20');
    db.close();
    const third = reader.readConversations([PERSON], 0, 40);
    expect(third.ok && third.value[0].messages.at(-1)?.text).toBe('One more thing');
  });

  it.skipIf(isRoot)('reports a refused read as missing Full Disk Access', () => {
    buildFixture();
    fs.chmodSync(paths.dbPath, 0o000);
    expect(adapter().check()).toEqual({ ok: false, reason: 'needs_full_disk_access' });
  });

  it('reports a missing database as WhatsApp not installed', () => {
    expect(adapter().check()).toEqual({ ok: false, reason: 'not_installed' });
    expect(adapter().installed()).toBe(false);
    fs.mkdirSync(paths.appPaths[0], { recursive: true });
    expect(adapter().installed()).toBe(true);
  });
});

describe('Full Disk Access help', () => {
  it('names the terminal Dusk was started from', () => {
    const help = fullDiskAccessHelp({ TERM_PROGRAM: 'Apple_Terminal' }, '/opt/node/bin/node');
    expect(help.appName).toBe('Terminal');
    expect(help.settingsUrl).toBe('x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles');
    expect(help.steps.join(' ')).toMatch(/Full Disk Access/);
    expect(help.steps.join(' ')).toMatch(/Quit Terminal and open it again/);
    expect(fullDiskAccessHelp({ __CFBundleIdentifier: 'com.googlecode.iterm2' }, '/x').appName).toBe('iTerm');
    // A multiplexer or an unknown app cannot be granted by name.
    expect(fullDiskAccessHelp({ TERM_PROGRAM: 'tmux' }, '/x').appName).toBe('Node.js');
    expect(fullDiskAccessHelp({ __CFBundleIdentifier: 'com.example.unknown' }, '/x').appName).toBe('Node.js');
  });

  it('names the Node.js program for a background service', () => {
    const help = fullDiskAccessHelp({}, '/opt/node/bin/node');
    expect(help.appName).toBe('Node.js');
    expect(help.steps.join(' ')).toContain('/opt/node/bin/node');
    expect(help.steps.join(' ')).not.toMatch(/—/);
  });
});

describe('WhatsApp intake', () => {
  let store: Store;
  beforeEach(() => {
    store = new Store(':memory:');
  });

  const intake = (platform: NodeJS.Platform = 'darwin') =>
    new WhatsAppIntake(store, makeConfig(), adapter(platform), { TERM_PROGRAM: 'Apple_Terminal' }, '/opt/node/bin/node');

  it('says it needs the Mac on another system and reads nothing', () => {
    buildFixture();
    const linux = intake('linux');
    expect(linux.status().state).toBe('not_mac');
    expect(linux.status().message).toMatch(/runs on the Mac where the WhatsApp app is installed/);
    expect(linux.connect().state).toBe('not_mac');
    expect(linux.collect(NOW)).toEqual({ items: [], ok: false });
  });

  it.skipIf(isRoot)('does not open the database before the user connects', () => {
    buildFixture();
    // A refused read would show if the status opened the file.
    fs.chmodSync(paths.dbPath, 0o000);
    const mac = intake();
    expect(mac.status().state).toBe('not_connected');
    expect(mac.collect(NOW).items).toEqual([]);
    const connected = mac.connect();
    expect(connected.state).toBe('needs_full_disk_access');
    expect(connected.fullDiskAccess?.appName).toBe('Terminal');
  });

  it('says WhatsApp is not installed when neither the app nor its data exists', () => {
    expect(intake().status().state).toBe('not_installed');
  });

  it('connects, lists chats, and feeds only the chosen chats into Comms', () => {
    buildFixture();
    const mac = intake();
    expect(mac.connect()).toMatchObject({ state: 'ready', connected: true });
    expect(mac.chats().chats.map((chat) => chat.id)).toEqual([PERSON, GROUP, OTHER, OLD]);
    // Connected with nothing chosen: nothing is read.
    expect(mac.collect(NOW)).toEqual({ items: [], ok: true });

    mac.setSelection({ allChats: false, chatIds: [PERSON, OTHER] });
    const { items, ok } = mac.collect(NOW);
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

  it('select all covers chats that start later', () => {
    buildFixture();
    const mac = intake();
    mac.connect();
    mac.setSelection({ allChats: true, chatIds: [] });
    expect(mac.collect(NOW).items.map((item) => item.conversationKey).sort()).toEqual(
      [`whatsapp-mac:${GROUP}`, `whatsapp-mac:${OTHER}`, `whatsapp-mac:${PERSON}`].sort()
    );
    const db = new DatabaseSync(paths.dbPath);
    db.prepare('INSERT INTO ZWACHATSESSION VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(9, '15550009999@s.whatsapp.net', 'New Person', minutesAgo(1), 0, 0, 0, 0);
    db.prepare('INSERT INTO ZWAMESSAGE VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(30, 9, 0, 'Hello there', minutesAgo(1), 0, null, 'S30');
    db.close();
    expect(mac.collect(NOW).items.map((item) => item.contact)).toContain('New Person');
  });

  it('removes stored chats that are no longer chosen, and all of them on disconnect', () => {
    buildFixture();
    const mac = intake();
    mac.connect();
    mac.setSelection({ allChats: false, chatIds: [PERSON, GROUP] });
    for (const item of mac.collect(NOW).items) store.upsertCommsItem(item);
    const stored = () => store.listComms().filter((item: CommsItem) => item.conversationKey?.startsWith('whatsapp-mac:'));
    expect(stored()).toHaveLength(2);

    mac.setSelection({ allChats: false, chatIds: [GROUP] });
    expect(stored().map((item) => item.conversationKey)).toEqual([`whatsapp-mac:${GROUP}`]);

    const after = mac.disconnect();
    expect(after).toMatchObject({ state: 'not_connected', connected: false, selection: { allChats: false, chatIds: [] } });
    expect(stored()).toEqual([]);
    expect(mac.collect(NOW).items).toEqual([]);
  });

  it('waits on the user when the person last sent a voice note or a photo', () => {
    buildFixture();
    const db = new DatabaseSync(paths.dbPath);
    db.prepare('INSERT INTO ZWAMESSAGE VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(31, 2, 0, null, minutesAgo(1), 3, null, 'S31');
    db.close();
    const mac = intake();
    mac.connect();
    mac.setSelection({ allChats: false, chatIds: [OTHER] });
    const [item] = mac.collect(NOW).items;
    expect(item.messages?.at(-1)?.text).toBe('[Voice note]');
    expect(item).toMatchObject({ direction: 'inbound', state: 'needs_reply', waitReason: null });

    // The tidy-up reads the stored item with the same rule, while a vault log's stub still waits on nobody.
    expect(classifyStoredCommsItem(item)).toMatchObject({ state: 'needs_reply', waitReason: null });
    const fromVault = { ...item, conversationKey: 'whatsapp:2026-12-20-example-contact', sourceFile: '2026-12-20-example-contact-whatsapp.md' };
    expect(classifyStoredCommsItem(fromVault)).toMatchObject({ state: 'waiting', waitReason: 'bridge_stub' });
  });

  it('keeps the media note in front of a caption', () => {
    buildFixture();
    const db = new DatabaseSync(paths.dbPath);
    db.prepare('INSERT INTO ZWAMESSAGE VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(32, 2, 0, 'the receipt', minutesAgo(1), 1, null, 'S32');
    db.close();
    const mac = intake();
    mac.connect();
    mac.setSelection({ allChats: false, chatIds: [OTHER] });
    const [item] = mac.collect(NOW).items;
    expect(item.messages?.at(-1)?.text).toBe('[Photo] the receipt');
  });

  it('keeps a chat archived, or cleared, before the update that put the note in front of a caption', () => {
    buildFixture();
    const db = new DatabaseSync(paths.dbPath);
    db.prepare('INSERT INTO ZWAMESSAGE VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(32, 2, 0, 'the receipt', minutesAgo(1), 1, null, 'S32');
    db.close();
    const mac = intake();
    mac.connect();
    mac.setSelection({ allChats: false, chatIds: [OTHER] });
    const [item] = mac.collect(NOW).items;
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

  it('keeps a chat archived, or cleared, on the build that stored the note in its key', () => {
    buildFixture();
    const db = new DatabaseSync(paths.dbPath);
    db.prepare('INSERT INTO ZWAMESSAGE VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(32, 2, 0, 'the receipt', minutesAgo(1), 1, null, 'S32');
    db.close();
    const mac = intake();
    mac.connect();
    mac.setSelection({ allChats: false, chatIds: [OTHER] });
    const [item] = mac.collect(NOW).items;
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

  it('reads a chat that holds only what the user sent', () => {
    buildFixture();
    const db = new DatabaseSync(paths.dbPath);
    db.prepare('INSERT INTO ZWACHATSESSION VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(9, '15550009999@s.whatsapp.net', 'New Person', minutesAgo(1), 0, 0, 0, 0);
    db.prepare('INSERT INTO ZWAMESSAGE VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(40, 9, 1, null, minutesAgo(1), 15, null, 'S40');
    db.close();
    const mac = intake();
    mac.connect();
    mac.setSelection({ allChats: false, chatIds: ['15550009999@s.whatsapp.net'] });
    const [item] = mac.collect(NOW).items;
    expect(item).toMatchObject({ contact: 'New Person' });
    expect(item.state).not.toBe('needs_reply');
  });

  it('drops conversations read before a Disconnect or a changed choice', () => {
    buildFixture();
    const mac = intake();
    mac.connect();
    mac.setSelection({ allChats: false, chatIds: [PERSON, GROUP] });
    const read = mac.collect(NOW).items;
    expect(read).toHaveLength(2);
    mac.setSelection({ allChats: false, chatIds: [GROUP] });
    expect(mac.keepChosen(read).map((item) => item.conversationKey)).toEqual([`whatsapp-mac:${GROUP}`]);
    mac.setSelection({ allChats: true, chatIds: [] });
    expect(mac.keepChosen(read)).toHaveLength(2);
    mac.disconnect();
    expect(mac.keepChosen(read)).toEqual([]);
  });

  it('keeps stored chats and reads nothing when the schema differs', () => {
    buildFixture();
    const mac = intake();
    mac.connect();
    mac.setSelection({ allChats: true, chatIds: [] });
    for (const item of mac.collect(NOW).items) store.upsertCommsItem(item);
    fs.rmSync(paths.dbPath);
    fs.rmSync(`${paths.dbPath}-wal`, { force: true });
    fs.rmSync(`${paths.dbPath}-shm`, { force: true });
    buildFixture({ dropColumns: [{ table: 'ZWACHATSESSION', column: 'ZSESSIONTYPE' }] });
    const status = mac.status();
    expect(status.state).toBe('schema_mismatch');
    expect(status.message).toContain('ZWACHATSESSION.ZSESSIONTYPE');
    expect(mac.collect(NOW)).toEqual({ items: [], ok: false });
    expect(store.listComms().filter((item) => item.conversationKey?.startsWith('whatsapp-mac:'))).toHaveLength(3);
  });

  it('has a row for Health only while the chosen chats cannot be read, in words without a column name', () => {
    buildFixture();
    const mac = intake();
    mac.connect();
    expect(mac.health()).toEqual([]);
    mac.setSelection({ allChats: true, chatIds: [] });
    mac.collect(NOW);
    expect(mac.health()).toEqual([]);

    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${paths.dbPath}${suffix}`, { force: true });
    buildFixture({ dropColumns: [{ table: 'ZWACHATSESSION', column: 'ZSESSIONTYPE' }] });
    mac.collect(NOW + 60_000);
    const [row, ...more] = mac.health();
    expect(more).toEqual([]);
    expect(row).toMatchObject({
      id: 'connector:whatsapp', category: 'connector', state: 'broken',
      lastCheckedAt: new Date(NOW + 60_000).toISOString(), lastSuccessAt: new Date(NOW).toISOString(),
    });
    expect(row.summary).not.toMatch(/ZWACHAT|Missing/);

    // Without a chosen chat there is nothing that could be read, so nothing is wrong either.
    mac.setSelection({ allChats: false, chatIds: [] });
    expect(mac.health()).toEqual([]);
    mac.setSelection({ allChats: true, chatIds: [] });
    mac.disconnect();
    expect(mac.health()).toEqual([]);
  });
});

describe('WhatsApp routes', () => {
  let running: Awaited<ReturnType<typeof createApp>> | undefined;
  afterEach(async () => {
    await running?.app.close();
    running = undefined;
  });

  async function start(platform: NodeJS.Platform) {
    running = await createApp({
      dbPath: ':memory:', disableTimer: true, webDistDir: path.join(dir, 'no-web'),
      configOverride: makeConfig(), onboardingAutoStart: false,
      whatsapp: { platform, paths, env: {}, executablePath: '/opt/node/bin/node' },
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

  it('does not count a sticker from the user as an answer, in the rules or for the model', () => {
    const chat = {
      conversationKey: `whatsapp-mac:${PERSON}`, channel: 'WhatsApp', contact: 'Alex Example', preview: '', fullText: '',
      direction: 'inbound', state: 'needs_reply',
      messages: [
        { id: '1', sender: 'Alex Example', isOperator: false, sentAt: null, text: '[Photo] the receipt' },
        { id: '2', sender: 'You', isOperator: true, sentAt: null, text: '[Sticker]' },
      ],
    } as unknown as CommsItem;
    expect(classifyStoredCommsItem(chat)).toMatchObject({ state: 'needs_reply' });
    expect(buildReconcileCommsEvidence(chat).complete).toBe(false);
  });

  it('counts a voice note from the user as an answer, and keeps the model off a sticker-only answer', () => {
    const item = (messages: { isOperator: boolean; text: string }[]) =>
      ({
        conversationKey: `whatsapp-mac:${PERSON}`, channel: 'WhatsApp', contact: 'Alex Example', preview: '', fullText: '',
        direction: 'inbound', state: 'needs_reply',
        messages: messages.map((m, i) => ({ id: String(i), sender: m.isOperator ? 'You' : 'Alex Example', sentAt: null, ...m })),
      }) as unknown as CommsItem;
    const voice = item([{ isOperator: false, text: 'Can you explain the invoice?' }, { isOperator: true, text: '[Voice note]' }]);
    expect(classifyStoredCommsItem(voice)).toMatchObject({ state: 'waiting', waitReason: 'operator_replied' });
    expect(buildReconcileCommsEvidence(voice).complete).toBe(true);
    const sticker = item([{ isOperator: false, text: 'Can we meet at 5?' }, { isOperator: true, text: '[Sticker]' }]);
    expect(classifyStoredCommsItem(sticker)).toMatchObject({ state: 'needs_reply' });
    expect(buildReconcileCommsEvidence(sticker).complete).toBe(false);
  });

  it('keeps the model off chats waiting on media, captioned or not, until the user answers', () => {
    const msg = (id: string, isOperator: boolean, text: string) =>
      ({ id, sender: isOperator ? 'You' : 'Alex Example', isOperator, sentAt: null, text });
    const chat = (messages: ReturnType<typeof msg>[], conversationKey = `whatsapp-mac:${PERSON}`) =>
      ({ conversationKey, messages }) as unknown as CommsItem;
    const open = [msg('1', false, 'Hi'), msg('2', true, 'Hello'), msg('3', false, '[Photo] the receipt')];
    expect(buildReconcileCommsEvidence(chat(open)).complete).toBe(false);
    expect(buildReconcileCommsEvidence(chat([msg('1', false, '[Voice note]')])).complete).toBe(false);
    const answered = [msg('1', false, '[Voice note]'), msg('2', true, 'Got it, thanks'), msg('3', false, 'Great')];
    expect(buildReconcileCommsEvidence(chat(answered)).complete).toBe(true);
    // A sticker after the user's answer is a reaction: it waits on nobody, and the model may decide.
    const sticker = [msg('1', false, 'Can you send it?'), msg('2', true, 'Sent'), msg('3', false, '[Sticker]')];
    expect(buildReconcileCommsEvidence(chat(sticker)).complete).toBe(true);
    expect(classifyStoredCommsItem({ ...chat(sticker), channel: 'WhatsApp', preview: '', fullText: '', contact: 'Alex Example', direction: 'inbound', state: 'needs_reply' } as CommsItem))
      .toMatchObject({ state: 'waiting', waitReason: 'bridge_stub' });
    // A vault log's stub is not media Dusk read, so the usual rules apply.
    expect(buildReconcileCommsEvidence(chat([msg('1', false, '[Voice note]')], 'whatsapp:2026-12-20-example')).complete).toBe(true);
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
    const model = vi.spyOn(llm, 'runStructuredLlm').mockResolvedValue({ ok: true, data: { resolvedIds: [before!.id] } });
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
