import { isoTime, latestTime } from '../person-time.js';

/**
 * Parses message reactions from WhatsApp desktop's `ZWAMESSAGEINFO.ZRECEIPTINFO` protobuf blob.
 *
 * Public write-ups and open-source parsers of WhatsApp's iOS/macOS Core Data store
 * (`ChatStorage.sqlite`, e.g. WhatsApp-Chat-Exporter and forensic analyses of `ZWAMESSAGEINFO`)
 * document that modern versions encode `ZRECEIPTINFO` as a Protocol Buffers message whose
 * repeated length-delimited field 7 (tag 0x3a) holds the active reactions on that message:
 * sub-field 1 carries the reactor's JID/identifier (empty when omitted for the local user),
 * and sub-field 2 or 3 (or a nested map-value message in sub-field 2) carries the emoji UTF-8
 * bytes (empty when taken back) alongside an optional timestamp.
 *
 * Because WhatsApp does not publish a schema for `ZRECEIPTINFO`, this parser validates every
 * wire tag, varint, and field boundary strictly. If any blob uses another format (such as legacy
 * `bplist`) or an unexpected field 7 shape, parsing reports `ok: false` so callers read nothing
 * of reactions rather than guessing.
 */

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
  /** Raw reactor JID/ID string from the blob, or empty when omitted (local user). */
  senderJid: string;
  /** Standing emoji string (non-empty; retracted reactions are omitted). */
  emoji: string;
  /** ISO timestamp when present and within plausible bounds, else null. */
  at: string | null;
}

export type ReceiptReactionsParse =
  | { ok: true; reactions: RawReceiptReaction[] }
  | { ok: false; reason: 'bplist' | 'invalid_protobuf' | 'unexpected_shape' };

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

/** Decodes a single protobuf wire message strictly. Returns null on any malformed wire data. */
export function decodeProtobufFields(buf: Uint8Array): ProtoField[] | null {
  if (startsWithBplist(buf)) return null;
  const fields: ProtoField[] = [];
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

function decodeUtf8(bytes: Uint8Array): string | null {
  try {
    return UTF8_STRICT.decode(bytes);
  } catch {
    return null;
  }
}

/** Valid sender identifier in a reaction entry: empty (self) or a JID / phone / LID token. */
const SENDER_JID_RE = /^[\w+.:@-]{1,128}$/;

/** Emoji reaction string: 1-32 UTF-16 code units containing a pictographic/flag/keycap emoji and no prose letters or control bytes. */
export function isReactionEmoji(value: string): boolean {
  if (!value || value.length > 32) return false;
  if (/[\x00-\x1f\x7f-\x9f\p{L}\s]/u.test(value)) return false;
  return /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20E3/u.test(value);
}

const isEmptyOrEmoji = (value: string): boolean => value === '' || isReactionEmoji(value);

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

function extractTimestamp(fields: readonly ProtoField[]): string | null {
  for (const field of fields) {
    if (field.wireType === 0 && field.varint <= BigInt(Number.MAX_SAFE_INTEGER)) {
      const iso = numberToReactionIso(Number(field.varint));
      if (iso) return iso;
    } else if (field.wireType === 1) {
      const view = new DataView(field.fixed64.buffer, field.fixed64.byteOffset, 8);
      const asDouble = numberToReactionIso(view.getFloat64(0, true));
      if (asDouble) return asDouble;
      const asUint64 = view.getBigUint64(0, true);
      if (asUint64 <= BigInt(Number.MAX_SAFE_INTEGER)) {
        const asInt = numberToReactionIso(Number(asUint64));
        if (asInt) return asInt;
      }
    }
  }
  return null;
}

function parseReactionEntry(bytes: Uint8Array): { senderJid: string; emoji: string; at: string | null } | null {
  const inner = decodeProtobufFields(bytes);
  if (!inner || inner.length === 0) return null;

  let senderJid = '';
  const senderField = inner.find((f) => f.fieldNumber === 1);
  if (senderField) {
    if (senderField.wireType !== 2) return null;
    const text = decodeUtf8(senderField.bytes);
    if (text === null) return null;
    senderJid = text.trim();
    if (senderJid !== '' && !SENDER_JID_RE.test(senderJid)) return null;
  }

  // Shape A: direct UTF-8 emoji in sub-field 2 or sub-field 3
  for (const emojiFieldNum of [2, 3] as const) {
    const field = inner.find((f) => f.fieldNumber === emojiFieldNum);
    if (!field || field.wireType !== 2) continue;
    const text = decodeUtf8(field.bytes);
    if (text !== null && isEmptyOrEmoji(text)) {
      const at = extractTimestamp(inner.filter((f) => f.fieldNumber !== 1 && f.fieldNumber !== emojiFieldNum));
      return { senderJid, emoji: text.trim(), at };
    }
  }

  // Shape B: protobuf map<string, ReactionValue> where sub-field 2 is a nested message holding emoji + timestamp
  const valueField = inner.find((f) => f.fieldNumber === 2);
  if (valueField?.wireType === 2 && valueField.bytes.length > 0) {
    const nested = decodeProtobufFields(valueField.bytes);
    if (nested && nested.length > 0) {
      for (const nestedEmojiNum of [1, 2] as const) {
        const ef = nested.find((f) => f.fieldNumber === nestedEmojiNum);
        if (!ef || ef.wireType !== 2) continue;
        const text = decodeUtf8(ef.bytes);
        if (text !== null && isEmptyOrEmoji(text)) {
          const at =
            extractTimestamp(nested.filter((f) => f.fieldNumber !== nestedEmojiNum)) ??
            extractTimestamp(inner.filter((f) => f.fieldNumber !== 1 && f.fieldNumber !== 2));
          return { senderJid, emoji: text.trim(), at };
        }
      }
    }
  }

  return null;
}

/**
 * Extracts standing reactions from a single `ZWAMESSAGEINFO.ZRECEIPTINFO` blob, oldest first.
 * Empty emoji entries remove any prior entry for that reactor (retracted reactions).
 */
export function parseReceiptInfoReactions(blob: Uint8Array): ReceiptReactionsParse {
  if (blob.length === 0) return { ok: true, reactions: [] };
  if (startsWithBplist(blob)) return { ok: false, reason: 'bplist' };
  const outer = decodeProtobufFields(blob);
  if (!outer) return { ok: false, reason: 'invalid_protobuf' };

  const byReactor = new Map<string, { order: number; reaction: RawReceiptReaction }>();
  let order = 0;
  for (const field of outer) {
    // Field 7 wire type 2 (tag 0x3a) carries reaction entries; scalar field 7 holds receipt metadata.
    if (field.fieldNumber !== 7 || field.wireType !== 2) continue;
    const entry = parseReactionEntry(field.bytes);
    if (!entry) return { ok: false, reason: 'unexpected_shape' };
    const reactorKey = entry.senderJid.toLowerCase();
    if (!entry.emoji) {
      byReactor.delete(reactorKey);
    } else {
      byReactor.set(reactorKey, { order: order++, reaction: entry });
    }
  }

  const reactions = [...byReactor.values()]
    .sort((a, b) => {
      const aMs = a.reaction.at ? Date.parse(a.reaction.at) : Infinity;
      const bMs = b.reaction.at ? Date.parse(b.reaction.at) : Infinity;
      const aKey = Number.isFinite(aMs) ? aMs : Infinity;
      const bKey = Number.isFinite(bMs) ? bMs : Infinity;
      if (aKey !== bKey) return aKey - bKey;
      return a.order - b.order;
    })
    .map(({ reaction }) => reaction);
  return { ok: true, reactions };
}
