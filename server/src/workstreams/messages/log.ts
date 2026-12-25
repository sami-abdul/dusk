import { createHash } from 'node:crypto';
import type { Store } from '../../db.js';
import type { Link, Matter } from './matters.js';

/** A message under a task or a build. One that is about two of them is there twice. */
export interface Entry {
  id: string;
  /** Names the message for good. */
  message: string;
  about: string;
  /** What Dusk found by itself. Null when nobody but the person said that it is about this. */
  link: Link | null;
  /** What the person said. It goes before that, and is never asked again. */
  said: 'confirmed' | 'not_about_it' | null;
  why: string;
  /** The words in it that name this. */
  words: string | null;
  /** The draft that it was written as. */
  draft: string | null;
  /** The thread that wrote it, when it stands there for that. */
  thread: string | null;
  out: boolean;
  who: string;
  text: string;
  at: string;
  channel: string;
  /** The stored conversation, its own name in its channel, and the group it stood in. */
  item: string;
  chat: string | null;
  group: string | null;
}

/** What the draft of a reminder is about, and whom it is for. */
export interface Reminder {
  about: string;
  person: string;
}

/** A message that the plan has already read for these words and this group. */
export interface ReadMessage {
  message: string;
  /** Hash of the question version, the group scope and the message text. */
  words: string;
  item: string;
  at: string;
}

/** A tool login and a sender in Comms that the plan believes are one person, confirmed once by the person. */
export interface PersonLink {
  id: string;
  /** The ID of the apart group, or '' for all groups that are not kept apart. */
  scope: string;
  login: string;
  sender: string;
  /** The conversation where the sender wrote. Taking that chat out of Dusk forgets this row too. */
  item: string;
  /** What the person answered: 'yes', 'no', or null while not yet asked. */
  said: 'yes' | 'no' | null;
  at: string;
}

export interface Changes {
  put?: Iterable<Entry>;
  drop?: Iterable<string>;
  matters?: Iterable<Matter>;
  read?: Iterable<ReadMessage>;
  people?: Iterable<PersonLink>;
}

const CALLS_KEY = 'work_messages_calls';
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
export const CALLS_AN_HOUR = 12;
export const CALLS_A_DAY = 80;

export const personLinkId = (scope: string, login: string, sender: string) =>
  createHash('sha1').update(`${scope}\n${login.toLowerCase()}\n${sender.toLowerCase()}`).digest('hex').slice(0, 20);

/**
 * The messages about the person's work, in tables of their own: a conversation in Comms holds only its newest messages.
 * All of it is in memory too, since each look at the work asks about all of it.
 */
export class MessageLog {
  readonly entries = new Map<string, Entry>();
  /** What the messages are about, as it was last known. */
  readonly matters = new Map<string, Matter>();
  readonly reminders = new Map<string, Reminder>();
  readonly read = new Map<string, ReadMessage>();
  readonly people = new Map<string, PersonLink>();
  /** Counts its changes. */
  version = 0;
  private readonly byMessage = new Map<string, Entry[]>();

