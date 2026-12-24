import type { DatabaseSync } from 'node:sqlite';
import type { ReadAsk } from './reading.js';

/** What a plan read of one ask, as the conversation stood then. */
export interface StoredReading {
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
  /** Null when its answer could not be used. Another try would most likely end the same way. */
  reading: ReadAsk | null;
}

type Row = { thread_id: string; ask_message_id: string; card_id: string; asks: string; up_to: string; activity: string | null; read_at: string; by_plan: string; reading_json: string | null };

/** The readings of asks. None is asked for twice while its conversation stands still, also after a restart. */
export class AskReadings {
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
  }

  get(threadId: string, askMessageId: string): StoredReading | null {
    const row = this.db.prepare('SELECT * FROM ask_readings WHERE thread_id = ? AND ask_message_id = ?').get(threadId, askMessageId) as Row | undefined;
    return row ? {
      threadId: row.thread_id, askMessageId: row.ask_message_id, cardId: row.card_id, asks: row.asks, upTo: row.up_to, activity: row.activity, readAt: row.read_at, by: row.by_plan,
      reading: row.reading_json === null ? null : JSON.parse(row.reading_json) as ReadAsk,
    } : null;
  }

  /** Whether these asks were read, whatever came of it. */
  has(threadId: string, askMessageId: string, asks: string): boolean {
    return this.db.prepare('SELECT 1 FROM ask_readings WHERE thread_id = ? AND ask_message_id = ? AND asks = ?').get(threadId, askMessageId, asks) !== undefined;
  }

  put({ threadId, askMessageId, cardId, asks, upTo, activity, readAt, by, reading }: StoredReading): void {
    this.db.prepare(`INSERT INTO ask_readings (thread_id, ask_message_id, card_id, asks, up_to, activity, read_at, by_plan, reading_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (thread_id, ask_message_id) DO UPDATE SET card_id = excluded.card_id, asks = excluded.asks, up_to = excluded.up_to, activity = excluded.activity,
        read_at = excluded.read_at, by_plan = excluded.by_plan, reading_json = excluded.reading_json`)
      .run(threadId, askMessageId, cardId, asks, upTo, activity, readAt, by, reading && JSON.stringify(reading));
  }

  /** The thread moved, and nobody wrote anything in it. */
  noteActivity(threadId: string, askMessageId: string, activity: string): void {
    this.db.prepare('UPDATE ask_readings SET activity = ? WHERE thread_id = ? AND ask_message_id = ?').run(activity, threadId, askMessageId);
  }

  /** Another card shows this ask now. */
  noteCard(threadId: string, askMessageId: string, cardId: string): void {
    this.db.prepare('UPDATE ask_readings SET card_id = ? WHERE thread_id = ? AND ask_message_id = ?').run(cardId, threadId, askMessageId);
  }

  /** Forgets what is long past. While a card still shows the ask, its reading stays. */
  prune(days = 30): void {
    this.db.prepare(`DELETE FROM ask_readings WHERE read_at < ? AND NOT EXISTS (SELECT 1 FROM cards
      WHERE cards.thread_id = ask_readings.thread_id AND cards.ask_message_id = ask_readings.ask_message_id AND cards.status IN ('open', 'snoozed'))`)
      .run(new Date(Date.now() - days * 86_400_000).toISOString());
  }
}
