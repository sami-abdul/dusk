import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hasQuestionMark } from '@dusk/shared/comms-people';
import { getActionableHealthSummary } from '@dusk/shared/sorting';
import { FULL_DISK_ACCESS_SETTINGS_URL, type FullDiskAccessHelp, WHATSAPP_MAC_KEY_PREFIX, whatsappMacConversationKey } from '@dusk/shared/whatsapp';
import { createWhatsAppMacAdapter, type WhatsAppMacOptions, type WhatsAppMacPaths } from '../adapters/whatsapp-mac.js';
import {
  MAX_REACTIONS_PER_MESSAGE,
  MAX_RECEIPT_INFO_BYTES,
  parseReceiptInfoReactions,
} from '../adapters/whatsapp-mac-reactions.js';
import { classifyCommsAttention, openMessages } from '../collectors/comms.js';
import { aboutPerson } from '../comms/about.js';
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

/** Real WhatsApp 7.1 entry: reaction from another participant (1: keyId, 2: senderJid, 3: emoji, 4: tsMs). */
function encodeOtherEntry(senderJid: string, emoji: string, opts: { keyId?: string; tsMs?: number } = {}): Uint8Array {
  const parts: Uint8Array[] = [];
  if (opts.keyId !== undefined) parts.push(encodeStringField(1, opts.keyId));
  parts.push(encodeStringField(2, senderJid));
  parts.push(encodeStringField(3, emoji));
  if (opts.tsMs !== undefined) parts.push(encodeVarintField(4, opts.tsMs));
  return encodeBytesField(1, concatBytes(...parts));
}

/** Real WhatsApp 7.2 entry: reaction from the account owner (1: optional non-JID keyId, 2: emoji, 3: tsMs). */
function encodeOwnEntry(emoji: string, opts: { keyId?: string; tsMs?: number } = {}): Uint8Array {
  const parts: Uint8Array[] = [];
  if (opts.keyId !== undefined) parts.push(encodeStringField(1, opts.keyId));
  parts.push(encodeStringField(2, emoji));
  if (opts.tsMs !== undefined) parts.push(encodeVarintField(3, opts.tsMs));
  return encodeBytesField(2, concatBytes(...parts));
}

/** Wraps field 7.1 / 7.2 / 7.3 entries inside outer field 7 (ZRECEIPTINFO reactions container). */
function encodeReceiptField7(...entries: Uint8Array[]): Uint8Array {
  return encodeBytesField(7, concatBytes(...entries));
}

