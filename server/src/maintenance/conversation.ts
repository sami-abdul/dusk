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
  /** The chat that it was said in. */
  chat: string;
  words: MaintenanceWords;
  answer: MaintenanceAnswer;
  work: Work;
}

/** A chat that is not the open one, as the list needs it. */
export interface Other {
  id: string;
  /** When something was last said in it. */
  at: string;
  /** How it began. */
  first: Pick<Turn, 'words' | 'work'>;
  asks: boolean;
  works: boolean;
}

interface Row {
  chat: string;
  words_json: string;
  answer_json: string;
  work_json: string;
}

const COLUMNS = 'chat, words_json, answer_json, work_json';
const IS_UNDER_WAY = "json_extract(answer_json, '$.state') IN ('waits', 'reading')";
const ASKS = "json_extract(answer_json, '$.question.open') = 1";
const ANSWER_ID = "json_extract(answer_json, '$.id')";
const turnOf = ({ chat, words_json, answer_json, work_json }: Row): Turn => ({
  chat,
  words: JSON.parse(words_json) as MaintenanceWords,
  answer: JSON.parse(answer_json) as MaintenanceAnswer,
  work: JSON.parse(work_json) as Work,
});

/**
 * The chats with the maintenance agent, as they are kept. One of them is open, the same on every device. What an answer still
 * has to do is kept with it, so a restart in the middle goes on where it stopped. A deleted chat can come back until `purge`
 * takes its words. The IDs of its messages stay for as long as a page can send them again, and its own ID for good: words that
 * come late never make it anew, also when nothing had been said in it yet.
 */
export class Conversation {
  constructor(private readonly store: Store) {
    const { db } = store;
    db.exec(`
      CREATE TABLE IF NOT EXISTS maintenance_messages (
        id TEXT PRIMARY KEY,
        place INTEGER NOT NULL,
        words_json TEXT,
        answer_json TEXT,
        work_json TEXT,
        said_at TEXT NOT NULL
      )
    `);
    if (!store.getMeta(STATE_KEY)) this.state = { id: crypto.randomUUID(), revision: 0 };
    const columns = db.prepare('PRAGMA table_info(maintenance_messages)').all() as { name: string }[];
    for (const column of ['chat', 'deleted_at']) {
      if (!columns.some(({ name }) => name === column)) db.exec(`ALTER TABLE maintenance_messages ADD COLUMN ${column} TEXT`);
    }
    // An older version knows one chat and neither column. What it wrote belongs to the open one, and what it emptied is gone.
    db.prepare('UPDATE maintenance_messages SET chat = ? WHERE chat IS NULL AND words_json IS NOT NULL').run(this.id);
    db.exec('CREATE TABLE IF NOT EXISTS maintenance_deleted_chats (chat TEXT PRIMARY KEY, is_gone INTEGER NOT NULL DEFAULT 0)');
    db.prepare(`
      INSERT OR IGNORE INTO maintenance_deleted_chats (chat, is_gone)
      SELECT DISTINCT chat, 1 FROM maintenance_messages WHERE words_json IS NULL AND chat IS NOT NULL AND chat <> ?
    `).run(this.id);
    db.exec('UPDATE maintenance_messages SET deleted_at = said_at WHERE deleted_at IS NULL AND words_json IS NULL');
    db.prepare('DELETE FROM maintenance_messages WHERE words_json IS NULL AND deleted_at < ?').run(new Date(Date.now() - KEPT_MS).toISOString());
    db.exec(`
      CREATE INDEX IF NOT EXISTS maintenance_by_chat ON maintenance_messages (chat, place) WHERE deleted_at IS NULL;
      CREATE INDEX IF NOT EXISTS maintenance_deleted ON maintenance_messages (chat) WHERE deleted_at IS NOT NULL;
      CREATE INDEX IF NOT EXISTS maintenance_by_place ON maintenance_messages (place);
      CREATE INDEX IF NOT EXISTS maintenance_by_answer ON maintenance_messages (${ANSWER_ID});
      CREATE INDEX IF NOT EXISTS maintenance_under_way ON maintenance_messages (place) WHERE ${IS_UNDER_WAY};
      CREATE INDEX IF NOT EXISTS maintenance_asks ON maintenance_messages (chat) WHERE ${ASKS};
    `);
  }

  private get state(): { id: string; revision: number } {
    return JSON.parse(this.store.getMeta(STATE_KEY)!) as { id: string; revision: number };
  }

  private set state(state: { id: string; revision: number }) {
    this.store.setMeta(STATE_KEY, JSON.stringify(state));
  }

  private one(where: string, ...values: string[]): Turn | null {
    const row = this.store.db.prepare(`SELECT ${COLUMNS} FROM maintenance_messages WHERE words_json IS NOT NULL AND ${where}`).get(...values) as Row | undefined;
    return row ? turnOf(row) : null;
  }

  /** The open chat. */
  get id(): string {
    return this.state.id;
  }

  get revision(): number {
    return this.state.revision;
  }

  /** Counts a change of anything that `GET /api/maintenance` answers with. It never goes down, also not with another chat. */
  changed(): void {
    this.state = { ...this.state, revision: this.state.revision + 1 };
  }

  /** Opens a chat on every device. One that nobody wrote in yet is begun with it, and one without words is not kept. */
  open(id: string = crypto.randomUUID()): void {
    this.state = { id, revision: this.state.revision + 1 };
  }

