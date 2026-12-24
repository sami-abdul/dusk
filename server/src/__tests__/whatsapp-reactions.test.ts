import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FULL_DISK_ACCESS_SETTINGS_URL, type FullDiskAccessHelp } from '@dusk/shared/whatsapp';
import { createWhatsAppMacAdapter, type WhatsAppMacOptions, type WhatsAppMacPaths } from '../adapters/whatsapp-mac.js';
import { parseReceiptInfoReactions } from '../adapters/whatsapp-mac-reactions.js';
import { classifyCommsAttention, openMessages } from '../collectors/comms.js';
import { aboutPerson } from '../comms/about.js';
import { dealtWithUpTo } from '../comms/first-look.js';
import { LinkedWork } from '../comms/linked-work.js';
import { CommsPeople } from '../comms/people.js';
import { CommsSummaries } from '../comms/summaries.js';
import { loadConfig } from '../config.js';
import { commsEventKey, Store } from '../db.js';
import type { CommsMessage, RuntimeConfig } from '../types.js';
import { WhatsAppIntake } from '../whatsapp/intake.js';

const CORE_DATA_EPOCH_S = 978_307_200;
const coreData = (ms: number) => ms / 1000 - CORE_DATA_EPOCH_S;
const NOW = Date.parse('2026-12-24T20:00:00Z');
const minutesAgo = (minutes: number) => coreData(NOW - minutes * 60_000);

const OWN_PHONE = '15550009999';
const OWN_LID = '123450000000099';
const DANA_JID = '15550001111@s.whatsapp.net';
const MIRA_JID = '15550002222@s.whatsapp.net';
const GROUP_JID = '120363000000000042@g.us';

const utf8 = new TextEncoder();

function encodeVarint(value: bigint | number): number[] {
  let v = typeof value === 'bigint' ? value : BigInt(value);
  const out: number[] = [];
  do {
    let byte = Number(v & 0x7fn);
    v >>= 7n;
    if (v > 0n) byte |= 0x80;
    out.push(byte);
  } while (v > 0n);
  return out;
}

function encodeBytesField(fieldNumber: number, bytes: Uint8Array): Uint8Array {
  const tag = encodeVarint((fieldNumber << 3) | 2);
  const len = encodeVarint(bytes.length);
  const out = new Uint8Array(tag.length + len.length + bytes.length);
  out.set(tag, 0);
  out.set(len, tag.length);
  out.set(bytes, tag.length + len.length);
  return out;
}

function encodeStringField(fieldNumber: number, value: string): Uint8Array {
  return encodeBytesField(fieldNumber, utf8.encode(value));
}

function encodeVarintField(fieldNumber: number, value: number | bigint): Uint8Array {
  const tag = encodeVarint((fieldNumber << 3) | 0);
  const val = encodeVarint(value);
  return new Uint8Array([...tag, ...val]);
}

