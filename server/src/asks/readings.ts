import type { DatabaseSync } from 'node:sqlite';
import type { ReadAsk } from './reading.js';

/** That a plan read one ask, or a thread that no card stands for, as the conversation stood then. */
export interface ReadingNote {
  /** The thread as a card names it. */
  threadId: string;
  /** Empty for a thread that no card stands for. */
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

/** What the plan says of a whole conversation, whether a card stands for it or not. */
export interface ThreadWord extends Pick<ReadAsk, 'next'> {
  /** The newest message that it has read. */
  upTo: string;
  finished: (NonNullable<ReadAsk['finished']> & { at: string }) | null;
}

type Row = { thread_id: string; ask_message_id: string; asks: string; up_to: string; activity: string | null; read_at: string; by_plan: string };
type Heard = { is_read: number; finished: string | null; next: string | null };
const nameOf = (threadId: string, askMessageId: string) => `${threadId}\n${askMessageId}`;

/** The readings of asks. None is asked for twice while its conversation stands still, also after a restart. */
export class AskReadings {
  /** All but the readings themselves, since every look at the inbox asks this of every open card. */
  private readonly notes = new Map<string, ReadingNote>();
  /** The newest reading of each thread, with what it says of the whole conversation. Null when nobody could use the answer. */
  private readonly newest = new Map<string, { note: ReadingNote; word: ThreadWord | null }>();

  constructor(private readonly db: DatabaseSync) {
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
    for (const row of db.prepare(`SELECT thread_id, ask_message_id, asks, up_to, activity, read_at, by_plan, reading_json IS NOT NULL AS is_read,
      json_extract(reading_json, '$.finished') AS finished, json_extract(reading_json, '$.next') AS next FROM ask_readings`).all() as (Row & Heard)[]) {
      const note = {
        threadId: row.thread_id, askMessageId: row.ask_message_id, asks: row.asks, upTo: row.up_to, activity: row.activity, readAt: row.read_at, by: row.by_plan,
      };
      this.notes.set(nameOf(row.thread_id, row.ask_message_id), note);
      this.hear(note, row.is_read ? { finished: row.finished && JSON.parse(row.finished), next: row.next && JSON.parse(row.next) } : null);
    }
  }

  private hear(note: ReadingNote, said: Pick<ReadAsk, 'finished' | 'next'> | null): void {
    const before = this.newest.get(note.threadId);
    if (before && before.note.readAt > note.readAt) return;
    const finished = said?.finished ? { ...said.finished, at: said.finished.at ?? note.readAt } : null;
    this.newest.set(note.threadId, { note, word: said && { upTo: note.upTo, finished, next: said.next } });
  }

  /** What the plan said last of the whole thread. Nothing when it read none of it, or gave no answer that can be used. */
  wordOf = (threadId: string): ThreadWord | undefined => this.newest.get(threadId)?.word ?? undefined;

  /** The newest message of a thread that a plan has read, whatever came of it. */
  readTo = (threadId: string): string | undefined => this.newest.get(threadId)?.note.upTo;

  get = (threadId: string, askMessageId: string): ReadingNote | undefined => this.notes.get(nameOf(threadId, askMessageId));

  /** What was read. Null when the answer of the plan could not be used: another try would most likely end the same way. */
  reading(threadId: string, askMessageId: string): ReadAsk | null {
    const row = this.db.prepare('SELECT reading_json AS json FROM ask_readings WHERE thread_id = ? AND ask_message_id = ?').get(threadId, askMessageId) as { json: string | null } | undefined;
    return row?.json ? JSON.parse(row.json) as ReadAsk : null;
  }

  put(note: ReadingNote, reading: ReadAsk | null): void {
    const { threadId, askMessageId, asks, upTo, activity, readAt, by } = note;
    this.db.prepare(`INSERT INTO ask_readings (thread_id, ask_message_id, asks, up_to, activity, read_at, by_plan, reading_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (thread_id, ask_message_id) DO UPDATE SET asks = excluded.asks, up_to = excluded.up_to, activity = excluded.activity,
        read_at = excluded.read_at, by_plan = excluded.by_plan, reading_json = excluded.reading_json`)
      .run(threadId, askMessageId, asks, upTo, activity, readAt, by, reading && JSON.stringify(reading));
    this.notes.set(nameOf(threadId, askMessageId), note);
    this.hear(note, reading);
  }

  /** The thread moved, and nobody wrote anything in it. */
  noteActivity(note: ReadingNote, activity: string): void {
    this.db.prepare('UPDATE ask_readings SET activity = ? WHERE thread_id = ? AND ask_message_id = ?').run(activity, note.threadId, note.askMessageId);
    this.notes.set(nameOf(note.threadId, note.askMessageId), { ...note, activity });
  }

  clear(): void {
    this.db.exec('DELETE FROM ask_readings');
    this.notes.clear();
    this.newest.clear();
  }

  /** Forgets every thread whose name begins with this, as all threads of a machine do. */
  forgetThreads(prefix: string): void {
    this.db.prepare('DELETE FROM ask_readings WHERE substr(thread_id, 1, length(?)) = ?').run(prefix, prefix);
    for (const [name, { threadId }] of this.notes) if (threadId.startsWith(prefix)) this.notes.delete(name);
    for (const threadId of this.newest.keys()) if (threadId.startsWith(prefix)) this.newest.delete(threadId);
  }

  /** Forgets what is long past, together with its card. While that still waits, the reading stays. */
  prune(days = 30): void {
    const gone = this.db.prepare(`DELETE FROM ask_readings WHERE read_at < ? AND NOT EXISTS (SELECT 1 FROM cards
      WHERE cards.thread_id = ask_readings.thread_id AND cards.ask_message_id = ask_readings.ask_message_id AND cards.status IN ('open', 'snoozed'))
      RETURNING thread_id, ask_message_id`)
      .all(new Date(Date.now() - days * 86_400_000).toISOString()) as Pick<Row, 'thread_id' | 'ask_message_id'>[];
    for (const row of gone) {
      this.notes.delete(nameOf(row.thread_id, row.ask_message_id));
      if (this.newest.get(row.thread_id)?.note.askMessageId === row.ask_message_id) this.newest.delete(row.thread_id);
    }
  }
}
