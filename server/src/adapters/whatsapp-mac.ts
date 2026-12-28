import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { WHATSAPP_MEDIA_LABELS, type WhatsAppChat } from '@dusk/shared/whatsapp';
import type { CommsReaction } from '../types.js';
import { isoTime, latestTime } from '../person-time.js';
import { isNumber, mentionsIn, speaksTo, whatsappName, withNames } from '../whatsapp/names.js';
import { formsOf, holdsWord } from '../look/words.js';
import { createGuardedOpen, isRefusal } from './guarded-open.js';
import { fileOf, idOf, isBusy, NAMES_DB_NAMES, readUserIds, resultCode, WhatsAppPeople, type Ids } from './whatsapp-mac-names.js';
import {
  MAX_RECEIPT_INFO_BYTES, parseReceiptInfoReactions, type RawReceiptReaction,
} from './whatsapp-mac-reactions.js';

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
/** SQLite's own result code when it may not read. */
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
  /** WhatsApp's settings, which name the user's own IDs. */
  settingsPath: string;
  /** Places the app itself may be installed. */
  appPaths: string[];
}

export function defaultWhatsAppMacPaths(homeDir: string = os.homedir()): WhatsAppMacPaths {
  return {
    dbPath: path.join(homeDir, WHATSAPP_CONTAINER, WHATSAPP_DB_NAME),
    settingsPath: path.join(homeDir, WHATSAPP_CONTAINER, 'Library', 'Preferences', 'group.net.whatsapp.WhatsApp.shared.plist'),
    appPaths: ['/Applications/WhatsApp.app', path.join(homeDir, 'Applications', 'WhatsApp.app')],
  };
}

