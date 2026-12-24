#!/usr/bin/env node
/**
 * Read-only diagnostic for WhatsApp desktop's reaction storage on macOS (`ChatStorage.sqlite`).
 *
 * Prints ONLY schema presence, blob format counts, and structural protobuf field shapes (with
 * field numbers above 15 collapsed to "other"). Never prints message text, chat names, contacts,
 * phone numbers, JIDs, emoji characters, or file paths, including on errors.
 *
 * Usage:
 *   node scripts/mac-check/whatsapp-reactions-shape.mjs [path/to/ChatStorage.sqlite] [--limit 500]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const DEFAULT_DB = path.join(
  os.homedir(),
  'Library',
  'Group Containers',
  'group.net.whatsapp.WhatsApp.shared',
  'ChatStorage.sqlite'
);

const MAX_BLOB_BYTES = 256 * 1024;
const MAX_PROTOBUF_FIELDS = 4096;
const BPLIST_MAGIC = [0x62, 0x70, 0x6c, 0x69, 0x73, 0x74];
const UTF8_STRICT = new TextDecoder('utf-8', { fatal: true });
const ID_RE = /^\+?(\d{5,20})(?:[.:]\d+)*(@[a-z.]+)?$/i;

function isReactionEmoji(value) {
  if (!value || value.length > 32) return false;
  if (/[\x00-\x1f\x7f-\x9f\s]/u.test(value)) return false;
  if (/(?!\u2139)\p{L}/u.test(value)) return false;
  return /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20E3/u.test(value);
}

function classifyId(raw) {
  const m = ID_RE.exec(raw.trim());
  if (!m) return null;
  const server = (m[2] ?? '').toLowerCase();
  if (server === '@lid') return 'lid';
  if (server === '@s.whatsapp.net' || server === '@c.us') return 'phone_jid';
  return server ? null : 'bare_digits';
}

function isNonJidKeyId(raw) {
  if (!raw || raw.length > 128) return false;
  if (/[\x00-\x20\x7f-\x9f@]/.test(raw)) return false;
  return classifyId(raw) === null;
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

function decodeProtobuf(buf, maxFields = MAX_PROTOBUF_FIELDS) {
  if (startsWithBplist(buf)) return null;
  const fields = [];
  let pos = 0;
  while (pos < buf.length) {
    if (fields.length >= maxFields) return null;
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

/** Collapse field numbers > 15 to "other" so raw bytes cannot spell out ASCII characters. */
function shapeKey(fields) {
  return fields.map((f) => `${f.fieldNumber <= 15 ? f.fieldNumber : 'other'}:w${f.wireType}`).join(',');
}

function classifyOtherEntry(bytes) {
  const inner = decodeProtobuf(bytes, 32);
  if (!inner || inner.length === 0) return { kind: 'unexpected' };
  const f2 = inner.find((f) => f.fieldNumber === 2);
  const f3 = inner.find((f) => f.fieldNumber === 3);
  if (!f2 || f2.wireType !== 2 || !f3 || f3.wireType !== 2) return { kind: 'unexpected' };
  const senderText = decodeUtf8(f2.bytes);
  const emojiText = decodeUtf8(f3.bytes);
  if (senderText === null || emojiText === null) return { kind: 'unexpected' };
  const senderKind = classifyId(senderText);
  if (!senderKind) return { kind: 'unexpected' };
  if (emojiText === '') return { kind: '7.1_retracted', senderKind, shape: shapeKey(inner) };
  if (isReactionEmoji(emojiText)) return { kind: '7.1_other_emoji', senderKind, shape: shapeKey(inner) };
  return { kind: 'unexpected' };
}

