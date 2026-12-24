import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { WHATSAPP_MEDIA_LABELS, type WhatsAppChat } from '@dusk/shared/whatsapp';
import { isoTime, latestTime } from '../person-time.js';
import { createGuardedOpen, isRefusal } from './guarded-open.js';

/**
 * Reads the WhatsApp desktop app's own database on the Mac, read-only.
 *
 * The app keeps its messages in a Core Data store, `ChatStorage.sqlite`, in its app group container.
 * The tables and columns used here are the ones public write-ups of that store describe; each read
 * checks them first and reads nothing when this WhatsApp version lacks one.
 *
 * The file is opened read-only for one short read and closed in the same call. Nothing here writes
 * to it, checkpoints it or changes its journal mode, so WhatsApp keeps writing undisturbed. Each read
 * opens it off the main thread first, because macOS can hold that open while it asks the user.
 */

/** Core Data counts seconds from 1 January 2001. */
const CORE_DATA_EPOCH_S = 978_307_200;

/** Reads run on the main thread, so a file that WhatsApp has locked is left for the next try soon. */
const BUSY_WAIT_MS = 250;
/** SQLite's own result codes, in the low byte of `errcode`. */
const SQLITE_BUSY = 5;
const SQLITE_LOCKED = 6;
const SQLITE_AUTH = 23;

export const WHATSAPP_CONTAINER = path.join('Library', 'Group Containers', 'group.net.whatsapp.WhatsApp.shared');
export const WHATSAPP_DB_NAME = 'ChatStorage.sqlite';

const REQUIRED: Record<string, readonly string[]> = {
  ZWACHATSESSION: ['Z_PK', 'ZCONTACTJID', 'ZPARTNERNAME', 'ZLASTMESSAGEDATE', 'ZSESSIONTYPE'],
  ZWAMESSAGE: ['Z_PK', 'ZCHATSESSION', 'ZISFROMME', 'ZTEXT', 'ZMESSAGEDATE'],
};

/** `ZSESSIONTYPE`: 0 a person, 1 a group. Broadcast lists (2) and Status (3) are never listed. */
const SESSION_PERSON = 0;
const SESSION_GROUP = 1;

/** `ZMESSAGETYPE` values with no text worth showing. Media labels live in the shared package. */
const SKIPPED_TYPES = new Set([6, 10, 14]);

export interface WhatsAppMacPaths {
  dbPath: string;
  /** Places the app itself may be installed. */
  appPaths: string[];
}

export function defaultWhatsAppMacPaths(homeDir: string = os.homedir()): WhatsAppMacPaths {
  return {
    dbPath: path.join(homeDir, WHATSAPP_CONTAINER, WHATSAPP_DB_NAME),
    appPaths: ['/Applications/WhatsApp.app', path.join(homeDir, 'Applications', 'WhatsApp.app')],
  };
}

export interface WhatsAppMessage {
  id: string;
  fromMe: boolean;
  sender: string;
  text: string;
  sentAt: string | null;
}

export interface WhatsAppConversation {
  chat: WhatsAppChat;
  /** Oldest first. */
  messages: WhatsAppMessage[];
}

export type WhatsAppReadFailure =
  | { ok: false; reason: 'not_installed' | 'not_opened' | 'asking' | 'needs_full_disk_access' | 'busy' }
  | { ok: false; reason: 'schema_mismatch'; missing: string[] }
  | { ok: false; reason: 'unreadable'; error: string };

export type WhatsAppRead<T> = { ok: true; value: T } | WhatsAppReadFailure;