function concatBytes(...chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

function encodeFlatReaction(senderJid: string, emoji: string, opts: { emojiField?: 2 | 3; unixSeconds?: number } = {}): Uint8Array {
  const parts: Uint8Array[] = [];
  if (senderJid !== '') parts.push(encodeStringField(1, senderJid));
  parts.push(encodeStringField(opts.emojiField ?? 2, emoji));
  if (opts.unixSeconds !== undefined) parts.push(encodeVarintField(opts.emojiField === 3 ? 2 : 3, opts.unixSeconds));
  return encodeBytesField(7, concatBytes(...parts));
}

function encodeNestedReaction(senderJid: string, emoji: string, unixMs?: number): Uint8Array {
  const valParts: Uint8Array[] = [encodeStringField(1, emoji)];
  if (unixMs !== undefined) valParts.push(encodeVarintField(2, unixMs));
  const entry = concatBytes(
    ...(senderJid ? [encodeStringField(1, senderJid)] : []),
    encodeBytesField(2, concatBytes(...valParts))
  );
  return encodeBytesField(7, entry);
}

describe('ZRECEIPTINFO protobuf reaction parser', () => {
  it('parses flat and nested field 7 reactions, multi-byte varint payloads, VS16/ZWJ emojis, retractions, and oldest-first ordering', () => {
    const t1 = Math.floor(Date.parse('2026-12-24T19:30:00Z') / 1000);
    const t2 = Math.floor(Date.parse('2026-12-24T19:45:00Z') / 1000);
    // Include receipt metadata in fields 1 & 3 plus scalar field 7 receipt offset
    const receiptPrefix = concatBytes(
      encodeStringField(1, DANA_JID),
      encodeVarintField(3, t1 - 60),
      encodeVarintField(7, 15)
    );
    const blob = concatBytes(
      receiptPrefix,
      encodeFlatReaction(MIRA_JID, '❤️', { unixSeconds: t2 }),
      encodeFlatReaction(`${OWN_PHONE}@s.whatsapp.net`, '👍🏽', { emojiField: 3, unixSeconds: t1 }),
      // Retracted reaction from another user (added then cleared with empty emoji)
      encodeFlatReaction('15550003333@s.whatsapp.net', '🎉', { unixSeconds: t1 }),
      encodeFlatReaction('15550003333@s.whatsapp.net', '', { unixSeconds: t2 }),
      // Nested map-value shape with ZWJ emoji and Unix ms timestamp
      encodeNestedReaction('15550004444@s.whatsapp.net', '🧑‍💻', Date.parse('2026-12-24T19:35:00Z'))
    );
    const parsed = parseReceiptInfoReactions(blob);
    expect(parsed).toEqual({
      ok: true,
      reactions: [
        { senderJid: `${OWN_PHONE}@s.whatsapp.net`, emoji: '👍🏽', at: '2026-12-24T19:30:00.000Z' },
        { senderJid: '15550004444@s.whatsapp.net', emoji: '🧑‍💻', at: '2026-12-24T19:35:00.000Z' },
        { senderJid: MIRA_JID, emoji: '❤️', at: '2026-12-24T19:45:00.000Z' },
      ],
    });
  });

  it('handles multi-byte varint lengths (> 127 bytes) without truncating later reactions', () => {
    const entries = Array.from({ length: 12 }, (_, i) =>
      encodeFlatReaction(`1555000${String(1000 + i)}@s.whatsapp.net`, '🔥', {
        unixSeconds: Math.floor(Date.parse('2026-12-24T19:00:00Z') / 1000) + i * 60,
      })
    );
    const blob = concatBytes(...entries);
    expect(blob.length).toBeGreaterThan(200);
    const parsed = parseReceiptInfoReactions(blob);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.reactions).toHaveLength(12);
    expect(parsed.reactions[11]!.senderJid).toBe('15550001011@s.whatsapp.net');
  });

  it('rejects bplist, truncated blobs, and unexpected field 7 shapes instead of guessing', () => {
    expect(parseReceiptInfoReactions(utf8.encode('bplist00\x00\x01'))).toEqual({ ok: false, reason: 'bplist' });
    expect(parseReceiptInfoReactions(new Uint8Array([0x3a, 0x20, 0x0a]))).toEqual({ ok: false, reason: 'invalid_protobuf' });
    // Field 7 entry whose field 2 is plain prose, not an emoji
    const badEntry = encodeBytesField(7, concatBytes(encodeStringField(1, DANA_JID), encodeStringField(2, 'hello world')));
    expect(parseReceiptInfoReactions(badEntry)).toEqual({ ok: false, reason: 'unexpected_shape' });
  });
});