function classifyOwnEntry(bytes) {
  const inner = decodeProtobuf(bytes, 16);
  if (!inner || inner.length === 0) return { kind: 'unexpected' };
  let emojiText = null;
  let sawKeyId = false;
  let sawTime = false;
  for (const field of inner) {
    if (field.fieldNumber === 1) {
      if (field.wireType !== 2 || sawKeyId) return { kind: 'unexpected' };
      const text = decodeUtf8(field.bytes);
      if (text === null || !isNonJidKeyId(text.trim())) return { kind: 'unexpected' };
      sawKeyId = true;
    } else if (field.fieldNumber === 2) {
      if (field.wireType !== 2 || emojiText !== null) return { kind: 'unexpected' };
      const text = decodeUtf8(field.bytes);
      if (text === null) return { kind: 'unexpected' };
      emojiText = text;
    } else if (field.fieldNumber === 3) {
      if ((field.wireType !== 0 && field.wireType !== 1) || sawTime) return { kind: 'unexpected' };
      sawTime = true;
    } else {
      return { kind: 'unexpected' };
    }
  }
  if (emojiText === '') return { kind: '7.2_retracted', shape: shapeKey(inner) };
  if (emojiText !== null && isReactionEmoji(emojiText)) return { kind: '7.2_own_emoji', shape: shapeKey(inner) };
  return { kind: 'unexpected' };
}

function bump(map, key) {
  map[key] = (map[key] ?? 0) + 1;
}

