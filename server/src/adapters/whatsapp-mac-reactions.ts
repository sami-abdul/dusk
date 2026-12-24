import { isoTime, latestTime } from '../person-time.js';
import { idOf } from './whatsapp-mac-names.js';

/**
 * Parses standing emoji reactions from WhatsApp desktop's `ZWAMESSAGEINFO.ZRECEIPTINFO` protobuf blob.
 *
 * Public code documenting this exact iOS/macOS Core Data wire shape (`ChatStorage.sqlite`,
 * `ZWAMESSAGEINFO.ZRECEIPTINFO` field 7):
 * - sepinf-inc/IPED (`ExtractorIOS.java`, `decodeReceiptInfo`):
 *   https://github.com/sepinf-inc/IPED/blob/59fc880a3a13e1aa255af16d1be6e05c648a9215/iped-parsers/iped-parsers-impl/src/main/java/iped/parsers/whatsapp/ExtractorIOS.java#L1503-L1553
 * - abrignoni/iLEAPP (`whatsAppExtended.py`, `whatsAppReactions`, and `whatsAppMessageReceipts.py`,
 *   measured across iOS 12 through iOS 26 / WhatsApp 26.39.75):
 *   https://github.com/abrignoni/iLEAPP/blob/59c47672e9b1ced6659104cbda1507c60745663a/scripts/artifacts/whatsAppExtended.py#L362-L415
 * - auanasgheps/whatsapp-backup-tools (`wab_viewer/protobuf.py`, `_extract_ios_reactions`):
 *   https://github.com/auanasgheps/whatsapp-backup-tools/blob/844e3a88def7d7d943467ae4daab35be1cfd0403/wab_viewer/protobuf.py#L288-L345
 *
 * Wire layout under outer field 7 (length-delimited container):
 * - Sub-field 7.1 (repeated, reactions from others):
 *     1: optional key id (stanza id, UTF-8, not a JID)
 *     2: required sender JID (must be readable by `idOf`)
 *     3: required emoji UTF-8 string (empty string when retracted)
 *     4: optional millisecond Unix timestamp
 * - Sub-field 7.2 (optional/repeated, reaction from the account owner):
 *     1: optional key id (stanza id, UTF-8, must NOT be a JID or phone number)
 *     2: required emoji UTF-8 string (empty string when retracted)
 *     3: optional millisecond Unix timestamp
 * - Sub-field 7.3 (optional, channel reaction tallies): ignored.
 *
 * Every wire tag, varint, size limit, and field boundary is strictly validated. Any legacy `bplist`,
 * oversized blob (>256 KB), corrupt protobuf, or unexpected field-7 entry shape returns `ok: false`.
 */

export const MAX_RECEIPT_INFO_BYTES = 256 * 1024;
export const MAX_REACTIONS_PER_MESSAGE = 200;
export const MAX_PROTOBUF_FIELDS = 4096;

const CORE_DATA_EPOCH_S = 978_307_200;
/** Earliest plausible WhatsApp reaction timestamp (WhatsApp launched reactions in 2022; allow 2020+). */
const MIN_UNIX_S = 1_577_836_800; // 2020-01-01T00:00:00Z
const MIN_CORE_DATA_S = MIN_UNIX_S - CORE_DATA_EPOCH_S;
const UTF8_STRICT = new TextDecoder('utf-8', { fatal: true });

/** ASCII "bplist" header used by older iOS/macOS WhatsApp versions. */
const BPLIST_MAGIC = [0x62, 0x70, 0x6c, 0x69, 0x73, 0x74];

export type ProtoField =
  | { fieldNumber: number; wireType: 0; varint: bigint }
  | { fieldNumber: number; wireType: 1; fixed64: Uint8Array }
  | { fieldNumber: number; wireType: 2; bytes: Uint8Array }
  | { fieldNumber: number; wireType: 5; fixed32: Uint8Array };