describe('dealtWithUpTo and attention classification', () => {
  const msg = (id: string, sender: string, isOperator: boolean, text: string, reactions?: CommsMessage['reactions']): CommsMessage => ({
    id, sender, isOperator, sentAt: '2026-12-24T19:00:00.000Z', text, ...(reactions ? { reactions } : {}),
  });

  it('settles everything up to the last inbound message with an own reaction, even with earlier questions and ? links', () => {
    const messages: CommsMessage[] = [
      msg('m1', 'Mira Holt', false, 'Can we publish the update today?'),
      msg('m2', 'Operator', true, 'Go ahead.'),
      msg('m3', 'Mira Holt', false, '@You the post went live https://northwind.example/search?q=launch', [
        { emoji: '🔥', by: 'you', at: '2026-12-24T19:30:00.000Z' },
      ]),
    ];
    expect(dealtWithUpTo(messages)).toBe(2);
    const result = classifyCommsAttention({
      channel: 'WhatsApp',
      operatorNames: ['Operator'],
      parsed: { lastSender: 'Mira Holt', lastLine: messages[2]!.text, tailBlock: '', isOperatorLast: false, messages },
    });
    expect(result).toEqual({ direction: 'inbound', state: 'waiting', waitReason: 'operator_reacted' });
  });

  it('keeps messages after the reacted message waiting and omits settled earlier asks from openMessages', () => {
    const messages: CommsMessage[] = [
      msg('m1', 'Dana Reyes', false, 'Can you check the first draft?'),
      msg('m2', 'Dana Reyes', false, 'Sent the updated draft.', [{ emoji: '👍', by: 'you', at: '2026-12-24T19:10:00.000Z' }]),
      msg('m3', 'Dana Reyes', false, 'Also, what time works tomorrow?'),
    ];
    expect(dealtWithUpTo(messages)).toBe(1);
    const result = classifyCommsAttention({
      channel: 'WhatsApp',
      operatorNames: ['Operator'],
      parsed: { lastSender: 'Dana Reyes', lastLine: messages[2]!.text, tailBlock: '', isOperatorLast: false, messages },
    });
    expect(result).toEqual({ direction: 'inbound', state: 'needs_reply', waitReason: null });
    const open = openMessages({
      id: 'c1', workspace: 'studio', channel: 'WhatsApp', direction: 'inbound', state: 'needs_reply',
      contact: 'Dana Reyes', subject: 'Dana Reyes', preview: '', fullText: '', messages,
      sourceFile: null, threadId: null, threadLink: null, createdAt: '2026-12-24T19:00:00.000Z', updatedAt: '2026-12-24T19:20:00.000Z',
    });
    expect(open.map((o) => o.message.id)).toEqual(['m3']);
  });

  it('ignores others reactions and own reactions on operator messages', () => {
    const messages: CommsMessage[] = [
      msg('m1', 'Operator', true, 'Sending now.', [{ emoji: '🔥', by: 'you', at: null }]),
      msg('m2', 'Dana Reyes', false, 'Can we shift Friday?', [{ emoji: '👀', by: 'other', name: 'Mira Holt', at: null }]),
    ];
    expect(dealtWithUpTo(messages)).toBe(-1);
    const result = classifyCommsAttention({
      channel: 'WhatsApp',
      operatorNames: ['Operator'],
      parsed: { lastSender: 'Dana Reyes', lastLine: messages[1]!.text, tailBlock: '', isOperatorLast: false, messages },
    });
    expect(result).toEqual({ direction: 'inbound', state: 'needs_reply', waitReason: null });
  });

  it('settles a group question asked by somebody else when the operator reacts to it or a later group message', () => {
    const messages: CommsMessage[] = [
      msg('m1', 'Mira Holt', false, 'Can you sign off on the launch checklist?'),
      msg('m2', 'Dana Reyes', false, 'I uploaded the final screenshots too.', [
        { emoji: '✅', by: 'you', at: '2026-12-24T19:40:00.000Z' },
      ]),
    ];
    expect(dealtWithUpTo(messages)).toBe(1);
    expect(
      classifyCommsAttention({
        channel: 'WhatsApp',
        operatorNames: ['Operator'],
        parsed: { lastSender: 'Dana Reyes', lastLine: messages[1]!.text, tailBlock: '', isOperatorLast: false, messages },
      })
    ).toEqual({ direction: 'inbound', state: 'waiting', waitReason: 'operator_reacted' });
  });
});

