import type { DatabaseSync } from 'node:sqlite';
import { parseClosingBlock } from '../collectors/t3.js';
import type { NeedsOperatorItem } from '../types.js';
import type { Message } from './types.js';

/**
 * The asks of paired machines, kept in the inbox database so they outlive a reconnect, a restart and
 * a hidden context. An ask closes only on evidence that it was dealt with: a person wrote in the
 * thread after it, a later closing block replaced it, T3 finished the request, the run recovered, or
 * the thread left T3's list. An agent's progress message is not evidence, so it never closes one.
 */

export type AskKind = 'closing' | 'request' | 'failed';

/** What the card shows. Stored with the ask, so the card survives the message leaving T3's window. */
export interface AskContent {
  cardKind: 'decision' | 'failed_run';
  title: string;
  threadTitle: string;
  summary: string;
  body: string;
  items: NeedsOperatorItem[];
  priority: 'urgent' | 'high';
}

export interface StoredAsk {
  /** The card ID: `@<environment>/<thread>/<ask>`. */
  id: string;
  environmentId: string;
  nativeThreadId: string;
  /** The assistant message, the runtime request or the failed run the ask comes from. */
  askId: string;
  kind: AskKind;
  status: 'open' | 'done';
  askAt: string;
  content: AskContent;
  resolvedAt: string | null;
  resolutionNote: string | null;
  createdAt: string;
  updatedAt: string;
}

export type AskInput = Pick<StoredAsk, 'id' | 'environmentId' | 'nativeThreadId' | 'askId' | 'kind' | 'askAt' | 'content'>;

type Row = Record<string, unknown>;

function rowToAsk(row: Row): StoredAsk {
  return {
    id: String(row.id), environmentId: String(row.environment_id), nativeThreadId: String(row.native_thread_id),
    askId: String(row.ask_id), kind: String(row.kind) as AskKind, status: row.status === 'done' ? 'done' : 'open',
    askAt: String(row.ask_at), content: JSON.parse(String(row.content_json)) as AskContent,
    resolvedAt: row.resolved_at == null ? null : String(row.resolved_at),
    resolutionNote: row.resolution_note == null ? null : String(row.resolution_note),
    createdAt: String(row.created_at), updatedAt: String(row.updated_at),
  };
}