export interface WhatsAppMacAdapter {
  readonly platform: NodeJS.Platform;
  readonly paths: WhatsAppMacPaths;
  isMac(): boolean;
  /** A few `stat` calls: the app or its data folder exists. Never opens the database. */
  installed(): boolean;
  /** Opens the database, checks its schema and closes it. `now`: the user pressed for this check. */
  check(now?: boolean): Promise<WhatsAppRead<true>>;
  listChats(now?: boolean): Promise<WhatsAppRead<WhatsAppChat[]>>;
  /**
   * The newest `perChat` messages of each chosen chat with a message since `sinceMs`. `chatIds: null` means every chat.
   * Reuses the last result while neither the database nor its write-ahead log changed.
   */
  readConversations(
    chatIds: readonly string[] | null, sinceMs: number, perChat: number
  ): Promise<WhatsAppRead<WhatsAppConversation[]>>;
}

const exists = (file: string): boolean => {
  try {
    fs.statSync(file);
    return true;
  } catch {
    return false;
  }
};

/** An empty write-ahead log is the same as none: a reader's own open may create one. */
function fileSignature(file: string): string {
  try {
    const stat = fs.statSync(file);
    return stat.size === 0 ? '-' : `${stat.size}:${stat.mtimeMs}`;
  } catch {
    return '-';
  }
}

function coreDataToIso(value: unknown): string | null {
  const seconds = num(value);
  return seconds > 0 ? isoTime((seconds + CORE_DATA_EPOCH_S) * 1000) : null;
}

const str = (value: unknown): string => (typeof value === 'string' ? value : '');
/** A name without the invisible marks that WhatsApp puts around a phone number. */
const nameOf = (value: unknown): string => str(value).replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim();
/** WhatsApp keeps the number in the name's place when nobody saved a name, also with hyphens that do not break. */
const isNumber = (name: string): boolean => /^\+?[\d\s().\u2010-\u2015-]+$/.test(name);
const num = (value: unknown): number =>
  typeof value === 'number' ? value : typeof value === 'bigint' ? Number(value) : 0;

/** The digits of a person's chat ID, for a sender with no name. A linked ID (`@lid`) is no phone number. */
function phoneLabel(jid: string): string {
  const match = /^(\d{6,15})@s\.whatsapp\.net$/.exec(jid.trim());
  return match ? `+${match[1]}` : '';
}

/** A chat with no name and no phone number. The end of its ID tells it from the next one. */
function namelessLabel(jid: string, kind: WhatsAppChat['kind']): string {
  const end = jid.split('@')[0].slice(-4);
  return kind === 'group' ? `Unnamed group ${end}` : `Unknown contact ${end}`;
}

type Row = Record<string, unknown>;

/** Every whole number comes as a bigint: SQLite holds larger ones than JavaScript, and one of those would end the read. */
function rowsOf(db: DatabaseSync, sql: string, ...values: (number | bigint)[]): Row[] {
  const statement = db.prepare(sql);
  statement.setReadBigInts(true);
  return statement.all(...values) as Row[];
}

type Columns = Map<string, Set<string>>;

function readColumns(db: DatabaseSync): Columns {
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('ZWACHATSESSION', 'ZWAMESSAGE', 'ZWAGROUPMEMBER', 'ZWAPROFILEPUSHNAME')")
    .all() as { name: string }[];
  const columns: Columns = new Map();
  for (const { name } of tables) {
    const rows = db.prepare(`PRAGMA table_info(${name})`).all() as { name: string }[];
    columns.set(name, new Set(rows.map((row) => row.name)));
  }
  return columns;
}

export function missingColumns(columns: Columns): string[] {
  const missing: string[] = [];
  for (const [table, names] of Object.entries(REQUIRED)) {
    const have = columns.get(table);
    if (!have) {
      missing.push(table);
      continue;
    }
    for (const name of names) if (!have.has(name)) missing.push(`${table}.${name}`);
  }
  return missing;
}

const has = (columns: Columns, table: string, column: string) => columns.get(table)?.has(column) ?? false;

interface ChatRow {
  pk: number | bigint;
  chat: WhatsAppChat;
}

