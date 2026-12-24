import { execFile } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { isNumber, LINKED_ID_DIGITS, unnamedMember, whatsappName } from '../whatsapp/names.js';

/**
 * Who the people in the chats that are read are, from what WhatsApp keeps about them next to its chats.
 *
 * WhatsApp has two IDs for a person, a phone number and a linked ID, and each of its tables knows some people
 * by the one and some by the other. So each is looked for by both. Only entries about the people asked for are
 * read. A file, table or column that this version of WhatsApp does not have leaves open what it would say.
 */

/** The pairs of IDs and the contacts, in the folder of the chats. */
export const NAMES_DB_NAMES = ['LID.sqlite', 'ContactsV2.sqlite'] as const;

type Row = Record<string, unknown>;

/** What a file is asked with: whether a table has a column, and a query. */
interface File {
  has(table: string, column: string): boolean;
  rows(sql: string, ...values: string[]): Row[];
}

type Kind = 'linked' | 'phone';
interface Id { kind: Kind; digits: string }

/** The digits of both IDs of one person, empty while one is not known. */
export interface Ids { linked: string; phone: string }

interface Person extends Ids {
  /** Real names only: how the user saved them, how their own chat is called, and how they call themselves. */
  saved: string;
  chat: string;
  own: string;
  /** Their number as WhatsApp writes it. */
  number: string;
  /** WhatsApp has an entry about them, so the ID is one. */
  isKnown: boolean;
}

const NOBODY: Person = { linked: '', phone: '', saved: '', chat: '', own: '', number: '', isKnown: false };

/** The pairs of IDs have stood in two tables so far. */
const PAIR_TABLES = [
  { table: 'ZWAZACCOUNT', linked: 'ZIDENTIFIER', phone: 'ZPHONENUMBER' },
  { table: 'ZWAPHONENUMBERLIDPAIR', linked: 'ZLID', phone: 'ZPHONENUMBER' },
] as const;

/** `123:4@lid` is the linked ID `123` on one of that person's devices. `bare` says what digits alone are. */
export function idOf(value: unknown, bare: Kind = 'phone'): Id | null {
  const [, digits, server] = /^\+?(\d{5,20})(?:[.:]\d+)*(@[a-z.]+)?$/i.exec(typeof value === 'string' ? value.trim() : '') ?? [];
  if (!digits) return null;
  if (server === '@lid') return { kind: 'linked', digits };
  if (server === '@s.whatsapp.net' || server === '@c.us') return { kind: 'phone', digits };
  return server ? null : { kind: bare, digits };
}

/** A name that says more than a number. */
function realName(value: unknown): string {
  const name = whatsappName(value);
  return isNumber(name) ? '' : name;
}

const AMONG = 'IN (SELECT value FROM json_each(?))';

export class WhatsAppPeople {
  private readonly byId = new Map<string, Person>();

  /** `user` holds the user's own IDs, as far as they are known. */
  constructor(private readonly user: Ids) {
    if (user.linked || user.phone) this.join(user.linked, user.phone);
  }

  private at(kind: Kind, digits: string): Person | undefined {
    return this.byId.get(`${kind}:${digits}`);
  }

  private find = (id: Id | null): Person | undefined => (id ? this.at(id.kind, id.digits) : undefined);

  /** Notes that both IDs are one person's, or one ID when the other is empty. */
  private join(linked: string, phone: string): void {
    const [one, two] = [this.at('linked', linked), this.at('phone', phone)];
    // Two that each belong to somebody else already are left alone.
    if ((one?.phone && phone && one.phone !== phone) || (two?.linked && linked && two.linked !== linked)) return;
    const person = one ?? two ?? { ...NOBODY };
    if (one && two && one !== two) {
      for (const key of ['saved', 'chat', 'own', 'number'] as const) one[key] ||= two[key];
      one.isKnown ||= two.isKnown;
    }
    person.linked ||= linked;
    person.phone ||= phone;
    if (person.linked) this.byId.set(`linked:${person.linked}`, person);
    if (person.phone) this.byId.set(`phone:${person.phone}`, person);
  }

  /** Somebody to look for. The digits of a mention can be either ID. */
  ask(id: Id | string | null): void {
    if (typeof id === 'string') {
      this.ask({ kind: 'linked', digits: id });
      this.ask({ kind: 'phone', digits: id });
    } else if (id && !this.find(id)) {
      this.join(id.kind === 'linked' ? id.digits : '', id.kind === 'phone' ? id.digits : '');
    }
  }