describe('WhatsApp desktop reactions end-to-end', () => {
  let dir: string;
  let paths: WhatsAppMacPaths;
  let store: Store;
  let config: RuntimeConfig;

  const macos = {
    fullDiskAccess: async (): Promise<FullDiskAccessHelp> => ({
      name: 'Terminal', path: '/System/Applications/Utilities/Terminal.app', kind: 'app',
      settingsUrl: FULL_DISK_ACCESS_SETTINGS_URL, confirms: false, unlisted: false,
    }),
  };

  function createDb(opts: { includeInfoTable?: boolean; receiptByMsgPk?: Record<number, Uint8Array | null>; oldChatDays?: number } = {}) {
    fs.mkdirSync(path.dirname(paths.dbPath), { recursive: true });
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${paths.dbPath}${suffix}`, { force: true });
    const db = new DatabaseSync(paths.dbPath);
    db.exec(`CREATE TABLE ZWACHATSESSION (
      Z_PK INTEGER PRIMARY KEY, ZCONTACTJID VARCHAR, ZPARTNERNAME VARCHAR,
      ZLASTMESSAGEDATE TIMESTAMP, ZSESSIONTYPE INTEGER, ZARCHIVED INTEGER, ZHIDDEN INTEGER, ZREMOVED INTEGER
    )`);
    const withInfo = opts.includeInfoTable !== false;
    db.exec(`CREATE TABLE ZWAMESSAGE (
      Z_PK INTEGER PRIMARY KEY, ZCHATSESSION INTEGER, ZISFROMME INTEGER, ZTEXT VARCHAR,
      ZMESSAGEDATE TIMESTAMP, ZMESSAGETYPE INTEGER, ZGROUPMEMBER INTEGER, ZSTANZAID VARCHAR${withInfo ? ', ZMESSAGEINFO INTEGER' : ''}
    )`);
    if (withInfo) {
      db.exec('CREATE TABLE ZWAMESSAGEINFO (Z_PK INTEGER PRIMARY KEY, ZRECEIPTINFO BLOB)');
    }
    db.exec('CREATE TABLE ZWAGROUPMEMBER (Z_PK INTEGER PRIMARY KEY, ZMEMBERJID VARCHAR, ZCONTACTNAME VARCHAR, ZFIRSTNAME VARCHAR)');
    db.exec('CREATE TABLE ZWAPROFILEPUSHNAME (Z_PK INTEGER PRIMARY KEY, ZJID VARCHAR, ZPUSHNAME VARCHAR)');
    db.exec(`INSERT INTO ZWAGROUPMEMBER VALUES (1, '${MIRA_JID}', 'Mira Holt', 'Mira'), (2, '${DANA_JID}', 'Dana Reyes', 'Dana')`);

    const oldDate = opts.oldChatDays ? coreData(NOW - opts.oldChatDays * 24 * 3600_000) : minutesAgo(10);
    db.prepare('INSERT INTO ZWACHATSESSION VALUES (?, ?, ?, ?, ?, 0, 0, 0)').run(1, GROUP_JID, 'Launch Crew', oldDate, 1);
    db.prepare('INSERT INTO ZWACHATSESSION VALUES (?, ?, ?, ?, ?, 0, 0, 0)').run(2, DANA_JID, 'Dana Reyes', minutesAgo(5), 0);

    const insertMsg = (pk: number, chatPk: number, fromMe: number, text: string, at: number, memberPk: number | null, stanza: string) => {
      const blob = opts.receiptByMsgPk?.[pk] ?? null;
      if (withInfo && blob !== null) {
        db.prepare('INSERT INTO ZWAMESSAGEINFO VALUES (?, ?)').run(pk, blob);
        db.prepare('INSERT INTO ZWAMESSAGE VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)').run(pk, chatPk, fromMe, text, at, memberPk, stanza, pk);
      } else if (withInfo) {
        db.prepare('INSERT INTO ZWAMESSAGE VALUES (?, ?, ?, ?, ?, 0, ?, ?, NULL)').run(pk, chatPk, fromMe, text, at, memberPk, stanza);
      } else {
        db.prepare('INSERT INTO ZWAMESSAGE VALUES (?, ?, ?, ?, ?, 0, ?, ?)').run(pk, chatPk, fromMe, text, at, memberPk, stanza);
      }
    };
    insertMsg(1, 1, 1, 'Can you send me the studio lease?', oldDate - 3600, null, 'G1');
    insertMsg(2, 1, 0, 'Also, can we shift the launch to Thursday?', oldDate, 1, 'G2');
    insertMsg(3, 2, 0, 'Can we move Friday to 14:00?', minutesAgo(5), null, 'D1');
    db.close();
  }

  function makeIntake(options: WhatsAppMacOptions = {}) {
    const adp = createWhatsAppMacAdapter({
      platform: 'darwin',
      paths,
      userIds: async () => ({ phone: OWN_PHONE, linked: OWN_LID }),
      ...options,
    });
    return new WhatsAppIntake(store, config, adp, macos);
  }

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-reactions-'));
    paths = {
      dbPath: path.join(dir, 'ChatStorage.sqlite'),
      settingsPath: path.join(dir, 'settings.plist'),
      appPaths: [path.join(dir, 'WhatsApp.app')],
    };
    store = new Store(':memory:');
    config = {
      ...loadConfig(dir, {}, 'linux'),
      vaultDir: '', t3HistoryBin: path.join(dir, 'no'), t3CliBin: path.join(dir, 'no'),
      wattsonDir: path.join(dir, 'no'), t3WatchEntry: path.join(dir, 'no'),
      linearEnvFile: path.join(dir, 'no'), planeEnvFile: path.join(dir, 'no'), t3DataDir: path.join(dir, 'no'),
      operatorNames: ['Operator'],
      workspaces: [{ id: 'studio', label: 'Studio', threadTitlePatterns: [], commsFilePatterns: [], trackerSources: [] }],
    };
  });

  afterEach(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('settles a waiting chat when the operator reacts, updates without changing commsEventKey, and reopens if retracted', async () => {
    createDb();
    const mac = makeIntake();
    await mac.connect();
    await mac.setSelection({ allChats: true, chatIds: [] });

    // Initial read: both chats wait on the operator
    const first = await mac.collect(NOW);
    expect(first.ok).toBe(true);
    for (const item of first.items) store.upsertCommsItem(item);
    const groupRowBefore = store.listComms().find((c) => c.contact === 'Launch Crew')!;
    expect(groupRowBefore.state).toBe('needs_reply');
    const keyBefore = commsEventKey(groupRowBefore);
    const people = new CommsPeople(store, config);
    expect(people.list().find((p) => p.name === 'Launch Crew')?.next).toBe('you');

    // Operator reacts 🔥 on WhatsApp (via LID) and Dana reacts 👏 on the same message; no message or chat date changes
    const reactedAt = Math.floor((NOW - 120_000) / 1000);
    const db = new DatabaseSync(paths.dbPath);
    const blob = concatBytes(
      encodeFlatReaction(`${OWN_LID}@lid`, '🔥', { unixSeconds: reactedAt }),
      encodeFlatReaction(DANA_JID, '👏', { unixSeconds: reactedAt + 10 })
    );
    db.prepare('INSERT INTO ZWAMESSAGEINFO VALUES (2, ?)').run(blob);
    db.prepare('UPDATE ZWAMESSAGE SET ZMESSAGEINFO = 2 WHERE Z_PK = 2').run();
    db.close();
    // Bump mtime slightly so file signature changes even inside the same ms
    const future = new Date(Date.now() + 2000);
    fs.utimesSync(paths.dbPath, future, future);

    const second = await mac.collect(NOW + 60_000);
    for (const item of second.items) store.upsertCommsItem(item);
    const groupRowAfter = store.getCommsById(groupRowBefore.id)!;
    expect(commsEventKey(groupRowAfter)).toBe(keyBefore);
    expect(groupRowAfter).toMatchObject({ state: 'waiting', waitReason: 'operator_reacted' });
    expect(groupRowAfter.messages?.[1]?.reactions).toEqual([
      { emoji: '🔥', by: 'you', at: new Date(reactedAt * 1000).toISOString() },
      { emoji: '👏', by: 'other', name: 'Dana Reyes', at: new Date((reactedAt + 10) * 1000).toISOString() },
    ]);
    // CommsPeople sees the change via SQLite trigger and moves Launch Crew out of "Your turn"
    expect(people.list().find((p) => p.name === 'Launch Crew')?.next).toBe('none');
    const about = aboutPerson(groupRowAfter.id, {
      store, people, summaries: new CommsSummaries(store), linkedWork: new LinkedWork(store), config, hiddenGroups: () => new Set(),
    });
    expect(about?.status.line).toBe('You reacted with 🔥. Nobody waits for you.');
    expect(about?.waitingOnThem.some((p) => p.text.includes('studio lease'))).toBe(true);
    expect(mac.health()).toEqual([]);

    // Operator takes back their 🔥 reaction (empty emoji) — chat returns to Waiting on you!
    const db2 = new DatabaseSync(paths.dbPath);
    const retractedBlob = concatBytes(
      encodeFlatReaction(`${OWN_LID}@lid`, '', { unixSeconds: reactedAt + 30 }),
      encodeFlatReaction(DANA_JID, '👏', { unixSeconds: reactedAt + 10 })
    );
    db2.prepare('UPDATE ZWAMESSAGEINFO SET ZRECEIPTINFO = ? WHERE Z_PK = 2').run(retractedBlob);
    db2.close();
    const future2 = new Date(Date.now() + 4000);
    fs.utimesSync(paths.dbPath, future2, future2);

    const third = await mac.collect(NOW + 120_000);
    for (const item of third.items) store.upsertCommsItem(item);
    const groupRowReopened = store.getCommsById(groupRowBefore.id)!;
    expect(groupRowReopened).toMatchObject({ state: 'needs_reply', waitReason: null });
    expect(groupRowReopened.messages?.[1]?.reactions).toEqual([
      { emoji: '👏', by: 'other', name: 'Dana Reyes', at: new Date((reactedAt + 10) * 1000).toISOString() },
    ]);
    expect(people.list().find((p) => p.name === 'Launch Crew')?.next).toBe('you');
  });

  it('reads no reactions and reports one plain Health line when the reaction schema or blob shape does not match', async () => {
    // 1. Missing ZWAMESSAGEINFO table
    createDb({ includeInfoTable: false });
    const mac = makeIntake();
    await mac.connect();
    await mac.setSelection({ allChats: true, chatIds: [] });
    const res1 = await mac.collect(NOW);
    expect(res1.ok).toBe(true);
    expect(res1.items).toHaveLength(2);
    expect(res1.items.every((item) => item.messages?.every((m) => m.reactions === undefined))).toBe(true);
    const health1 = mac.health();
    expect(health1).toHaveLength(1);
    expect(health1[0]).toMatchObject({
      id: 'connector:whatsapp:reactions',
      category: 'connector',
      state: 'degraded',
      summary: 'Reactions cannot be read with this version of WhatsApp',
    });
    expect(JSON.stringify(health1[0])).not.toMatch(/ZWA|ZRECEIPT/i);

    // 2. One message has a valid reaction, another has a legacy bplist blob -> read NOTHING of reactions
    createDb({
      receiptByMsgPk: {
        2: encodeFlatReaction('', '🔥', { unixSeconds: Math.floor(NOW / 1000) }),
        3: utf8.encode('bplist00\x00\x01'),
      },
    });
    const future = new Date(Date.now() + 6000);
    fs.utimesSync(paths.dbPath, future, future);
    const res2 = await mac.collect(NOW + 60_000);
    expect(res2.ok).toBe(true);
    expect(res2.items).toHaveLength(2);
    expect(res2.items.every((item) => item.messages?.every((m) => m.reactions === undefined))).toBe(true);
    expect(mac.health()).toHaveLength(1);
  });

  it('re-reads a stored waiting chat older than 7 days so a late reaction still settles it', async () => {
    createDb({ oldChatDays: 10 });
    const mac = makeIntake();
    await mac.connect();
    await mac.setSelection({ allChats: true, chatIds: [] });
    // Seed the older waiting chat into Store (as if read earlier while it was inside 7 days)
    const seeded = await mac.collect(NOW - 5 * 24 * 3600_000);
    for (const item of seeded.items) store.upsertCommsItem(item);
    const groupRow = store.listComms().find((c) => c.contact === 'Launch Crew')!;
    expect(groupRow.state).toBe('needs_reply');

    // Now at NOW (10 days later), operator reacts with 👍 without changing ZLASTMESSAGEDATE
    const db = new DatabaseSync(paths.dbPath);
    db.prepare('INSERT INTO ZWAMESSAGEINFO VALUES (2, ?)').run(encodeFlatReaction('', '👍'));
    db.prepare('UPDATE ZWAMESSAGE SET ZMESSAGEINFO = 2 WHERE Z_PK = 2').run();
    db.close();
    const future = new Date(Date.now() + 8000);
    fs.utimesSync(paths.dbPath, future, future);

    const after = await mac.collect(NOW);
    for (const item of after.items) store.upsertCommsItem(item);
    expect(store.getCommsById(groupRow.id)).toMatchObject({ state: 'waiting', waitReason: 'operator_reacted' });

    // Retracting the reaction on that older (>7d) chat brings it back to needs_reply
    const db2 = new DatabaseSync(paths.dbPath);
    db2.prepare('UPDATE ZWAMESSAGEINFO SET ZRECEIPTINFO = ? WHERE Z_PK = 2').run(encodeFlatReaction('', ''));
    db2.close();
    const later = new Date(Date.now() + 12000);
    fs.utimesSync(paths.dbPath, later, later);

    const retracted = await mac.collect(NOW + 60_000);
    for (const item of retracted.items) store.upsertCommsItem(item);
    expect(store.getCommsById(groupRow.id)).toMatchObject({ state: 'needs_reply', waitReason: null });
  });

  it('parses nested map-value reaction blobs without a timestamp cleanly without control bytes', () => {
    // Nested protobuf { 1: '🔥' } starts with 0x0a 0x04 which is valid UTF-8 if not guarded against control chars.
    const nestedValue = encodeStringField(1, '🔥');
    const entry = concatBytes(encodeStringField(1, DANA_JID), encodeBytesField(2, nestedValue));
    const blob = encodeBytesField(7, entry);
    expect(parseReceiptInfoReactions(blob)).toEqual({
      ok: true,
      reactions: [{ senderJid: DANA_JID, emoji: '🔥', at: null }],
    });
  });

  it('counts any emoji from the operator as an answer, including flags, keycaps, skin tones, and symbols', () => {
    for (const emoji of ['👍', '❤️', '🔥', '😂', '🙏', '💯', '1️⃣', '🇩🇪', '👍🏽', '🫡', '🆗', '👀']) {
      const msg: CommsMessage = {
        id: 'm1',
        sender: 'Mira Holt',
        isOperator: false,
        sentAt: '2026-12-24T19:00:00.000Z',
        text: 'Can you approve the deck?',
        reactions: [{ emoji, by: 'you', at: '2026-12-24T19:05:00.000Z' }],
      };
      expect(
        classifyCommsAttention({
          channel: 'WhatsApp',
          parsed: { lastSender: 'Mira Holt', lastLine: msg.text, tailBlock: msg.text, isOperatorLast: false, messages: [msg] },
        }),
        emoji
      ).toEqual({ direction: 'inbound', state: 'waiting', waitReason: 'operator_reacted' });
    }
  });
});