export class EnvironmentAskStore {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS environment_asks (
        id TEXT PRIMARY KEY,
        environment_id TEXT NOT NULL,
        native_thread_id TEXT NOT NULL,
        ask_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open',
        ask_at TEXT NOT NULL,
        content_json TEXT NOT NULL,
        resolved_at TEXT,
        resolution_note TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_environment_asks_thread
        ON environment_asks(environment_id, native_thread_id, status);
    `);
  }

  get(id: string): StoredAsk | null {
    const row = this.db.prepare('SELECT * FROM environment_asks WHERE id = ?').get(id) as Row | undefined;
    return row ? rowToAsk(row) : null;
  }

  /** Open asks, oldest first: every machine's, one machine's or one thread's. */
  open(environmentId?: string, nativeThreadId?: string): StoredAsk[] {
    const where = ["status = 'open'"];
    const args: string[] = [];
    if (environmentId !== undefined) { where.push('environment_id = ?'); args.push(environmentId); }
    if (nativeThreadId !== undefined) { where.push('native_thread_id = ?'); args.push(nativeThreadId); }
    return (this.db.prepare(`SELECT * FROM environment_asks WHERE ${where.join(' AND ')} ORDER BY ask_at, id`)
      .all(...args) as Row[]).map(rowToAsk);
  }

  /**
   * Records an ask the first time it is seen, and keeps an open one's text current. A resolved ask
   * stays resolved: a new message or request is a new ask with its own ID.
   */
  record(ask: AskInput): 'created' | 'updated' | 'unchanged' | 'resolved' {
    const existing = this.get(ask.id);
    const now = new Date().toISOString();
    const content = JSON.stringify(ask.content);
    if (!existing) {
      this.db.prepare(
        `INSERT INTO environment_asks (id, environment_id, native_thread_id, ask_id, kind, status, ask_at, content_json,
           created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'open', ?, ?, ?, ?)`
      ).run(ask.id, ask.environmentId, ask.nativeThreadId, ask.askId, ask.kind, ask.askAt, content, now, now);
      return 'created';
    }
    if (existing.status === 'done') return 'resolved';
    if (JSON.stringify(existing.content) === content) return 'unchanged';
    this.db.prepare('UPDATE environment_asks SET content_json = ?, updated_at = ? WHERE id = ? AND status = ?')
      .run(content, now, ask.id, 'open');
    return 'updated';
  }

  resolve(id: string, note: string): boolean {
    const now = new Date().toISOString();
    return Number(this.db.prepare(
      "UPDATE environment_asks SET status = 'done', resolved_at = ?, resolution_note = ?, updated_at = ? WHERE id = ? AND status = 'open'"
    ).run(now, note, now, id).changes) > 0;
  }

  /** A disconnected machine takes its asks with it. */
  forget(environmentId: string): void {
    this.db.prepare('DELETE FROM environment_asks WHERE environment_id = ?').run(environmentId);
  }

  prune(retentionDays = 30): number {
    const cutoff = new Date(Date.now() - retentionDays * 86_400_000).toISOString();
    return Number(this.db.prepare("DELETE FROM environment_asks WHERE status = 'done' AND updated_at < ?").run(cutoff).changes);
  }

  /**
   * Whether this device's own card store already holds a card for the same ask, in any state. Asked
   * of the cards table itself, ahead of the snapshot's limits and hidden contexts, so a card the
   * operator snoozed, finished or hid never comes back as an open duplicate, while a newer ask on
   * the same thread still shows.
   */
  heldLocally(nativeThreadId: string, askId: string): boolean {
    return Boolean(this.db.prepare(
      `SELECT 1 FROM cards WHERE thread_id = ? AND (
         ask_message_id = ?
         OR json_extract(metadata_json, '$.t3RuntimeRequest.requestId') = ?
         OR json_extract(metadata_json, '$.t3RuntimeRequest.turnItemId') = ?
       ) LIMIT 1`
    ).get(nativeThreadId, askId, askId, askId));
  }
}

// ---- Evidence ----

/** One message as the ask rules need it. */
export interface MessageMark {
  id: string;
  /** T3's own timestamp, kept as sent. */
  updatedAt: string;
  at: number;
  /** A person wrote it. Messages an agent or the system posted as the user do not count. */
  human: boolean;
  streaming: boolean;
  closing: ReturnType<typeof parseClosingBlock>;
  /** The text of a message with a closing block, which a card shows. */
  text: string | null;
}

export interface ThreadEvidence {
  /** The messages seen, oldest first. */
  marks: MessageMark[];
  /** The time of the oldest message in the last full window read, if one was read. */
  windowStart: number | null;
  /** When a person last wrote in the thread, as T3's thread list reports it. */
  humanAt: number;
}

const MAX_MARKS = 200;
const time = (value: string | null | undefined) => {
  const ms = value ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? ms : -Infinity;
};

export function emptyEvidence(): ThreadEvidence {
  return { marks: [], windowStart: null, humanAt: -Infinity };
}

export function markOf(message: Message): MessageMark {
  const human = message.role === 'user' && message.createdBy !== 'agent' && message.createdBy !== 'system';
  const finished = message.role === 'assistant' && !message.streaming;
  const closing = finished ? parseClosingBlock(message.text, message.updatedAt) : null;
  // A person's message counts from when it was written; an ask from when it was finished.
  return {
    id: message.id, updatedAt: message.updatedAt, at: time(human ? message.createdAt ?? message.updatedAt : message.updatedAt),
    human, streaming: Boolean(message.streaming), closing, text: closing ? message.text : null,
  };
}

/** A message seen on its own: an update to one already seen, or a new one after them. */
export function noteMessage(evidence: ThreadEvidence, message: Message): void {
  const mark = markOf(message);
  const index = evidence.marks.findIndex((m) => m.id === mark.id);
  if (index >= 0) evidence.marks[index] = mark;
  else evidence.marks.push(mark);
  if (evidence.marks.length > MAX_MARKS) evidence.marks.splice(0, evidence.marks.length - MAX_MARKS);
}

/** A window of the thread's latest messages, in T3's order. It replaces what was seen before. */
export function noteWindow(evidence: ThreadEvidence, messages: readonly Message[]): void {
  evidence.marks = messages.slice(-MAX_MARKS).map(markOf);
  evidence.windowStart = evidence.marks.length ? Math.min(...evidence.marks.map((m) => m.at)) : null;
}

export function noteHuman(evidence: ThreadEvidence, at: string | null | undefined): void {
  evidence.humanAt = Math.max(evidence.humanAt, time(at));
}

/** The closing-block ask the thread waits on: the latest finished closing block, if it says NEEDS YOU and nobody answered. */
export function openClosingAsk(evidence: ThreadEvidence): MessageMark | null {
  for (let i = evidence.marks.length - 1; i >= 0; i--) {
    const mark = evidence.marks[i];
    if (mark.human) return null;
    if (mark.streaming || !mark.closing) continue;
    if (mark.closing.state !== 'NEEDS YOU' || evidence.humanAt > mark.at) return null;
    return mark;
  }
  return null;
}

/** The latest finished closing block, whatever it says. */
export function latestClosing(evidence: ThreadEvidence): MessageMark | null {
  for (let i = evidence.marks.length - 1; i >= 0; i--) {
    const mark = evidence.marks[i];
    if (!mark.streaming && mark.closing) return mark;
  }
  return null;
}

/**
 * Why a stored closing-block or failed-run ask is closed, or null while nothing shows that it was
 * dealt with. `stillFailed` is what T3 last reported for a failed run.
 */
export function closedBy(ask: Pick<StoredAsk, 'kind' | 'askId' | 'askAt'> & { kind: 'closing' | 'failed' },
  evidence: ThreadEvidence, stillFailed = true): string | null {
  const askAt = time(ask.askAt);
  if (ask.kind === 'failed') {
    if (!stillFailed) return 'run_recovered';
    return evidence.humanAt > askAt || evidence.marks.some((m) => m.human && m.at > askAt) ? 'answered_in_t3' : null;
  }
  const index = evidence.marks.findIndex((m) => m.id === ask.askId);
  if (index >= 0) {
    const own = evidence.marks[index];
    // The ask message itself was edited into something else.
    if (!own.streaming && own.closing?.state !== 'NEEDS YOU') return 'superseded_in_t3';
    for (const later of evidence.marks.slice(index + 1)) {
      if (later.human) return 'answered_in_t3';
      if (!later.streaming && later.closing) return 'superseded_in_t3';
    }
  } else {
    // A full window that reaches back past the ask but no longer holds it: the message is gone.
    if (evidence.windowStart !== null && askAt >= evidence.windowStart) return 'superseded_in_t3';
    for (const mark of evidence.marks) {
      if (mark.human && mark.at > askAt) return 'answered_in_t3';
      if (!mark.streaming && mark.closing && mark.at >= askAt) return 'superseded_in_t3';
    }
  }
  return evidence.humanAt > askAt ? 'answered_in_t3' : null;
}

/**
 * Checks, against messages read from T3 just now, that an ask is still the one the thread waits on.
 * A reply goes out only when this holds.
 */
export function stillOpenIn(ask: Pick<StoredAsk, 'kind' | 'askId' | 'askAt'>, messages: readonly Message[]): boolean {
  // A runtime request is answered in T3, never through a reply.
  if (ask.kind === 'request') return false;
  const evidence = emptyEvidence();
  noteWindow(evidence, messages);
  if (ask.kind === 'closing' && !evidence.marks.some((m) => m.id === ask.askId)) return false;
  return closedBy({ ...ask, kind: ask.kind }, evidence) === null;
}