describe('parseReceiptInfoReactions (ZRECEIPTINFO field 7.1 and 7.2)', () => {
  it('parses 7.1 (others) and 7.2 (owner) reactions oldest-first, allows U+2139, and ignores 7.3 tallies and scalar field 7', () => {
    const t1 = Date.parse('2026-12-24T19:00:00.000Z');
    const t2 = Date.parse('2026-12-24T19:05:00.000Z');
    const t3 = Date.parse('2026-12-24T19:08:00.000Z');
    const receiptMeta = encodeStringField(1, 'delivery-meta');
    const scalar7 = encodeVarintField(7, 42);
    const channelTally73 = encodeBytesField(3, encodeStringField(1, 'tally'));
    const blob = concatBytes(
      receiptMeta,
      scalar7,
      encodeReceiptField7(
        encodeOtherEntry(DANA_JID, 'ℹ️', { keyId: '3EB0A1', tsMs: t2 }),
        encodeOwnEntry('🔥', { keyId: '3EB0A2', tsMs: t1 }),
        encodeOtherEntry(MIRA_JID, '👍🏽', { keyId: '3EB0A3', tsMs: t3 }),
        channelTally73
      )
    );
    expect(parseReceiptInfoReactions(blob)).toEqual({
      ok: true,
      reactions: [
        { fromOwner: true, senderJid: '', emoji: '🔥', at: '2026-12-24T19:00:00.000Z' },
        { fromOwner: false, senderJid: DANA_JID, emoji: 'ℹ️', at: '2026-12-24T19:05:00.000Z' },
        { fromOwner: false, senderJid: MIRA_JID, emoji: '👍🏽', at: '2026-12-24T19:08:00.000Z' },
      ],
    });
  });

  it('removes retracted reactions (empty emoji) for both owner (7.2) and others (7.1)', () => {
    const t1 = Date.parse('2026-12-24T19:00:00.000Z');
    const blob = encodeReceiptField7(
      encodeOwnEntry('🔥', { keyId: '3EB0A1', tsMs: t1 }),
      encodeOtherEntry(DANA_JID, '👍', { keyId: '3EB0A2', tsMs: t1 + 1000 }),
      encodeOwnEntry('', { keyId: '3EB0A3', tsMs: t1 + 2000 }),
      encodeOtherEntry(DANA_JID, '', { keyId: '3EB0A4', tsMs: t1 + 3000 })
    );
    expect(parseReceiptInfoReactions(blob)).toEqual({ ok: true, reactions: [] });
  });

  it('rejects ambiguous ownership, unreadable 7.1 sender IDs, JID in 7.2 key id, extra fields, bplist, and corrupt bytes', () => {
    // 7.1 with unreadable sender JID
    const badSender71 = encodeReceiptField7(encodeOtherEntry('not-a-jid', '👍', { keyId: '3EB0A1' }));
    expect(parseReceiptInfoReactions(badSender71)).toEqual({ ok: false, reason: 'unexpected_shape' });

    // 7.2 carrying a JID in field 1 must NOT be accepted as an own reaction
    const jidIn72 = encodeReceiptField7(encodeOwnEntry('👍', { keyId: DANA_JID }));
    expect(parseReceiptInfoReactions(jidIn72)).toEqual({ ok: false, reason: 'unexpected_shape' });

    // 7.2 carrying a bare phone number in field 1 must NOT be accepted as an own reaction
    const phoneIn72 = encodeReceiptField7(encodeOwnEntry('👍', { keyId: '15550001111' }));
    expect(parseReceiptInfoReactions(phoneIn72)).toEqual({ ok: false, reason: 'unexpected_shape' });

    // 7.2 with an unexpected extra field 4 must NOT be accepted as own
    const extraIn72 = encodeReceiptField7(
      encodeBytesField(2, concatBytes(encodeStringField(2, '👍'), encodeStringField(4, 'extra')))
    );
    expect(parseReceiptInfoReactions(extraIn72)).toEqual({ ok: false, reason: 'unexpected_shape' });

    // Legacy bplist header
    expect(parseReceiptInfoReactions(utf8.encode('bplist00\x01\x02'))).toEqual({ ok: false, reason: 'bplist' });

    // Truncated protobuf bytes
    expect(parseReceiptInfoReactions(new Uint8Array([0x3a, 0x10, 0x0a, 0x02]))).toEqual({
      ok: false,
      reason: 'invalid_protobuf',
    });

    // Prose text instead of emoji
    const prose72 = encodeReceiptField7(encodeOwnEntry('hello world'));
    expect(parseReceiptInfoReactions(prose72)).toEqual({ ok: false, reason: 'unexpected_shape' });

    // Oversized blob (>256 KB)
    expect(parseReceiptInfoReactions(new Uint8Array(MAX_RECEIPT_INFO_BYTES + 1))).toEqual({
      ok: false,
      reason: 'too_large',
    });
  });

  it('caps standing reactions per message at 200 while always keeping the owner reaction', () => {
    const entries: Uint8Array[] = [encodeOwnEntry('🔥', { keyId: '3EB0OWN', tsMs: NOW - 300_000 })];
    for (let i = 0; i < 240; i += 1) {
      const phone = `1555000${String(1000 + i)}@s.whatsapp.net`;
      entries.push(encodeOtherEntry(phone, '👍', { keyId: `3EB0K${i}`, tsMs: NOW - 240_000 + i * 1000 }));
    }
    const parsed = parseReceiptInfoReactions(encodeReceiptField7(...entries));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.reactions).toHaveLength(MAX_REACTIONS_PER_MESSAGE);
      expect(parsed.reactions.some((r) => r.fromOwner && r.emoji === '🔥')).toBe(true);
    }
  });
});