export function inspectWhatsAppReactions(dbPath = DEFAULT_DB, limit = 500) {
  let db = null;
  try {
    if (!fs.existsSync(dbPath)) {
      return { ok: false, reason: 'not_found' };
    }
    db = new DatabaseSync(dbPath, { readOnly: true, timeout: 1000 });
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('ZWAMESSAGE', 'ZWAMESSAGEINFO')")
      .all()
      .map((r) => r.name);
    const cols = {};
    for (const table of tables) {
      cols[table] = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((r) => r.name));
    }
    const hasReceiptInfo = Boolean(cols.ZWAMESSAGEINFO?.has('ZRECEIPTINFO'));
    const joinMode = !hasReceiptInfo
      ? null
      : cols.ZWAMESSAGE?.has('ZMESSAGEINFO') && cols.ZWAMESSAGEINFO?.has('Z_PK')
        ? 'ZWAMESSAGE.ZMESSAGEINFO=ZWAMESSAGEINFO.Z_PK'
        : cols.ZWAMESSAGEINFO?.has('ZMESSAGE')
          ? 'ZWAMESSAGEINFO.ZMESSAGE=ZWAMESSAGE.Z_PK'
          : null;

    const report = {
      ok: true,
      schema: {
        hasMessageTable: Boolean(cols.ZWAMESSAGE),
        hasMessageInfoTable: Boolean(cols.ZWAMESSAGEINFO),
        hasReceiptInfoColumn: hasReceiptInfo,
        joinMode,
      },
      counts: {
        messagesScanned: 0,
        nullBlobs: 0,
        emptyBlobs: 0,
        oversizedBlobs: 0,
        nonEmptyBlobs: 0,
        bplistBlobs: 0,
        invalidProtobufBlobs: 0,
        validProtobufBlobs: 0,
        blobsWithField7Bytes: 0,
        blobsWithField7Scalar: 0,
        field7EntriesTotal: 0,
      },
      outerFieldWireTypes: {},
      field7SubfieldCounts: {},
      field7EntryKinds: {},
      field7EntryShapes: {},
      field7SenderKinds: {},
    };

    if (!joinMode) return report;

    const joinSql =
      joinMode === 'ZWAMESSAGE.ZMESSAGEINFO=ZWAMESSAGEINFO.Z_PK'
        ? 'LEFT JOIN ZWAMESSAGEINFO mi ON mi.Z_PK = m.messageInfo'
        : 'LEFT JOIN ZWAMESSAGEINFO mi ON mi.ZMESSAGE = m.pk';
    const innerCols =
      joinMode === 'ZWAMESSAGE.ZMESSAGEINFO=ZWAMESSAGEINFO.Z_PK'
        ? 'Z_PK AS pk, ZMESSAGEINFO AS messageInfo'
        : 'Z_PK AS pk';
    const stmt = db.prepare(
      `SELECT CASE WHEN length(mi.ZRECEIPTINFO) <= ${MAX_BLOB_BYTES} THEN mi.ZRECEIPTINFO ELSE NULL END AS receiptInfo,
              length(mi.ZRECEIPTINFO) AS receiptInfoLen
       FROM (
         SELECT ${innerCols} FROM ZWAMESSAGE
         ORDER BY Z_PK DESC
         LIMIT ?
       ) m
       ${joinSql}`
    );
    stmt.setReadBigInts(true);
    const rows = stmt.all(limit);
    report.counts.messagesScanned = rows.length;

    for (const row of rows) {
      const len = typeof row.receiptInfoLen === 'bigint' ? Number(row.receiptInfoLen) : Number(row.receiptInfoLen ?? 0);
      if (len > MAX_BLOB_BYTES) {
        report.counts.oversizedBlobs += 1;
        continue;
      }
      const blob = row.receiptInfo;
      if (blob === null || blob === undefined) {
        report.counts.nullBlobs += 1;
        continue;
      }
      if (!(blob instanceof Uint8Array)) {
        report.counts.invalidProtobufBlobs += 1;
        continue;
      }
      if (blob.length === 0) {
        report.counts.emptyBlobs += 1;
        continue;
      }
      report.counts.nonEmptyBlobs += 1;
      if (startsWithBplist(blob)) {
        report.counts.bplistBlobs += 1;
        continue;
      }
      const outer = decodeProtobuf(blob, MAX_PROTOBUF_FIELDS);
      if (!outer) {
        report.counts.invalidProtobufBlobs += 1;
        continue;
      }
      report.counts.validProtobufBlobs += 1;
      let sawField7Bytes = false;
      let sawField7Scalar = false;
      for (const f of outer) {
        bump(report.outerFieldWireTypes, `${f.fieldNumber <= 15 ? f.fieldNumber : 'other'}:w${f.wireType}`);
        if (f.fieldNumber !== 7) continue;
        if (f.wireType === 2) {
          sawField7Bytes = true;
          const container = decodeProtobuf(f.bytes, MAX_PROTOBUF_FIELDS);
          if (!container) {
            bump(report.field7EntryKinds, 'invalid_container');
            continue;
          }
          for (const sub of container) {
            const subTag = sub.fieldNumber <= 15 ? `7.${sub.fieldNumber}` : '7.other';
            bump(report.field7SubfieldCounts, `${subTag}:w${sub.wireType}`);
            if (sub.wireType !== 2) continue;
            if (sub.fieldNumber === 1) {
              report.counts.field7EntriesTotal += 1;
              const info = classifyOtherEntry(sub.bytes);
              bump(report.field7EntryKinds, info.kind);
              if (info.shape) bump(report.field7EntryShapes, `7.1[${info.shape}]`);
              if (info.senderKind) bump(report.field7SenderKinds, info.senderKind);
            } else if (sub.fieldNumber === 2) {
              report.counts.field7EntriesTotal += 1;
              const info = classifyOwnEntry(sub.bytes);
              bump(report.field7EntryKinds, info.kind);
              if (info.shape) bump(report.field7EntryShapes, `7.2[${info.shape}]`);
            }
          }
        } else {
          sawField7Scalar = true;
        }
      }
      if (sawField7Bytes) report.counts.blobsWithField7Bytes += 1;
      if (sawField7Scalar) report.counts.blobsWithField7Scalar += 1;
    }

    return report;
  } catch {
    return { ok: false, reason: 'cannot_read' };
  } finally {
    try {
      db?.close();
    } catch {
      // ignore close error
    }
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    const args = process.argv.slice(2);
    let dbPath = DEFAULT_DB;
    let limit = 500;
    for (let i = 0; i < args.length; i += 1) {
      if (args[i] === '--limit' && args[i + 1]) {
        limit = Math.max(1, Math.min(5000, Number(args[++i]) || 500));
      } else if (!args[i].startsWith('-')) {
        dbPath = args[i];
      }
    }
    const result = inspectWhatsAppReactions(dbPath, limit);
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exitCode = 1;
  } catch {
    console.log(JSON.stringify({ ok: false, reason: 'cannot_read' }));
    process.exitCode = 1;
  }
}
