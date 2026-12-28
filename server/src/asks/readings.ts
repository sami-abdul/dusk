import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { LookResults } from '../look/results.js';
import type { ReadAsk } from './reading.js';

/** That a plan read one ask, as the conversation stood then. */
export interface ReadingNote {
  /** The thread as a card names it. */
  threadId: string;
  askMessageId: string;
  /** Names the asks that the rules had found there, and the words of the question. With other ones it is read anew. */
  asks: string;
  /** The newest message that the plan got. */
  upTo: string;
  /** When something had happened in the thread last, as its T3 said it, so that nothing is asked about a thread that stood still. Null when the agent was still writing. */
  activity: string | null;
  readAt: string;
  by: string;
}

export const endingHash = (text: string) => createHash('sha256').update(text).digest('hex');

type Row = { thread_id: string; ask_message_id: string; asks: string; up_to: string; activity: string | null; read_at: string; by_plan: string; lost: number };
/** A reading from before a card showed what was read has no marks. It left out the day of the plan where the rules had found an earlier time. */
const LOST_A_DAY = `(json_extract(reading_json, '$.marks') IS NULL AND EXISTS (SELECT 1 FROM json_each(reading_json, '$.items') AS item
  WHERE json_extract(item.value, '$.deadlineAt') IS NOT NULL AND json_extract(item.value, '$.needed') IS NULL))`;
const nameOf = (threadId: string, askMessageId: string) => `${threadId}\n${askMessageId}`;

/** The readings of asks. None is asked for twice while its conversation stands still, also after a restart. */
export class AskReadings {
  /** All but the readings themselves, since every look at the inbox asks this of every open card. */
  private readonly notes = new Map<string, ReadingNote>();

  /** Only a usable empty quote means the plan found nothing. One invalid answer earns a retry, two end the check. */
  private readonly endings = new Map<string, { quote: string; handed: boolean; unusable: boolean }>();
  /** What was looked for after a reading, and how that ended. */
  readonly looks: LookResults;

  constructor(private readonly db: DatabaseSync) {
    this.looks = new LookResults(db);
    db.exec(`CREATE TABLE IF NOT EXISTS ask_endings (
      thread_id TEXT NOT NULL, message_id TEXT NOT NULL, digest TEXT NOT NULL, quote TEXT NOT NULL, read_at INTEGER NOT NULL,
      PRIMARY KEY (thread_id, message_id, digest)
    )`);
    if (!db.prepare("SELECT 1 FROM pragma_table_info('ask_endings') WHERE name = 'invalid'").get()) {
      db.exec('ALTER TABLE ask_endings ADD COLUMN invalid INTEGER NOT NULL DEFAULT 0');
    }
    if (!db.prepare("SELECT 1 FROM pragma_table_info('ask_endings') WHERE name = 'handed'").get()) {
      db.exec('ALTER TABLE ask_endings ADD COLUMN handed INTEGER NOT NULL DEFAULT 0');
    }
    for (const row of db.prepare('SELECT * FROM ask_endings WHERE invalid != 1').all()) {
      this.endings.set(JSON.stringify([row.thread_id, row.message_id, row.digest]), { quote: String(row.quote), handed: Boolean(row.handed), unusable: row.invalid === 2 });
    }
    db.exec(`CREATE TABLE IF NOT EXISTS ask_readings (
      thread_id TEXT NOT NULL,
      ask_message_id TEXT NOT NULL,
      asks TEXT NOT NULL,
      up_to TEXT NOT NULL,
      activity TEXT,
      read_at TEXT NOT NULL,
      by_plan TEXT NOT NULL,
      reading_json TEXT,
      PRIMARY KEY (thread_id, ask_message_id)
    )`);
    if (!db.prepare("SELECT 1 FROM pragma_table_info('ask_readings') WHERE name = 'refused'").get()) {
      db.exec('ALTER TABLE ask_readings ADD COLUMN refused TEXT');
    }
    for (const row of db.prepare(`SELECT thread_id, ask_message_id, asks, up_to, activity, read_at, by_plan, ${LOST_A_DAY} AS lost FROM ask_readings`).all() as Row[]) {
      this.notes.set(nameOf(row.thread_id, row.ask_message_id), {
        threadId: row.thread_id, askMessageId: row.ask_message_id, asks: row.asks, readAt: row.read_at, by: row.by_plan,
        // It shows until its ask is read once more, which nobody would do while the thread stands still.
        ...(row.lost ? { upTo: '', activity: row.activity && '' } : { upTo: row.up_to, activity: row.activity }),
      });
    }
  }

  discovery = (threadId: string, id: string, digest: string) => this.endings.get(JSON.stringify([threadId, id, digest]));

  ending = (threadId: string, id: string, digest: string) => this.discovery(threadId, id, digest)?.quote;