export interface WhatsAppMessage {
  id: string;
  fromMe: boolean;
  sender: string;
  text: string;
  /** The text as WhatsApp keeps it, when names stand for its mentions in `text`. */
  keyText?: string;
  /** Whom somebody else's message in a group speaks to by a mention. */
  speaksTo?: 'you' | 'others';
  /** Active emoji reactions on this message, oldest first. */
  reactions?: CommsReaction[];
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

/**
 * `namesLocked`: WhatsApp has a file with names locked, so some may be missing.
 * `reactionsUnreadable`: this version's reaction store is missing or has an unexpected shape, so no reactions were read.
 */
export type WhatsAppRead<T> = { ok: true; value: T; namesLocked?: true; reactionsUnreadable?: true } | WhatsAppReadFailure;

export interface WhatsAppOlderChecks {
  /** Older waiting chats: include in the result only when a reaction is now present on their messages. */
  ifReacted?: readonly string[];
  /** Older chats that already hold a stored reaction: always re-read so a retracted reaction is noticed. */
  always?: readonly string[];
}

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
   * The newest `perChat` messages of each chosen chat with a message since `sinceMs`, plus any older
   * chats named in `olderChecks` when reactions are readable (since a reaction does not move a chat's date).
   * `chatIds: null` means every chat. Reuses the last result while neither the database nor its write-ahead log changed.
   */
  readConversations(
    chatIds: readonly string[] | null, sinceMs: number, perChat: number, olderChecks?: WhatsAppOlderChecks
  ): Promise<WhatsAppRead<WhatsAppConversation[]>>;
  /**
   * The messages of any age that hold one of these words. `mayRead` says which chats count, by the name that the page
   * shows, and is asked again before each part. A chat whose name holds a word brings its newest `perChat` messages too.
   */
  findMessages(
    words: readonly string[], mayRead: (chat: WhatsAppChat) => boolean, perChat: number, signal: AbortSignal
  ): Promise<WhatsAppRead<WhatsAppFound[]>>;
  /** Each of these messages with those that stand before and after it. One that is gone, or that `mayRead` refuses, is left out. */
  messagesAround(
    keys: readonly WhatsAppMessageKey[], mayRead: (chat: WhatsAppChat) => boolean, before: number, after: number, signal: AbortSignal
  ): Promise<WhatsAppRead<WhatsAppAround[]>>;
}

/** A message by its chat and its place in WhatsApp's own file. */
export interface WhatsAppMessageKey { chatId: string; place: string }
/** `held`: which of the words the message or the name of its chat holds. */
export interface WhatsAppFound extends WhatsAppMessageKey { sentAt: string | null; held: string[] }
/**
 * `at` is the index of the message that was asked for, and `places` says where each message stands in the file. `undated`: the texts of
 * up to `before` other messages of the chat without a time, so nobody can say that they came later.
 */
export interface WhatsAppAround extends WhatsAppConversation { key: WhatsAppMessageKey; at: number; places: string[]; undated: string[] }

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
const num = (value: unknown): number =>
  typeof value === 'number' ? value : typeof value === 'bigint' ? Number(value) : 0;

/** The digits of a person's chat ID, for a sender with no name. A linked ID (`@lid`) is no phone number. */
function phoneLabel(jid: string): string {
  const match = /^(\d{6,15})@s\.whatsapp\.net$/.exec(jid.trim());
  return match ? `+${match[1]}` : '';
}

/** A chat with no name and no phone number. The end of its ID tells it from the next one. */
export function namelessLabel(jid: string, kind: WhatsAppChat['kind']): string {
  const end = jid.split('@')[0].slice(-4);
  return kind === 'group' ? `Unnamed group ${end}` : `Unknown contact ${end}`;
}

type Row = Record<string, unknown>;

/** Every whole number comes as a bigint: SQLite holds larger ones than JavaScript, and one of those would end the read. */
function rowsOf(db: DatabaseSync, sql: string, ...values: (number | bigint | string)[]): Row[] {
  const statement = db.prepare(sql);
  statement.setReadBigInts(true);
  return statement.all(...values) as Row[];
}

type Columns = Map<string, Set<string>>;

function readColumns(db: DatabaseSync): Columns {
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('ZWACHATSESSION', 'ZWAMESSAGE', 'ZWAMESSAGEINFO', 'ZWAGROUPMEMBER', 'ZWAPROFILEPUSHNAME')")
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
  /** False while a person's chat shows a number, the name they gave themselves or the end of their ID. */
  isNamed: boolean;
}

/** The names people gave themselves, by chat ID. */
function readOwnNames(db: DatabaseSync, columns: Columns): Map<string, string> {
  if (!has(columns, 'ZWAPROFILEPUSHNAME', 'ZJID') || !has(columns, 'ZWAPROFILEPUSHNAME', 'ZPUSHNAME')) return new Map();
  const rows = rowsOf(db, 'SELECT ZJID AS jid, ZPUSHNAME AS name FROM ZWAPROFILEPUSHNAME WHERE ZJID IN (SELECT ZCONTACTJID FROM ZWACHATSESSION)');
  return new Map(rows.map((row) => [str(row.jid).trim(), whatsappName(row.name)]));
}

/** What a person's chat shows when nobody saved a name: the number and the name they gave themselves, or one of the two. */
const unsavedName = (jid: string, number: string, own: string | undefined): Pick<WhatsAppChat, 'name' | 'alias'> => {
  const alias = own ? `~${own}` : null;
  return { name: number || alias || namelessLabel(jid, 'person'), alias: number ? alias : null };
};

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
    const name = whatsappName(row.name) || phoneLabel(jid);
    const isNamed = kind === 'group' || (name !== '' && !isNumber(name));
    chats.push({
      pk: row.pk as number | bigint,
      isNamed,
      chat: {
        id: jid,
        ...(isNamed ? { name: name || namelessLabel(jid, kind), alias: null } : unsavedName(jid, name, ownNames.get(jid))),
        kind,
        lastMessageAt: coreDataToIso(row.last),
        archived: Boolean(num(row.archived)),
      },
    });
  }
  return chats;
}

/** A message as it is stored, with the ID of who wrote it in a group and any raw reactions. */
interface RawMessage extends Omit<WhatsAppMessage, 'sender' | 'reactions'> {
  memberJid: string;
  rawReactions?: RawReceiptReaction[];
}

/** What a row says that has a text or a media note, without its reactions. Null for any other one. */
function messageOf(row: Row): RawMessage | null {
  const type = num(row.type);
  if (SKIPPED_TYPES.has(type)) return null;
  // Media keeps its note in front of a caption, so a reader knows a photo or voice note came with it.
  const caption = str(row.text).trim();
  const label = WHATSAPP_MEDIA_LABELS[type];
  const text = label ? (caption ? `${label} ${caption}` : label) : caption;
  if (!text) return null;
  return {
    id: `wa:${str(row.stanza) || String(row.pk)}`,
    fromMe: Boolean(num(row.fromMe)),
    memberJid: str(row.memberJid),
    text,
    sentAt: coreDataToIso(row.at),
  };
}

const hasMembers = (columns: Columns, { chat }: ChatRow): boolean =>
  chat.kind === 'group' && has(columns, 'ZWAMESSAGE', 'ZGROUPMEMBER') &&
  has(columns, 'ZWAGROUPMEMBER', 'Z_PK') && has(columns, 'ZWAGROUPMEMBER', 'ZMEMBERJID');

interface ReceiptJoin {
  join: string;
  innerCol: string | null;
}