  private pair(one: Id | null, two: Id | null): void {
    if (!one || !two || one.kind === two.kind || (!this.find(one) && !this.find(two))) return;
    const [linked, phone] = one.kind === 'linked' ? [one, two] : [two, one];
    this.join(linked.digits, phone.digits);
    this.known(linked);
  }

  /** The person an entry is about, when they are looked for. */
  private known(...ids: (Id | null)[]): Person | undefined {
    const person = ids.map(this.find).find(Boolean);
    if (person) person.isKnown = true;
    return person;
  }

  /** Every form in which a column can hold the IDs that are looked for. */
  private forms(...kinds: Kind[]): string {
    return JSON.stringify([...this.byId.keys()].flatMap((key) => {
      const [kind, digits] = key.split(':') as [Kind, string];
      if (!kinds.includes(kind)) return [];
      return kind === 'linked' ? [digits, `${digits}@lid`] : [digits, `+${digits}`, `${digits}@s.whatsapp.net`];
    }));
  }

  /**
   * Looks for everybody in the chats' own file and in the two of `NAMES_DB_NAMES`. Returns whether both could be asked,
   * which is so also when one is missing. It is not while WhatsApp has one locked.
   */
  lookUp(chats: File, [pairs, contacts]: readonly string[], busyWaitMs: number): boolean {
    if (this.byId.size === 0) return true;
    let isComplete = withFile(pairs, busyWaitMs, (file) => this.readPairs(file));
    // A pair that a later file knows leads to more in the ones before it.
    for (let before = -1; before !== this.byId.size;) {
      before = this.byId.size;
      isComplete = withFile(contacts, busyWaitMs, (file) => this.readContacts(file)) && isComplete;
      this.readChats(chats);
    }
    return isComplete;
  }

  private readPairs({ has, rows }: File): void {
    for (const { table, linked, phone } of PAIR_TABLES) {
      if (!has(table, linked) || !has(table, phone)) continue;
      const found = rows(`SELECT ${linked} AS linked, ${phone} AS phone FROM ${table} WHERE ${linked} ${AMONG} OR ${phone} ${AMONG}`,
        this.forms('linked'), this.forms('phone'));
      for (const row of found) this.pair(idOf(row.linked, 'linked'), idOf(row.phone));
    }
  }

  private readContacts({ has, rows }: File): void {
    const table = 'ZWAADDRESSBOOKCONTACT';
    const ids = (['ZLID', 'ZWHATSAPPID'] as const).filter((column) => has(table, column));
    const names = ['ZFULLNAME', 'ZGIVENNAME', 'ZBUSINESSNAME'].filter((column) => has(table, column));
    if (ids.length === 0) return;
    const found = rows(`SELECT ${[...ids, ...names].join(', ')} FROM ${table} WHERE ${ids.map((column) => `${column} ${AMONG}`).join(' OR ')}`,
      ...ids.map((column) => this.forms(column === 'ZLID' ? 'linked' : 'phone')));
    for (const row of found) {
      const [linked, phone] = [idOf(row.ZLID, 'linked'), idOf(row.ZWHATSAPPID)];
      this.pair(linked, phone);
      const person = this.known(linked, phone);
      if (!person) continue;
      person.saved ||= realName(row.ZFULLNAME) || realName(row.ZGIVENNAME);
      person.own ||= realName(row.ZBUSINESSNAME);
    }
  }

  private readChats({ has, rows }: File): void {
    const read = (table: string, id: string, names: readonly string[]): Row[] => {
      if (!has(table, id)) return [];
      return rows(`SELECT ${[id, ...names.filter((column) => has(table, column))].join(', ')} FROM ${table} WHERE ${id} ${AMONG}`, this.forms('linked', 'phone'));
    };
    for (const row of read('ZWAGROUPMEMBER', 'ZMEMBERJID', ['ZCONTACTNAME', 'ZFIRSTNAME', 'ZCONTACTIDENTIFIER'])) {
      const id = idOf(row.ZMEMBERJID);
      const person = this.known(id);
      if (!person) continue;
      const name = whatsappName(row.ZCONTACTNAME);
      if (!isNumber(name)) person.saved ||= name;
      else if (name.replace(/\D/g, '') !== person.linked) person.number ||= name;
      person.saved ||= realName(row.ZFIRSTNAME);
      // Some versions keep the other ID of a member next to the one they are listed by.
      if (/@/.test(String(row.ZCONTACTIDENTIFIER))) this.pair(id, idOf(row.ZCONTACTIDENTIFIER));
    }
    for (const row of read('ZWACHATSESSION', 'ZCONTACTJID', ['ZPARTNERNAME'])) {
      const person = this.known(idOf(row.ZCONTACTJID));
      if (person) person.chat ||= realName(row.ZPARTNERNAME);
    }
    for (const row of read('ZWAPROFILEPUSHNAME', 'ZJID', ['ZPUSHNAME'])) {
      const person = this.known(idOf(row.ZJID));
      if (person) person.own = realName(row.ZPUSHNAME) || person.own;
    }
  }