  constructor(private readonly store: Store) {
    const { db } = store;
    db.exec(`
      CREATE TABLE IF NOT EXISTS work_messages (id TEXT PRIMARY KEY, item_id TEXT NOT NULL, entry_json TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS work_messages_by_item ON work_messages (item_id);
      CREATE TABLE IF NOT EXISTS work_matters (about TEXT PRIMARY KEY, matter_json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS work_reminders (draft_id TEXT PRIMARY KEY, about TEXT NOT NULL, person TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS work_messages_read (message TEXT PRIMARY KEY, words TEXT NOT NULL, item_id TEXT NOT NULL, read_at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS work_messages_read_by_item ON work_messages_read (item_id);
      CREATE TABLE IF NOT EXISTS work_people (id TEXT PRIMARY KEY, scope TEXT NOT NULL, login TEXT NOT NULL, sender TEXT NOT NULL, item_id TEXT NOT NULL, said TEXT, found_at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS work_people_by_item ON work_people (item_id);
      -- Only a chat that the person takes out of Dusk is removed without a file. Of the others a newer copy takes the place.
      CREATE TRIGGER IF NOT EXISTS work_messages_taken_out AFTER DELETE ON comms_items WHEN OLD.source_file IS NULL BEGIN
        DELETE FROM work_messages WHERE item_id = OLD.id;
      END;
      CREATE TRIGGER IF NOT EXISTS work_messages_read_taken_out AFTER DELETE ON comms_items WHEN OLD.source_file IS NULL BEGIN
        DELETE FROM work_messages_read WHERE item_id = OLD.id;
      END;
      CREATE TRIGGER IF NOT EXISTS work_people_taken_out AFTER DELETE ON comms_items WHEN OLD.source_file IS NULL BEGIN
        DELETE FROM work_people WHERE item_id = OLD.id;
      END;
    `);
    for (const { entry_json } of db.prepare('SELECT entry_json FROM work_messages').all() as { entry_json: string }[]) this.hold(JSON.parse(entry_json));
    for (const { matter_json } of db.prepare('SELECT matter_json FROM work_matters').all() as { matter_json: string }[]) {
      const matter = JSON.parse(matter_json) as Matter;
      this.matters.set(matter.about, matter);
    }
    for (const { draft_id, ...one } of db.prepare('SELECT draft_id, about, person FROM work_reminders').all() as unknown as (Reminder & { draft_id: string })[]) this.reminders.set(draft_id, one);
    for (const row of db.prepare('SELECT message, words, item_id AS item, read_at AS at FROM work_messages_read').all() as unknown as ReadMessage[]) this.read.set(row.message, row);
    for (const row of db.prepare('SELECT id, scope, login, sender, item_id AS item, said, found_at AS at FROM work_people').all() as unknown as PersonLink[]) this.people.set(row.id, row);
  }

  /** What stands of a message, under whichever matter, also where the person said no. */
  of(message: string): readonly Entry[] {
    return this.byMessage.get(message) ?? [];
  }

  /** Whether the plan has already read this message with these words and this group scope. */
  hasRead(message: string, words: string): boolean {
    return this.read.get(message)?.words === words;
  }

  /** The sender name the person confirmed for a tool login in this scope, or null. */
  confirmedSender(scope: string, login: string): string | null {
    const low = login.toLowerCase();
    for (const one of this.people.values()) {
      if (one.scope === scope && one.said === 'yes' && one.login.toLowerCase() === low) return one.sender;
    }
    return null;
  }

  /** Whether this login-sender pair is already stored, or this login already has a confirmed match in this scope. */
  hasPersonDecision(scope: string, login: string, sender: string): boolean {
    return this.people.has(personLinkId(scope, login, sender)) || this.confirmedSender(scope, login) !== null;
  }

  /** Unconfirmed matches for any of these logins in this scope, one per login at most. */
  pendingPeople(scope: string, logins: ReadonlySet<string>): PersonLink[] {
    const low = new Set([...logins].map((one) => one.toLowerCase()));
    const seen = new Set<string>();
    const out: PersonLink[] = [];
    for (const one of this.people.values()) {
      const key = one.login.toLowerCase();
      if (one.scope !== scope || one.said !== null || !low.has(key) || seen.has(key)) continue;
      if (this.confirmedSender(scope, one.login) !== null) continue;
      seen.add(key);
      out.push(one);
    }
    return out;
  }