export interface RawReceiptReaction {
  /** True when the entry came from WhatsApp's dedicated owner reaction field (7.2). */
  fromOwner: boolean;
  /** Reactor JID/ID from field 7.1 (always readable by `idOf`), or empty for field 7.2. */
  senderJid: string;
  /** Standing emoji string (non-empty; retracted reactions are omitted). */
  emoji: string;
  /** ISO timestamp when present and within plausible bounds, else null. */
  at: string | null;
}

export type ReceiptReactionsParse =
  | { ok: true; reactions: RawReceiptReaction[] }
  | { ok: false; reason: 'bplist' | 'too_large' | 'invalid_protobuf' | 'unexpected_shape' };

function startsWithBplist(buf: Uint8Array): boolean {
  if (buf.length < BPLIST_MAGIC.length) return false;
  for (let i = 0; i < BPLIST_MAGIC.length; i += 1) {
    if (buf[i] !== BPLIST_MAGIC[i]) return false;
  }
  return true;
}

function readVarint(buf: Uint8Array, offset: number): { value: bigint; next: number } | null {
  let result = 0n;
  let shift = 0n;
  let pos = offset;
  for (let i = 0; i < 10; i += 1) {
    if (pos >= buf.length) return null;
    const byte = buf[pos++];
    // 10th byte of a 64-bit unsigned varint can only carry bit 0.
    if (i === 9 && byte > 1) return null;
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return { value: result, next: pos };
    shift += 7n;
  }
  return null;
}