/** The names people gave themselves, by chat ID. */
function readOwnNames(db: DatabaseSync, columns: Columns): Map<string, string> {
  if (!has(columns, 'ZWAPROFILEPUSHNAME', 'ZJID') || !has(columns, 'ZWAPROFILEPUSHNAME', 'ZPUSHNAME')) return new Map();
  const rows = rowsOf(db, 'SELECT ZJID AS jid, ZPUSHNAME AS name FROM ZWAPROFILEPUSHNAME WHERE ZJID IN (SELECT ZCONTACTJID FROM ZWACHATSESSION)');
  return new Map(rows.map((row) => [str(row.jid).trim(), nameOf(row.name)]));
}

function readChats(db: DatabaseSync, columns: Columns): ChatRow[] {
  const optional = (column: string) => (has(columns, 'ZWACHATSESSION', column) ? column : '0');
  const ownNames = readOwnNames(db, columns);
  const rows = rowsOf(db,
    `SELECT Z_PK AS pk, ZCONTACTJID AS jid, ZPARTNERNAME AS name, ZLASTMESSAGEDATE AS last,
            ZSESSIONTYPE AS type, ${optional('ZARCHIVED')} AS archived,
            ${optional('ZHIDDEN')} AS hidden, ${optional('ZREMOVED')} AS removed
     FROM ZWACHATSESSION
     WHERE ZSESSIONTYPE IN (${SESSION_PERSON}, ${SESSION_GROUP})
     ORDER BY ZLASTMESSAGEDATE DESC`);
  const chats: ChatRow[] = [];
  for (const row of rows) {
    const jid = str(row.jid).trim();
    if (!jid || jid.endsWith('@broadcast') || num(row.hidden) || num(row.removed)) continue;
    const kind = num(row.type) === SESSION_GROUP || jid.endsWith('@g.us') ? 'group' : 'person';
    const name = nameOf(row.name) || phoneLabel(jid);
    const own = kind === 'person' && (!name || isNumber(name)) ? ownNames.get(jid) : '';
    const alias = own ? `~${own}` : null;
    chats.push({
      pk: row.pk as number | bigint,
      chat: {
        id: jid,
        name: name || alias || namelessLabel(jid, kind),
        alias: name ? alias : null,
        kind,
        lastMessageAt: coreDataToIso(row.last),
        archived: Boolean(num(row.archived)),
      },
    });
  }
  return chats;
}

/**
 * The newest `limit` messages of a chat, with no date bound: a window that slid past an old message
 * with nothing new in the chat would change the stored conversation and bring back one the user
 * archived. Which chats are read at all is decided by their recent activity.
 */