/** How `ZWAMESSAGE` joins to `ZWAMESSAGEINFO.ZRECEIPTINFO`, or null when this version lacks the columns. */
function receiptInfoJoin(columns: Columns): ReceiptJoin | null {
  if (!has(columns, 'ZWAMESSAGEINFO', 'ZRECEIPTINFO')) return null;
  if (has(columns, 'ZWAMESSAGE', 'ZMESSAGEINFO') && has(columns, 'ZWAMESSAGEINFO', 'Z_PK')) {
    return { join: 'LEFT JOIN ZWAMESSAGEINFO mi ON mi.Z_PK = m.messageInfo', innerCol: 'ZMESSAGEINFO AS messageInfo' };
  }
  if (has(columns, 'ZWAMESSAGEINFO', 'ZMESSAGE')) {
    return { join: 'LEFT JOIN ZWAMESSAGEINFO mi ON mi.ZMESSAGE = m.pk', innerCol: null };
  }
  return null;
}

/**
 * The newest `limit` messages of a chat, with no date bound: a window that slid past an old message
 * with nothing new in the chat would change the stored conversation and bring back one the user
 * archived. The newest `limit` rows are selected from `ZWAMESSAGE` first, then joined to
 * `ZWAMESSAGEINFO` and `ZWAGROUPMEMBER` so SQLite only joins at most `limit` rows per chat.
 */
function readMessages(
  db: DatabaseSync, columns: Columns, chat: ChatRow, limit: number, receiptJoin: ReceiptJoin | null
): { messages: RawMessage[]; rowsWithReactions: number; rowsFailed: number; infoTableFailed: boolean } {
  const innerSelect = ['Z_PK AS pk', 'ZISFROMME AS fromMe', 'ZTEXT AS text', 'ZMESSAGEDATE AS at', 'ZMESSAGEDATE > ? AS late'];
  const outerSelect = ['m.pk AS pk', 'm.fromMe AS fromMe', 'm.text AS text', 'm.at AS at', 'm.late AS late'];
  if (has(columns, 'ZWAMESSAGE', 'ZMESSAGETYPE')) {
    innerSelect.push('ZMESSAGETYPE AS type');
    outerSelect.push('m.type AS type');
  }
  if (has(columns, 'ZWAMESSAGE', 'ZSTANZAID')) {
    innerSelect.push('ZSTANZAID AS stanza');
    outerSelect.push('m.stanza AS stanza');
  }
  const members = hasMembers(columns, chat);
  if (members) {
    innerSelect.push('ZGROUPMEMBER AS groupMember');
  }

  const runQuery = (withInfo: ReceiptJoin | null): Row[] => {
    const inner = [...innerSelect];
    const outer = [...outerSelect];
    const joins: string[] = [];
    if (withInfo) {
      if (withInfo.innerCol) inner.push(withInfo.innerCol);
      joins.push(withInfo.join);
      outer.push(`CASE WHEN length(mi.ZRECEIPTINFO) <= ${MAX_RECEIPT_INFO_BYTES} THEN mi.ZRECEIPTINFO ELSE NULL END AS receiptInfo`);
      outer.push('length(mi.ZRECEIPTINFO) AS receiptInfoLen');
    }
    if (members) {
      joins.push('LEFT JOIN ZWAGROUPMEMBER gm ON gm.Z_PK = m.groupMember');
      outer.push('gm.ZMEMBERJID AS memberJid');
    }
    return rowsOf(
      db,
      `SELECT ${outer.join(', ')}
       FROM (
         SELECT ${inner.join(', ')} FROM ZWAMESSAGE
         WHERE ZCHATSESSION = ?
         ORDER BY ZMESSAGEDATE DESC, Z_PK DESC LIMIT ?
       ) m
       ${joins.join(' ')}
       ORDER BY m.at DESC, m.pk DESC`,
      latestTime() / 1000 - CORE_DATA_EPOCH_S, chat.pk, limit
    );
  };

  let infoTableFailed = false;
  let newest: Row[];
  if (receiptJoin) {
    try {
      newest = runQuery(receiptJoin);
    } catch (err) {
      if (isBusy(err) || isRefusal(err) || resultCode(err) === SQLITE_AUTH) throw err;
      infoTableFailed = true;
      newest = runQuery(null);
    }
  } else {
    newest = runQuery(null);
  }

  const rows = newest.filter((row) => !num(row.late)).reverse();
  // SQLite counts a broken date as later than every other, for good. Its message goes behind the one that was there before
  // it, and is left out when that one is too old to be among these.
  const olderExist = rows.length > 0 && newest.length === limit;
  const isBefore = (a: Row, b: Row) => (a.pk as bigint) < (b.pk as bigint);
  for (const odd of newest.filter((row) => num(row.late)).sort((a, b) => (isBefore(a, b) ? -1 : 1))) {
    const at = rows.findLastIndex((row) => isBefore(row, odd));
    if (at >= 0 || !olderExist) rows.splice(at + 1, 0, odd);
  }

  let rowsWithReactions = 0;
  let rowsFailed = 0;
  const messages: RawMessage[] = [];
  for (const row of rows) {
    const message = messageOf(row);
    if (!message) continue;
    let rawReactions: RawReceiptReaction[] | undefined;
    if (receiptJoin && !infoTableFailed) {
      const receiptLen = num(row.receiptInfoLen);
      if (receiptLen > MAX_RECEIPT_INFO_BYTES) {
        rowsFailed += 1;
      } else if (row.receiptInfo instanceof Uint8Array && row.receiptInfo.length > 0) {
        const parsed = parseReceiptInfoReactions(row.receiptInfo);
        if (!parsed.ok) {
          rowsFailed += 1;
        } else if (parsed.reactions.length > 0) {
          rawReactions = parsed.reactions;
          rowsWithReactions += 1;
        }
      } else if (row.receiptInfo !== null && row.receiptInfo !== undefined && !(row.receiptInfo instanceof Uint8Array)) {
        rowsFailed += 1;
      }
    }
    messages.push(rawReactions ? { ...message, rawReactions } : message);
  }
  return { messages, rowsWithReactions, rowsFailed, infoTableFailed };
}