  /** Writes all of it down or nothing. */
  save({ put = [], drop = [], matters = [], read = [], people = [] }: Changes): void {
    const { db } = this.store;
    const [entries, gone, known, seen, links] = [[...put], [...drop], [...matters], [...read], [...people]];
    if (!entries.length && !gone.length && !known.length && !seen.length && !links.length) return;
    this.store.transaction(() => {
      const remove = db.prepare('DELETE FROM work_messages WHERE id = ?');
      for (const id of gone) remove.run(id);
      const write = db.prepare('INSERT OR REPLACE INTO work_messages (id, item_id, entry_json) VALUES (?, ?, ?)');
      for (const entry of entries) write.run(entry.id, entry.item, JSON.stringify(entry));
      const keep = db.prepare('INSERT OR REPLACE INTO work_matters (about, matter_json) VALUES (?, ?)');
      for (const matter of known) keep.run(matter.about, JSON.stringify(matter));
      const markRead = db.prepare('INSERT OR REPLACE INTO work_messages_read (message, words, item_id, read_at) VALUES (?, ?, ?, ?)');
      for (const one of seen) markRead.run(one.message, one.words, one.item, one.at);
      const keepPerson = db.prepare('INSERT OR REPLACE INTO work_people (id, scope, login, sender, item_id, said, found_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
      for (const one of links) keepPerson.run(one.id, one.scope, one.login, one.sender, one.item, one.said, one.at);
    });
    for (const id of gone) this.letGo(id);
    for (const entry of entries) this.hold(entry);
    for (const matter of known) this.matters.set(matter.about, matter);
    for (const one of seen) this.read.set(one.message, one);
    for (const one of links) this.people.set(one.id, one);
    this.version++;
  }

  remind(draftId: string, { about, person }: Reminder): void {
    this.store.db.prepare('INSERT OR REPLACE INTO work_reminders (draft_id, about, person) VALUES (?, ?, ?)').run(draftId, about, person);
    this.reminders.set(draftId, { about, person });
  }

  /** Lets go of what the database let go of by itself, when the person took these conversations out of Dusk. */
  takenOut(items: ReadonlySet<string>): boolean {
    const { db } = this.store;
    const isEntry = db.prepare('SELECT 1 FROM work_messages WHERE id = ?');
    const isRead = db.prepare('SELECT 1 FROM work_messages_read WHERE message = ?');
    const isPerson = db.prepare('SELECT 1 FROM work_people WHERE id = ?');
    const its = [...this.entries.values()].filter(({ id, item }) => items.has(item) && !isEntry.get(id));
    for (const { id } of its) this.letGo(id);
    let dropped = its.length > 0;
    for (const [message, one] of this.read) {
      if (items.has(one.item) && !isRead.get(message)) {
        this.read.delete(message);
        dropped = true;
      }
    }
    for (const [id, one] of this.people) {
      if (items.has(one.item) && !isPerson.get(id)) {
        this.people.delete(id);
        dropped = true;
      }
    }
    if (dropped) this.version++;
    return dropped;
  }

  /** When a question went out in the last 24 hours, whatever came of it. */
  calls(now: number): number[] {
    let times: unknown;
    try {
      times = JSON.parse(this.store.getMeta(CALLS_KEY) ?? '[]');
    } catch {
      // An unreadable record counts as none.
    }
    return Array.isArray(times) ? times.filter((time) => typeof time === 'number' && time <= now && now - time < DAY_MS) : [];
  }

  isHourFull(now: number): boolean {
    return this.calls(now).filter((time) => now - time < HOUR_MS).length >= CALLS_AN_HOUR;
  }

  isDayFull(now: number): boolean {
    return this.calls(now).length >= CALLS_A_DAY;
  }

  countCall(now: number): void {
    this.store.setMeta(CALLS_KEY, JSON.stringify([...this.calls(now), now]));
  }

  private hold(entry: Entry) {
    this.letGo(entry.id);
    this.entries.set(entry.id, entry);
    this.byMessage.set(entry.message, [...this.of(entry.message), entry]);
  }

  private letGo(id: string) {
    const entry = this.entries.get(id);
    if (!entry) return;
    this.entries.delete(id);
    const others = this.of(entry.message).filter((one) => one !== entry);
    if (others.length) this.byMessage.set(entry.message, others);
    else this.byMessage.delete(entry.message);
  }
}
