import crypto from 'node:crypto';
import type { Store } from '../db.js';
import type { MaintenanceAnswer, MaintenanceThing, MaintenanceWords } from '../types.js';
import type { Named, Thing } from './hand.js';
import type { Meant, Step } from './question.js';

const STATE_KEY = 'maintenance_chat';
/** No page sends words again that are older. */
const KEPT_MS = 30 * 86_400_000;

/** What the server keeps with an answer for itself. */
export interface Work {
  about: MaintenanceThing | null;
  timeZone: string;
  /** What the person asked for. After a yes these are the words that it answers, because the button's are not theirs. */
  words: string;
  /** What is still to be done of it. Null until a plan has answered. */
  todo: Step[] | null;
  /** What an agent with tools gets to do, after all else. */
  agent: string;
  /** How a line is taken back, by the ID of the line, with the name of the change that made it. */
  undo: Record<string, { do: string; undo: unknown }>;
  /** What a line is about, and then where that went. */
  things: Record<string, Thing[]>;
  /** What this answer made new. A later change of it can go there by name. */
  made: Named[];
  /** What waits for the person's yes, because it is so much. */
  proposal: Pick<Meant, 'say' | 'steps' | 'agent' | 'opens'> | null;
  /** What the person's words name. */
  names: Named[];
  /** What the answer names besides its lines. */
  told: Named[];
  /** The groups that were hidden when this was written. The plan knew nothing of them. */
  hidden: string[];
  /** The groups that this message hid itself. It goes on naming them, because its Undo brings them back. */
  hid: string[];
}

/** One message with what came of it. */
export interface Turn {
  words: MaintenanceWords;
  answer: MaintenanceAnswer;
  work: Work;
}

interface Row {
  words_json: string;
  answer_json: string;
  work_json: string;
}

/**
 * The one conversation with the maintenance agent, as it is kept. What an answer still has to do is kept with it, so a
 * restart in the middle goes on where it stopped. The IDs of messages stay when the conversation is emptied: words that a page
 * sends once more are never carried out a second time.
 */
export class Conversation {
  constructor(private readonly store: Store) {
    store.db.exec(`
      CREATE TABLE IF NOT EXISTS maintenance_messages (
        id TEXT PRIMARY KEY,
        place INTEGER NOT NULL,
        words_json TEXT,
        answer_json TEXT,
        work_json TEXT,
        said_at TEXT NOT NULL
      )
    `);
    store.db.prepare('DELETE FROM maintenance_messages WHERE words_json IS NULL AND said_at < ?').run(new Date(Date.now() - KEPT_MS).toISOString());
    if (!store.getMeta(STATE_KEY)) this.state = { id: crypto.randomUUID(), revision: 0 };
  }

  private get state(): { id: string; revision: number } {
    return JSON.parse(this.store.getMeta(STATE_KEY)!) as { id: string; revision: number };
  }

  private set state(state: { id: string; revision: number }) {
    this.store.setMeta(STATE_KEY, JSON.stringify(state));
  }

  get id(): string {
    return this.state.id;
  }

  get revision(): number {
    return this.state.revision;
  }

  /** Counts a change of anything that `GET /api/maintenance` answers with. It never goes down, also not with a new conversation. */
  changed(): void {
    this.state = { ...this.state, revision: this.state.revision + 1 };
  }

  /** Whether these words came before, also in a conversation that was emptied since. */
  knows(id: string): boolean {
    return this.store.db.prepare('SELECT 1 FROM maintenance_messages WHERE id = ?').get(id) !== undefined;
  }

  /** The oldest first. */
  turns(): Turn[] {
    const rows = this.store.db.prepare(
      'SELECT words_json, answer_json, work_json FROM maintenance_messages WHERE words_json IS NOT NULL ORDER BY place'
    ).all() as unknown as Row[];
    return rows.map(({ words_json, answer_json, work_json }) => ({
      words: JSON.parse(words_json) as MaintenanceWords,
      answer: JSON.parse(answer_json) as MaintenanceAnswer,
      work: JSON.parse(work_json) as Work,
    }));
  }

  /** The turn that an answer stands in, or null once the conversation was emptied. */
  turn(answerId: string): Turn | null {
    return this.turns().find(({ answer }) => answer.id === answerId) ?? null;
  }

  add({ words, answer, work }: Turn): void {
    this.store.transaction(() => {
      const { last } = this.store.db.prepare('SELECT COALESCE(MAX(place), 0) AS last FROM maintenance_messages').get() as { last: number };
      this.store.db.prepare('INSERT INTO maintenance_messages (id, place, words_json, answer_json, work_json, said_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(words.id, last + 1, JSON.stringify(words), JSON.stringify(answer), JSON.stringify(work), words.at);
      this.changed();
    });
  }

  save({ words, answer, work }: Turn): void {
    this.store.transaction(() => {
      this.store.db.prepare('UPDATE maintenance_messages SET answer_json = ?, work_json = ? WHERE id = ? AND words_json IS NOT NULL')
        .run(JSON.stringify(answer), JSON.stringify(work), words.id);
      this.changed();
    });
  }

  empty(): void {
    this.store.transaction(() => {
      this.store.db.prepare('UPDATE maintenance_messages SET words_json = NULL, answer_json = NULL, work_json = NULL').run();
      this.state = { ...this.state, id: crypto.randomUUID() };
      this.changed();
    });
  }
}