function readMessages(db: DatabaseSync, columns: Columns, chat: ChatRow, limit: number): WhatsAppMessage[] {
  const select = ['m.Z_PK AS pk', 'm.ZISFROMME AS fromMe', 'm.ZTEXT AS text', 'm.ZMESSAGEDATE AS at', 'm.ZMESSAGEDATE > ? AS late'];
  const joins: string[] = [];
  if (has(columns, 'ZWAMESSAGE', 'ZMESSAGETYPE')) select.push('m.ZMESSAGETYPE AS type');
  if (has(columns, 'ZWAMESSAGE', 'ZSTANZAID')) select.push('m.ZSTANZAID AS stanza');
  const members =
    chat.chat.kind === 'group' &&
    has(columns, 'ZWAMESSAGE', 'ZGROUPMEMBER') &&
    has(columns, 'ZWAGROUPMEMBER', 'Z_PK') &&
    has(columns, 'ZWAGROUPMEMBER', 'ZMEMBERJID');
  if (members) {
    joins.push('LEFT JOIN ZWAGROUPMEMBER gm ON gm.Z_PK = m.ZGROUPMEMBER');
    select.push('gm.ZMEMBERJID AS memberJid');
    if (has(columns, 'ZWAGROUPMEMBER', 'ZCONTACTNAME')) select.push('gm.ZCONTACTNAME AS memberName');
    if (has(columns, 'ZWAGROUPMEMBER', 'ZFIRSTNAME')) select.push('gm.ZFIRSTNAME AS memberFirst');
    if (has(columns, 'ZWAPROFILEPUSHNAME', 'ZJID') && has(columns, 'ZWAPROFILEPUSHNAME', 'ZPUSHNAME')) {
      joins.push('LEFT JOIN ZWAPROFILEPUSHNAME pn ON pn.ZJID = gm.ZMEMBERJID');
      select.push('pn.ZPUSHNAME AS pushName');
    }
  }
  const newest = rowsOf(db,
    `SELECT ${select.join(', ')} FROM ZWAMESSAGE m ${joins.join(' ')}
     WHERE m.ZCHATSESSION = ?
     ORDER BY m.ZMESSAGEDATE DESC, m.Z_PK DESC LIMIT ?`, latestTime() / 1000 - CORE_DATA_EPOCH_S, chat.pk, limit);
  const rows = newest.filter((row) => !num(row.late)).reverse();
  // SQLite counts a broken date as later than every other, for good. Its message goes behind the one that was there before
  // it, and is left out when that one is too old to be among these.
  const olderExist = rows.length > 0 && newest.length === limit;
  const isBefore = (a: Row, b: Row) => (a.pk as bigint) < (b.pk as bigint);
  for (const odd of newest.filter((row) => num(row.late)).sort((a, b) => (isBefore(a, b) ? -1 : 1))) {
    const at = rows.findLastIndex((row) => isBefore(row, odd));
    if (at >= 0 || !olderExist) rows.splice(at + 1, 0, odd);
  }

  const messages: WhatsAppMessage[] = [];
  for (const row of rows) {
    const type = num(row.type);
    if (SKIPPED_TYPES.has(type)) continue;
    // Media keeps its note in front of a caption, so a reader knows a photo or voice note came with it.
    const caption = str(row.text).trim();
    const label = WHATSAPP_MEDIA_LABELS[type];
    const text = label ? (caption ? `${label} ${caption}` : label) : caption;
    if (!text) continue;
    const fromMe = Boolean(num(row.fromMe));
    const sender = fromMe
      ? 'You'
      : chat.chat.kind === 'group'
        ? str(row.memberName).trim() || str(row.memberFirst).trim() || str(row.pushName).trim() ||
          phoneLabel(str(row.memberJid)) || 'Group member'
        : chat.chat.name;
    messages.push({
      id: `wa:${str(row.stanza) || String(row.pk)}`,
      fromMe,
      sender,
      text,
      sentAt: coreDataToIso(row.at),
    });
  }
  return messages;
}

export interface WhatsAppMacOptions {
  platform?: NodeJS.Platform;
  paths?: WhatsAppMacPaths;
  /** Opens the file for reading and closes it again. Replaced in tests. */
  open?: (file: string) => Promise<void>;
}