  /** Whether these words came before, also in a chat that was deleted since. */
  knows(id: string): boolean {
    return this.store.db.prepare('SELECT 1 FROM maintenance_messages WHERE id = ?').get(id) !== undefined;
  }

  isDeleted(chat: string): boolean {
    return this.store.db.prepare('SELECT 1 FROM maintenance_deleted_chats WHERE chat = ?').get(chat) !== undefined;
  }

  /** What was said in one chat, the oldest first. */
  turns(chat: string): Turn[] {
    const rows = this.store.db.prepare(`SELECT ${COLUMNS} FROM maintenance_messages WHERE chat = ? AND deleted_at IS NULL ORDER BY place`).all(chat);
    return (rows as unknown as Row[]).map(turnOf);
  }

  /** The turn that an answer stands in, in whichever chat, or null once its words are gone. */
  turn(answerId: string): Turn | null {
    return this.one(`${ANSWER_ID} = ?`, answerId);
  }

  /** The turn of these words, unless its chat was deleted. */
  turnOf(wordsId: string): Turn | null {
    return this.one('deleted_at IS NULL AND id = ?', wordsId);
  }

  /** The turn of a chat with a question that waits for the person. */
  asking(chat: string): Turn | null {
    return this.one(`${ASKS} AND deleted_at IS NULL AND chat = ?`, chat);
  }

  /** The oldest that is not through, over all chats: one message goes after the other. */
  nextUp(): Turn | null {
    return this.one(`${IS_UNDER_WAY} AND deleted_at IS NULL ORDER BY place LIMIT 1`);
  }

  hasOthers(): boolean {
    return this.store.db.prepare('SELECT 1 FROM maintenance_messages WHERE deleted_at IS NULL AND chat <> ? LIMIT 1').get(this.id) !== undefined;
  }

  /** All chats but the open one. The one that something was said in last comes first. */
  others(): Other[] {
    const has = (what: string) => `EXISTS (SELECT 1 FROM maintenance_messages WHERE ${what} AND chat = ends.chat)`;
    const rows = this.store.db.prepare(`
      WITH ends AS (
        SELECT chat, MIN(place) AS first, MAX(place) AS last FROM maintenance_messages WHERE deleted_at IS NULL AND chat <> ? GROUP BY chat
      )
      SELECT ends.chat, one.words_json, one.work_json, newest.said_at, ${has(ASKS)} AS asks, ${has(IS_UNDER_WAY)} AS works
      FROM ends JOIN maintenance_messages one ON one.place = ends.first JOIN maintenance_messages newest ON newest.place = ends.last
      ORDER BY ends.last DESC
    `).all(this.id) as unknown as (Row & { said_at: string; asks: number; works: number })[];
    return rows.map(({ chat, words_json, work_json, said_at, asks, works }) => ({
      id: chat, at: said_at, first: { words: JSON.parse(words_json) as MaintenanceWords, work: JSON.parse(work_json) as Work }, asks: asks === 1, works: works === 1,
    }));
  }

  add({ chat, words, answer, work }: Turn): void {
    this.store.transaction(() => {
      const { last } = this.store.db.prepare('SELECT COALESCE(MAX(place), 0) AS last FROM maintenance_messages').get() as { last: number };
      this.store.db.prepare('INSERT INTO maintenance_messages (id, chat, place, words_json, answer_json, work_json, said_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(words.id, chat, last + 1, JSON.stringify(words), JSON.stringify(answer), JSON.stringify(work), words.at);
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

  /** Takes a chat away, also one that no words have reached yet. Its words stay until `purge`, so that it can come back. */
  delete(chat: string): void {
    this.store.transaction(() => {
      this.store.db.prepare('INSERT OR IGNORE INTO maintenance_deleted_chats (chat) VALUES (?)').run(chat);
      this.store.db.prepare('UPDATE maintenance_messages SET deleted_at = ? WHERE chat = ? AND deleted_at IS NULL').run(new Date().toISOString(), chat);
      if (chat === this.id) this.open();
      else this.changed();
    });
  }

  /** Whether a deleted chat is there again. Not once its words are gone. */
  bringBack(chat: string): boolean {
    return this.store.transaction(() => {
      const { changes } = this.store.db.prepare('DELETE FROM maintenance_deleted_chats WHERE chat = ? AND is_gone = 0').run(chat);
      if (!changes) return false;
      this.store.db.prepare('UPDATE maintenance_messages SET deleted_at = NULL WHERE chat = ?').run(chat);
      this.changed();
      return true;
    });
  }

  /** Forgets the words of a deleted chat for good, or of all deleted ones. Returns the IDs of their answers. */
  purge(chat?: string): string[] {
    const which = { chat: chat ?? null };
    const areGoing = 'deleted_at IS NOT NULL AND words_json IS NOT NULL AND chat = COALESCE($chat, chat)';
    const gone = this.store.db.prepare(`SELECT ${ANSWER_ID} AS answer FROM maintenance_messages WHERE ${areGoing}`).all(which) as { answer: string }[];
    this.store.db.prepare(`UPDATE maintenance_deleted_chats SET is_gone = 1 WHERE chat IN (SELECT chat FROM maintenance_messages WHERE ${areGoing})`).run(which);
    this.store.db.prepare(`UPDATE maintenance_messages SET words_json = NULL, answer_json = NULL, work_json = NULL WHERE ${areGoing}`).run(which);
    return gone.map(({ answer }) => answer);
  }
}
