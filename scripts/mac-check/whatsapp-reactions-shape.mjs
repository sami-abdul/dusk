#!/usr/bin/env node
/**
 * Read-only diagnostic for WhatsApp desktop's reaction store on macOS (`ChatStorage.sqlite`).
 *
 * Prints ONLY table/column presence, blob format counts, protobuf field/wire-type shape signatures,
 * and parsed/unparsed reaction counts. Never prints message text, names, phone numbers, JIDs, or
 * emoji values so its output is safe to share.
 *
 * Usage:
 *   node scripts/mac-check/whatsapp-reactions-shape.mjs [--db /path/to/ChatStorage.sqlite] [--limit 500]
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DEFAULT_DB = path.join(
  os.homedir(),
  'Library',
  'Group Containers',
  'group.net.whatsapp.WhatsApp.shared',
  'ChatStorage.sqlite'
);

const BPLIST_MAGIC = [0x62, 0x70, 0x6c, 0x69, 0x73, 0x74];
const UTF8_STRICT = new TextDecoder('utf-8', { fatal: true });
const SENDER_JID_RE = /^[\w+.:@-]{1,128}$/;

function isReactionEmoji(value) {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 32) return false;
  if (/[\p{L}\s]/u.test(trimmed)) return false;
  return /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20E3/u.test(trimmed);
}

function startsWithBplist(buf) {
  if (buf.length < BPLIST_MAGIC.length) return false;
  for (let i = 0; i < BPLIST_MAGIC.length; i += 1) {
    if (buf[i] !== BPLIST_MAGIC[i]) return false;
  }
  return true;
}

function readVarint(buf, offset) {
  let result = 0n;
  let shift = 0n;
  let pos = offset;
  for (let i = 0; i < 10; i += 1) {
    if (pos >= buf.length) return null;
    const byte = buf[pos++];
    if (i === 9 && byte > 1) return null;
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return { value: result, next: pos };
    shift += 7n;
  }
  return null;
}

function decodeProtobuf(buf) {
  if (startsWithBplist(buf)) return null;
  const fields = [];
  let pos = 0;
  while (pos < buf.length) {
    const tag = readVarint(buf, pos);
    if (!tag || tag.value === 0n) return null;
    pos = tag.next;
    const wireType = Number(tag.value & 7n);
    const fieldNumberBig = tag.value >> 3n;
    if (fieldNumberBig <= 0n || fieldNumberBig > 536_870_911n) return null;
    const fieldNumber = Number(fieldNumberBig);
    if (wireType === 0) {
      const val = readVarint(buf, pos);
      if (!val) return null;
      pos = val.next;
      fields.push({ fieldNumber, wireType: 0, varint: val.value });
    } else if (wireType === 1) {
      if (pos + 8 > buf.length) return null;
      fields.push({ fieldNumber, wireType: 1, fixed64: buf.subarray(pos, pos + 8) });
      pos += 8;
    } else if (wireType === 2) {
      const len = readVarint(buf, pos);
      if (!len || len.value > BigInt(buf.length - len.next)) return null;
      const byteLen = Number(len.value);
      pos = len.next;
      fields.push({ fieldNumber, wireType: 2, bytes: buf.subarray(pos, pos + byteLen) });
      pos += byteLen;
    } else if (wireType === 5) {
      if (pos + 4 > buf.length) return null;
      fields.push({ fieldNumber, wireType: 5, fixed32: buf.subarray(pos, pos + 4) });
      pos += 4;
    } else {
      return null;
    }
  }
  return fields;
}

function decodeUtf8(bytes) {
  try {
    return UTF8_STRICT.decode(bytes);
  } catch {
    return null;
  }
}

function shapeKey(fields) {
  return fields.map((f) => `${f.fieldNumber}:w${f.wireType}`).join(',');
}

function classifyField7Entry(bytes) {
  const inner = decodeProtobuf(bytes);
  if (!inner || inner.length === 0) return { kind: 'invalid_protobuf', shape: 'invalid' };
  const shape = shapeKey(inner);
  const f1 = inner.find((f) => f.fieldNumber === 1);
  let senderKind = 'empty';
  if (f1) {
    if (f1.wireType !== 2) return { kind: 'unexpected_sender', shape };
    const text = decodeUtf8(f1.bytes);
    if (text === null) return { kind: 'unexpected_sender', shape };
    const trimmed = text.trim();
    if (trimmed === '') senderKind = 'empty';
    else if (!SENDER_JID_RE.test(trimmed)) return { kind: 'unexpected_sender', shape };
    else if (trimmed.endsWith('@lid')) senderKind = 'lid';
    else if (trimmed.endsWith('@s.whatsapp.net')) senderKind = 'phone_jid';
    else senderKind = 'other_id';
  }
  for (const num of [2, 3]) {
    const f = inner.find((x) => x.fieldNumber === num);
    if (!f || f.wireType !== 2) continue;
    const text = decodeUtf8(f.bytes);
    if (text !== null && (text.trim() === '' || isReactionEmoji(text))) {
      return {
        kind: text.trim() === '' ? 'retracted_flat' : 'emoji_flat',
        emojiField: num,
        senderKind,
        shape,
      };
    }
  }
  const f2 = inner.find((x) => x.fieldNumber === 2);
  if (f2?.wireType === 2 && f2.bytes.length > 0) {
    const nested = decodeProtobuf(f2.bytes);
    if (nested && nested.length > 0) {
      for (const num of [1, 2]) {
        const ef = nested.find((x) => x.fieldNumber === num);
        if (!ef || ef.wireType !== 2) continue;
        const text = decodeUtf8(ef.bytes);
        if (text !== null && (text.trim() === '' || isReactionEmoji(text))) {
          return {
            kind: text.trim() === '' ? 'retracted_nested' : 'emoji_nested',
            emojiField: `2.${num}`,
            senderKind,
            shape: `${shape}[2=>{${shapeKey(nested)}}]`,
          };
        }
      }
      return { kind: 'unexpected_nested', senderKind, shape: `${shape}[2=>{${shapeKey(nested)}}]` };
    }
  }
  return { kind: 'unexpected_shape', senderKind, shape };
}

function parseArgs(argv) {
  let dbPath = DEFAULT_DB;
  let limit = 500;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--db' && argv[i + 1]) dbPath = argv[++i];
    else if (argv[i] === '--limit' && argv[i + 1]) limit = Math.max(1, Math.min(5000, Number(argv[++i]) || 500));
  }
  return { dbPath, limit };
}

function inc(map, key) {
  map[key] = (map[key] ?? 0) + 1;
}

export function inspectWhatsAppReactions(dbPath, limit = 500) {
  if (!fs.existsSync(dbPath)) {
    return { ok: false, error: 'database_not_found' };
  }
  const db = new DatabaseSync(dbPath, { readOnly: true, timeout: 500 });
  try {
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((r) => r.name);
    const hasTable = (name) => tables.includes(name);
    const columnsOf = (name) =>
      hasTable(name) ? db.prepare(`PRAGMA table_info(${name})`).all().map((r) => r.name) : [];

    const msgCols = columnsOf('ZWAMESSAGE');
    const infoCols = columnsOf('ZWAMESSAGEINFO');
    const reactionTables = tables.filter((t) => /REACTION|ADDON|RECEIPT|INFO/i.test(t)).sort();
    const joinMode =
      infoCols.includes('ZRECEIPTINFO') && msgCols.includes('ZMESSAGEINFO') && infoCols.includes('Z_PK')
        ? 'ZWAMESSAGE.ZMESSAGEINFO=ZWAMESSAGEINFO.Z_PK'
        : infoCols.includes('ZRECEIPTINFO') && infoCols.includes('ZMESSAGE')
          ? 'ZWAMESSAGEINFO.ZMESSAGE=ZWAMESSAGE.Z_PK'
          : 'missing';

    const report = {
      ok: true,
      schema: {
        hasMessageTable: hasTable('ZWAMESSAGE'),
        hasMessageInfoTable: hasTable('ZWAMESSAGEINFO'),
        hasMessageInfoFkOnMessage: msgCols.includes('ZMESSAGEINFO'),
        hasMessageFkOnInfo: infoCols.includes('ZMESSAGE'),
        hasReceiptInfoColumn: infoCols.includes('ZRECEIPTINFO'),
        joinMode,
        relatedTableCount: reactionTables.length,
        relatedTables: reactionTables,
      },
      sampleLimit: limit,
      counts: {
        messagesScanned: 0,
        nonEmptyBlobs: 0,
        bplistBlobs: 0,
        validProtobufBlobs: 0,
        invalidBlobs: 0,
        blobsWithField7Bytes: 0,
        blobsWithField7Scalar: 0,
        field7EntriesTotal: 0,
      },
      outerFieldShapes: {},
      field7EntryKinds: {},
      field7SenderKinds: {},
      field7Shapes: {},
    };

    if (joinMode === 'missing') return report;

    const joinSql =
      joinMode === 'ZWAMESSAGE.ZMESSAGEINFO=ZWAMESSAGEINFO.Z_PK'
        ? 'LEFT JOIN ZWAMESSAGEINFO mi ON mi.Z_PK = m.ZMESSAGEINFO'
        : 'LEFT JOIN ZWAMESSAGEINFO mi ON mi.ZMESSAGE = m.Z_PK';
    const stmt = db.prepare(
      `SELECT mi.ZRECEIPTINFO AS blob FROM ZWAMESSAGE m ${joinSql} ORDER BY m.Z_PK DESC LIMIT ?`
    );
    stmt.setReadBigInts(true);
    const rows = stmt.all(limit);
    report.counts.messagesScanned = rows.length;

    for (const row of rows) {
      const blob = row.blob;
      if (blob === null || blob === undefined) continue;
      if (!(blob instanceof Uint8Array)) {
        report.counts.invalidBlobs += 1;
        continue;
      }
      if (blob.length === 0) continue;
      report.counts.nonEmptyBlobs += 1;
      if (startsWithBplist(blob)) {
        report.counts.bplistBlobs += 1;
        continue;
      }
      const outer = decodeProtobuf(blob);
      if (!outer) {
        report.counts.invalidBlobs += 1;
        continue;
      }
      report.counts.validProtobufBlobs += 1;
      const uniqueOuter = [...new Set(outer.map((f) => `${f.fieldNumber}:w${f.wireType}`))].sort().join(',');
      inc(report.outerFieldShapes, uniqueOuter);

      let hasF7Bytes = false;
      let hasF7Scalar = false;
      for (const field of outer) {
        if (field.fieldNumber !== 7) continue;
        if (field.wireType !== 2) {
          hasF7Scalar = true;
          continue;
        }
        hasF7Bytes = true;
        report.counts.field7EntriesTotal += 1;
        const classified = classifyField7Entry(field.bytes);
        inc(report.field7EntryKinds, classified.kind);
        if (classified.senderKind) inc(report.field7SenderKinds, classified.senderKind);
        inc(report.field7Shapes, classified.shape);
      }
      if (hasF7Bytes) report.counts.blobsWithField7Bytes += 1;
      if (hasF7Scalar) report.counts.blobsWithField7Scalar += 1;
    }

    return report;
  } finally {
    db.close();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { dbPath, limit } = parseArgs(process.argv.slice(2));
  const report = inspectWhatsAppReactions(dbPath, limit);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (!report.ok) process.exitCode = 1;
}