  /** An invalid quote earns one retry, even if the server restarts before then. */
  firstInvalid(threadId: string, id: string, digest: string): boolean {
    return this.db.prepare("INSERT OR IGNORE INTO ask_endings VALUES (?, ?, ?, '', ?, 1, 0)").run(threadId, id, digest, Date.now()).changes === 1;
  }

  remember(threadId: string, id: string, digest: string, quote: string | null, handed = false): void {
    this.db.prepare('INSERT OR REPLACE INTO ask_endings VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(threadId, id, digest, quote ?? '', Date.now(), quote === null ? 2 : 0, Number(handed));
    this.endings.set(JSON.stringify([threadId, id, digest]), { quote: quote ?? '', handed, unusable: quote === null });
  }

  private forgetEndings(where: string, ...args: (string | number)[]): void {
    for (const row of this.db.prepare(`DELETE FROM ask_endings WHERE ${where} RETURNING thread_id, message_id, digest`).all(...args)) {
      this.endings.delete(JSON.stringify([row.thread_id, row.message_id, row.digest]));
    }
  }

  get = (threadId: string, askMessageId: string): ReadingNote | undefined => this.notes.get(nameOf(threadId, askMessageId));

  /** What was read. Null when the answer of the plan could not be used: another try would most likely end the same way. */
  reading(threadId: string, askMessageId: string): ReadAsk | null {
    const row = this.db.prepare('SELECT reading_json AS json FROM ask_readings WHERE thread_id = ? AND ask_message_id = ?').get(threadId, askMessageId) as { json: string | null } | undefined;
    return row?.json ? JSON.parse(row.json) as ReadAsk : null;
  }

  /** An unusable later reading must not erase a refusal. Store only hashes, never the text. */
  refused(threadId: string, askMessageId: string): Set<string> {
    const row = this.db.prepare('SELECT refused FROM ask_readings WHERE thread_id = ? AND ask_message_id = ?').get(threadId, askMessageId);
    return new Set(row?.refused ? JSON.parse(String(row.refused)) : []);
  }

  put(note: ReadingNote, reading: ReadAsk | null, refused?: ReadonlySet<string>): void {
    const { threadId, askMessageId, asks, upTo, activity, readAt, by } = note;
    this.db.prepare(`INSERT INTO ask_readings (thread_id, ask_message_id, asks, up_to, activity, read_at, by_plan, reading_json, refused)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (thread_id, ask_message_id) DO UPDATE SET asks = excluded.asks, up_to = excluded.up_to, activity = excluded.activity,
        read_at = excluded.read_at, by_plan = excluded.by_plan, reading_json = excluded.reading_json,
        refused = COALESCE(excluded.refused, ask_readings.refused)`)
      .run(threadId, askMessageId, asks, upTo, activity, readAt, by, reading && JSON.stringify(reading), refused?.size ? JSON.stringify([...refused]) : null);
    this.notes.set(nameOf(threadId, askMessageId), note);
  }

  /** The thread moved, and nobody wrote anything in it. */
  noteActivity(note: ReadingNote, activity: string): void {
    this.db.prepare('UPDATE ask_readings SET activity = ? WHERE thread_id = ? AND ask_message_id = ?').run(activity, note.threadId, note.askMessageId);
    this.notes.set(nameOf(note.threadId, note.askMessageId), { ...note, activity });
  }

  clear(): void {
    this.db.exec('DELETE FROM ask_readings; DELETE FROM ask_endings');
    this.looks.clear();
    this.endings.clear();
    this.notes.clear();
  }

  /** Forgets every thread whose name begins with this, as all threads of a machine do. */
  forgetThreads(prefix: string): void {
    this.looks.forgetThreads(prefix);
    this.forgetEndings('substr(thread_id, 1, length(?)) = ?', prefix, prefix);
    this.db.prepare('DELETE FROM ask_readings WHERE substr(thread_id, 1, length(?)) = ?').run(prefix, prefix);
    for (const [name, { threadId }] of this.notes) if (threadId.startsWith(prefix)) this.notes.delete(name);
  }

  /** Forgets what is long past, together with its card. While that still waits, the reading stays. */
  prune(days = 30): void {
    this.looks.prune(days);
    this.forgetEndings(`read_at < ? AND NOT EXISTS (SELECT 1 FROM cards WHERE cards.thread_id = ask_endings.thread_id
      AND cards.ask_message_id = ask_endings.message_id AND cards.status IN ('open', 'snoozed'))`, Date.now() - days * 86_400_000);
    const gone = this.db.prepare(`DELETE FROM ask_readings WHERE read_at < ? AND NOT EXISTS (SELECT 1 FROM cards
      WHERE cards.thread_id = ask_readings.thread_id AND cards.ask_message_id = ask_readings.ask_message_id AND cards.status IN ('open', 'snoozed'))
      RETURNING thread_id, ask_message_id`)
      .all(new Date(Date.now() - days * 86_400_000).toISOString()) as Pick<Row, 'thread_id' | 'ask_message_id'>[];
    for (const row of gone) this.notes.delete(nameOf(row.thread_id, row.ask_message_id));
  }
}
