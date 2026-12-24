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

export interface Changes {
  put?: Iterable<Entry>;
  drop?: Iterable<string>;
  matters?: Iterable<Matter>;
}

/**
 * The messages about the person's work, in tables of their own: a conversation in Comms holds only its newest messages.
 * All of it is in memory too, since each look at the work asks about all of it.
 */
export class MessageLog {
  readonly entries = new Map<string, Entry>();
  /** What the messages are about, as it was last known. */
  readonly matters = new Map<string, Matter>();
  readonly reminders = new Map<string, Reminder>();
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
      -- Only a chat that the person takes out of Dusk is removed without a file. Of the others a newer copy takes the place.
      CREATE TRIGGER IF NOT EXISTS work_messages_taken_out AFTER DELETE ON comms_items WHEN OLD.source_file IS NULL BEGIN
        DELETE FROM work_messages WHERE item_id = OLD.id;
      END;
    `);
    for (const { entry_json } of db.prepare('SELECT entry_json FROM work_messages').all() as { entry_json: string }[]) this.hold(JSON.parse(entry_json));
    for (const { matter_json } of db.prepare('SELECT matter_json FROM work_matters').all() as { matter_json: string }[]) {
      const matter = JSON.parse(matter_json) as Matter;
      this.matters.set(matter.about, matter);
    }
    for (const { draft_id, ...one } of db.prepare('SELECT draft_id, about, person FROM work_reminders').all() as unknown as (Reminder & { draft_id: string })[]) this.reminders.set(draft_id, one);
  }

  /** What stands of a message, under whichever matter, also where the person said no. */
  of(message: string): readonly Entry[] {
    return this.byMessage.get(message) ?? [];
  }

  /** Writes all of it down or nothing. */
  save({ put = [], drop = [], matters = [] }: Changes): void {
    const { db } = this.store;
    const [entries, gone, known] = [[...put], [...drop], [...matters]];
    if (!entries.length && !gone.length && !known.length) return;
    this.store.transaction(() => {
      const remove = db.prepare('DELETE FROM work_messages WHERE id = ?');
      for (const id of gone) remove.run(id);
      const write = db.prepare('INSERT OR REPLACE INTO work_messages (id, item_id, entry_json) VALUES (?, ?, ?)');
      for (const entry of entries) write.run(entry.id, entry.item, JSON.stringify(entry));
      const keep = db.prepare('INSERT OR REPLACE INTO work_matters (about, matter_json) VALUES (?, ?)');
      for (const matter of known) keep.run(matter.about, JSON.stringify(matter));
    });
    for (const id of gone) this.letGo(id);
    for (const entry of entries) this.hold(entry);
    for (const matter of known) this.matters.set(matter.about, matter);
    this.version++;
  }

  remind(draftId: string, { about, person }: Reminder): void {
    this.store.db.prepare('INSERT OR REPLACE INTO work_reminders (draft_id, about, person) VALUES (?, ?, ?)').run(draftId, about, person);
    this.reminders.set(draftId, { about, person });
  }

  /** Lets go of what the database let go of by itself, when the person took these conversations out of Dusk. */
  takenOut(items: ReadonlySet<string>): boolean {
    const is = this.store.db.prepare('SELECT 1 FROM work_messages WHERE id = ?');
    const its = [...this.entries.values()].filter(({ id, item }) => items.has(item) && !is.get(id));
    for (const { id } of its) this.letGo(id);
    if (its.length) this.version++;
    return its.length > 0;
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