/** So many places of WhatsApp's file are searched in one read. */
const PLACES_AT_ONCE = 20_000;

/** The messages among these places that hold a word. SQLite finds the letters, and `held` says whether they are the word itself. */
function findIn(
  db: DatabaseSync, columns: Columns, chats: readonly (number | bigint)[], words: readonly string[], [from, to]: readonly [number, number]
): Row[] {
  if (chats.length === 0) return [];
  const forms = words.flatMap(formsOf);
  const type = has(columns, 'ZWAMESSAGE', 'ZMESSAGETYPE') ? 'ZMESSAGETYPE' : '0';
  return rowsOf(db,
    `SELECT pk, chat, text, at, type FROM (
       SELECT Z_PK AS pk, ZCHATSESSION AS chat, ZTEXT AS text, lower(ZTEXT) AS low, ZMESSAGEDATE AS at, ${type} AS type
       FROM ZWAMESSAGE WHERE Z_PK > ? AND Z_PK <= ? AND ZTEXT IS NOT NULL AND ZCHATSESSION IN (${chats.join(', ')})
     ) WHERE ${forms.map(() => 'instr(low, ?) > 0').join(' OR ')}`,
    from, to, ...forms);
}

/** Reads messages of a chat by their time. Only what `messageOf` shows counts. */
function shownRows(db: DatabaseSync, columns: Columns, chat: ChatRow) {
  const optional = (column: string, name: string) => `${has(columns, 'ZWAMESSAGE', column) ? `m.${column}` : 'NULL'} AS ${name}`;
  const members = hasMembers(columns, chat);
  const type = has(columns, 'ZWAMESSAGE', 'ZMESSAGETYPE') ? 'coalesce(m.ZMESSAGETYPE, 0)' : '0';
  const isShown = `${type} NOT IN (${[...SKIPPED_TYPES].join(', ')}) AND (${type} IN (${Object.keys(WHATSAPP_MEDIA_LABELS).join(', ')}) OR trim(coalesce(m.ZTEXT, ''), char(9, 10, 13, 32, 160)) <> '')`;
  return (where: string, order: 'ASC' | 'DESC', limit: number, ...values: (number | bigint)[]) => rowsOf(db,
    `SELECT m.Z_PK AS pk, m.ZISFROMME AS fromMe, m.ZTEXT AS text, m.ZMESSAGEDATE AS at, ${optional('ZMESSAGETYPE', 'type')}, ${optional('ZSTANZAID', 'stanza')},
            ${members ? 'gm.ZMEMBERJID' : 'NULL'} AS memberJid
     FROM ZWAMESSAGE m ${members ? 'LEFT JOIN ZWAGROUPMEMBER gm ON gm.Z_PK = m.ZGROUPMEMBER' : ''}
     WHERE m.ZCHATSESSION = ? AND ${isShown} ${where} ORDER BY m.ZMESSAGEDATE ${order}, m.Z_PK ${order} LIMIT ?`, chat.pk, ...values, limit);
}

