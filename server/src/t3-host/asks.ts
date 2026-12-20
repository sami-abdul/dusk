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
  /** The run a failed-run ask is about, so a reply can check that the run has not recovered since. */
  runId?: string | null;
  /** When that run started, as T3's thread list said, so a report written before it is never taken for its own. */
  runStartedAt?: string | null;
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

/**
 * Closures drawn from what a window of messages no longer showed, not from an answer. A later full
 * read from T3 that shows the ask still open undoes them.
 */
const REOPENABLE = new Set(['superseded_in_t3']);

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
   * stays resolved: a new message or request is a new ask with its own ID. With `reopen`, given only
   * for a full read from T3 that shows the ask still open, an ask closed by inference opens again.
   * With `sameMoment` too, that read lists before the ask a person's message from the same moment, so
   * an answer drawn from that message, when it arrived on its own after the ask, opens again as well.
   */
  record(ask: AskInput, reopen = false, sameMoment = false): 'created' | 'updated' | 'unchanged' | 'resolved' | 'reopened' {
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
    if (existing.status === 'done') {
      const note = existing.resolutionNote ?? '';
      if (!reopen || !(REOPENABLE.has(note) || (sameMoment && note === 'answered_in_t3'))) return 'resolved';
      this.db.prepare(
        `UPDATE environment_asks SET status = 'open', resolved_at = NULL, resolution_note = NULL, content_json = ?,
           updated_at = ? WHERE id = ? AND status = 'done'`
      ).run(content, now, ask.id);
      return 'reopened';
    }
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

  /** The newest ask filed for an agent's own FAILED report on a thread, open or closed. */
  newestReport(environmentId: string, nativeThreadId: string): StoredAsk | null {
    const rows = this.db.prepare(
      `SELECT * FROM environment_asks WHERE environment_id = ? AND native_thread_id = ? AND kind = 'failed'
         AND ask_id NOT LIKE 'failed:%'`
    ).all(environmentId, nativeThreadId) as Row[];
    return rows.map(rowToAsk).reduce<StoredAsk | null>((newest, ask) => (
      !newest || time(ask.askAt) > time(newest.askAt) ? ask : newest), null);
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
  /** The run that wrote it, when T3 says. */
  runId: string | null;
}

export interface ThreadEvidence {
  /** The messages seen, oldest first. */
  marks: MessageMark[];
  /**
   * The span of the last full window T3 sent: the times of its oldest and newest messages. A window
   * longer than the size limit keeps its span, since T3 sent every message in it. Both are null once
   * a message that arrived on its own pushed marks out, since what the window no longer holds then
   * shows nothing.
   */
  windowStart: number | null;
  windowEnd: number | null;
  /** When a person last wrote in the thread, as T3's thread list reports it. */
  humanAt: number;
}

export const MAX_MARKS = 200;
export const time = (value: string | null | undefined) => {
  const ms = value ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? ms : -Infinity;
};

/** The newest time among messages, by T3's own timestamps. */
export function newestOf(messages: readonly { updatedAt: string }[]): number {
  return messages.reduce((max, m) => Math.max(max, time(m.updatedAt)), -Infinity);
}

export function emptyEvidence(): ThreadEvidence {
  return { marks: [], windowStart: null, windowEnd: null, humanAt: -Infinity };
}

export function markOf(message: Message): MessageMark {
  const human = message.role === 'user' && message.createdBy !== 'agent' && message.createdBy !== 'system';
  const finished = message.role === 'assistant' && !message.streaming;
  const closing = finished ? parseClosingBlock(message.text, message.updatedAt) : null;
  // A person's message counts from when it was written; an ask from when it was finished.
  return {
    id: message.id, updatedAt: message.updatedAt, at: time(human ? message.createdAt ?? message.updatedAt : message.updatedAt),
    human, streaming: Boolean(message.streaming), closing, text: closing ? message.text : null,
    runId: message.runId ?? null,
  };
}

/**
 * Oldest first, by the time the ask rules compare: when a person wrote, when an agent finished. Marks
 * with the same time keep the order they already had, which is T3's order and then the order they
 * arrived in, so a message that arrives late still lands where it was written.
 */
function chronological(marks: readonly MessageMark[]): MessageMark[] {
  return marks.map((mark, index) => ({ mark, index }))
    .sort((a, b) => (a.mark.at === b.mark.at ? 0 : a.mark.at < b.mark.at ? -1 : 1) || a.index - b.index)
    .map(({ mark }) => mark);
}

/**
 * Keeps the newest marks. Ordinary progress can push an unanswered ask out; that closes nothing, so
 * the last full window stops counting as proof that a missing message was removed. The latest
 * closing block and the first person's message after it stay however much progress followed them,
 * since they alone decide whether the thread still waits on that ask.
 */
function keepLatest(evidence: ThreadEvidence, limit = MAX_MARKS): void {
  const { marks } = evidence;
  if (marks.length <= limit) return;
  const cut = marks.length - limit;
  const pinned = new Set<MessageMark>();
  const closing = marks.findLastIndex((m) => !m.streaming && m.closing);
  if (closing >= 0 && closing < cut) {
    pinned.add(marks[closing]);
    const answer = marks.slice(closing + 1, cut).find((m) => m.human);
    if (answer) pinned.add(answer);
  }
  evidence.marks = [...marks.slice(0, cut).filter((m) => pinned.has(m)), ...marks.slice(cut)];
  evidence.windowStart = evidence.windowEnd = null;
}

/** A message seen on its own: an update to one already seen, or a new one, placed by its time. */
export function noteMessage(evidence: ThreadEvidence, message: Message): void {
  const mark = markOf(message);
  const index = evidence.marks.findIndex((m) => m.id === mark.id);
  if (index >= 0) {
    // A copy older than the one already held arrived late, and changes nothing.
    if (time(evidence.marks[index].updatedAt) > time(mark.updatedAt)) return;
    evidence.marks[index] = mark;
  } else {
    evidence.marks.push(mark);
  }
  evidence.marks = chronological(evidence.marks);
  keepLatest(evidence);
}

/**
 * A window of the thread's latest messages, in T3's order, read in full. It replaces the messages
 * it holds. Messages newer than its newest one stay: a read that T3 answered before they arrived
 * never takes them back, and a copy of a message older than the one already held never replaces it.
 * Every message T3 sent is read before the oldest are dropped, so an ask that a long run of progress
 * followed is still found. `limit` is how many marks to keep.
 */
export function noteWindow(evidence: ThreadEvidence, messages: readonly Message[], limit = MAX_MARKS): void {
  const window = messages.map(markOf);
  if (!window.length) return;
  const end = newestOf(window);
  const held = new Map(evidence.marks.map((m) => [m.id, m]));
  const inWindow = new Set(window.map((m) => m.id));
  const merged = window.map((m) => {
    const known = held.get(m.id);
    return known && time(known.updatedAt) > time(m.updatedAt) ? known : m;
  });
  const later = evidence.marks.filter((m) => !inWindow.has(m.id) && time(m.updatedAt) > end);
  evidence.marks = chronological([...merged, ...later]);
  keepLatest(evidence, limit);
  // T3 sent every message of the span, so an ask missing from it was removed, even when the oldest
  // marks were then dropped to the size limit. A dropped ask is older than the latest closing block,
  // which stays and replaces it either way.
  evidence.windowStart = window.reduce((min, m) => Math.min(min, m.at), Infinity);
  evidence.windowEnd = end;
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
 * Whether T3's order lists, before the ask, a person's message from the same moment. That message
 * answered an earlier ask, never this one, even when it reached this inbox after the ask did.
 */
export function sameMomentBefore(evidence: ThreadEvidence, askId: string): boolean {
  const index = evidence.marks.findIndex((m) => m.id === askId);
  return index > 0 && evidence.marks.slice(0, index).some((m) => m.human && m.at === evidence.marks[index].at);
}

/** What a failed-run ask says of its run. */
type RunOf = Pick<AskContent, 'runId' | 'runStartedAt'>;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T/;

/**
 * Where the agent's latest FAILED report on the run a placeholder stands for sits among the marks,
 * or -1. A report is on that run when both name it, or else when it was written since the run
 * started. With neither known, any report is, as `reportsOn` decides for a list that names no run.
 */
function reportOnRun(evidence: ThreadEvidence, ask: Pick<StoredAsk, 'askId'> & { content?: RunOf }): number {
  // A placeholder's ID names its run, or when the run started when T3 gave no ID, or neither.
  const named = ask.askId.slice('failed:'.length);
  const id = ask.content?.runId;
  const runId = id && id !== 'run' && !ISO_TIME.test(id) ? id : null;
  const startedAt = time(ask.content?.runStartedAt ?? (ISO_TIME.test(named) ? named : null));
  return evidence.marks.findLastIndex((m) => !m.streaming && m.closing?.state === 'FAILED' &&
    (m.runId && runId ? m.runId === runId : m.at >= startedAt));
}

/**
 * Why a stored closing-block or failed-run ask is closed, or null while nothing shows that it was
 * dealt with. `stillFailed` is what T3 last reported for a failed run.
 */
export function closedBy(ask: Pick<StoredAsk, 'kind' | 'askId' | 'askAt'> & { kind: 'closing' | 'failed'; content?: RunOf },
  evidence: ThreadEvidence, stillFailed = true): string | null {
  const askAt = time(ask.askAt);
  const index = evidence.marks.findIndex((m) => m.id === ask.askId);
  // A person's message answers the ask when written after it, or at the same moment and listed after
  // it, in T3's order. One written before it answers an earlier ask, never this one, wherever it sits.
  const answers = (mark: MessageMark, at: number) =>
    mark.human && (mark.at > askAt || (mark.at === askAt && index >= 0 && at > index));
  if (ask.kind === 'failed') {
    if (!stillFailed) return 'run_recovered';
    if (evidence.humanAt > askAt || evidence.marks.some(answers)) return 'answered_in_t3';
    if (!ask.askId.startsWith('failed:')) return null;
    // A placeholder stands for a failure seen only in the thread list, timed by the list's last change,
    // which can be the answer itself. The agent's own report on the run marks the failure instead: a
    // person's message written after it, or at the same moment and listed after it, answers the run.
    const report = reportOnRun(evidence, ask);
    if (report < 0) return null;
    return evidence.humanAt > evidence.marks[report].at || evidence.marks.slice(report + 1).some((m) => m.human)
      ? 'answered_in_t3' : null;
  }
  if (index >= 0) {
    const own = evidence.marks[index];
    // The ask message itself was edited into something else.
    if (!own.streaming && own.closing?.state !== 'NEEDS YOU') return 'superseded_in_t3';
    for (let at = index + 1; at < evidence.marks.length; at++) {
      const later = evidence.marks[at];
      if (answers(later, at)) return 'answered_in_t3';
      if (!later.streaming && later.closing) return 'superseded_in_t3';
    }
  } else {
    // A full window that spans the ask's time but no longer holds it: T3 removed the message. A
    // window older than the ask, or one cut short by the size limit since, shows nothing about it.
    const { windowStart, windowEnd } = evidence;
    if (windowStart !== null && windowEnd !== null && askAt >= windowStart && askAt <= windowEnd) return 'superseded_in_t3';
    for (const mark of evidence.marks) {
      if (mark.human && mark.at > askAt) return 'answered_in_t3';
      if (!mark.streaming && mark.closing && mark.at >= askAt) return 'superseded_in_t3';
    }
  }
  return evidence.humanAt > askAt ? 'answered_in_t3' : null;
}

/** A run as T3's thread projection lists it. */
export interface RunMark { id: string; status: string; startedAt?: string | null }

/**
 * Whether T3's runs show that a failed run is no longer the thread's latest word: it recovered, or a
 * newer run started or was queued after it. Without a run list nothing is known, and the ask stands.
 */
export function runMovedOn(runs: readonly RunMark[], runId: string | null | undefined): boolean {
  if (!runs.length) return false;
  // A run that has not started yet is the newest one.
  const start = (run: RunMark) => (run.startedAt ? time(run.startedAt) : Infinity);
  const latest = runs.reduce((a, b) => (start(b) >= start(a) ? b : a));
  return latest.status !== 'failed' || Boolean(runId && latest.id !== runId);
}

/** The run a stored failed-run ask is about, including asks stored before the run was kept with them. */
export function failedRunOf(ask: Pick<StoredAsk, 'askId' | 'content'>): string | null {
  if (ask.content.runId) return ask.content.runId;
  return ask.askId.startsWith('failed:') ? ask.askId.slice('failed:'.length) : null;
}

/**
 * Checks, against messages read from T3 just now, that an ask is still the one the thread waits on.
 * A reply goes out only when this holds. Every message T3 sent counts, however many followed the ask.
 */
export function stillOpenIn(ask: Pick<StoredAsk, 'kind' | 'askId' | 'askAt'> & { content?: RunOf },
  messages: readonly Message[]): boolean {
  // A runtime request is answered in T3, never through a reply.
  if (ask.kind === 'request') return false;
  const evidence = emptyEvidence();
  noteWindow(evidence, messages, Infinity);
  if (ask.kind === 'closing' && !evidence.marks.some((m) => m.id === ask.askId)) return false;
  return closedBy({ ...ask, kind: ask.kind }, evidence) === null;
}
