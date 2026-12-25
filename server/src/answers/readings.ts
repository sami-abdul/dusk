import type { DatabaseSync } from 'node:sqlite';
import type { DecisionChoice } from '@dusk/shared/decisions';
import { ANSWER_QUESTION_VERSION } from './question.js';

/** Older words are left to the rules: whoever wrote them has seen since what became of them. */
export const OLDEST_MS = 12 * 3_600_000;

/**
 * What one message of a person says of one item. `words` settle it. `again`: earlier words had settled it, and this message
 * opens it again. `moved`: it stays open, and `words` give it another day. `choice` is there when they pressed a button instead.
 */
export interface Verdict {
  settled: 'yes' | 'no' | 'unsure' | 'again' | 'moved';
  words: string;
  choice?: DecisionChoice;
  /** With `moved`: the day where the person is, such as "2026-12-29", and the time, such as "09:30", when they named one. Without a day nobody could read it. */
  day?: string;
  time?: string | null;
  /** The person moved this item, or something of its ask, and what they did later took the day off it. */
  keeps?: true;
  /** It was said of the only question that an older version saw where this ask has several. */
  ofOne?: true;
}

/** Whether the person has put something off to another day here. Its ask then stays, whatever the agent does, until it asks for the same anew. */
export const isPutOffBy = ({ settled, keeps }: Verdict): boolean => settled === 'moved' || keeps === true;

/** One message of a person, read for one ask. */
export interface Reading {
  /** The thread as a card names it. */
  threadId: string;
  /** The ID of the person's message in T3. */
  messageId: string;
  askMessageId: string;
  /** Tells the words from others under the same ID: a message can be edited while it waits in T3's queue. */
  wordsHash: string;
  /** By the mark of the item, so that an ask that repeats it finds its answer. */
  items: Record<string, Verdict>;
  /** Whether the person asks the agent something in it. */
  asksBack: boolean;
  writtenAt: string;
  /**
   * `undone`: the person opened the card again. `gone`: the message never reached the agent. Neither settles anything. `going`: a
   * plan reads it, or did when Dusk stopped, and the words move something of the ask.
   */
  state: 'read' | 'undone' | 'gone' | 'going';
}

type Row = {
  thread_id: string; message_id: string; ask_message_id: string; words_hash: string; items_json: string; asks_back: number; written_at: string; state: Reading['state'];
};
const fromRow = (row: Row): Reading => ({
  threadId: row.thread_id, messageId: row.message_id, askMessageId: row.ask_message_id, wordsHash: row.words_hash,
  items: JSON.parse(row.items_json) as Reading['items'], asksBack: row.asks_back === 1, writtenAt: row.written_at, state: row.state,
});

/** What was read of the person's own words. No message is read twice for one ask, also after a restart. */
export class AnswerReadings {
  /** The threads with a reading. A reader of T3 asks for each message of each thread, on every pass. */
  private readonly threads: Set<string>;

  constructor(private readonly db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS answer_readings (
      thread_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      ask_message_id TEXT NOT NULL,
      words_hash TEXT NOT NULL,
      items_json TEXT NOT NULL,
      asks_back INTEGER NOT NULL,
      written_at TEXT NOT NULL,
      state TEXT NOT NULL,
      read_at TEXT NOT NULL,
      PRIMARY KEY (thread_id, message_id, ask_message_id)
    )`);
    if (!db.prepare("SELECT 1 FROM pragma_table_info('answer_readings') WHERE name = 'question'").get()) {
      db.exec('ALTER TABLE answer_readings ADD COLUMN question INTEGER NOT NULL DEFAULT 1');
    }
    // The question can find something now where it found nothing. What settled an item or put it off stands on a card already, and stays.
    db.prepare(`DELETE FROM answer_readings WHERE question < ? AND state = 'read' AND written_at > ? AND NOT EXISTS (
      SELECT 1 FROM json_each(items_json) WHERE json_extract(value, '$.settled') IN ('yes', 'moved', 'again') OR json_extract(value, '$.keeps'))`)
      .run(ANSWER_QUESTION_VERSION, new Date(Date.now() - OLDEST_MS).toISOString());
    this.threads = new Set((db.prepare('SELECT DISTINCT thread_id AS id FROM answer_readings').all() as { id: string }[]).map((row) => row.id));
  }

  /** Whether any message of a thread was read. */
  hasAny(threadId: string): boolean {
    return this.threads.has(threadId);
  }

  /** Whether a message was read for any ask. */
  has(threadId: string, messageId: string): boolean {
    return this.threads.has(threadId) &&
      this.db.prepare('SELECT 1 FROM answer_readings WHERE thread_id = ? AND message_id = ? LIMIT 1').get(threadId, messageId) !== undefined;
  }

  get(threadId: string, messageId: string, askMessageId: string): Reading | null {
    const row = this.db.prepare('SELECT * FROM answer_readings WHERE thread_id = ? AND message_id = ? AND ask_message_id = ?')
      .get(threadId, messageId, askMessageId) as Row | undefined;
    return row ? fromRow(row) : null;
  }

  /** The same message, read for every ask it met, oldest first. */
  ofMessage(threadId: string, messageId: string): Reading[] {
    return (this.db.prepare('SELECT * FROM answer_readings WHERE thread_id = ? AND message_id = ? ORDER BY rowid')
      .all(threadId, messageId) as Row[]).map(fromRow);
  }

  /** Every message that was read for an ask, oldest first. */
  ofAsk(threadId: string, askMessageId: string): Reading[] {
    return (this.db.prepare('SELECT * FROM answer_readings WHERE thread_id = ? AND ask_message_id = ? ORDER BY rowid')
      .all(threadId, askMessageId) as Row[]).map(fromRow);
  }

  put({ threadId, messageId, askMessageId, wordsHash, items, asksBack, writtenAt, state }: Reading): void {
    this.threads.add(threadId);
    this.db.prepare(`INSERT INTO answer_readings (thread_id, message_id, ask_message_id, words_hash, items_json, asks_back, written_at, state, read_at, question)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (thread_id, message_id, ask_message_id) DO UPDATE SET words_hash = excluded.words_hash,
        items_json = excluded.items_json, asks_back = excluded.asks_back, state = excluded.state, read_at = excluded.read_at, question = excluded.question`)
      .run(threadId, messageId, askMessageId, wordsHash, JSON.stringify(items), asksBack ? 1 : 0, writtenAt, state, new Date().toISOString(), ANSWER_QUESTION_VERSION);
  }

  /** Forgets what was read of a message, for all asks or for this one. */
  forget(threadId: string, messageId: string, askMessageId: string | null = null): void {
    this.db.prepare('DELETE FROM answer_readings WHERE thread_id = ? AND message_id = ? AND ask_message_id = COALESCE(?, ask_message_id)').run(threadId, messageId, askMessageId);
  }

  mark(threadId: string, messageId: string, state: Reading['state']): void {
    this.db.prepare('UPDATE answer_readings SET state = ? WHERE thread_id = ? AND message_id = ?').run(state, threadId, messageId);
  }

  /** Forgets what is long past. While a card still shows the ask, its readings stay, however old they are. */
  prune(days = 30): void {
    this.db.prepare(`DELETE FROM answer_readings WHERE read_at < ? AND NOT EXISTS (SELECT 1 FROM cards
      WHERE cards.thread_id = answer_readings.thread_id AND cards.ask_message_id = answer_readings.ask_message_id AND cards.status IN ('open', 'snoozed'))`)
      .run(new Date(Date.now() - days * 86_400_000).toISOString());
  }
}