/** Up to `before` messages before a place of a chat, those at it and up to `after` behind it, the oldest first. Without a place, the newest ones. */
function rowsAround(db: DatabaseSync, columns: Columns, chat: ChatRow, place: bigint | null, before: number, after: number): Row[] {
  const read = shownRows(db, columns, chat);
  if (place === null) return read('', 'DESC', before).reverse();
  const [own] = read('AND m.Z_PK = ?', 'ASC', 1, place);
  if (!own) return [];
  const next = (sign: '<' | '>', order: 'ASC' | 'DESC', limit: number) =>
    read(`AND (m.ZMESSAGEDATE, m.Z_PK) ${sign} (SELECT ZMESSAGEDATE, Z_PK FROM ZWAMESSAGE WHERE Z_PK = ?)`, order, limit, place);
  return [...next('<', 'DESC', before).reverse(), own, ...next('>', 'ASC', after)];
}

/** Up to so many messages of a chat whose time `coreDataToIso` cannot read. */
const undatedRows = (db: DatabaseSync, columns: Columns, chat: ChatRow, limit: number): Row[] =>
  shownRows(db, columns, chat)('AND (m.ZMESSAGEDATE IS NULL OR m.ZMESSAGEDATE <= 0 OR m.ZMESSAGEDATE > ?)', 'DESC', limit, latestTime() / 1000 - CORE_DATA_EPOCH_S);

interface RawConversation extends ChatRow {
  messages: RawMessage[];
}

/** Everybody whose name these conversations need: who wrote in a group, who reacted, who is mentioned there, and whose chat has no name. */
function peopleOf(conversations: readonly RawConversation[], user: Ids): WhatsAppPeople {
  const people = new WhatsAppPeople(user);
  for (const { chat, isNamed, messages } of conversations) {
    if (!isNamed) people.ask(idOf(chat.id));
    for (const { fromMe, memberJid, text, rawReactions } of messages) {
      if (rawReactions) {
        for (const { senderJid } of rawReactions) if (senderJid) people.ask(idOf(senderJid));
      }
      if (chat.kind !== 'group') continue;
      if (!fromMe) people.ask(idOf(memberJid));
      for (const { digits } of mentionsIn(text)) people.ask(digits);
    }
  }
  return people;
}

function resolveReactions(
  raw: readonly RawReceiptReaction[] | undefined,
  people: WhatsAppPeople,
  wrote: readonly unknown[],
  otherName: string | null
): CommsReaction[] | undefined {
  if (!raw || raw.length === 0) return undefined;
  const resolved: CommsReaction[] = [];
  let ownIndex = -1;
  for (const entry of raw) {
    const id = entry.senderJid ? idOf(entry.senderJid) : null;
    const isOwn = entry.fromOwner || (id !== null && people.isUser(id.digits, wrote) === true);
    if (isOwn) {
      const next: CommsReaction = { emoji: entry.emoji, by: 'you', at: entry.at };
      if (ownIndex >= 0) {
        resolved.splice(ownIndex, 1);
      }
      ownIndex = resolved.length;
      resolved.push(next);
    } else if (id !== null) {
      const name = otherName ?? people.memberName(entry.senderJid);
      resolved.push({ emoji: entry.emoji, by: 'other', ...(name ? { name } : {}), at: entry.at });
    }
  }
  return resolved.length > 0 ? resolved : undefined;
}

/** The conversation with the names of its people, also behind the sign of a mention and on reactions. */
function withPeople({ chat, isNamed, messages }: RawConversation, people: WhatsAppPeople): WhatsAppConversation {
  if (chat.kind === 'group') {
    const wrote = messages.filter(({ fromMe }) => !fromMe).map(({ memberJid }) => memberJid);
    return {
      chat,
      messages: messages.map(({ memberJid, rawReactions, ...message }) => {
        const text = withNames(message.text, (digits) => people.mentionName(digits));
        const to = message.fromMe ? undefined : speaksTo(message.text, (digits) => people.isUser(digits, wrote));
        const reactions = resolveReactions(rawReactions, people, wrote, null);
        return {
          ...message,
          sender: message.fromMe ? 'You' : people.memberName(memberJid),
          text,
          ...(text === message.text ? {} : { keyText: message.text }),
          ...(to ? { speaksTo: to } : {}),
          ...(reactions ? { reactions } : {}),
        };
      }),
    };
  }
  let named = chat;
  if (!isNamed) {
    const { saved, number, own } = people.chatName(chat.id);
    named = { ...chat, ...(saved ? { name: saved, alias: null } : unsavedName(chat.id, isNumber(chat.name) ? chat.name : number, own)) };
  }
  const wrote = [chat.id];
  return {
    chat: named,
    messages: messages.map(({ memberJid: _none, rawReactions, ...message }) => {
      const reactions = resolveReactions(rawReactions, people, wrote, named.name);
      return {
        ...message,
        sender: message.fromMe ? 'You' : named.name,
        ...(reactions ? { reactions } : {}),
      };
    }),
  };
}

