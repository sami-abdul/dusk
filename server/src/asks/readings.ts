import type { DatabaseSync } from 'node:sqlite';
import type { ReadAsk } from './reading.js';

/** That a plan read one ask, as the conversation stood then. */
export interface ReadingNote {
  /** The thread as a card names it. */
  threadId: string;
  askMessageId: string;
  /** The card that got it. The same ask can be filed as another one later. */
  cardId: string;
  /** Names the asks that the rules had found there, and the words of the question. With other ones it is read anew. */
  asks: string;
  /** The newest message that the plan got. */
  upTo: string;
  /** When something had happened in the thread last, as its T3 said it, so that nothing is asked about a thread that stood still. */
  activity: string | null;
  readAt: string;
  by: string;
}

type Row = { thread_id: string; ask_message_id: string; card_id: string; asks: string; up_to: string; activity: string | null; read_at: string; by_plan: string };
const nameOf = (threadId: string, askMessageId: string) => `${threadId}\n${askMessageId}`;

/** The readings of asks. None is asked for twice while its conversation stands still, also after a restart. */
export class AskReadings {
  /** All but the readings themselves, since every look at the inbox asks this of every open card. */
  private readonly notes: Map<string, ReadingNote>;

  constructor(private readonly db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS ask_readings (
      thread_id TEXT NOT NULL,
      ask_message_id TEXT NOT NULL,
      card_id TEXT NOT NULL,
      asks TEXT NOT NULL,
      up_to TEXT NOT NULL,
      activity TEXT,
      read_at TEXT NOT NULL,
      by_plan TEXT NOT NULL,
      reading_json TEXT,
      PRIMARY KEY (thread_id, ask_message_id)
    )`);
    this.prune();
    const rows = db.prepare('SELECT thread_id, ask_message_id, card_id, asks, up_to, activity, read_at, by_plan FROM ask_readings').all() as Row[];
    this.notes = new Map(rows.map((row) => [nameOf(row.thread_id, row.ask_message_id), {
      threadId: row.thread_id, askMessageId: row.ask_message_id, cardId: row.card_id, asks: row.asks, upTo: row.up_to, activity: row.activity, readAt: row.read_at, by: row.by_plan,
    }]));
  }

  get = (threadId: string, askMessageId: string): ReadingNote | undefined => this.notes.get(nameOf(threadId, askMessageId));

  /** What was read. Null when the answer of the plan could not be used: another try would most likely end the same way. */
  reading(threadId: string, askMessageId: string): ReadAsk | null {
    const row = this.db.prepare('SELECT reading_json AS json FROM ask_readings WHERE thread_id = ? AND ask_message_id = ?').get(threadId, askMessageId) as { json: string | null } | undefined;
    return row?.json ? JSON.parse(row.json) as ReadAsk : null;
  }

  put(note: ReadingNote, reading: ReadAsk | null): void {
    const { threadId, askMessageId, cardId, asks, upTo, activity, readAt, by } = note;
    this.db.prepare(`INSERT INTO ask_readings (thread_id, ask_message_id, card_id, asks, up_to, activity, read_at, by_plan, reading_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (thread_id, ask_message_id) DO UPDATE SET card_id = excluded.card_id, asks = excluded.asks, up_to = excluded.up_to, activity = excluded.activity,
        read_at = excluded.read_at, by_plan = excluded.by_plan, reading_json = excluded.reading_json`)
      .run(threadId, askMessageId, cardId, asks, upTo, activity, readAt, by, reading && JSON.stringify(reading));
    this.notes.set(nameOf(threadId, askMessageId), note);
  }

  /** `activity`: the thread moved, and nobody wrote anything in it. `cardId`: another card shows this ask now. */
  note(note: ReadingNote, change: Partial<Pick<ReadingNote, 'activity' | 'cardId'>>): void {
    const { threadId, askMessageId, activity, cardId } = { ...note, ...change };
    this.db.prepare('UPDATE ask_readings SET activity = ?, card_id = ? WHERE thread_id = ? AND ask_message_id = ?').run(activity, cardId, threadId, askMessageId);
    this.notes.set(nameOf(threadId, askMessageId), { ...note, ...change });
  }

  clear(): void {
    this.db.exec('DELETE FROM ask_readings');
    this.notes.clear();
  }

  /** Forgets what is long past. While a card still shows the ask, its reading stays. */
  private prune(days = 30): void {
    this.db.prepare(`DELETE FROM ask_readings WHERE read_at < ? AND NOT EXISTS (SELECT 1 FROM cards
      WHERE cards.thread_id = ask_readings.thread_id AND cards.ask_message_id = ask_readings.ask_message_id AND cards.status IN ('open', 'snoozed'))`)
      .run(new Date(Date.now() - days * 86_400_000).toISOString());
  }
}
