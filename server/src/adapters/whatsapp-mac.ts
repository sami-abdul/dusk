import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { WhatsAppChat } from '@dusk/shared/whatsapp';

/**
 * Reads the WhatsApp desktop app's own database on the Mac, read-only.
 *
 * The app keeps its messages in a Core Data store, `ChatStorage.sqlite`, in its app group container.
 * The tables and columns used here are the ones public write-ups of that store describe; each read
 * checks them first and reads nothing when this WhatsApp version lacks one.
 *
 * The file is opened read-only for one short read and closed in the same call. Nothing here writes
 * to it, checkpoints it or changes its journal mode, so WhatsApp keeps writing undisturbed.
 */

/** Core Data counts seconds from 1 January 2001. */
const CORE_DATA_EPOCH_S = 978_307_200;

export const WHATSAPP_CONTAINER = path.join('Library', 'Group Containers', 'group.net.whatsapp.WhatsApp.shared');
export const WHATSAPP_DB_NAME = 'ChatStorage.sqlite';

const REQUIRED: Record<string, readonly string[]> = {
  ZWACHATSESSION: ['Z_PK', 'ZCONTACTJID', 'ZPARTNERNAME', 'ZLASTMESSAGEDATE', 'ZSESSIONTYPE'],
  ZWAMESSAGE: ['Z_PK', 'ZCHATSESSION', 'ZISFROMME', 'ZTEXT', 'ZMESSAGEDATE'],
};

/** `ZSESSIONTYPE`: 0 a person, 1 a group. Broadcast lists (2) and Status (3) are never listed. */
const SESSION_PERSON = 0;
const SESSION_GROUP = 1;

/** `ZMESSAGETYPE` values with no text worth showing, and labels for media. */
const SKIPPED_TYPES = new Set([6, 10, 14]);
const MEDIA_LABELS: Record<number, string> = {
  1: '[Photo]',
  2: '[Video]',
  3: '[Voice note]',
  4: '[Contact]',
  5: '[Location]',
  8: '[Document]',
  11: '[Video]',
  15: '[Sticker]',
};
/** The labels a media message with no text gets, so a reader can tell them from typed text. */
export const MEDIA_LABEL_TEXTS: ReadonlySet<string> = new Set(Object.values(MEDIA_LABELS));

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
  | { ok: false; reason: 'not_installed' }
  | { ok: false; reason: 'needs_full_disk_access' }
  | { ok: false; reason: 'schema_mismatch'; missing: string[] }
  | { ok: false; reason: 'unreadable'; error: string };

export type WhatsAppRead<T> = { ok: true; value: T } | WhatsAppReadFailure;

export interface WhatsAppMacAdapter {
  readonly platform: NodeJS.Platform;
  readonly paths: WhatsAppMacPaths;
  isMac(): boolean;
  /** A few `stat` calls: the app or its data folder exists. Never opens the database. */
  installed(): boolean;
  /** Opens the database, checks its schema and closes it. */
  check(): WhatsAppRead<true>;
  listChats(): WhatsAppRead<WhatsAppChat[]>;
  /**
   * The newest `perChat` messages of each chosen chat with a message since `sinceMs`. `chatIds: null` means every chat.
   * Reuses the last result while neither the database nor its write-ahead log changed.
   */
  readConversations(chatIds: readonly string[] | null, sinceMs: number, perChat: number): WhatsAppRead<WhatsAppConversation[]>;
}

const exists = (file: string): boolean => {
  try {
    fs.statSync(file);
    return true;
  } catch {
    return false;
  }
};

function isPermissionError(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  return code === 'EPERM' || code === 'EACCES';
}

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
  const seconds = typeof value === 'number' ? value : typeof value === 'bigint' ? Number(value) : NaN;
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  return new Date((seconds + CORE_DATA_EPOCH_S) * 1000).toISOString();
}

const str = (value: unknown): string => (typeof value === 'string' ? value : '');
const num = (value: unknown): number =>
  typeof value === 'number' ? value : typeof value === 'bigint' ? Number(value) : 0;

/** The digits of a person's chat ID, for a sender with no name. A linked ID (`@lid`) is no phone number. */
function phoneLabel(jid: string): string {
  const match = /^(\d{6,15})@s\.whatsapp\.net$/.exec(jid.trim());
  return match ? `+${match[1]}` : '';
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
  pk: number;
  chat: WhatsAppChat;
}