export interface WhatsAppMacOptions {
  platform?: NodeJS.Platform;
  paths?: WhatsAppMacPaths;
  /** Opens the file for reading and closes it again. Replaced in tests. */
  open?: (file: string) => Promise<void>;
  /** Reads the user's own IDs from WhatsApp's settings. Replaced in tests. */
  userIds?: (settingsPath: string) => Promise<Ids>;
}

class NamesLocked extends Error {
  static readonly WHY = 'The names are locked';
  constructor() { super(NamesLocked.WHY); }
}

/** The user's own IDs change only with their account. */
const USER_IDS_KEPT_MS = 3_600_000;
/** How long an answer counts that lacks names or the user's own IDs. */
const INCOMPLETE_KEPT_MS = 60_000;
/** So many reads in a row wait for a name file that WhatsApp has locked. Then the chats are read without it. */
const NAMES_WAIT_READS = 3;

export function createWhatsAppMacAdapter(options: WhatsAppMacOptions = {}): WhatsAppMacAdapter {
  const platform = options.platform ?? process.platform;
  const paths = options.paths ?? defaultWhatsAppMacPaths();
  const open = options.open ?? (async (file: string) => (await fs.promises.open(file, 'r')).close());
  const guardedOpen = createGuardedOpen(() => open(paths.dbPath));
  const nextTo = NAMES_DB_NAMES.map((name) => path.join(path.dirname(paths.dbPath), name));
  let cache: { key: string; user: string; until: number; result: WhatsAppRead<WhatsAppConversation[]> } | null = null;
  let user: { ids: Ids; until: number } | null = null;
  let locked = 0;

  async function userIds(): Promise<Ids> {
    if (!user || Date.now() > user.until) {
      const ids = await (options.userIds ?? readUserIds)(paths.settingsPath);
      user = { ids, until: Date.now() + (ids.linked || ids.phone ? USER_IDS_KEPT_MS : INCOMPLETE_KEPT_MS) };
    }
    return user.ids;
  }

  /** There is no database: nobody signed in to WhatsApp here yet, or it is not on this Mac at all. */
  const nothingYet = (): WhatsAppReadFailure =>
    ({ ok: false, reason: paths.appPaths.some(exists) ? 'not_opened' : 'not_installed' });

  /**
   * Opens the file for one read. The open before it tells a macOS refusal from a missing file. `before` runs between
   * the two, when macOS lets this process into WhatsApp's folder.
   */
  async function withDatabase<T>(
    read: (db: DatabaseSync, columns: Columns) => T, now = false, before?: () => Promise<unknown>
  ): Promise<WhatsAppRead<T>> {
    const opened = await guardedOpen(now);
    if (opened === 'asking') return { ok: false, reason: 'asking' };
    if (opened !== 'open') {
      const { error } = opened;
      if (isRefusal(error)) return { ok: false, reason: 'needs_full_disk_access' };
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return nothingYet();
      return { ok: false, reason: 'unreadable', error: (error as Error).message };
    }
    await before?.();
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
      if (isBusy(err)) return { ok: false, reason: 'busy' };
      if (isRefusal(err) || resultCode(err) === SQLITE_AUTH || /not permitted/i.test((err as Error).message)) {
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

  /** The chats with the names that the page shows. Throws a `NamesLocked` while WhatsApp holds the file that has them. */
  const namedChats = (db: DatabaseSync, columns: Columns, own: Ids): ChatRow[] => {
    const rows = readChats(db, columns).map((row) => ({ ...row, messages: [] }));
    const people = peopleOf(rows, own);
    if (!people.lookUp(fileOf(db), nextTo, BUSY_WAIT_MS)) throw new NamesLocked();
    return rows.map((row) => ({ pk: row.pk, isNamed: row.isNamed, chat: withPeople(row, people).chat }));
  };

  /** Runs these reads one after the other, each on its own, so that WhatsApp and everything here go on between them. */
  async function inParts<P, T>(parts: Iterable<P>, signal: AbortSignal, read: (part: P, db: DatabaseSync, columns: Columns) => T[]): Promise<WhatsAppRead<T[]>> {
    const all: T[] = [];
    for (const part of parts) {
      signal.throwIfAborted();
      const result = await withDatabase((db, columns) => read(part, db, columns));
      if (!result.ok) return result;
      all.push(...result.value);
      await new Promise(setImmediate);
    }
    return { ok: true, value: all };
  }

  /** While a name is locked nobody can say whose chat it is, so nothing is read. */
  const unlessLocked = async <T>(read: Promise<WhatsAppRead<T>>): Promise<WhatsAppRead<T>> => {
    const result = await read;
    return !result.ok && result.reason === 'unreadable' && result.error === NamesLocked.WHY ? { ok: false, reason: 'busy' } : result;
  };

  return {
    platform,
    paths,
    isMac: () => platform === 'darwin',
    installed: () => paths.appPaths.some(exists) || exists(path.dirname(paths.dbPath)),
    check: (now) => withDatabase(() => true as const, now),
    listChats: (now) => withDatabase((db, columns) => readChats(db, columns).map((row) => row.chat), now),
    async readConversations(chatIds, sinceMs, perChat, olderChecks) {
      const alwaysSet = olderChecks?.always?.length ? new Set(olderChecks.always) : null;
      const ifReactedSet = olderChecks?.ifReacted?.length ? new Set(olderChecks.ifReacted) : null;
      // A day boundary moves `sinceMs` slowly, so it is rounded to the hour for the cache key.
      const keyNow = () => [
        ...[paths.dbPath, ...nextTo].flatMap((file) => [fileSignature(file), fileSignature(`${file}-wal`)]),
        chatIds === null ? '*' : [...chatIds].sort().join(','),
        alwaysSet ? [...alwaysSet].sort().join(',') : '',
        ifReactedSet ? [...ifReactedSet].sort().join(',') : '',
        Math.floor(sinceMs / 3_600_000), perChat,
      ].join('|');
      // Before the first read nothing here looks at the file: macOS may still have to ask about it.
      const last = cache;
      if (last && Date.now() < last.until && last.key === keyNow() && last.user === JSON.stringify(await userIds())) return last.result;
      let key = '';
      let own: Ids = { linked: '', phone: '' };
      let isComplete = true;
      let reactionsUnreadable = false;
      const result = await withDatabase((db, columns) => {
        key = keyNow();
        const wanted = chatIds === null ? null : new Set(chatIds);
        let activeJoin = receiptInfoJoin(columns);
        let schemaMissing = activeJoin === null;
        let rowsWithReactions = 0;
        let rowsFailed = 0;
        const conversations: (RawConversation & { olderReason?: 'always' | 'ifReacted' })[] = [];
        const chats = readChats(db, columns);
        let undated = false;
        for (const chat of chats) {
          if (wanted && !wanted.has(chat.chat.id)) continue;
          const lastMs = chat.chat.lastMessageAt ? Date.parse(chat.chat.lastMessageAt) : NaN;
          const withinWindow = !Number.isFinite(lastMs) || lastMs >= sinceMs;
          const olderReason: 'always' | 'ifReacted' | undefined = !withinWindow && !schemaMissing
            ? (alwaysSet?.has(chat.chat.id) ? 'always' : ifReactedSet?.has(chat.chat.id) ? 'ifReacted' : undefined)
            : undefined;
          if (!withinWindow && !olderReason) continue;
          const read = readMessages(db, columns, chat, perChat, activeJoin);
          if (read.infoTableFailed) {
            schemaMissing = true;
            activeJoin = null;
          }
          rowsWithReactions += read.rowsWithReactions;
          rowsFailed += read.rowsFailed;
          const { messages } = read;
          const last = messages.at(-1);
          if (!last) continue;
          if (olderReason === 'ifReacted' && (schemaMissing || !messages.some((m) => m.rawReactions && m.rawReactions.length > 0))) {
            continue;
          }
          if (olderReason === 'always' && schemaMissing) continue;
          // A broken date does not make the newest message old, as long as its chat or another message has one that can be read.
          const recent = Boolean(olderReason) || (last.sentAt ? Date.parse(last.sentAt) >= sinceMs : chat.chat.lastMessageAt ?? messages.some(({ sentAt }) => sentAt));
          if (recent) conversations.push({ ...chat, messages, ...(olderReason ? { olderReason } : {}) });
          else undated ||= !last.sentAt;
        }
        // When nothing in the file has a date, WhatsApp writes them in another way now. That is no quiet week.
        if (undated && conversations.length === 0 && !chats.some(({ chat }) => chat.lastMessageAt)) {
          throw new Error('No message has a date that can be read');
        }
        // Show reactionsUnreadable only when the info table/columns cannot be read or when zero rows with reactions succeeded.
        reactionsUnreadable = schemaMissing || (rowsFailed > 0 && rowsWithReactions === 0);
        const kept = schemaMissing
          ? conversations.filter((conversation) => !conversation.olderReason)
          : conversations;
        const people = peopleOf(kept, own);
        isComplete = people.lookUp(fileOf(db), nextTo, BUSY_WAIT_MS);
        locked = isComplete ? 0 : locked + 1;
        const resolved: WhatsAppConversation[] = [];
        for (const conversation of kept) {
          const withNames = withPeople(conversation, people);
          // Older waiting chats are only emitted when an OWN reaction is now present on an inbound message.
          if (conversation.olderReason === 'ifReacted') {
            const hasOwn = withNames.messages.some((m) => !m.fromMe && m.reactions?.some((r) => r.by === 'you'));
            if (!hasOwn) continue;
          }
          resolved.push(withNames);
        }
        return resolved;
      }, false, async () => { own = await userIds(); });
      // The names that are stored are better than none, so this read waits like one of the chats themselves.
      if (result.ok && !isComplete && locked < NAMES_WAIT_READS) return { ok: false, reason: 'busy' };
      if (result.ok && !isComplete) result.namesLocked = true;
      if (result.ok && reactionsUnreadable) result.reactionsUnreadable = true;
      cache = result.ok ? { key, user: JSON.stringify(own), until: isComplete ? Infinity : Date.now() + INCOMPLETE_KEPT_MS, result } : null;
      return result;
    },
    async findMessages(words, mayRead, perChat, signal) {
      const start = await unlessLocked(withDatabase((db, columns) => ({
        chats: namedChats(db, columns, { linked: '', phone: '' }), last: num(rowsOf(db, 'SELECT MAX(Z_PK) AS last FROM ZWAMESSAGE')[0]?.last),
      })));
      if (!start.ok) return start;
      const { chats, last } = start.value;
      const inName = new Map(chats.map(({ pk, chat }) => [pk, words.filter((word) => holdsWord(chat.name, word) || holdsWord(chat.alias ?? '', word))]));
      const byPlace = new Map(chats.map((one) => [one.pk, one]));
      const found = (row: Row, { pk, chat }: ChatRow): WhatsAppFound[] => {
        if (SKIPPED_TYPES.has(num(row.type))) return [];
        const held = words.filter((word) => inName.get(pk)!.includes(word) || holdsWord(str(row.text), word));
        return held.length ? [{ chatId: chat.id, place: String(row.pk), sentAt: coreDataToIso(row.at), held }] : [];
      };
      const parts = Array.from({ length: Math.ceil(last / PLACES_AT_ONCE) }, (_, n) => [n * PLACES_AT_ONCE, (n + 1) * PLACES_AT_ONCE] as const);
      const inTexts = await inParts(parts, signal, (part, db, columns) =>
        findIn(db, columns, chats.filter(({ chat }) => mayRead(chat)).map(({ pk }) => pk), words, part)
          .flatMap((row) => found(row, byPlace.get(row.chat as bigint)!)));
      if (!inTexts.ok) return inTexts;
      const inNames = await inParts(chats.filter(({ pk }) => inName.get(pk)!.length), signal, (one, db, columns) =>
        (mayRead(one.chat) ? rowsAround(db, columns, one, null, perChat, 0).flatMap((row) => found(row, one)) : []));
      if (!inNames.ok) return inNames;
      const seen = new Set(inTexts.value.map(({ place }) => place));
      return { ok: true, value: [...inTexts.value, ...inNames.value.filter(({ place }) => !seen.has(place))] };
    },
    async messagesAround(keys, mayRead, before, after, signal) {
      const own = await withDatabase(() => true as const, false, async () => { await userIds(); });
      if (!own.ok) return own;
      const ids = await userIds();
      const start = await unlessLocked(withDatabase((db, columns) => namedChats(db, columns, ids)));
      if (!start.ok) return start;
      const chats = new Map(start.value.filter(({ chat }) => mayRead(chat)).map((row) => [row.chat.id, row]));
      const read = await inParts(keys, signal, (key, db, columns): (RawConversation & Pick<WhatsAppAround, 'key' | 'at' | 'places' | 'undated'>)[] => {
        const row = chats.get(key.chatId);
        if (!row || !/^\d{1,15}$/.test(key.place) || !mayRead(row.chat)) return [];
        const read = (rows: Row[]) => rows.flatMap((one) => {
          const message = messageOf(one);
          return message ? [{ message, place: String(one.pk) }] : [];
        });
        const messages = read(rowsAround(db, columns, row, BigInt(key.place), before, after));
        const at = messages.findIndex(({ place }) => place === key.place);
        const places = messages.map(({ place }) => place);
        const undated = read(undatedRows(db, columns, row, before + messages.length)).flatMap(({ message, place }) => (places.includes(place) ? [] : [message.text]));
        return at < 0 ? [] : [{ ...row, key, at, places, undated, messages: messages.map(({ message }) => message) }];
      });
      if (!read.ok) return read;
      const people = peopleOf(read.value, ids);
      const named = await withDatabase((db) => people.lookUp(fileOf(db), nextTo, BUSY_WAIT_MS));
      if (!named.ok) return named;
      return { ok: true, value: read.value.map((one) => ({ ...withPeople(one, people), chat: one.chat, key: one.key, at: one.at, places: one.places, undated: one.undated })) };
    },
  };
}