export function createWhatsAppMacAdapter(options: WhatsAppMacOptions = {}): WhatsAppMacAdapter {
  const platform = options.platform ?? process.platform;
  const paths = options.paths ?? defaultWhatsAppMacPaths();
  const open = options.open ?? (async (file: string) => (await fs.promises.open(file, 'r')).close());
  const guardedOpen = createGuardedOpen(() => open(paths.dbPath));
  let cache: { key: string; value: WhatsAppConversation[] } | null = null;

  /** There is no database: nobody signed in to WhatsApp here yet, or it is not on this Mac at all. */
  const nothingYet = (): WhatsAppReadFailure =>
    ({ ok: false, reason: paths.appPaths.some(exists) ? 'not_opened' : 'not_installed' });

  /** Opens the file for one read. The open before it tells a macOS refusal from a missing file. */
  async function withDatabase<T>(read: (db: DatabaseSync, columns: Columns) => T, now = false): Promise<WhatsAppRead<T>> {
    const opened = await guardedOpen(now);
    if (opened === 'asking') return { ok: false, reason: 'asking' };
    if (opened !== 'open') {
      const { error } = opened;
      if (isRefusal(error)) return { ok: false, reason: 'needs_full_disk_access' };
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return nothingYet();
      return { ok: false, reason: 'unreadable', error: (error as Error).message };
    }
    let db: DatabaseSync | null = null;
    try {
      db = new DatabaseSync(paths.dbPath, { readOnly: true, timeout: BUSY_WAIT_MS });
      const columns = readColumns(db);
      const missing = missingColumns(columns);
      if (missing.length > 0) {
        // WhatsApp makes the file first and its tables a moment later.
        if (!db.prepare('SELECT 1 FROM sqlite_master LIMIT 1').get()) return nothingYet();
        return { ok: false, reason: 'schema_mismatch', missing };
      }
      return { ok: true, value: read(db, columns) };
    } catch (err) {
      const code = ((err as { errcode?: number }).errcode ?? 0) & 0xff;
      if (code === SQLITE_BUSY || code === SQLITE_LOCKED) return { ok: false, reason: 'busy' };
      if (isRefusal(err) || code === SQLITE_AUTH || /not permitted/i.test((err as Error).message)) {
        return { ok: false, reason: 'needs_full_disk_access' };
      }
      return { ok: false, reason: 'unreadable', error: (err as Error).message };
    } finally {
      try {
        db?.close();
      } catch {
        // Already closed.
      }
    }
  }

  return {
    platform,
    paths,
    isMac: () => platform === 'darwin',
    installed: () => paths.appPaths.some(exists) || exists(path.dirname(paths.dbPath)),
    check: (now) => withDatabase(() => true as const, now),
    listChats: (now) => withDatabase((db, columns) => readChats(db, columns).map((row) => row.chat), now),
    async readConversations(chatIds, sinceMs, perChat) {
      // A day boundary moves `sinceMs` slowly, so it is rounded to the hour for the cache key.
      const keyNow = () => [
        fileSignature(paths.dbPath), fileSignature(`${paths.dbPath}-wal`),
        chatIds === null ? '*' : [...chatIds].sort().join(','), Math.floor(sinceMs / 3_600_000), perChat,
      ].join('|');
      // Before the first read nothing here looks at the file: macOS may still have to ask about it.
      if (cache && cache.key === keyNow()) return { ok: true, value: cache.value };
      let key = '';
      const result = await withDatabase((db, columns) => {
        key = keyNow();
        const wanted = chatIds === null ? null : new Set(chatIds);
        const conversations: WhatsAppConversation[] = [];
        const chats = readChats(db, columns);
        let undated = false;
        for (const chat of chats) {
          if (wanted && !wanted.has(chat.chat.id)) continue;
          const lastMs = chat.chat.lastMessageAt ? Date.parse(chat.chat.lastMessageAt) : NaN;
          if (Number.isFinite(lastMs) && lastMs < sinceMs) continue;
          const messages = readMessages(db, columns, chat, perChat);
          const last = messages.at(-1);
          if (!last) continue;
          // A broken date does not make the newest message old, as long as its chat or another message has one that can be read.
          const recent = last.sentAt ? Date.parse(last.sentAt) >= sinceMs : chat.chat.lastMessageAt ?? messages.some(({ sentAt }) => sentAt);
          if (recent) conversations.push({ chat: chat.chat, messages });
          else undated ||= !last.sentAt;
        }
        // When nothing in the file has a date, WhatsApp writes them in another way now. That is no quiet week.
        if (undated && conversations.length === 0 && !chats.some(({ chat }) => chat.lastMessageAt)) {
          throw new Error('No message has a date that can be read');
        }
        return conversations;
      });
      cache = result.ok ? { key, value: result.value } : null;
      return result;
    },
  };
}