function readChats(db: DatabaseSync, columns: Columns): ChatRow[] {
  const optional = (column: string) => (has(columns, 'ZWACHATSESSION', column) ? column : '0');
  const rows = db
    .prepare(
      `SELECT Z_PK AS pk, ZCONTACTJID AS jid, ZPARTNERNAME AS name, ZLASTMESSAGEDATE AS last,
              ZSESSIONTYPE AS type, ${optional('ZARCHIVED')} AS archived,
              ${optional('ZHIDDEN')} AS hidden, ${optional('ZREMOVED')} AS removed
       FROM ZWACHATSESSION
       WHERE ZSESSIONTYPE IN (${SESSION_PERSON}, ${SESSION_GROUP})
       ORDER BY ZLASTMESSAGEDATE DESC`
    )
    .all() as Record<string, unknown>[];
  const chats: ChatRow[] = [];
  for (const row of rows) {
    const jid = str(row.jid).trim();
    if (!jid || jid.endsWith('@broadcast') || num(row.hidden) || num(row.removed)) continue;
    const kind = num(row.type) === SESSION_GROUP || jid.endsWith('@g.us') ? 'group' : 'person';
    chats.push({
      pk: num(row.pk),
      chat: {
        id: jid,
        name: str(row.name).trim() || phoneLabel(jid) || jid,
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
  const select = ['m.Z_PK AS pk', 'm.ZISFROMME AS fromMe', 'm.ZTEXT AS text', 'm.ZMESSAGEDATE AS at'];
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
  const rows = db
    .prepare(
      `SELECT ${select.join(', ')} FROM ZWAMESSAGE m ${joins.join(' ')}
       WHERE m.ZCHATSESSION = ?
       ORDER BY m.ZMESSAGEDATE DESC, m.Z_PK DESC LIMIT ?`
    )
    .all(chat.pk, limit) as Record<string, unknown>[];

  const messages: WhatsAppMessage[] = [];
  for (const row of rows.reverse()) {
    const type = num(row.type);
    if (SKIPPED_TYPES.has(type)) continue;
    const text = str(row.text).trim() || MEDIA_LABELS[type] || '';
    if (!text) continue;
    const fromMe = Boolean(num(row.fromMe));
    const sender = fromMe
      ? 'You'
      : chat.chat.kind === 'group'
        ? str(row.memberName).trim() || str(row.memberFirst).trim() || str(row.pushName).trim() ||
          phoneLabel(str(row.memberJid)) || 'Group member'
        : chat.chat.name;
    messages.push({
      id: `wa:${str(row.stanza) || num(row.pk)}`,
      fromMe,
      sender,
      text,
      sentAt: coreDataToIso(row.at),
    });
  }
  return messages;
}

export function createWhatsAppMacAdapter(options: {
  platform?: NodeJS.Platform;
  paths?: WhatsAppMacPaths;
} = {}): WhatsAppMacAdapter {
  const platform = options.platform ?? process.platform;
  const paths = options.paths ?? defaultWhatsAppMacPaths();
  let cache: { key: string; value: WhatsAppConversation[] } | null = null;

  /** Opens the file for one read. The `fs` check first tells a macOS refusal from a missing file. */
  function withDatabase<T>(read: (db: DatabaseSync, columns: Columns) => T): WhatsAppRead<T> {
    try {
      fs.closeSync(fs.openSync(paths.dbPath, 'r'));
    } catch (err) {
      if (isPermissionError(err)) return { ok: false, reason: 'needs_full_disk_access' };
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { ok: false, reason: 'not_installed' };
      return { ok: false, reason: 'unreadable', error: (err as Error).message };
    }
    let db: DatabaseSync | null = null;
    try {
      db = new DatabaseSync(paths.dbPath, { readOnly: true, timeout: 2000 });
      const columns = readColumns(db);
      const missing = missingColumns(columns);
      if (missing.length > 0) return { ok: false, reason: 'schema_mismatch', missing };
      return { ok: true, value: read(db, columns) };
    } catch (err) {
      if (isPermissionError(err) || /authori[sz]ation denied|not permitted/i.test((err as Error).message)) {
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
    check: () => withDatabase(() => true as const),
    listChats: () => withDatabase((db, columns) => readChats(db, columns).map((row) => row.chat)),
    readConversations(chatIds, sinceMs, perChat) {
      // A day boundary moves `sinceMs` slowly, so it is rounded to the hour for the cache key.
      const key = [
        fileSignature(paths.dbPath), fileSignature(`${paths.dbPath}-wal`),
        chatIds === null ? '*' : [...chatIds].sort().join(','), Math.floor(sinceMs / 3_600_000), perChat,
      ].join('|');
      if (cache && cache.key === key) return { ok: true, value: cache.value };
      const result = withDatabase((db, columns) => {
        const wanted = chatIds === null ? null : new Set(chatIds);
        const conversations: WhatsAppConversation[] = [];
        for (const chat of readChats(db, columns)) {
          if (wanted && !wanted.has(chat.chat.id)) continue;
          const lastMs = chat.chat.lastMessageAt ? Date.parse(chat.chat.lastMessageAt) : NaN;
          if (Number.isFinite(lastMs) && lastMs < sinceMs) continue;
          const messages = readMessages(db, columns, chat, perChat);
          const recent = messages.some((message) => message.sentAt !== null && Date.parse(message.sentAt) >= sinceMs);
          if (recent) conversations.push({ chat: chat.chat, messages });
        }
        return conversations;
      });
      cache = result.ok ? { key, value: result.value } : null;
      return result;
    },
  };
}