  private labelOf(person: Person | undefined, digits: string): string {
    if (!person) return unnamedMember(digits);
    const { saved, chat, own, number, phone } = person;
    return saved || chat || (own && `~${own}`) || number || (phone && `+${phone}`) || unnamedMember(person.linked);
  }

  /** The first real name of a member, else their number, else the end of their ID. */
  memberName(id: unknown): string {
    return this.labelOf(this.find(idOf(id)), idOf(id)?.digits ?? '');
  }

  /** What is known of the other side of a chat to which WhatsApp gives no name. */
  chatName(id: unknown): { saved: string; number: string; own: string } {
    const { saved, number, phone, own } = this.find(idOf(id)) ?? NOBODY;
    return { saved, number: number || (phone && `+${phone}`), own };
  }

  /** Whom the digits of a mention mean, when WhatsApp has an entry about them. */
  private mentioned(digits: string): Person | undefined {
    return [this.at('linked', digits), this.at('phone', digits)].find((person) => person?.isKnown);
  }

  private get userAsPerson(): Person | undefined {
    return this.at('linked', this.user.linked) ?? this.at('phone', this.user.phone);
  }

  /** What a mention shows behind its sign. Null for an ID that WhatsApp says nothing about. */
  mentionName(digits: string): string | null {
    if (this.isUser(digits, [])) return 'You';
    const person = this.mentioned(digits);
    return person ? this.labelOf(person, digits) : null;
  }

  /**
   * Whether the digits of a mention mean the user. Null when that cannot be told, and undefined when they are the ID of
   * nobody WhatsApp knows: "@250000 per ton". `wrote` holds the IDs of the others who wrote.
   */
  isUser(digits: string, wrote: readonly unknown[]): boolean | null | undefined {
    const user = this.userAsPerson;
    if (user && (digits === user.linked || digits === user.phone)) return true;
    const person = this.mentioned(digits);
    const isLinked = digits.length >= LINKED_ID_DIGITS;
    if (!person && !isLinked) return user?.phone ? undefined : null;
    // The user has one ID of each kind, and this is another one.
    if (user?.linked && (user.phone || person?.linked || isLinked)) return false;
    if (user?.phone && person?.phone) return false;
    return person && wrote.some((id) => this.find(idOf(id)) === person) ? false : null;
  }
}

/** SQLite's own result codes, in the low byte of `errcode`. */
const SQLITE_BUSY = 5;
const SQLITE_LOCKED = 6;
export const resultCode = (error: unknown): number => ((error as { errcode?: number }).errcode ?? 0) & 0xff;
export const isBusy = (error: unknown): boolean => [SQLITE_BUSY, SQLITE_LOCKED].includes(resultCode(error));

/**
 * Opens one of the files next to the chats for a moment. Without it, or when it is kept in another way, nothing is
 * read. Returns false when WhatsApp has it locked, so that a later read can find more.
 */
function withFile(file: string, busyWaitMs: number, read: (file: File) => void): boolean {
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(file, { readOnly: true, timeout: busyWaitMs });
    read(fileOf(db));
    return true;
  } catch (error) {
    return !isBusy(error);
  } finally {
    try {
      db?.close();
    } catch {
      // Already closed.
    }
  }
}

export function fileOf(db: DatabaseSync): File {
  const columns = new Map<string, Set<string>>();
  return {
    has(table, column) {
      const known = columns.get(table) ?? new Set((db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(({ name }) => name));
      columns.set(table, known);
      return known.has(column);
    },
    rows(sql, ...values) {
      const statement = db.prepare(sql);
      statement.setReadBigInts(true);
      return statement.all(...values) as Row[];
    },
  };
}

/** WhatsApp notes only in its settings which IDs are the user's own. macOS's own tool reads that file. */
export async function readUserIds(settingsPath: string): Promise<Ids> {
  const read = async (key: string, kind: Kind): Promise<string> => {
    try {
      const { stdout } = await promisify(execFile)('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', settingsPath], { timeout: 3000 });
      const id = idOf(stdout, kind);
      return id?.kind === kind ? id.digits : '';
    } catch {
      return '';
    }
  };
  const [phone, linked] = await Promise.all([read('OwnJabberID', 'phone'), read('lid', 'linked')]);
  return { linked, phone };
}