/** Decodes a single protobuf wire message strictly with a field-count cap. Returns null on any malformed wire data. */
export function decodeProtobufFields(buf: Uint8Array, maxFields = MAX_PROTOBUF_FIELDS): ProtoField[] | null {
  if (startsWithBplist(buf)) return null;
  const fields: ProtoField[] = [];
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

function decodeUtf8(bytes: Uint8Array): string | null {
  try {
    return UTF8_STRICT.decode(bytes);
  } catch {
    return null;
  }
}

/**
 * Emoji reaction string: 1-32 UTF-16 code units containing a pictographic/flag/keycap emoji,
 * no control characters, no whitespace, and no prose letters (U+2139 "ℹ️" is the one Unicode
 * Extended_Pictographic character categorized as a letter and is explicitly allowed).
 */
export function isReactionEmoji(value: string): boolean {
  if (!value || value.length > 32) return false;
  if (/[\x00-\x1f\x7f-\x9f\s]/u.test(value)) return false;
  if (/(?!\u2139)\p{L}/u.test(value)) return false;
  return /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20E3/u.test(value);
}

const isEmptyOrEmoji = (value: string): boolean => value === '' || isReactionEmoji(value);

/** Valid stanza/key ID token in field 7.1.1 or 7.2.1: non-empty ASCII token that is NOT a JID or phone number. */
function isNonJidKeyId(value: string): boolean {
  if (!value || value.length > 128) return false;
  if (/[\x00-\x20\x7f-\x9f@]/.test(value)) return false;
  return idOf(value) === null;
}

function numberToReactionIso(value: number): string | null {
  if (!Number.isFinite(value) || value <= 0) return null;
  const maxMs = latestTime();
  const maxUnixS = maxMs / 1000;
  // Unix milliseconds
  if (value >= MIN_UNIX_S * 1000 && value <= maxMs) return isoTime(value);
  // Unix seconds
  if (value >= MIN_UNIX_S && value <= maxUnixS) return isoTime(value * 1000);
  // Apple Core Data seconds (since 2001-01-01)
  if (value >= MIN_CORE_DATA_S && value <= maxUnixS - CORE_DATA_EPOCH_S) {
    return isoTime((value + CORE_DATA_EPOCH_S) * 1000);
  }
  return null;
}

function fieldToTimestamp(field: ProtoField): string | null {
  if (field.wireType === 0 && field.varint <= BigInt(Number.MAX_SAFE_INTEGER)) {
    return numberToReactionIso(Number(field.varint));
  }
  if (field.wireType === 1) {
    const view = new DataView(field.fixed64.buffer, field.fixed64.byteOffset, 8);
    const asDouble = numberToReactionIso(view.getFloat64(0, true));
    if (asDouble) return asDouble;
    const asUint64 = view.getBigUint64(0, true);
    if (asUint64 <= BigInt(Number.MAX_SAFE_INTEGER)) {
      return numberToReactionIso(Number(asUint64));
    }
  }
  return null;
}

/**
 * Parses a field 7.1 entry (reaction from another participant):
 *   1: optional key id (UTF-8)
 *   2: required sender JID (must be readable by `idOf`)
 *   3: required emoji UTF-8 string (or "" when retracted)
 *   4: optional timestamp (varint/fixed64)
 */
function parseOtherReactionEntry(bytes: Uint8Array): { senderJid: string; emoji: string; at: string | null } | null {
  const inner = decodeProtobufFields(bytes, 32);
  if (!inner || inner.length === 0) return null;
  let senderJid: string | null = null;
  let emoji: string | null = null;
  let at: string | null = null;

  for (const field of inner) {
    if (field.fieldNumber === 1) {
      if (field.wireType !== 2) return null;
      const text = decodeUtf8(field.bytes);
      if (text === null) return null;
    } else if (field.fieldNumber === 2) {
      if (field.wireType !== 2 || senderJid !== null) return null;
      const text = decodeUtf8(field.bytes);
      if (text === null) return null;
      const trimmed = text.trim();
      if (!trimmed || idOf(trimmed) === null) return null;
      senderJid = trimmed;
    } else if (field.fieldNumber === 3) {
      if (field.wireType !== 2 || emoji !== null) return null;
      const text = decodeUtf8(field.bytes);
      if (text === null || !isEmptyOrEmoji(text)) return null;
      emoji = text;
    } else if (field.fieldNumber === 4) {
      if (field.wireType !== 0 && field.wireType !== 1) return null;
      at = fieldToTimestamp(field);
    } else if (field.wireType === 2) {
      // Unknown length-delimited sub-field may hold an unrecognized sender or payload; refuse to guess.
      return null;
    }
  }

  if (senderJid === null || emoji === null) return null;
  return { senderJid, emoji, at };
}

/**
 * Parses a field 7.2 entry (reaction from the account owner):
 *   1: optional key id (UTF-8, must NOT be a JID or phone number)
 *   2: required emoji UTF-8 string (or "" when retracted)
 *   3: optional timestamp (varint/fixed64)
 * No other fields are accepted so another member's reaction with an unknown sender field can never
 * be misclassified as the owner's own reaction.
 */
function parseOwnReactionEntry(bytes: Uint8Array): { emoji: string; at: string | null } | null {
  const inner = decodeProtobufFields(bytes, 16);
  if (!inner || inner.length === 0) return null;
  let emoji: string | null = null;
  let at: string | null = null;
  let sawKeyId = false;
  let sawTime = false;

  for (const field of inner) {
    if (field.fieldNumber === 1) {
      if (field.wireType !== 2 || sawKeyId) return null;
      const text = decodeUtf8(field.bytes);
      if (text === null || !isNonJidKeyId(text.trim())) return null;
      sawKeyId = true;
    } else if (field.fieldNumber === 2) {
      if (field.wireType !== 2 || emoji !== null) return null;
      const text = decodeUtf8(field.bytes);
      if (text === null || !isEmptyOrEmoji(text)) return null;
      emoji = text;
    } else if (field.fieldNumber === 3) {
      if ((field.wireType !== 0 && field.wireType !== 1) || sawTime) return null;
      at = fieldToTimestamp(field);
      sawTime = true;
    } else {
      return null;
    }
  }

  if (emoji === null) return null;
  return { emoji, at };
}

/**
 * Extracts standing reactions from a single `ZWAMESSAGEINFO.ZRECEIPTINFO` blob, oldest first.
 * Empty emoji entries remove any prior entry for that reactor (retracted reactions).
 * Keeps at most `MAX_REACTIONS_PER_MESSAGE` (200) standing reactions per message, never dropping
 * the owner's reaction.
 */
export function parseReceiptInfoReactions(blob: Uint8Array): ReceiptReactionsParse {
  if (blob.byteLength === 0) return { ok: true, reactions: [] };
  if (blob.byteLength > MAX_RECEIPT_INFO_BYTES) return { ok: false, reason: 'too_large' };
  if (startsWithBplist(blob)) return { ok: false, reason: 'bplist' };
  const outer = decodeProtobufFields(blob, MAX_PROTOBUF_FIELDS);
  if (!outer) return { ok: false, reason: 'invalid_protobuf' };

  const byReactor = new Map<string, { order: number; reaction: RawReceiptReaction }>();
  let order = 0;
  for (const field of outer) {
    // Field 7 wire type 2 (tag 0x3a) is the reactions container; scalar field 7 holds receipt metadata.
    if (field.fieldNumber !== 7 || field.wireType !== 2) continue;
    const container = decodeProtobufFields(field.bytes, MAX_PROTOBUF_FIELDS);
    if (!container) return { ok: false, reason: 'unexpected_shape' };
    for (const sub of container) {
      if (sub.fieldNumber === 1) {
        if (sub.wireType !== 2) return { ok: false, reason: 'unexpected_shape' };
        const entry = parseOtherReactionEntry(sub.bytes);
        if (!entry) return { ok: false, reason: 'unexpected_shape' };
        const reactorKey = `jid:${entry.senderJid.toLowerCase()}`;
        if (!entry.emoji) {
          byReactor.delete(reactorKey);
        } else {
          byReactor.set(reactorKey, {
            order: order++,
            reaction: { fromOwner: false, senderJid: entry.senderJid, emoji: entry.emoji, at: entry.at },
          });
        }
      } else if (sub.fieldNumber === 2) {
        if (sub.wireType !== 2) return { ok: false, reason: 'unexpected_shape' };
        const entry = parseOwnReactionEntry(sub.bytes);
        if (!entry) return { ok: false, reason: 'unexpected_shape' };
        const reactorKey = 'owner';
        if (!entry.emoji) {
          byReactor.delete(reactorKey);
        } else {
          byReactor.set(reactorKey, {
            order: order++,
            reaction: { fromOwner: true, senderJid: '', emoji: entry.emoji, at: entry.at },
          });
        }
      } else if (sub.fieldNumber === 3 && sub.wireType === 2) {
        // Channel reaction tallies (WhatsApp Channels); not per-user chat reactions.
        continue;
      } else {
        return { ok: false, reason: 'unexpected_shape' };
      }
    }
  }

  const sorted = [...byReactor.values()]
    .sort((a, b) => {
      const aMs = a.reaction.at ? Date.parse(a.reaction.at) : Infinity;
      const bMs = b.reaction.at ? Date.parse(b.reaction.at) : Infinity;
      const aKey = Number.isFinite(aMs) ? aMs : Infinity;
      const bKey = Number.isFinite(bMs) ? bMs : Infinity;
      if (aKey !== bKey) return aKey - bKey;
      return a.order - b.order;
    })
    .map(({ reaction }) => reaction);

  if (sorted.length <= MAX_REACTIONS_PER_MESSAGE) {
    return { ok: true, reactions: sorted };
  }
  // Keep owner reaction(s) plus the newest remaining reactions up to MAX_REACTIONS_PER_MESSAGE, preserving oldest-first order.
  const keepIndices = new Set<number>();
  for (let i = 0; i < sorted.length; i += 1) {
    if (sorted[i].fromOwner) keepIndices.add(i);
  }
  for (let i = sorted.length - 1; i >= 0 && keepIndices.size < MAX_REACTIONS_PER_MESSAGE; i -= 1) {
    keepIndices.add(i);
  }
  return { ok: true, reactions: sorted.filter((_, index) => keepIndices.has(index)) };
}