describe('first-look reaction rules (Finding 1: earlier questions stay open)', () => {
  const msg = (
    id: string, sender: string, isOperator: boolean, text: string, reactions?: CommsMessage['reactions']
  ): CommsMessage => ({
    id, sender, isOperator, sentAt: '2026-12-24T19:00:00.000Z', text, ...(reactions ? { reactions } : {}),
  });

  it('settles a statement or sequence of non-question messages (including links with ?) when the operator reacts to the last one', () => {
    const messages: CommsMessage[] = [
      msg('m1', 'Mira Holt', false, 'The build finished cleanly.'),
      msg('m2', 'Mira Holt', false, 'The release notes went live https://northwind.example/search?q=launch', [
        { emoji: '🔥', by: 'you', at: '2026-12-24T19:30:00.000Z' },
      ]),
    ];
    const result = classifyCommsAttention({
      channel: 'WhatsApp',
      operatorNames: ['Operator'],
      parsed: { lastSender: 'Mira Holt', lastLine: messages[1]!.text, tailBlock: '', isOperatorLast: false, messages },
    });
    expect(result).toEqual({ direction: 'inbound', state: 'waiting', waitReason: 'operator_reacted' });
  });

  it('keeps an earlier open message with a question mark open when the operator reacts only to a later statement (group and 1:1)', () => {
    // Group chat: Mira asks with ?, Dana posts a statement, operator reacts to Dana
    const groupMsgs: CommsMessage[] = [
      msg('g1', 'Mira Holt', false, 'Can you sign off on the checklist?'),
      msg('g2', 'Dana Reyes', false, 'I uploaded the screenshots too.', [
        { emoji: '✅', by: 'you', at: '2026-12-24T19:40:00.000Z' },
      ]),
    ];
    expect(
      classifyCommsAttention({
        channel: 'WhatsApp',
        operatorNames: ['Operator'],
        parsed: { lastSender: 'Dana Reyes', lastLine: groupMsgs[1]!.text, tailBlock: '', isOperatorLast: false, messages: groupMsgs },
      })
    ).toEqual({ direction: 'inbound', state: 'needs_reply', waitReason: null });

    // 1:1 chat: "Can you send the contract?", "Lunch was great" with heart
    const dmMsgs: CommsMessage[] = [
      msg('d1', 'Dana Reyes', false, 'Can you send the contract?'),
      msg('d2', 'Dana Reyes', false, 'Lunch was great.', [{ emoji: '❤️', by: 'you', at: '2026-12-24T19:45:00.000Z' }]),
    ];
    expect(
      classifyCommsAttention({
        channel: 'WhatsApp',
        operatorNames: ['Operator'],
        parsed: { lastSender: 'Dana Reyes', lastLine: dmMsgs[1]!.text, tailBlock: '', isOperatorLast: false, messages: dmMsgs },
      })
    ).toEqual({ direction: 'inbound', state: 'needs_reply', waitReason: null });

    const open = openMessages({
      id: 'c-dm', workspace: 'studio', channel: 'WhatsApp', direction: 'inbound', state: 'needs_reply',
      contact: 'Dana Reyes', subject: 'Dana Reyes', preview: '', fullText: '', messages: dmMsgs,
      sourceFile: null, threadId: null, threadLink: null, createdAt: '2026-12-24T19:00:00.000Z', updatedAt: '2026-12-24T19:45:00.000Z',
    });
    expect(open.map((o) => o.message.id)).toEqual(['d1']);

    // Reacting directly to the earlier question as well settles the chat
    const bothReacted: CommsMessage[] = [
      { ...dmMsgs[0]!, reactions: [{ emoji: '👍', by: 'you', at: '2026-12-24T19:46:00.000Z' }] },
      dmMsgs[1]!,
    ];
    expect(
      classifyCommsAttention({
        channel: 'WhatsApp',
        operatorNames: ['Operator'],
        parsed: { lastSender: 'Dana Reyes', lastLine: bothReacted[1]!.text, tailBlock: '', isOperatorLast: false, messages: bothReacted },
      })
    ).toEqual({ direction: 'inbound', state: 'waiting', waitReason: 'operator_reacted' });
  });

  const judge = (messages: CommsMessage[], teamMemberNames: string[] = []) => {
    const last = messages.at(-1)!;
    return classifyCommsAttention({
      channel: 'WhatsApp', operatorNames: ['Operator'], teamMemberNames,
      parsed: { lastSender: last.sender, lastLine: last.text, tailBlock: '', isOperatorLast: last.isOperator, messages },
    });
  };
  const openIds = (messages: CommsMessage[]) => openMessages({
    id: 'c', workspace: 'studio', channel: 'WhatsApp', direction: 'inbound', state: 'needs_reply',
    contact: 'Mira Holt', subject: 'Mira Holt', preview: '', fullText: '', messages,
    sourceFile: null, threadId: null, threadLink: null, createdAt: '2026-12-24T19:00:00.000Z', updatedAt: '2026-12-24T19:45:00.000Z',
  }, ['Operator']).map(({ message }) => message.id);
  const heart: CommsMessage['reactions'] = [{ emoji: '❤️', by: 'you', at: '2026-12-24T19:30:00.000Z' }];
  const waits = { direction: 'inbound', state: 'needs_reply', waitReason: null };
  const reacted = { direction: 'inbound', state: 'waiting', waitReason: 'operator_reacted' };

  it('settles a later reacted message when an operator reply stands before it', () => {
    const chat = (reply: string) => [
      msg('m1', 'Mira Holt', false, 'Should we publish the release notes this afternoon?'),
      msg('m2', 'Operator', true, reply),
      msg('m3', 'Mira Holt', false, 'The release notes went live https://northwind.example/search?q=release', heart),
    ];
    expect(judge(chat('Yes, publish the release notes this afternoon.'))).toEqual(reacted);
    // In the exact first look, any own message settles what came before it (the plan judges nuances).
    expect(judge(chat('Go ahead once the final build is green.'))).toEqual(reacted);
  });

  it('keeps an earlier unanswered question open when no own message stands between it and a later reacted message', () => {
    const contract = msg('m1', 'Mira Holt', false, 'Can you send me the contract?');
    const photos = msg('m2', 'Mira Holt', false, 'Here are the photos from dinner.', heart);
    const openBeforeReaction = [contract, photos];
    expect(judge(openBeforeReaction)).toEqual(waits);
    expect(openIds(openBeforeReaction)).toEqual(['m1']);

    // Adding a trailing thanks after the reacted message still keeps the earlier question open.
    const thanked = [contract, photos, msg('m3', 'Mira Holt', false, 'Thanks!')];
    expect(judge(thanked)).toEqual(waits);
    expect(openIds(thanked)).toEqual(['m1']);
  });

  it('never opens a chat again that is closed without the emoji', () => {
    const team = ['Dana Reyes'];
    const asked = msg('m1', 'Mira Holt', false, 'Can you send the invoice?');
    // Self-withdrawal closes on WhatsApp with or without an emoji on it.
    const withdrawn = { direction: 'inbound', state: 'waiting', waitReason: 'acknowledged' };
    expect(judge([asked, msg('m2', 'Mira Holt', false, 'Never mind, found it.')], team)).toEqual(withdrawn);
    expect(judge([asked, msg('m2', 'Mira Holt', false, 'Never mind, found it.', heart)], team)).toEqual(withdrawn);

    // Teammate public reply in a shared inbox (Missive) closes as handled_by_team with or without an emoji.
    const sharedClosed = { direction: 'inbound', state: 'waiting', waitReason: 'handled_by_team' };
    const judgeMissive = (messages: CommsMessage[]) => classifyCommsAttention({
      channel: 'Missive', operatorNames: ['Operator'], teamMemberNames: team,
      parsed: { messages, lastSender: messages.at(-1)!.sender, lastLine: messages.at(-1)!.text, isOperatorLast: false, tailBlock: '' },
    });
    const extAsk = { ...asked, external: true };
    const extReply = { ...msg('m2', 'Dana Reyes', false, 'Sent the invoice just now.'), external: true };
    expect(judgeMissive([extAsk, extReply])).toEqual(sharedClosed);
    expect(judgeMissive([extAsk, { ...extReply, reactions: heart }])).toEqual(sharedClosed);
  });

  it('settles a statement of a teammate, and lets what came after the emoji decide', () => {
    const team = ['Dana Reyes'];
    const uploaded = msg('m1', 'Dana Reyes', false, 'I uploaded the screenshots.', heart);
    expect(judge([{ ...uploaded, reactions: undefined }], team)).toEqual(waits);
    expect(judge([uploaded], team)).toEqual(reacted);
    expect(judge([uploaded, msg('m2', 'Dana Reyes', false, 'The printer is broken again.')], team)).toEqual(waits);
    // The operator asks back: now the other side has the next move.
    const asked = msg('m1', 'Mira Holt', false, 'Can you approve the deck?', heart);
    expect(judge([asked, msg('m2', 'Operator', true, 'Can you send me the logo?')]))
      .toEqual({ direction: 'waiting_external', state: 'waiting', waitReason: 'operator_replied' });
  });

  it('finds a question mark right behind a link, and none inside it', () => {
    for (const mark of ['?🙏', '?”', '?', '?)', '？']) {
      const text = `Can you check https://northwind.example/doc${mark}`;
      expect(hasQuestionMark(text), text).toBe(true);
      expect(judge([msg('m1', 'Mira Holt', false, text), msg('m2', 'Mira Holt', false, 'Lunch was great.', heart)]), text).toEqual(waits);
    }
    for (const text of ['See https://northwind.example/doc?id=7', 'See www.northwind.example/?q=ä&n=1.', 'All done.']) {
      expect(hasQuestionMark(text), text).toBe(false);
    }
  });

  it('keeps messages arriving after an old reaction waiting and omits settled earlier messages from openMessages', () => {
    const messages: CommsMessage[] = [
      msg('m1', 'Dana Reyes', false, 'Sent the updated draft.', [{ emoji: '👍', by: 'you', at: '2026-12-24T19:10:00.000Z' }]),
      msg('m2', 'Dana Reyes', false, 'Also, what time works tomorrow?'),
    ];
    expect(
      classifyCommsAttention({
        channel: 'WhatsApp',
        operatorNames: ['Operator'],
        parsed: { lastSender: 'Dana Reyes', lastLine: messages[1]!.text, tailBlock: '', isOperatorLast: false, messages },
      })
    ).toEqual({ direction: 'inbound', state: 'needs_reply', waitReason: null });
    const open = openMessages({
      id: 'c1', workspace: 'studio', channel: 'WhatsApp', direction: 'inbound', state: 'needs_reply',
      contact: 'Dana Reyes', subject: 'Dana Reyes', preview: '', fullText: '', messages,
      sourceFile: null, threadId: null, threadLink: null, createdAt: '2026-12-24T19:00:00.000Z', updatedAt: '2026-12-24T19:20:00.000Z',
    });
    expect(open.map((o) => o.message.id)).toEqual(['m2']);
  });

  it('counts any emoji (including U+2139) from the operator as an answer and ignores others reactions or reactions on own messages', () => {
    for (const emoji of ['👍', '❤️', '🔥', '😂', '🙏', '💯', '1️⃣', '🇩🇪', '👍🏽', '🫡', '🆗', '👀', 'ℹ️']) {
      const m = msg('m1', 'Mira Holt', false, 'Can you approve the deck?', [{ emoji, by: 'you', at: '2026-12-24T19:05:00.000Z' }]);
      expect(
        classifyCommsAttention({
          channel: 'WhatsApp',
          parsed: { lastSender: 'Mira Holt', lastLine: m.text, tailBlock: m.text, isOperatorLast: false, messages: [m] },
        }),
        emoji
      ).toEqual({ direction: 'inbound', state: 'waiting', waitReason: 'operator_reacted' });
    }

    const ignored: CommsMessage[] = [
      msg('m1', 'Operator', true, 'Sending now.', [{ emoji: '🔥', by: 'you', at: null }]),
      msg('m2', 'Dana Reyes', false, 'Can we shift Friday?', [{ emoji: '👀', by: 'other', name: 'Mira Holt', at: null }]),
    ];
    expect(
      classifyCommsAttention({
        channel: 'WhatsApp',
        operatorNames: ['Operator'],
        parsed: { lastSender: 'Dana Reyes', lastLine: ignored[1]!.text, tailBlock: '', isOperatorLast: false, messages: ignored },
      })
    ).toEqual({ direction: 'inbound', state: 'needs_reply', waitReason: null });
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

  it('settles a group question when the operator reacts (7.2), updates without changing commsEventKey, and reopens if retracted', async () => {
    createDb();
    const mac = makeIntake();
    await mac.connect();
    await mac.setSelection({ allChats: true, chatIds: [] });

    const first = await mac.collect(NOW);
    expect(first.ok).toBe(true);
    for (const item of first.items) store.upsertCommsItem(item);
    const groupRowBefore = store.listComms().find((c) => c.contact === 'Launch Crew')!;
    expect(groupRowBefore.state).toBe('needs_reply');
    const keyBefore = commsEventKey(groupRowBefore);
    const people = new CommsPeople(store, config);
    expect(people.list().find((p) => p.name === 'Launch Crew')?.next).toBe('you');

    // Operator reacts 🔥 (7.2) and Dana reacts 👏 (7.1) on Mira's group question; no message or chat date changes
    const reactedAtMs = NOW - 120_000;
    const db = new DatabaseSync(paths.dbPath);
    const blob = encodeReceiptField7(
      encodeOwnEntry('🔥', { keyId: '3EB0OWN1', tsMs: reactedAtMs }),
      encodeOtherEntry(DANA_JID, '👏', { keyId: '3EB0DANA1', tsMs: reactedAtMs + 10_000 })
    );
    db.prepare('INSERT INTO ZWAMESSAGEINFO VALUES (2, ?)').run(blob);
    db.prepare('UPDATE ZWAMESSAGE SET ZMESSAGEINFO = 2 WHERE Z_PK = 2').run();
    db.close();
    const future = new Date(Date.now() + 2000);
    fs.utimesSync(paths.dbPath, future, future);

    const second = await mac.collect(NOW + 60_000);
    for (const item of second.items) store.upsertCommsItem(item);
    const groupRowAfter = store.getCommsById(groupRowBefore.id)!;
    expect(commsEventKey(groupRowAfter)).toBe(keyBefore);
    expect(groupRowAfter).toMatchObject({ state: 'waiting', waitReason: 'operator_reacted' });
    expect(groupRowAfter.messages?.[1]?.reactions).toEqual([
      { emoji: '🔥', by: 'you', at: new Date(reactedAtMs).toISOString() },
      { emoji: '👏', by: 'other', name: 'Dana Reyes', at: new Date(reactedAtMs + 10_000).toISOString() },
    ]);
    expect(people.list().find((p) => p.name === 'Launch Crew')?.next).toBe('none');
    const about = aboutPerson(groupRowAfter.id, {
      store, people, summaries: new CommsSummaries(store), linkedWork: new LinkedWork(store), config, hiddenGroups: () => new Set(),
    });
    expect(about?.status.line).toBe('You reacted with 🔥. Nobody waits for you.');
    expect(about?.waitingOnThem.some((p) => p.text.includes('studio lease'))).toBe(true);
    expect(mac.health()).toEqual([]);

    // Operator takes back their 🔥 reaction (empty emoji in 7.2) — chat returns to Waiting on you!
    const db2 = new DatabaseSync(paths.dbPath);
    const retractedBlob = encodeReceiptField7(
      encodeOwnEntry('', { keyId: '3EB0OWN2', tsMs: reactedAtMs + 30_000 }),
      encodeOtherEntry(DANA_JID, '👏', { keyId: '3EB0DANA1', tsMs: reactedAtMs + 10_000 })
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
      { emoji: '👏', by: 'other', name: 'Dana Reyes', at: new Date(reactedAtMs + 10_000).toISOString() },
    ]);
    expect(people.list().find((p) => p.name === 'Launch Crew')?.next).toBe('you');
  });

  it('isolates one odd or oversized row to itself, and raises Health only when info table is missing or zero reaction rows succeed', async () => {
    // 1. Missing ZWAMESSAGEINFO table -> 0 reactions and 1 plain Health check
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
      name: 'Emoji reactions in WhatsApp',
      detail: null,
    });
    expect(health1[0].summary).toContain('cannot read them with this version of WhatsApp');
    // Nothing the person does takes it away, so it is a note and no number on Health.
    expect(getActionableHealthSummary({ health: health1, subscriptions: [] })).toMatchObject({ count: 0, severity: 'ok' });
    expect(JSON.stringify(health1[0])).not.toMatch(/ZWA|ZRECEIPT|schema/i);

    // 2. One valid row + one bplist row -> valid row KEEPS its reaction, bplist row loses only its own, Health is empty
    createDb({
      receiptByMsgPk: {
        2: encodeReceiptField7(encodeOwnEntry('🔥', { keyId: '3EB0K1', tsMs: NOW - 60_000 })),
        3: utf8.encode('bplist00\x00\x01'),
      },
    });
    const t2 = new Date(Date.now() + 6000);
    fs.utimesSync(paths.dbPath, t2, t2);
    const res2 = await mac.collect(NOW + 60_000);
    expect(res2.ok).toBe(true);
    expect(res2.items.find((i) => i.contact === 'Launch Crew')?.messages?.[1]?.reactions?.[0]?.emoji).toBe('🔥');
    expect(res2.items.find((i) => i.contact === 'Dana Reyes')?.messages?.[0]?.reactions).toBeUndefined();
    expect(mac.health()).toEqual([]);

    // 3. Every non-empty reaction row fails (bplist + >256 KB blob) -> 0 reactions AND Health alerts
    createDb({
      receiptByMsgPk: {
        2: new Uint8Array(MAX_RECEIPT_INFO_BYTES + 16),
        3: utf8.encode('bplist00\x00\x01'),
      },
    });
    const t3 = new Date(Date.now() + 10_000);
    fs.utimesSync(paths.dbPath, t3, t3);
    const res3 = await mac.collect(NOW + 120_000);
    expect(res3.ok).toBe(true);
    expect(res3.items.every((item) => item.messages?.every((m) => m.reactions === undefined))).toBe(true);
    expect(mac.health()).toHaveLength(1);
  });

  it('retries without the ZWAMESSAGEINFO join if reading the info table throws an error (Finding 8)', async () => {
    createDb({
      receiptByMsgPk: {
        2: encodeReceiptField7(encodeOwnEntry('🔥', { keyId: '3EB0K1', tsMs: NOW - 60_000 })),
      },
    });
    // Corrupt ONLY ZWAMESSAGEINFO's B-tree page so selecting from ZWAMESSAGE works while joining ZWAMESSAGEINFO fails
    const db = new DatabaseSync(paths.dbPath);
    const pageSize = Number((db.prepare('PRAGMA page_size').get() as { page_size: number }).page_size);
    const rootPage = Number(
      (db.prepare("SELECT rootpage FROM sqlite_master WHERE type = 'table' AND name = 'ZWAMESSAGEINFO'").get() as { rootpage: number }).rootpage
    );
    db.close();
    const raw = fs.readFileSync(paths.dbPath);
    raw.fill(0xff, (rootPage - 1) * pageSize, rootPage * pageSize);
    fs.writeFileSync(paths.dbPath, raw);

    const mac = makeIntake();
    await mac.connect();
    await mac.setSelection({ allChats: true, chatIds: [] });
    const res = await mac.collect(NOW);
    expect(res.ok).toBe(true);
    expect(res.items).toHaveLength(2);
    expect(res.items.every((item) => item.messages?.every((m) => m.reactions === undefined))).toBe(true);
    expect(mac.health()).toHaveLength(1);
    expect(mac.health()[0]?.id).toBe('connector:whatsapp:reactions');
  });

  it('re-reads a stored waiting chat older than 7 days only for an own reaction, and reopens it if retracted', async () => {
    createDb({ oldChatDays: 10 });
    const mac = makeIntake();
    await mac.connect();
    await mac.setSelection({ allChats: true, chatIds: [] });
    // Seed the older waiting chat into Store (as if read earlier while inside 7 days)
    const seeded = await mac.collect(NOW - 5 * 24 * 3600_000);
    for (const item of seeded.items) store.upsertCommsItem(item);
    const groupRow = store.listComms().find((c) => c.contact === 'Launch Crew')!;
    expect(groupRow.state).toBe('needs_reply');

    // Another member's reaction on the >7d chat does NOT emit or settle it
    const db0 = new DatabaseSync(paths.dbPath);
    db0.prepare('INSERT INTO ZWAMESSAGEINFO VALUES (2, ?)').run(encodeReceiptField7(encodeOtherEntry(DANA_JID, '👀', { keyId: '3EB0E0' })));
    db0.prepare('UPDATE ZWAMESSAGE SET ZMESSAGEINFO = 2 WHERE Z_PK = 2').run();
    db0.close();
    const t0 = new Date(Date.now() + 6000);
    fs.utimesSync(paths.dbPath, t0, t0);
    const withOtherOnly = await mac.collect(NOW);
    expect(withOtherOnly.items.some((i) => i.contact === 'Launch Crew')).toBe(false);

    // Now operator reacts with 👍 (7.2) without changing ZLASTMESSAGEDATE -> settles!
    const db1 = new DatabaseSync(paths.dbPath);
    db1.prepare('UPDATE ZWAMESSAGEINFO SET ZRECEIPTINFO = ? WHERE Z_PK = 2').run(encodeReceiptField7(encodeOwnEntry('👍', { keyId: '3EB0E1' })));
    db1.close();
    const t1 = new Date(Date.now() + 10_000);
    fs.utimesSync(paths.dbPath, t1, t1);
    const after = await mac.collect(NOW + 60_000);
    for (const item of after.items) store.upsertCommsItem(item);
    expect(store.getCommsById(groupRow.id)).toMatchObject({ state: 'waiting', waitReason: 'operator_reacted' });

    // Retracting the reaction on that >7d chat brings it back to needs_reply
    const db2 = new DatabaseSync(paths.dbPath);
    db2.prepare('UPDATE ZWAMESSAGEINFO SET ZRECEIPTINFO = ? WHERE Z_PK = 2').run(encodeReceiptField7(encodeOwnEntry('', { keyId: '3EB0E2' })));
    db2.close();
    const t2 = new Date(Date.now() + 14_000);
    fs.utimesSync(paths.dbPath, t2, t2);
    const retracted = await mac.collect(NOW + 120_000);
    for (const item of retracted.items) store.upsertCommsItem(item);
    expect(store.getCommsById(groupRow.id)).toMatchObject({ state: 'needs_reply', waitReason: null });
  });

  it('looks at an older chat however many chats of this week wait', async () => {
    createDb({ oldChatDays: 10 });
    const mac = makeIntake();
    await mac.connect();
    await mac.setSelection({ allChats: true, chatIds: [] });
    const seeded = await mac.collect(NOW - 5 * 24 * 3600_000);
    for (const item of seeded.items) store.upsertCommsItem(item);
    const older = store.listComms().find((c) => c.contact === 'Launch Crew')!;
    const recentAt = new Date(NOW - 3600_000).toISOString();
    for (let i = 0; i < 35; i += 1) {
      const chatId = `1555001${1000 + i}@s.whatsapp.net`;
      store.upsertCommsItem({
        ...older, id: `recent-${i}`, conversationKey: whatsappMacConversationKey(chatId), contact: `Guest ${i}`,
        lastInboundAt: recentAt, lastActivityAt: recentAt, updatedAt: recentAt,
      });
    }

    const db = new DatabaseSync(paths.dbPath);
    db.prepare('INSERT INTO ZWAMESSAGEINFO VALUES (2, ?)').run(encodeReceiptField7(encodeOwnEntry('👍', { keyId: '3EB0F1' })));
    db.prepare('UPDATE ZWAMESSAGE SET ZMESSAGEINFO = 2 WHERE Z_PK = 2').run();
    db.close();
    const later = new Date(Date.now() + 6000);
    fs.utimesSync(paths.dbPath, later, later);
    for (const item of (await mac.collect(NOW)).items) store.upsertCommsItem(item);
    expect(store.getCommsById(older.id)).toMatchObject({ state: 'waiting', waitReason: 'operator_reacted' });
  });

  it('orders waiting chats ahead of older reacted chats in listWhatsAppReactionWatch', () => {
    const before = '2026-12-20T00:00:00.000Z';
    const reactedAt = '2026-12-19T12:00:00.000Z';
    const waitingAt = '2026-12-10T12:00:00.000Z';
    // 35 newer already-reacted chats would crowd out an older waiting chat if ordered by updated_at alone.
    for (let i = 0; i < 35; i += 1) {
      const chatId = `1555002${1000 + i}@s.whatsapp.net`;
      store.upsertCommsItem({
        id: `reacted-${i}`, workspace: 'studio', channel: 'WhatsApp', direction: 'inbound',
        state: 'waiting', waitReason: 'operator_reacted', contact: `Reacted ${i}`, subject: `Reacted ${i}`,
        preview: 'Done', fullText: 'Done', conversationKey: whatsappMacConversationKey(chatId),
        messages: [{ id: `r-${i}`, sender: `Reacted ${i}`, isOperator: false, sentAt: reactedAt, text: 'Done',
          reactions: [{ emoji: '👍', by: 'you', at: reactedAt }] }],
        sourceFile: null, threadId: null, threadLink: null,
        lastInboundAt: reactedAt, lastActivityAt: reactedAt, createdAt: reactedAt, updatedAt: reactedAt,
      });
    }
    const waitingChatId = '15550029999@s.whatsapp.net';
    store.upsertCommsItem({
      id: 'older-waiting', workspace: 'studio', channel: 'WhatsApp', direction: 'inbound',
      state: 'needs_reply', waitReason: null, contact: 'Still Waiting', subject: 'Still Waiting',
      preview: 'Can you confirm?', fullText: 'Can you confirm?', conversationKey: whatsappMacConversationKey(waitingChatId),
      messages: [{ id: 'w-1', sender: 'Still Waiting', isOperator: false, sentAt: waitingAt, text: 'Can you confirm?' }],
      sourceFile: null, threadId: null, threadLink: null,
      lastInboundAt: waitingAt, lastActivityAt: waitingAt, createdAt: waitingAt, updatedAt: waitingAt,
    });

    const watch = store.listWhatsAppReactionWatch(WHATSAPP_MAC_KEY_PREFIX, before, 30);
    expect(watch).toHaveLength(30);
    expect(watch[0]).toEqual({ chatId: waitingChatId, hasOwnReaction: false, needsReply: true });
    expect(watch.slice(1).every((entry) => !entry.needsReply && entry.hasOwnReaction)).toBe(true);
  });
});
