import type { DatabaseSync } from 'node:sqlite';
import { endingHash } from '../asks/readings.js';
import { clipLine } from '@dusk/shared/comms-people';
import { withoutReplyContext } from '@dusk/shared/reply-context';
import { RUN_STOPPED, type RunFailure } from '@dusk/shared/types';
import { ASKED_AGAIN } from '../activity.js';
import { readPlainAsk, type PlainAsk } from '../collectors/plain-ask.js';
import { asksAllOf } from '../collectors/reports.js';
import { asksSame } from '../collectors/same-question.js';
import {
  asksForSomething, besideClosing, isOver, isSaidToRequest, isScheduledPrompt, parseClosingBlock, tellUnread, type DraftBlock, type ParsedClosingBlock,
} from '../collectors/t3.js';
import { collected, draftsIn, DRAFT_START } from '../collectors/thread-drafts.js';
import type { Store } from '../db.js';
import type { NeedsOperatorItem } from '../types.js';
import { DRAFT_BLOCK } from '@dusk/shared/drafts';
import { beforeCut } from '@dusk/shared/long-text';
import type { ToldAnswer } from '@dusk/shared/t3-asks';
import type { KeptApproval } from './approvals.js';
import type { CardSignIn } from '@dusk/shared/t3-sign-ins';
import { bringsItsDraft, closureInPassing } from './passing-asks.js';
import type { KeptQuestion } from './questions.js';
import type { Message, Run } from './types.js';

/**
 * The asks of paired machines, kept in the inbox database so they outlive a reconnect, a restart and
 * a hidden context. An ask closes only on evidence that it was dealt with: a person wrote in the
 * thread after it, a later closing block replaced it, a person went back to before its run, T3 finished
 * the request, the run recovered, or the thread left T3's list. An agent's progress message is not
 * evidence, nor is a read that leaves the ask out, so neither closes one.
 * Leaving the list says nothing of the ask itself, so such an ask opens again with its thread.
 *
 * A question in plain words is an ask too, and stands as long. An agent that asks one says nowhere when it is
 * over, and it can wake up by itself after it. So a newer question takes its place, also one with closing lines
 * and what the agent asks while it goes on, and a DONE of the run that asked it ends it, but nothing else that the
 * agent does.
 */

/**
 * An agent stops for the first four, and `plain` is a question without closing lines. A `report` says what it asks while it
 * goes on, a `wish` what it asks once it is done.
 */
export type AskKind = 'closing' | 'plain' | 'request' | 'failed' | 'report' | 'wish';
/** What an agent asks without stopping for it. */
export const isInPassing = <T extends { kind: AskKind }>(ask: T): ask is T & { kind: 'report' | 'wish' } =>
  ask.kind === 'report' || ask.kind === 'wish';
const IN_PASSING = "('report', 'wish')";
/** What the agent stopped for with closing lines, and that without a report on a failure that asks for nothing. */
const STOPPED = "kind = 'closing'";
const A_QUESTION = `${STOPPED} AND (json_extract(content_json, '$.cardKind') != 'failed_run' OR json_array_length(content_json, '$.items') > 0)`;

/** What the card shows. Stored with the ask, so the card survives the message leaving T3's window. */
export interface AskContent {
  cardKind: 'decision' | 'failed_run' | 'auth_grant';
  title: string;
  threadTitle: string;
  summary: string;
  body: string;
  items: NeedsOperatorItem[];
  priority: 'urgent' | 'high' | 'normal' | 'low';
  /**
   * T3's ID for the run a failed-run ask is about, so a reply can check that the run has not recovered
   * since. Only this field names the run: a placeholder's own ID is never read for one. For a question in
   * plain words, the run that asked it.
   */
  runId?: string | null;
  /** When that run started, as T3's thread list or run list said, so a report written before it is never taken for its own. */
  runStartedAt?: string | null;
  /** When that run ended, as T3's thread list says. The failure is as old as that, whatever was written before. */
  runEndedAt?: string | null;
  /**
   * For a run's placeholder, the agent's FAILED report that T3 gives nothing to tie to the run: the
   * report names no run, T3 gives the run no start, and nothing was written after the report. A card
   * this device's store holds for that report is the failure's one copy, but only for the first run
   * held for the report: any other run that fails gets its own card.
   */
  untiedReport?: string | null;
  /** When the message with the ask was written, as T3 says. A deadline such as "18:00" counts from it. */
  writtenAt?: string | null;
  /** How many messages the agent wrote after the ask. */
  buriedTurns?: number;
  /** For a closing block: the run that ended with it failed, so this one card says both. */
  runFailed?: boolean;
  /** Why the run failed. An older T3 never says it, and then this is left out. */
  failure?: RunFailure;
  /** For a request: it came in an agent's thread, which is here only while T3 waits for a person in it. */
  inAgents?: boolean;
  /** For a question in plain words: the agent is done and only offers more, so its card is quiet. */
  offer?: boolean;
  quietDiscovery?: boolean;
  /** A reading found this point by message ID. Also set on agentTurn for versions that know only this flag. */
  handed?: boolean;
  /** A plain question from a turn another agent began. It stands beside the ordinary question. */
  agentTurn?: boolean;
  /** An ordinary question that a report said still waits. Another question no longer takes its place. */
  reminded?: boolean;
  /** For a question that T3 waits on: its words. Null while T3 has not sent them, or when a card cannot show all of them. */
  question?: KeptQuestion | null;
  /** For an approval that T3 waits on: which one it is, and which words it has. */
  approval?: KeptApproval;
  /** True while a Claude `command` request is still waiting for its sibling entry so we do not alert with the wrong kind. */
  waitsForAction?: boolean;
  /** For a sign-in that T3 waits on: which one it is. Its words are never stored. Null while T3 has only named it. */
  signIn?: Omit<CardSignIn, 'words'> | null;
}

/** What a card says of a run that failed without a word of its agent. */
export function stopped(failure?: RunFailure): Pick<AskContent, 'summary' | 'body'> {
  const { reason } = failure ?? {};
  if (reason) return { summary: `${RUN_STOPPED}: ${clipLine(reason.split('\n', 1)[0], 160)}`, body: `${RUN_STOPPED}: ${reason}` };
  return { summary: RUN_STOPPED, body: failure ? `${RUN_STOPPED}. T3 does not say why.` : RUN_STOPPED };
}

/**
 * How a stored ask closed, as far as the messages showed. It is kept with the ask, so a later read,
 * after a restart too, can tell a person's answer from an inference.
 */
export interface Closure {
  /** A person answered: a message of theirs came after the ask, or T3's thread list says they wrote since. */
  answered?: boolean;
  /** The person's message that answered, when the messages show which. */
  by?: string | null;
  /** When they wrote it, by what T3's list says, when no message shows it. */
  wroteAt?: string | null;
  /**
   * That message is the whole answer: written the same moment as the ask, or as the failed run's
   * report, and listed after it. A full read that lists it first shows it answered something earlier.
   */
  tie?: boolean;
  /** For a failed run, the agent's FAILED report on that run. */
  report?: string | null;
  /** When that report was finished, as T3 sent it, so a read holding an older copy of it shows nothing. */
  reportAt?: string | null;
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
  /** How it closed, when it closed on evidence. */
  closure: Closure | null;
  /** The card that shows it, once one was filed. That card may be gone since. */
  cardId: string | null;
  /** Until when the thread is snoozed in T3, as T3's list last said while the ask was open. */
  snoozedUntil: string | null;
  /**
   * When a person opened its card again after it had closed, by T3's clock: the newest time its thread had
   * then. Only what they write after that closes it.
   */
  reopenedAt: string | null;
  /** When this inbox first saw it, by its own clock. For an approval that T3 needs once more, when it saw that. */
  createdAt: string;
  updatedAt: string;
}

export type AskInput = Pick<StoredAsk, 'id' | 'environmentId' | 'nativeThreadId' | 'askId' | 'kind' | 'askAt' | 'content'>;

type Row = Record<string, unknown>;
type PlainKind = 'ordinary' | 'reminded' | 'report' | 'repeated_question';

/**
 * How an ask closes for what the agent wrote since or for a run that was undone, not for an answer. A later
 * full read from T3 that shows the ask still open undoes that, until a person is seen to answer the ask.
 */
const PASSED = 'superseded_in_t3';
/** The agent got past the ask, or asked something newer, which nothing undoes: when that is gone from T3, the agent had moved on all the same. */
const GAVE_WAY = `resolution_note IN ('${PASSED}', '${ASKED_AGAIN}')`;
/** Closures that say a person dealt with an ask, in T3 or through a reply from this inbox. */
const ANSWERED = ['answered_in_t3', 'answered_in_dusk'];
export const wasAnswered = ({ status, resolutionNote }: Pick<StoredAsk, 'status' | 'resolutionNote'>) =>
  status === 'done' && ANSWERED.includes(resolutionNote ?? '');
/**
 * How an ask closes when its thread left T3's list or moved to another machine: archived, settled, deleted or moved.
 * An earlier version took T3's repository details for a list with no threads, and closed every ask this way.
 */
export const LEFT_LIST = 'archived_or_deleted';
/** How a failed run closes when T3 no longer says that its thread failed. */
export const RECOVERED = 'run_recovered';
/** How a question or an approval closes when T3 no longer says that it waits. */
export const NOT_PENDING = 't3_request_completed';
/** How a question in plain words closes while something else of its thread has a card, such as what T3 itself asks there. */
export const BEHIND = 'behind_another_ask';
/**
 * Closures drawn only from what T3 said at that moment. T3 can try the same run again, and an earlier
 * version closed asks this way over a list row older than the thread's own messages. So such an ask opens
 * again as soon as T3 names it once more, and a question in plain words once its thread waits for nothing else.
 */
const UNTIL_NAMED = new Set([LEFT_LIST, RECOVERED, NOT_PENDING, BEHIND]);
/** Those of them that say nothing of the ask itself. It still stands, and comes back by itself. */
const PUT_AWAY = [LEFT_LIST, BEHIND] as const;
/** An answer to a question from before a restart of T3 goes on as a message. T3 writes that this long after it took the answer at most. */
const SENT_ON_MS = 5_000;

function readClosure(value: unknown): Closure | null {
  if (typeof value !== 'string') return null;
  try {
    const parsed = JSON.parse(value) as Closure | null;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/** The closure as stored: its known fields only, or nothing when it records none. */
function writeClosure(closure: Closure | null | undefined): string | null {
  if (!closure) return null;
  const { answered, by, wroteAt, tie, report, reportAt } = closure;
  const kept = Object.fromEntries(Object.entries({ answered, by, wroteAt, tie, report, reportAt }).filter(([, v]) => v !== undefined && v !== null));
  return Object.keys(kept).length ? JSON.stringify(kept) : null;
}

function rowToAsk(row: Row): StoredAsk {
  return {
    id: String(row.id), environmentId: String(row.environment_id), nativeThreadId: String(row.native_thread_id),
    askId: String(row.ask_id), kind: String(row.kind) as AskKind, status: row.status === 'done' ? 'done' : 'open',
    askAt: String(row.ask_at), content: JSON.parse(String(row.content_json)) as AskContent,
    resolvedAt: row.resolved_at == null ? null : String(row.resolved_at),
    resolutionNote: row.resolution_note == null ? null : String(row.resolution_note),
    closure: readClosure(row.closure_json),
    cardId: row.card_id == null ? null : String(row.card_id),
    snoozedUntil: row.snoozed_until == null ? null : String(row.snoozed_until),
    reopenedAt: row.reopened_at == null ? null : String(row.reopened_at),
    createdAt: String(row.created_at), updatedAt: String(row.updated_at),
  };
}

/** Whether nothing shows that an ask was dealt with: it is open, or only put away. */
export const stands = (ask: { status: string; resolutionNote?: string | null }) =>
  ask.status === 'open' || PUT_AWAY.some((note) => note === ask.resolutionNote);

/** A failed-run ask's own placeholder for a run, as opposed to the agent's FAILED report on it. */
export const isPlaceholder = (ask: Pick<StoredAsk, 'askId'>) => ask.askId.startsWith('failed:');

/** Whether an ask says that something failed: T3 called the run failed, or the agent did in its report. */
export const tellsOfFailure = (ask: Pick<StoredAsk, 'kind' | 'content'>) => ask.kind === 'failed' || ask.content.cardKind === 'failed_run';

/**
 * The message a closure's same-moment answer was weighed against: the ask itself, or for a run's
 * placeholder, the run's report.
 */
export function anchorOf(ask: Pick<StoredAsk, 'askId'> & { closure?: Closure | null }): string | null {
  return isPlaceholder(ask) ? ask.closure?.report ?? null : ask.askId;
}

/**
 * Whether a full read from T3 that shows a closed ask still open may open it again. A closure that
 * is not a person's answer may be undone. A person's answer may not, unless all there is
 * of it is a message of the ask's own moment that the read lists before the ask: that message
 * answered something earlier, and reached this inbox after the ask did. A question or an approval of T3's
 * own is looked at here only when T3 asks it anew, and then no earlier answer counts.
 */
function reopenable(ask: StoredAsk, listedFirst: ReadonlySet<string>): boolean {
  if (ask.kind === 'request') return true;
  const { closure } = ask;
  if (closure?.answered) return Boolean(closure.tie && closure.by && listedFirst.has(closure.by));
  return ask.resolutionNote === PASSED;
}

/**
 * Marks each ask whose card has yet to say what the ask says now. The database does it itself, whichever
 * statement opens an ask, words it anew or closes it. Asks that closed before cards were kept for them
 * get no card, so an update does not fill Closed with asks a person never saw there. What an agent asked in
 * passing has no card while another ask of its thread is the same question, so it is looked at again when one closes.
 */
function followWithCards(db: DatabaseSync, known: boolean) {
  if (!known) {
    db.exec(`
      BEGIN;
      ALTER TABLE environment_asks ADD COLUMN card_id TEXT;
      ALTER TABLE environment_asks ADD COLUMN card_due INTEGER NOT NULL DEFAULT 1;
      UPDATE environment_asks SET card_due = 0 WHERE status = 'done';
      COMMIT;
    `);
  }
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_environment_asks_due ON environment_asks(card_due) WHERE card_due = 1;
    CREATE TRIGGER IF NOT EXISTS environment_asks_changed AFTER UPDATE OF status, content_json, resolution_note ON environment_asks
      WHEN (OLD.status, OLD.content_json, OLD.resolution_note) IS NOT (NEW.status, NEW.content_json, NEW.resolution_note)
      BEGIN UPDATE environment_asks SET card_due = 1 WHERE id = NEW.id; END;
    CREATE TRIGGER IF NOT EXISTS environment_asks_over AFTER UPDATE OF status, resolution_note ON environment_asks
      WHEN NEW.status = 'done' AND (OLD.status, OLD.resolution_note) IS NOT (NEW.status, NEW.resolution_note)
      BEGIN UPDATE environment_asks SET card_due = 1 WHERE environment_id = NEW.environment_id AND native_thread_id = NEW.native_thread_id
        AND status = 'open' AND kind IN ${IN_PASSING}; END;
  `);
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
        closure_json TEXT,
        snoozed_until TEXT,
        reopened_at TEXT,
        said_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_environment_asks_thread
        ON environment_asks(environment_id, native_thread_id, status);
      CREATE INDEX IF NOT EXISTS idx_environment_asks_ask ON environment_asks(native_thread_id, ask_id);
    `);
    const columns = db.prepare('PRAGMA table_info(environment_asks)').all() as { name: string }[];
    for (const name of ['closure_json', 'snoozed_until', 'reopened_at', 'said_at']) {
      if (!columns.some((c) => c.name === name)) db.exec(`ALTER TABLE environment_asks ADD COLUMN ${name} TEXT`);
    }
    followWithCards(db, columns.some((c) => c.name === 'card_due'));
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
   * What T3 said of the failed runs behind a machine's open asks, by the thread and the ID of the ask
   * (and by the message ID of an untied FAILED report held under a placeholder ask). The database picks
   * them out itself, so that a full inbox is not read ask by ask.
   */
  failures(environmentId: string): Map<string, Pick<AskContent, 'runFailed' | 'failure'>> {
    const rows = this.db.prepare(`SELECT native_thread_id AS thread, ask_id AS ask,
      json_extract(content_json, '$.untiedReport') AS untied,
      json_extract(content_json, '$.runFailed', '$.failure') AS told
      FROM environment_asks WHERE environment_id = ? AND status = 'open' AND told != '[null,null]'`).all(environmentId) as {
      thread: string; ask: string; untied: string | null; told: string;
    }[];
    const found = new Map<string, Pick<AskContent, 'runFailed' | 'failure'>>();
    const note = (key: string, info: Pick<AskContent, 'runFailed' | 'failure'>) => {
      const prior = found.get(key);
      if (!prior) { found.set(key, info); return; }
      const failure = info.failure?.reason ? info.failure : prior.failure ?? info.failure;
      found.set(key, { ...(prior.runFailed || info.runFailed ? { runFailed: true } : {}), ...(failure ? { failure } : {}) });
    };
    for (const { thread, ask, untied, told } of rows) {
      const [runFailed, failure] = JSON.parse(told) as [true | null, RunFailure | null];
      const info = { ...(runFailed && { runFailed }), ...(failure && { failure }) };
      note(thread + '/' + ask, info);
      if (untied) note(thread + '/' + untied, info);
    }
    return found;
  }

  /** Even a replaced or answered question keeps its kind when T3 leaves out who started the run. */
  plainKinds(environmentId: string, threadId: string): Map<string, PlainKind> {
    const rows = this.db.prepare(`SELECT ask_id, resolution_note, json_extract(content_json, '$.agentTurn') AS extra,
      json_extract(content_json, '$.reminded') AS reminded FROM environment_asks
      WHERE environment_id = ? AND native_thread_id = ? AND kind = 'plain'`).all(environmentId, threadId);
    return new Map(rows.map((row) => [String(row.ask_id), row.resolution_note === 'repeated_question' ? row.resolution_note
      : row.extra ? 'report' : row.reminded ? 'reminded' : 'ordinary']));
  }

  /** A report said that this question still waits. Its card says so too, for the history reader. */
  remind(id: string): void {
    this.db.prepare(`UPDATE environment_asks SET content_json = json_set(content_json, '$.reminded', json('true')), updated_at = ?,
      card_due = CASE WHEN status = 'open' THEN 1 ELSE card_due END
      WHERE id = ? AND json_extract(content_json, '$.agentTurn') IS NULL AND json_extract(content_json, '$.reminded') IS NULL`)
      .run(new Date().toISOString(), id);
  }

  /** A thread's asks that nothing shows were dealt with, oldest first: open, or only put away. */
  standing(environmentId: string, nativeThreadId: string): StoredAsk[] {
    return (this.db.prepare(`SELECT * FROM environment_asks WHERE environment_id = ? AND native_thread_id = ?
      AND (status = 'open' OR resolution_note IN (?, ?)) ORDER BY ask_at, id`)
      .all(environmentId, nativeThreadId, ...PUT_AWAY) as Row[]).map(rowToAsk);
  }

  /**
   * Records an ask the first time it is seen, and keeps an open one's text current. A resolved ask
   * stays resolved: a new message or request is a new ask with its own ID. One that closed only with
   * its thread opens again, since T3 shows that the thread is back and waits on it. So does a request
   * that T3 names as pending again, and a failed run that had recovered, which then counts as failing now.
   * T3 takes the ID of an approval once more when the agent needs a yes to its next step. The time that T3
   * gives it is a new one then, so it counts as a new ask, whatever became of the one before.
   * With `reopen`, given only for a full read from T3 that shows the ask still open, an ask closed by
   * inference opens again, and so does one whose only answer was a person's message in `listedFirst`:
   * messages of the ask's own moment that the read lists before it.
   */
  record(ask: AskInput, reopen = false, listedFirst: ReadonlySet<string> = new Set()):
    'created' | 'updated' | 'unchanged' | 'resolved' | 'reopened' {
    const existing = this.get(ask.id);
    const now = new Date().toISOString();
    const content = JSON.stringify(ask.content);
    // Each sign-in has an ID of its own, and T3's list can give it another time than its entry does.
    const isAnew = existing !== null && ask.kind === 'request' && ask.content.signIn === undefined && time(ask.askAt) > time(existing.askAt);
    if (!existing) {
      this.db.prepare(
        `INSERT INTO environment_asks (id, environment_id, native_thread_id, ask_id, kind, status, ask_at, content_json,
           created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'open', ?, ?, ?, ?)`
      ).run(ask.id, ask.environmentId, ask.nativeThreadId, ask.askId, ask.kind, ask.askAt, content, now, now);
      return 'created';
    }
    if (existing.status === 'done') {
      if (!isAnew && !UNTIL_NAMED.has(existing.resolutionNote ?? '') && !(reopen && reopenable(existing, listedFirst))) return 'resolved';
      this.db.prepare(
        `UPDATE environment_asks SET status = 'open', kind = ?, resolved_at = NULL, resolution_note = NULL, closure_json = NULL,
           reopened_at = ?, ask_at = ?, content_json = ?, created_at = ?, updated_at = ?,
           card_id = CASE WHEN ? AND card_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM cards WHERE id = environment_asks.card_id) THEN NULL ELSE card_id END
         WHERE id = ? AND status = 'done'`
      ).run(ask.kind, isAnew ? null : existing.reopenedAt, isAnew || existing.resolutionNote === RECOVERED ? ask.askAt : existing.askAt, content,
        isAnew ? now : existing.createdAt, now, isAnew ? 1 : 0, ask.id);
      return 'reopened';
    }
    // One message can be both kinds in turn: T3 calls the run of a finished report failed, or the message is changed.
    if (!isAnew && existing.kind === ask.kind && JSON.stringify(existing.content) === content) return 'unchanged';
    this.db.prepare('UPDATE environment_asks SET kind = ?, content_json = ?, updated_at = ? WHERE id = ? AND status = ?')
      .run(ask.kind, content, now, ask.id, 'open');
    // Nothing said here that the one before was over, for example because the connection was gone.
    // A genuinely newer request under a pruned card's ID drops that dangling card link so it can file anew.
    if (isAnew) {
      this.db.prepare(
        `UPDATE environment_asks SET ask_at = ?, created_at = ?, reopened_at = NULL, card_due = 1,
           card_id = CASE WHEN card_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM cards WHERE id = environment_asks.card_id) THEN NULL ELSE card_id END
         WHERE id = ?`
      ).run(ask.askAt, now, ask.id);
    }
    return 'updated';
  }

  /** Closes an ask that stands, keeping how it closed. One that was put away takes the new reason. */
  resolve(id: string, note: string, closure: Closure | null = null): boolean {
    const now = new Date().toISOString();
    return Number(this.db.prepare(
      `UPDATE environment_asks SET status = 'done', resolved_at = ?, resolution_note = ?, closure_json = ?, updated_at = ?
         WHERE id = ? AND (status = 'open' OR resolution_note IN (?, ?))`
    ).run(now, note, writeClosure(closure), now, id, ...PUT_AWAY).changes) > 0;
  }

  /**
   * Closes a question or an approval with how T3 says it ended, and with what was answered. One that closed because T3
   * did not name it any more takes what T3 says of its end since.
   */
  over(id: string, note: string, told: readonly ToldAnswer[] = []): boolean {
    const now = new Date().toISOString();
    return Number(this.db.prepare(
      `UPDATE environment_asks SET status = 'done', resolved_at = coalesce(resolved_at, ?), resolution_note = ?, updated_at = ?,
         content_json = CASE WHEN json_type(content_json, '$.question') = 'object' THEN json_set(content_json, '$.question.told', json(?)) ELSE content_json END
         WHERE id = ? AND kind = 'request' AND (status = 'open' OR resolution_note IN (?, ?))`
    ).run(now, note, now, JSON.stringify(told), id, LEFT_LIST, NOT_PENDING).changes) > 0;
  }

  /** A thread's questions and approvals of which nobody knows yet how they ended, whether they are over or not. */
  unclear(environmentId: string, nativeThreadId: string): StoredAsk[] {
    return (this.db.prepare(`SELECT * FROM environment_asks WHERE environment_id = ? AND native_thread_id = ? AND kind = 'request'
      AND (status = 'open' OR resolution_note = ?)`).all(environmentId, nativeThreadId, NOT_PENDING) as Row[]).map(rowToAsk);
  }

  /** Keeps when T3 wrote down what a person said to a question or an approval. */
  said(id: string, at: string): void {
    this.db.prepare('UPDATE environment_asks SET said_at = ? WHERE id = ?').run(at, id);
  }

  /**
   * When T3 had written down each thing that was said to the questions and approvals of a thread, as a message of the
   * person. Null for one that is over while T3 has not said how. `waiting`: those that are not. A request that was asked again
   * under its ID can have both: what was said to the step before, and nothing yet of this one.
   */
  copiedAt(environmentId: string, nativeThreadId: string, waiting: ReadonlyMap<string, unknown>): (number | null)[] {
    const rows = this.db.prepare(`SELECT ask_id, ask_at, said_at, status = 'open' OR resolution_note IN (?, 'answered_in_dusk') AS is_open_end
      FROM environment_asks WHERE environment_id = ? AND native_thread_id = ? AND kind = 'request' AND (said_at IS NOT NULL OR is_open_end)`)
      .all(NOT_PENDING, environmentId, nativeThreadId) as { ask_id: string; ask_at: string; said_at: string | null; is_open_end: number }[];
    return rows.flatMap(({ ask_id, ask_at, said_at, is_open_end }) => [
      ...(said_at ? [time(said_at) + SENT_ON_MS] : []),
      ...(is_open_end && !(time(said_at) >= time(ask_at)) && !waiting.has(ask_id) ? [null] : []),
    ]);
  }

  /** What was taken for an answer to an ask is none, so it is open again as if nobody had written anything. */
  unanswer(id: string): boolean {
    return Number(this.db.prepare(
      `UPDATE environment_asks SET status = 'open', resolved_at = NULL, resolution_note = NULL, closure_json = NULL, updated_at = ?
         WHERE id = ? AND status = 'done' AND resolution_note IN (?, ?, ?)`
    ).run(new Date().toISOString(), id, ...ANSWERED, PASSED).changes) > 0;
  }

  /** Opens again an ask that was only put away. */
  restore(id: string): boolean {
    return Number(this.db.prepare(
      `UPDATE environment_asks SET status = 'open', resolved_at = NULL, resolution_note = NULL, closure_json = NULL, updated_at = ?
         WHERE id = ? AND status = 'done' AND resolution_note IN (?, ?)`
    ).run(new Date().toISOString(), id, ...PUT_AWAY).changes) > 0;
  }

  /** A person opened the ask's card again, so it is open too, whatever closed it. `at` is the newest time T3 shows on its thread. */
  reopen(id: string, at: string): void {
    this.db.prepare(
      `UPDATE environment_asks SET status = 'open', resolved_at = NULL, resolution_note = NULL, closure_json = NULL,
         reopened_at = ?, updated_at = ? WHERE id = ?`
    ).run(at, new Date().toISOString(), id);
  }

  /** Keeps with a thread's open asks when its snooze in T3 ends, so their cards stay hidden while the machine is away. */
  snooze(environmentId: string, nativeThreadId: string, until: string | null): void {
    this.db.prepare(`UPDATE environment_asks SET snoozed_until = ?
      WHERE environment_id = ? AND native_thread_id = ? AND status = 'open' AND snoozed_until IS NOT ?`)
      .run(until, environmentId, nativeThreadId, until);
  }

  /** Until when an ask's thread is snoozed in T3, as last stored with it. */
  snoozedUntil(id: string): string | null {
    const row = this.db.prepare('SELECT snoozed_until AS until FROM environment_asks WHERE id = ?').get(id) as { until: string | null } | undefined;
    return row?.until ?? null;
  }

  /**
   * Gives a thread's open asks the name their thread has now. A list without message bodies renames a
   * thread whose ask it does not show, and the name decides the context of the ask's card.
   */
  rename(environmentId: string, nativeThreadId: string, title: string): void {
    this.db.prepare(`UPDATE environment_asks SET content_json = json_set(content_json, '$.title', ?, '$.threadTitle', ?)
      WHERE environment_id = ? AND native_thread_id = ? AND status = 'open' AND json_extract(content_json, '$.threadTitle') IS NOT ?`)
      .run(title, title, environmentId, nativeThreadId, title);
  }

  /**
   * Records that a reply from this inbox answered an ask. An open ask closes. One that a read closed
   * meanwhile by inference, or by an answer of its own moment, is answered all the same: the reply
   * reached T3, so no later read opens it again. An answer already recorded keeps its note.
   */
  answer(id: string, closure: Closure, by = 'answered_in_dusk'): void {
    const ask = this.get(id);
    if (!ask) return;
    const now = new Date().toISOString();
    const note = ask.status === 'done' && ANSWERED.includes(ask.resolutionNote ?? '') ? ask.resolutionNote : by;
    const report = closure.report ?? ask.closure?.report ?? null;
    // The report keeps when it was finished, as recorded for it.
    const kept = { by: closure.by ?? ask.closure?.by ?? null, report,
      reportAt: report && report === ask.closure?.report ? ask.closure.reportAt ?? null : null };
    this.db.prepare(
      `UPDATE environment_asks SET status = 'done', resolved_at = ?, resolution_note = ?, closure_json = ?, updated_at = ?
         WHERE id = ?`
    ).run(ask.resolvedAt ?? now, note, writeClosure({ ...kept, answered: true, tie: false }), now, id);
  }

  /**
   * Files an ask already closed the first time it is seen: the agent's FAILED report that names its
   * run, read together with a person's answer to it. It keeps that run, so a later read that holds
   * neither the report nor the answer still finds the run answered. An ask already stored takes the
   * run too, since a thread list may have stored the report before any read said which run it names:
   * an open one closes with the answer, and a closed one keeps how it closed.
   */
  fileAnswered(ask: AskInput, closed: Closed): boolean {
    const now = new Date().toISOString();
    return Number(this.db.prepare(
      `INSERT INTO environment_asks (id, environment_id, native_thread_id, ask_id, kind, status, ask_at,
         content_json, resolved_at, resolution_note, closure_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'done', ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         content_json = json_set(content_json,
           '$.runId', coalesce(json_extract(excluded.content_json, '$.runId'), json_extract(content_json, '$.runId')),
           '$.runStartedAt', coalesce(json_extract(excluded.content_json, '$.runStartedAt'), json_extract(content_json, '$.runStartedAt'))),
         status = 'done',
         resolved_at = CASE status WHEN 'open' THEN excluded.resolved_at ELSE resolved_at END,
         resolution_note = CASE status WHEN 'open' THEN excluded.resolution_note ELSE resolution_note END,
         closure_json = CASE status WHEN 'open' THEN excluded.closure_json ELSE closure_json END,
         updated_at = excluded.updated_at`
    ).run(ask.id, ask.environmentId, ask.nativeThreadId, ask.askId, ask.kind, ask.askAt, JSON.stringify(ask.content),
      now, closed.note, writeClosure(closed), now, now).changes) > 0;
  }

  /**
   * Names the run of a closed ask that names none, from a copy of its report that names it, and its
   * start when that is missing too. Nothing else changes: the ask keeps how it closed, and when its
   * report was finished, as recorded.
   */
  nameRun(id: string, run: RunOf): void {
    if (!run.runId) return;
    this.db.prepare(
      `UPDATE environment_asks SET content_json = json_set(content_json, '$.runId', ?,
         '$.runStartedAt', coalesce(nullif(json_extract(content_json, '$.runStartedAt'), ''), ?)), updated_at = ?
         WHERE id = ? AND status = 'done' AND coalesce(json_extract(content_json, '$.runId'), '') = ''`
    ).run(run.runId, run.runStartedAt || null, new Date().toISOString(), id);
  }

  /**
   * Records, for a closed ask, that a person wrote after it. The ask keeps its note, and no later
   * read opens it again.
   */
  confirmAnswered(id: string, closure: Closure): void {
    this.db.prepare(`UPDATE environment_asks SET closure_json = ?, updated_at = ? WHERE id = ? AND status = 'done'`)
      .run(writeClosure({ ...closure, answered: true, tie: false }), new Date().toISOString(), id);
  }

  /** A thread's closed asks that a later full read could still open again. */
  undoable(environmentId: string, nativeThreadId: string): StoredAsk[] {
    return (this.db.prepare(
      `SELECT * FROM environment_asks WHERE environment_id = ? AND native_thread_id = ? AND status = 'done'
         AND kind NOT IN ('request', 'report', 'wish') AND (resolution_note = ? OR json_extract(closure_json, '$.tie') = 1)
       ORDER BY ask_at, rowid`
    ).all(environmentId, nativeThreadId, PASSED) as Row[]).map(rowToAsk)
      .filter((ask) => (ask.closure?.answered ? ask.closure.tie : ask.resolutionNote === PASSED));
  }

  /**
   * A thread's failed runs that a person answered, in T3 or through a reply from this inbox. A run that
   * failed and ended with an ask is answered through that ask.
   */
  answeredFailures(environmentId: string, nativeThreadId: string): StoredAsk[] {
    return (this.db.prepare(
      `SELECT * FROM environment_asks WHERE environment_id = ? AND native_thread_id = ?
         AND (kind = 'failed' OR json_extract(content_json, '$.runFailed') = 1)
         AND status = 'done' AND resolution_note IN (${ANSWERED.map(() => '?').join(', ')}) ORDER BY ask_at, rowid`
    ).all(environmentId, nativeThreadId, ...ANSWERED) as Row[]).map(rowToAsk);
  }

  /**
   * The newest ask filed for an agent's own FAILED report on a thread, open or closed. Of reports
   * written the same moment, the one filed last: each is filed only once it is the thread's latest
   * word, so it is the later one in T3's order.
   */
  newestReport(environmentId: string, nativeThreadId: string): StoredAsk | null {
    return this.newest(environmentId, nativeThreadId, "kind = 'failed' AND ask_id NOT LIKE 'failed:%'");
  }

  /**
   * Whether a later message stored here took the place of this one. The newest question an agent stopped for replaced
   * every one before it. What it asks in passing gives way to that, and to what it asks in passing next.
   */
  isReplaced({ id, kind, environmentId, nativeThreadId, content }: StoredAsk): boolean {
    if (kind === 'wish' && holdsDraft(content.body)) return false;
    // A report on a failure that asks for nothing leaves the questions as they are.
    const later = isInPassing({ kind }) ? `(kind IN ${IN_PASSING} OR (${A_QUESTION}))`
      : content.cardKind === 'failed_run' && !content.items.length ? STOPPED : A_QUESTION;
    return this.newest(environmentId, nativeThreadId, later)?.id !== id;
  }

  /**
   * The newest asks that were filed on a thread, open or closed. Each took the place of those before it: a question that the
   * agent stopped for, a report on a failure from after that, a question in plain words, and what it asked in passing.
   * A reminder is no question, and what it repeats stands beside a newer one.
   */
  newestAsks(environmentId: string, nativeThreadId: string): StoredAsk[] {
    const plain = "kind = 'plain' AND coalesce(resolution_note, '') <> 'repeated_question' AND coalesce(json_extract(content_json, '$.agentTurn'), 0)";
    const asks = [A_QUESTION, STOPPED, plain + ' = 0', plain + ' = 1', `kind IN ${IN_PASSING}`]
      .flatMap((kind) => this.newest(environmentId, nativeThreadId, kind) ?? []);
    const since = this.newest(environmentId, nativeThreadId, plain + ' = 0')?.createdAt ?? '';
    asks.push(...(this.db.prepare(`SELECT * FROM environment_asks WHERE environment_id = ? AND native_thread_id = ? AND kind = 'plain'
      AND json_extract(content_json, '$.reminded') = 1 AND resolved_at >= ? ORDER BY ask_at, rowid`)
      .all(environmentId, nativeThreadId, since) as Row[]).map(rowToAsk));
    return asks.filter(({ id }, at) => asks.findIndex((ask) => ask.id === id) === at);
  }

  private newest(environmentId: string, nativeThreadId: string, kind: string): StoredAsk | null {
    const rows = this.db.prepare(
      `SELECT * FROM environment_asks WHERE environment_id = ? AND native_thread_id = ? AND ${kind} ORDER BY rowid`
    ).all(environmentId, nativeThreadId) as Row[];
    return rows.map(rowToAsk).reduce<StoredAsk | null>((newest, ask) => (
      !newest || time(ask.askAt) >= time(newest.askAt) ? ask : newest), null);
  }

  /** The machines that hold this ask open, by thread and ask, whichever machine reported it. */
  openHolders(nativeThreadId: string, askId: string): string[] {
    return (this.db.prepare(
      "SELECT DISTINCT environment_id AS id FROM environment_asks WHERE native_thread_id = ? AND ask_id = ? AND status = 'open'"
    ).all(nativeThreadId, askId) as { id: string }[]).map((row) => row.id);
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
   * The asks whose card has yet to say what they say now. Open ones come first: a question asked again
   * then keeps the card of the ask it replaced, before that ask closes it. What an agent asked in passing comes
   * after what it stopped for, because it leaves out what is on another card. Of that the answered ones come
   * before all else, as the next report leaves those out too. What it can go on with closes last.
   */
  due(): StoredAsk[] {
    return (this.db.prepare(`SELECT * FROM environment_asks WHERE card_due = 1 ORDER BY CASE
      WHEN ${GAVE_WAY} AND (kind = 'plain' OR kind IN ${IN_PASSING}) THEN 4
      WHEN kind NOT IN ${IN_PASSING} THEN iif(status = 'open', 1, 2) WHEN status = 'open' THEN 3 ELSE 0 END, ask_at, rowid`)
      .all() as Row[]).map(rowToAsk);
  }

  /** What a person typed in T3 for the asks of a thread: the message, the card it closed, and when this inbox took it for the answer. */
  typedAnswers(environmentId: string, nativeThreadId: string): { cardId: string; messageId: string; at: string }[] {
    return this.db.prepare(`SELECT card_id AS cardId, json_extract(closure_json, '$.by') AS messageId, resolved_at AS at FROM environment_asks
      WHERE environment_id = ? AND native_thread_id = ? AND status = 'done' AND resolution_note = 'answered_in_t3'
        AND card_id IS NOT NULL AND json_extract(closure_json, '$.by') IS NOT NULL`)
      .all(environmentId, nativeThreadId) as { cardId: string; messageId: string; at: string }[];
  }

  /** The ask's card says what the ask says now. `cardId` names it, once there is one. */
  filed(id: string, cardId: string | null): void {
    this.db.prepare('UPDATE environment_asks SET card_due = 0, card_id = coalesce(?, card_id) WHERE id = ?').run(cardId, id);
  }

  /**
   * Has the card of every open ask, or of one machine's, looked at again, such as when the contexts changed. What
   * was asked in passing and has no card was dealt with already, or is on another one.
   */
  refile(environmentId?: string): void {
    this.db.prepare(`UPDATE environment_asks SET card_due = 1 WHERE status = 'open' AND environment_id = coalesce(?, environment_id)
      AND (card_id IS NOT NULL OR kind NOT IN ${IN_PASSING})`).run(environmentId ?? null);
  }

  /** Has the card of one open ask looked at again: what a person wrote settles more of it by now. */
  fileAgain(id: string): void {
    this.db.prepare("UPDATE environment_asks SET card_due = 1 WHERE id = ? AND status = 'open'").run(id);
  }

  /** The machines with an open ask. */
  machines(): string[] {
    return (this.db.prepare("SELECT DISTINCT environment_id AS id FROM environment_asks WHERE status = 'open'").all() as { id: string }[])
      .map((row) => row.id);
  }

  /**
   * The IDs of the open and snoozed cards of paired machines that show no open ask of one of these
   * machines, or one that does not know yet that a person opened its card again. A newer report that took such a
   * card over is not what they opened. The database compares them itself, so that a full inbox is not read card by card.
   */
  cardsWithoutAsk(machines: readonly string[]): string[] {
    const source = (name: string) => `json_extract(cards.metadata_json, '$.environment.${name}')`;
    return (this.db.prepare(`SELECT id FROM cards WHERE status IN ('open', 'snoozed') AND ${source('threadId')} != '' AND ${source('askId')} != ''
      AND NOT EXISTS (SELECT 1 FROM environment_asks ask
        WHERE ask.id = '@' || ${source('environmentId')} || '/' || ${source('threadId')} || '/' || ${source('askId')}
          AND ask.status = 'open' AND ask.environment_id IN (SELECT value FROM json_each(?))
          AND (cards.reopened_at IS NULL OR ask.reopened_at IS NOT NULL OR ask.kind = 'request'
            OR (ask.kind IN ${IN_PASSING} AND ask.created_at > cards.reopened_at)))`)
      .all(JSON.stringify(machines)) as { id: string }[]).map((row) => row.id);
  }

  /** The thread's failed-run asks that have a card, newest first. */
  failuresWithCard(environmentId: string, nativeThreadId: string): StoredAsk[] {
    return (this.db.prepare(
      `SELECT * FROM environment_asks WHERE environment_id = ? AND native_thread_id = ? AND kind = 'failed' AND card_id IS NOT NULL
         ORDER BY rowid DESC`
    ).all(environmentId, nativeThreadId) as Row[]).map(rowToAsk);
  }

  /**
   * Whether a FAILED report is another run's: an ask on the thread, other than `except`, filed for the
   * report or naming it for its run, is stored for a run T3 named that is not `runId`. A report holds
   * only the run it was first held for, so a later run that fails gets its own card. So does any run that
   * fails when the report was filed for one that ended well.
   */
  reportOfAnotherRun(environmentId: string, nativeThreadId: string, report: string, except: string, runId: string | null): boolean {
    const rows = this.db.prepare(
      `SELECT kind, content_json FROM environment_asks WHERE environment_id = ? AND native_thread_id = ? AND kind IN ('failed', 'closing')
         AND id != ? AND (ask_id = ? OR json_extract(content_json, '$.untiedReport') = ?)`
    ).all(environmentId, nativeThreadId, except, report, report) as { kind: AskKind; content_json: string }[];
    return rows.some((row) => {
      const other = (JSON.parse(row.content_json) as AskContent).runId || null;
      return row.kind === 'closing' || Boolean(other && runId && other !== runId);
    });
  }
}

/** A rule that shows asks which the version before it did not, by the name its first start is kept under. */
const NEW_RULES = {
  /** The version before lost asks whose threads T3 still listed, and never showed others. */
  asks: 'machine_asks_quiet_before',
  /** The version before left out a report that says FAILED unless T3 called its run failed too. */
  reports: 'machine_reports_quiet_before',
  /** The version before left out every question without closing lines. */
  plain: 'plain_questions_quiet_before',
  /** The version before skipped plain questions in turns started by another agent. */
  agentTurns: 'agent_turns_quiet_before',
  /** Even a fresh inbox reads the last three days without ringing. */
  discovery: 'discovery_start',
};

/**
 * Until when an ask is an old one, in milliseconds: the first start with a rule that shows it, noted
 * once. An ask written before that start raises no alert when it opens again or is first seen. A new
 * inbox has no old asks, so this runs before `EnvironmentAskStore` adds its table.
 */
export function oldAsksUntil(store: Pick<Store, 'db' | 'getMeta' | 'setMeta'>, rule: keyof typeof NEW_RULES = 'asks'): number {
  const key = NEW_RULES[rule];
  let until = store.getMeta(key);
  if (until === null) {
    const held = store.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'environment_asks'").get();
    until = held || rule === 'discovery' ? new Date().toISOString() : '';
    store.setMeta(key, until);
  }
  return time(until);
}

// ---- Evidence ----

/** One message as the ask rules need it. */
export interface MessageMark {
  id: string;
  /** When it last changed, in T3's own words. It tells the newer of two copies. */
  updatedAt: string;
  /** When it was written, as T3 says. */
  writtenAt: string;
  /** When an agent had finished it: when it last changed, or earlier, see `finishedInTurn`. */
  finishedAt: string;
  /** The time the ask rules compare: when a person wrote it, or when an agent had finished it. */
  at: number;
  /** A person wrote it. Messages an agent, the system or T3's scheduler posted as the user do not count. */
  human: boolean;
  /** The thread's agent wrote it. */
  agent: boolean;
  /** It was sent to the agent, by a person, another agent or the system. */
  sent: boolean;
  /** The agent of another thread sent it, and hears what this one says to it. */
  byAgent: boolean;
  streaming: boolean;
  /** How many characters it says. */
  length: number;
  closing: ReturnType<typeof parseClosingBlock>;
  /** What a message without a closing block asks at its end. */
  plain: PlainAsk | null;
  digest?: string;
  discovered?: boolean;
  handed?: boolean;
  /** Its closing block says DONE and asks nothing, and the text beside it puts a question to the person all the same. That is no ask of its own. */
  asksBeside?: boolean;
  /** A rule failed on it, so nobody knows whether it asks something. It closes no ask, and none before it opens again. */
  unread?: boolean;
  /** The agent addressed a draft to somebody in it. */
  draft: boolean;
  /**
   * The words of a message that the cards and the drafts of its thread are read from: all of one that asks for
   * something, since an answer to its card is for those, and of one that cannot be read, and what the rules read of
   * any other with a draft and of every one that was sent to the agent.
   */
  text: string | null;
  /** The drafts in all of its words, when the rules read only a part of them. */
  drafts?: readonly DraftBlock[];
  /** A card may come from it, or close by it. Most of what an agent writes only tells how it gets on. */
  forCards: boolean;
  /** The run that wrote it, when T3 says. */
  runId: string | null;
  /** What it asks without stopping for it. A draft waits for an answer of its own, whatever the agent does meanwhile. */
  passing: 'report' | 'wish' | null;
  /**
   * What a person wrote in it, so that a plan can read what that settles. It is kept too when it is an aside, which `human` no
   * longer says. Null for every other message.
   */
  words: string | null;
}

export interface ThreadEvidence {
  ending?: (id: string, digest: string) => { quote: string; handed: boolean } | undefined;
  /** The thread, by T3's ID, where it is known. */
  threadId?: string;
  /** The messages seen, oldest first. */
  marks: MessageMark[];
  /** What the agent wrote after the first of these times, up to the second, is undone: a person went back in the thread. */
  undone: { after: number; until: number };
  /** When a person last wrote in the thread, as T3's thread list reports it. */
  humanAt: number;
  /** How new that is: when the thread last changed, by the same list. */
  listedAt: number;
  /** When one of T3's own forms was last answered there. It took the place of what the agent had asked in its text. */
  formAt: number;
  /** Our own messages there that answered nothing. */
  asides?: readonly Aside[];
  /** When T3 wrote down what a person said to a request of its own, as a message of theirs. Null for one that it may have written since. */
  copiedAt?: readonly (number | null)[];
  /** What T3 says of how the run of a message goes, or how it ended. A run it says nothing of counts as over. */
  runStatus?: (mark: MessageMark) => string | undefined;
  /** Since when a question in plain words is an ask there, in milliseconds. One from before is none, so it takes no other one's place. */
  plainSince?: number;
  /** Only for the extra question. T3 may no longer send the message that began its run. */
  agentSince?: number;
  /** Without Flow only the asks from this moment would have a card. */
  otherwiseFrom?: number;
  /** A reminder belongs to neither search. Otherwise, whether another agent began the turn. */
  plainKinds?: ReadonlyMap<string, PlainKind>;
  /** An ordinary question still waits, so a turn whose start is missing cannot replace it. */
  waitingPlain?: boolean;
  /** The message that began each run still in view. T3 can name it without sending its words. */
  begunBy?: ReadonlyMap<string, string>;
  /** Since when a closing block that asks for nothing leaves a question open. Without it such a block closes the thread. */
  doneRuleFrom?: number;
  /** The messages there that went out from a card, by their ID, each with the message whose ask it is for. */
  sent?: ReadonlyMap<string, string | null>;
  /** The agent's last message before the connection was away while the thread went on. What came next may be missing. */
  gap?: Pick<MessageMark, 'id' | 'at'> | null;
}

/** A message from this inbox that left its ask open, such as a question back. To T3 it is a person's message like any other. */
export interface Aside {
  id: string;
  /** When T3 wrote it, or null while T3 has not shown it. */
  at: number | null;
}

/** What the history reader looks for in an agent's message: a closing block, a draft, and an answer to one ask of several. */
const FOR_CARDS = /NEEDS YOU|RUNNING|FAILED|DONE|Draft for|\[Re: /;

export const MAX_MARKS = 200;
/** How much is kept of what a person wrote. No plan reads anything as long as this. */
const MAX_WORDS = 20_000;
export const time = (value: string | null | undefined) => {
  const ms = value ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? ms : -Infinity;
};

/** The newest time among messages, by T3's own timestamps. */
export function newestOf(messages: readonly { updatedAt: string }[]): number {
  return messages.reduce((max, m) => Math.max(max, time(m.updatedAt)), -Infinity);
}

/**
 * The messages of a read, oldest first. T3 looks at the 75 newest items of a thread at most, where a message is one and
 * so is each use of a tool. Behind their messages it lists a few from before that, such as the one that started a long
 * turn. Here those come first. T3 does not say that it left any out in between, so a message that a read does not
 * hold can still be in the thread.
 */
export function inOrder({ messages, runs }: { messages: readonly Message[]; runs: readonly { id: string }[] }): readonly Message[] {
  const written = (m: Message) => time(m.createdAt ?? m.updatedAt);
  const turn = (m: Message) => runs.findIndex((run) => run.id === m.runId);
  // By turns where T3 names them: one that waited for its turn was written before the end of the one it waited for.
  const isBefore = (m: Message) => {
    const [own, first] = [turn(m), turn(messages[0])];
    return own < 0 || first < 0 || own === first ? written(m) < written(messages[0]) : own < first;
  };
  const before = messages.filter(isBefore);
  return before.length ? [...before, ...messages.filter((m) => !before.includes(m))] : messages;
}

export function emptyEvidence(threadId?: string): ThreadEvidence {
  return { threadId, marks: [], undone: { after: Infinity, until: -Infinity }, humanAt: -Infinity, listedAt: -Infinity, formAt: -Infinity };
}

/** Whether a message holds a text that waits for a yes. */
export const holdsDraft = (text: string) => draftsIn(text).length > 0;

function passingIn(closing: ParsedClosingBlock | null, text: string): MessageMark['passing'] {
  if (!closing?.items.length || (closing.state !== 'RUNNING' && closing.state !== 'DONE')) return null;
  return closing.state === 'RUNNING' && !holdsDraft(text) ? 'report' : 'wish';
}

type ReadMessage = Pick<MessageMark, 'closing' | 'plain' | 'passing' | 'asksBeside' | 'unread' | 'text' | 'drafts'>;
const SAYS_NOTHING: ReadMessage = { closing: null, plain: null, passing: null, text: null };

/** Whether these closing lines say DONE and that nothing is needed, and no more than that. */
const isDone = (closing: MessageMark['closing']): boolean => closing?.state === 'DONE' && !closing.items.length && !closing.saysMore;

/**
 * What a message says, and what the agent asks in it. One on which a rule fails asks nothing, so it keeps no other
 * thread of its machine away.
 */
function asksOf({ id, role, text }: Message, writtenAt: string): ReadMessage {
  try {
    const read = collected(text);
    const closing = role === 'assistant' ? parseClosingBlock(read.text, writtenAt) : null;
    // The closing lines decide alone where a message has them. Whether its work is done is another matter.
    return {
      ...read, closing, plain: closing || role !== 'assistant' ? null : readPlainAsk(besideDrafts(read)), passing: passingIn(closing, text),
      // A question that ends the message is for the person, whatever it asks.
      asksBeside: isDone(closing) && besideClosing(besideDrafts(read)).some((part, below) => {
        const ask = readPlainAsk(part, { isDone: true });
        return ask !== null && !ask.offer && (ask.sure || (below > 0 && /[?\uff1f][^\p{L}\p{N}]*$/u.test(part)));
      }),
    };
  } catch (error) {
    tellUnread(`message ${id}`, error);
    return { ...SAYS_NOTHING, unread: true, text };
  }
}

/**
 * What the agent says itself in a message. What a draft asks is for the one who gets it. Of a message that was read
 * only in part nobody knows where a draft ends, so there it is what stands before them all.
 */
const besideDrafts = ({ text, drafts }: ReturnType<typeof collected>) =>
  (drafts?.length ? (beforeCut(text) ?? text).split(DRAFT_START, 1)[0] : text.replace(DRAFT_BLOCK, ''));

/**
 * What the ask rules need of a message. `threadId` is the thread it stands in. `held` is what is already known of
 * it: each connection reads every thread again, and a message that says the same is not read for its ask twice.
 */
export function markOf(message: Message, threadId?: string, held?: MessageMark, ending?: ThreadEvidence['ending']): MessageMark {
  const sent = message.role === 'user';
  // T3 says of the prompt of a schedule that the person wrote it who made the schedule.
  const human = sent && message.createdBy !== 'agent' && message.createdBy !== 'system' &&
    !message.scheduledTaskId && !isScheduledPrompt(message.id);
  const streaming = Boolean(message.streaming);
  const finished = message.role === 'assistant' && !streaming;
  const writtenAt = message.createdAt ?? message.updatedAt;
  const { length } = message.text.trim();
  const digest = finished && ending ? endingHash(message.text) : undefined;
  const same = held && !held.discovered && held.digest === digest && held.updatedAt === message.updatedAt && held.streaming === streaming && held.length === length;
  const read: ReadMessage = same ? held : finished || sent ? asksOf(message, writtenAt) : SAYS_NOTHING;
  const { closing, passing, asksBeside, unread } = read;
  const { quote, handed } = digest && !closing && !unread ? ending?.(message.id, digest) ?? {} : {};
  const plain = quote ? { ask: quote, sure: true, offer: false } : read.plain;
  const draft = finished && message.text.includes(DRAFT_START);
  // An agent that goes on after its thread moved names itself as the sender.
  const byAgent = sent && Boolean(message.linkedSender || (message.senderThreadId && message.senderThreadId !== threadId));
  // A person's message counts from when it was written; an ask from when it was finished.
  return {
    id: message.id, updatedAt: message.updatedAt, writtenAt, finishedAt: message.updatedAt,
    at: time(human ? writtenAt : message.updatedAt),
    human, agent: message.role === 'assistant', sent, byAgent, streaming, length, closing, plain, asksBeside, unread, draft, digest, discovered: Boolean(quote), handed,
    text: closing || plain || unread ? message.text : draft || sent ? read.text : null,
    ...(draft && read.drafts ? { drafts: read.drafts } : {}),
    forCards: message.role !== 'assistant' || (finished && FOR_CARDS.test(message.text)), runId: message.runId ?? null,
    passing, words: human && !byAgent ? withoutReplyContext(message.text).slice(0, MAX_WORDS) : null,
  };
}

/**
 * Marks with when the agent finished each of its messages. As a run ends, T3 gives some of the last ones in it
 * the time of that end, and an answer from before then would look older than its ask. An agent writes one
 * message after the other, so it had finished each of them when it began the next.
 */
export function finishedInTurn(marks: readonly MessageMark[]): MessageMark[] {
  const agent = marks.filter((m) => m.agent).sort((a, b) => time(a.writtenAt) - time(b.writtenAt));
  const next = new Map(agent.map((mark, index) => [mark, agent[index + 1]?.writtenAt]));
  return marks.map((mark) => {
    const finishedAt = next.get(mark);
    return finishedAt && time(finishedAt) < mark.at ? { ...mark, finishedAt, at: time(finishedAt) } : mark;
  });
}

/**
 * Oldest first, by the time the ask rules compare: when a person wrote, when an agent finished. Marks
 * with the same time keep the order they already had, which is T3's order and then the order they
 * arrived in, so a message that arrives late still lands where it was written.
 */
function chronological(marks: readonly MessageMark[]): MessageMark[] {
  return finishedInTurn(marks).map((mark, index) => ({ mark, index }))
    .sort((a, b) => (a.mark.at === b.mark.at ? 0 : a.mark.at < b.mark.at ? -1 : 1) || a.index - b.index)
    .map(({ mark }) => mark);
}

/** Oldest first, by when each message was begun, as the history reader lists them. */
export function asBegun(marks: readonly MessageMark[]): MessageMark[] {
  const begun = (mark: MessageMark) => time(mark.writtenAt);
  return [...marks].sort((a, b) => (begun(a) === begun(b) ? 0 : begun(a) < begun(b) ? -1 : 1));
}

/**
 * Keeps the newest marks. Ordinary progress can push an unanswered ask out, which closes nothing. The latest
 * closing block and the first person's message after it stay however much progress followed them,
 * since they alone decide whether the thread still waits on that ask. So does the first person's
 * message written strictly later than the block: it makes an answer of the block's own moment final.
 * So do people's messages of the closing block's own moment listed just before it: they answered
 * something earlier, and dropping them would let a copy that arrives again later land after the
 * block, as if it answered it. All this holds for the latest block that asks for something too, which a
 * later one can leave open, and for the latest one that says what is needed, such as a report. What `settles`
 * looks at stays with it: the first DONE after it, the first message that the agent did not write, and the last
 * one of a person, which the next DONE may answer. And it holds for the latest message that cannot be read, which
 * may have replaced an ask before it.
 */
function keepLatest(evidence: ThreadEvidence, limit = MAX_MARKS): void {
  const { marks } = evidence;
  if (marks.length <= limit) return;
  const cut = marks.length - limit;
  const pinned = new Set<MessageMark | undefined>();
  const latest = (which: (m: MessageMark) => unknown) => marks.findLastIndex((m) => !m.streaming && which(m));
  for (const closing of new Set([latest((m) => m.closing), latest((m) => asksForSomething(m.closing)), latest((m) => m.closing?.hadExplicitAskLine),
    latest((m) => m.unread)])) {
    if (closing < 0) continue;
    for (let i = closing - 1; i >= 0 && marks[i].at === marks[closing].at; i--) if (marks[i].human) pinned.add(marks[i]);
    if (closing >= cut) continue;
    pinned.add(marks[closing]);
    const dropped = marks.slice(closing + 1, cut);
    pinned.add(dropped.find((m) => m.human));
    pinned.add(dropped.find((m) => m.human && m.at > marks[closing].at));
    pinned.add(dropped.find((m) => !m.agent));
    pinned.add(dropped.findLast((m) => m.human));
    pinned.add(dropped.find((m) => !m.streaming && m.closing && m.closing.state !== 'RUNNING'));
  }
  evidence.marks = [...marks.slice(0, cut).filter((m) => pinned.has(m)), ...marks.slice(cut)];
}

/** A message seen on its own: an update to one already seen, or a new one, placed by its time. */
export function noteMessage(evidence: ThreadEvidence, message: Message): void {
  const index = evidence.marks.findIndex((m) => m.id === message.id);
  const mark = markOf(message, evidence.threadId, evidence.marks[index], evidence.ending);
  if (index >= 0) {
    // A copy older than the one already held arrived late, and changes nothing.
    if (time(evidence.marks[index].updatedAt) > time(mark.updatedAt)) return;
    evidence.marks[index] = mark;
  } else {
    evidence.marks.push(mark);
  }
  evidence.marks = chronological(evidence.marks);
  keepLatest(evidence);
  if (evidence.begunBy?.size && evidence.marks.length >= MAX_MARKS) noteStarters(evidence, []);
}

/**
 * The messages of a read, oldest first. They replace those of the same IDs, except by a copy older than the
 * one held already. One that T3 left out, or that arrived since, keeps its place behind the message it
 * followed. A person's message of its very moment that is new goes ahead of it: only an order that T3 gave
 * makes that an answer. Every message T3 sent is read before the oldest are dropped, so an ask that a long run
 * of progress followed is still found. `limit` is how many marks to keep. Returns those of the read, in its order.
 */
export function noteWindow(evidence: ThreadEvidence, messages: readonly Message[], limit = MAX_MARKS): MessageMark[] {
  const held = new Map(evidence.marks.map((m) => [m.id, m]));
  const read = messages.map((message) => markOf(message, evidence.threadId, held.get(message.id), evidence.ending));
  const marks = [...read];
  let place = 0;
  for (const known of evidence.marks) {
    const at = marks.findIndex((m) => m.id === known.id);
    if (at < 0) {
      place = Math.max(place, marks.findLastIndex((m) => m.human && m.at === known.at && !held.has(m.id)) + 1);
      marks.splice(place++, 0, known);
    } else {
      if (time(known.updatedAt) > time(marks[at].updatedAt)) marks[at] = known;
      place = at + 1;
    }
  }
  evidence.marks = chronological(marks).filter((m) => !(m.agent && isUndone(evidence, m.writtenAt)));
  keepLatest(evidence, limit);
  return read;
}

/** What T3 says of a run once a person went back in the thread to before it. The agent knows nothing of it any more. */
export const UNDONE = 'rolled_back';
export const isUndone = ({ undone }: Pick<ThreadEvidence, 'undone'>, at: string) => time(at) > undone.after && time(at) <= undone.until;

/** What goes when a person goes back to before a run: the run, and the message that started it. T3 keeps what was written in it. */
export const takenBackBy = ({ id, status, userMessageId }: Run): string[] =>
  status === UNDONE ? [id, ...(userMessageId ? [userMessageId] : [])] : [];

/** Whether a message went like that: with a run that T3 named, or by when it was written. */
export const isTakenBack = ({ evidence, takenBack }: { evidence: Pick<ThreadEvidence, 'undone'>; takenBack: ReadonlySet<string> },
  { id, runId, writtenAt }: Pick<MessageMark, 'id' | 'runId' | 'writtenAt'>): boolean =>
  takenBack.has(id) || Boolean(runId && takenBack.has(runId)) || isUndone(evidence, writtenAt);

// A later read can leave out a run while we still hold its messages. Forget the ID with its last message.
export function noteStarters(evidence: ThreadEvidence, runs: readonly RunMark[]): void {
  const kept = new Set(evidence.marks.map((m) => m.runId));
  const begunBy = new Map<string, string>();
  for (const [id, start] of evidence.begunBy ?? []) if (kept.has(id)) begunBy.set(id, start);
  for (const { id, userMessageId } of runs) if (userMessageId && kept.has(id)) begunBy.set(id, userMessageId);
  evidence.begunBy = begunBy;
}

/**
 * Takes in a read of the thread, and returns its messages, oldest first. T3 deletes none when a person goes back:
 * the runs that are undone end at that moment, and a read names only the newest of them, until another run begins.
 * The last run that stands is always there too, so all that the agent wrote between the ends of those two is undone.
 */
export function noteRead(evidence: ThreadEvidence, { messages, runs }: { messages: readonly Message[]; runs: readonly RunMark[] },
  limit = MAX_MARKS): { messages: readonly Message[]; marks: MessageMark[] } {
  const newest = runs.at(-1);
  const stands = runs.findLast(({ status }) => status !== UNDONE);
  if (newest?.status === UNDONE && (!stands || stands.completedAt)) {
    evidence.undone = { after: time(stands?.completedAt), until: time(newest.completedAt) };
  }
  const said = inOrder({ messages, runs });
  // A read that holds the agent's last message from before holds all that it said since.
  if (said.some((m) => m.id === evidence.gap?.id)) evidence.gap = null;
  const marks = noteWindow(evidence, said, limit);
  noteStarters(evidence, runs);
  return { messages: said, marks };
}

/** The thread went on while T3 could not say so. */
export function noteGap(evidence: ThreadEvidence): void {
  const { id, at } = evidence.marks.findLast((m) => m.agent && !m.streaming) ?? {};
  evidence.gap ??= id === undefined ? null : { id, at: at! };
}

/**
 * When a person wrote the words of a message. One that waits in T3's queue can be changed there: it keeps the time at
 * which it was first written, and T3's list gives the time of the change.
 */
export const wordedAt = ({ writtenAt, updatedAt }: Pick<MessageMark, 'writtenAt' | 'updatedAt'>): string =>
  (time(updatedAt) > time(writtenAt) ? updatedAt : writtenAt);

/** What T3's list says of a thread: when a person last wrote in it, and when it last changed. */
export function noteHuman(evidence: ThreadEvidence, at: string | null | undefined, listedAt?: string): void {
  evidence.humanAt = Math.max(evidence.humanAt, time(at));
  evidence.listedAt = Math.max(evidence.listedAt, time(listedAt));
}

/**
 * When a person last wrote something that can answer an ask, as far as T3's list says. An aside went out while
 * nobody had answered its ask, so its own time says nothing, nor does an earlier one, and the same goes for what
 * they said to a request of T3's own. A later time may be that of one T3 has not shown yet: null.
 */
function wroteAt({ humanAt, asides = [], copiedAt = [] }: ThreadEvidence): number | null {
  const others = [...asides.map(({ at }) => at), ...copiedAt];
  if (others.some((at) => at !== null && humanAt <= at)) return -Infinity;
  return others.includes(null) ? null : humanAt;
}

const inOneRun = (a: MessageMark, b: MessageMark) => !a.runId || !b.runId || a.runId === b.runId;

/**
 * The messages that T3 wrote down itself, of what a person said to a question or an approval of its own, by their IDs.
 * They answer what the agent asked in the same run at most, and one after such an ask is not among these. Before
 * `doneRuleFrom` any of them closed what was open.
 */
export function copiesIn(marks: readonly MessageMark[], doneRuleFrom = Infinity): ReadonlySet<string> {
  return new Set(marks.filter((copy, at) => isSaidToRequest(copy.id) && copy.at >= doneRuleFrom &&
    !marks.slice(0, at).some((m) => !m.streaming && asksForSomething(m.closing) && inOneRun(m, copy))).map(({ id }) => id));
}

/** What a thread shows without those messages. `known`: when T3 wrote others, which are not here. */
export function withoutCopies(evidence: ThreadEvidence, known: readonly (number | null)[] = []): ThreadEvidence {
  const copies = copiesIn(evidence.marks, evidence.doneRuleFrom);
  return { ...evidence, marks: evidence.marks.filter(({ id }) => !copies.has(id)),
    copiedAt: [...evidence.marks.flatMap(({ id, at }) => (copies.has(id) ? [at] : [])), ...known] };
}

/** Messages with our own `asides` counted as no answer. */
export function notAnswers(marks: readonly MessageMark[], asides: readonly Aside[]): MessageMark[] {
  const ours = new Set(asides.map((aside) => aside.id));
  return marks.map((m) => (ours.has(m.id) ? { ...m, human: false } : m));
}

/** What a thread shows with our own `asides` told from answers, on top of those it tells already. */
export function withAsides(evidence: ThreadEvidence, asides: readonly Aside[]): ThreadEvidence {
  return asides.length
    ? { ...evidence, marks: notAnswers(evidence.marks, asides), asides: [...(evidence.asides ?? []), ...asides] } : evidence;
}

/**
/** Whether a block stops for somebody and says only that there is nothing new. It is a question of its own while nothing from before it waits. */
export const saysNothingNew = (closing: MessageMark['closing'] | undefined): boolean => closing?.state === 'NEEDS YOU' && closing.leavesOpen === true;
/** Whether an ask is a report on a failure that asks for nothing. */
const isFailureOnly = (own: MessageMark['closing'] | undefined, content?: Partial<Pick<AskContent, 'items' | 'cardKind'>>) =>
  (own ? own.state === 'FAILED' && (!own.items.length || own.leavesOpen === true) : content?.cardKind === 'failed_run' && !content.items?.length);

/** What came before a message with closing lines and led to it: in its run where T3 names that, or since the one before. */
export function ledTo(marks: readonly MessageMark[], at: number): MessageMark[] {
  const { runId } = marks[at];
  const before = marks.findLastIndex((m, i) => i < at && !m.streaming && m.closing && m.closing.state !== 'RUNNING');
  return marks.slice(0, at).filter((m, i) => !m.agent && (m.runId && runId ? m.runId === runId : i > before));
}

/** The last closing block that asks for something, whatever came after it. */
export const newestAsking = ({ marks }: ThreadEvidence): MessageMark | null =>
  marks.findLast((m) => !m.streaming && asksForSomething(m.closing)) ?? null;

/**
 * Whether the DONE at this place settles an ask that nobody answered: the agent wrote both in one go, or went on by
 * itself after the ask's default was due, which a question in plain words does not have.
 */
export function isDoneWith(marks: readonly MessageMark[], ask: Pick<Closable, 'askId' | 'content'>, at: number): boolean {
  const done = marks[at];
  const index = marks.findIndex((m) => m.id === ask.askId);
  if (index >= 0 && inOneRun(marks[index], done) && !marks.slice(index + 1, at).some((m) => !m.agent && inOneRun(m, done))) return true;
  const own = marks[index]?.closing;
  const failed = own ? own.state === 'FAILED' : ask.content?.cardKind === 'failed_run';
  return isOver({ kind: failed ? 'failed_run' : 'decision', items: own?.items ?? ask.content?.items }, done.at) &&
    !ledTo(marks, at).some((m) => m.words !== null);
}

/**
 * How a later closing block deals with an ask that nobody answered, or null when it leaves that open. A question that
 * the agent stops for takes its place, and so does a newer text of the draft that waits for a yes. Any other says only
 * that the agent is done with what it was sent, or at work on it.
 */
function settledBy({ marks, doneRuleFrom = Infinity }: ThreadEvidence, ask: Pick<Closable, 'askId' | 'content'>, at: number): Closed | null {
  const { closing, at: writtenAt } = marks[at];
  const own = marks.find((m) => m.id === ask.askId);
  const isFailure = isFailureOnly(own?.closing, ask.content);
  if (saysNothingNew(closing)) return isFailure ? OVER : saysNothingNew(own?.closing) ? REPLACED : null;
  if (asksForSomething(closing) && !isFailureOnly(closing)) return isFailure ? OVER : REPLACED;
  // A report on a failure takes the place of the one before it, and of no question. "Nothing new" takes that of nothing.
  if (closing!.state === 'FAILED') return isFailure ? OVER : null;
  if (!(writtenAt >= doneRuleFrom)) return OVER;
  if (closing!.leavesOpen) return null;
  if (bringsItsDraft(marks[at], ask, own)) return REPLACED;
  // What the agent asks while it goes on takes the place of a question in plain words, and leaves one that it stopped for.
  if (closing!.state === 'RUNNING') return own?.plain && closing!.items.length ? OVER : null;
  // A DONE that asks it again leaves it open.
  return !asksAllOf(closing!.items, own?.closing?.items ?? ask.content?.items ?? []) && isDoneWith(marks, ask, at) ? OVER : null;
}

/** Whether a later closing block deals with an ask that nobody answered. */
export const settles = (evidence: ThreadEvidence, ask: Pick<Closable, 'askId' | 'content'>, at: number): boolean =>
  settledBy(evidence, ask, at) !== null;

/**
 * What is known of an ask besides its thread: the person's messages that do not answer it, such as those that a plan has read,
 * and whether it waits whatever was said, because they moved it to another day.
 */
export type Weigh = (mark: MessageMark) => { asides?: readonly Aside[]; stays?: boolean };

/**
 * The closing-block asks the thread waits on, the newest first: the latest one, if nobody answered and nothing the agent
 * wrote since settles it. When that is a report on a failure that asks for nothing, so is the question before it.
 */
export function openClosingAsks(evidence: ThreadEvidence, weigh: Weigh = () => ({})): MessageMark[] {
  const isLeftOpen = (mark: MessageMark, asides: readonly Aside[]) => {
    const its = withAsides(evidence, asides);
    const index = its.marks.findIndex(({ id }) => id === mark.id);
    return !((wroteAt(its) ?? -Infinity) > mark.at) && !its.marks.some((later, at) => at > index &&
      (later.human || (!later.streaming && later.closing && settles(its, { askId: mark.id }, at))));
  };
  const open: MessageMark[] = [];
  for (const mark of evidence.marks.filter((m) => !m.streaming && asksForSomething(m.closing)).reverse()) {
    const { asides = [], stays = false } = weigh(mark);
    if (stays || isLeftOpen(mark, asides)) open.push(mark);
    if (!isFailureOnly(mark.closing) && !saysNothingNew(mark.closing)) break;
  }
  const news = open.filter((mark) => !saysNothingNew(mark.closing));
  return news.some((mark) => !isFailureOnly(mark.closing)) ? news : open;
}

/** What T3 calls a run that goes on or has yet to begin. */
const GOES_ON: ReadonlySet<string | undefined> = new Set(['queued', 'preparing', 'starting', 'running', 'waiting']);
/** How a run ends that did not get through. */
const CUT_SHORT: ReadonlySet<string | undefined> = new Set(['failed', 'interrupted', 'cancelled']);

/**
 * Whether a closing block can deal with a question in plain words that was asked before it. RUNNING only says that the
 * agent goes on, and FAILED that something broke, unless they ask for something themselves.
 */
const dealsWithPlain = (closing: ParsedClosingBlock) =>
  closing.state === 'DONE' || (!closing.leavesOpen && (closing.state === 'NEEDS YOU' || closing.items.length > 0));

/** Whether another agent started the run without a word from the person. Such questions stand beside the others. */
export function isForAgent(mark: MessageMark, earlier: readonly MessageMark[], missingStart = false, start?: string): boolean {
  // Without the name of its run, the last message before it counts.
  const its = mark.runId ? earlier.filter((m) => m.sent && m.runId === mark.runId) : earlier.filter((m) => m.sent).slice(0, 1);
  if (its.some((m) => m.human)) return false;
  // What comes in while the agent works, such as a report or the end of a test, does not say who began the turn.
  const first = start ? its.find((m) => m.id === start) : its.at(-1);
  return first ? Boolean(first.byAgent) : missingStart;
}

// T3 gives a typed message a plain UUID. A reply sent by command can have a prefix, so check our own records too.
const TYPED_MESSAGE = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

/** The finished messages, from the one that was begun last: T3 can touch an old one again. */
const newestFirst = (marks: readonly MessageMark[]): MessageMark[] =>
  marks.map((mark, index) => ({ mark, index })).filter(({ mark }) => !mark.streaming)
    .sort((a, b) => time(b.mark.writtenAt) - time(a.mark.writtenAt) || b.index - a.index).map(({ mark }) => mark);

/**
 * The messages that ask the person something in plain words, whatever became of that since. A message counts whole
 * when its run got through and ended with it. When the agent went on after it in that run, or was cut short, only a
 * question that is surely for the person counts.
 */
export function plainAsks({ marks, runStatus = () => undefined, plainSince = -Infinity, agentSince = -Infinity, plainKinds, waitingPlain,
  begunBy, sent }: ThreadEvidence,
  agentTurn = false): ReadonlySet<MessageMark> {
  const asks = new Set<MessageMark>();
  const mayAsk = (mark: MessageMark) => mark.plain !== null && (mark.discovered || time(mark.writtenAt) >= plainSince);
  if (!marks.some(mayAsk)) return asks;
  /** The runs that wrote something. Without a name, a run is all since the last message sent. */
  const wroteIn = new Set<string>();
  let turn = 0;
  const all = newestFirst(marks);
  for (const [at, mark] of all.entries()) {
    if (mark.sent) turn++;
    if (!mark.agent || !mark.length) continue;
    const run = mark.runId ?? `turn ${turn}`;
    const ends = !wroteIn.has(run);
    wroteIn.add(run);
    if (!mayAsk(mark)) continue;
    const status = runStatus(mark);
    if (GOES_ON.has(status) || status === UNDONE) continue;
    const whole = ends && !CUT_SHORT.has(status);
    if (!whole && !mark.plain!.sure) continue;
    if (agentTurn && time(mark.writtenAt) < agentSince) continue;
    // Only an unknown turn without its start must stand beside an unanswered question.
    const start = mark.runId ? begunBy?.get(mark.runId) : undefined;
    const personal = start && (sent?.has(start) || TYPED_MESSAGE.test(start));
    const kind = plainKinds?.get(mark.id);
    if (kind === 'repeated_question') continue;
    const extra = kind ? kind === 'report' : isForAgent(mark, all.slice(at + 1), waitingPlain && !mark.handed && !personal, start);
    if (agentTurn === extra) asks.add(mark);
  }
  return asks;
}

/**
 * Looks for what a thread asks in plain words, from its newest message back. `ask` is the newest question, or while
 * there is none, the newest offer. Nothing that the agent does after it takes it back, and an agent does much by
 * itself: a test in the background ends, a task of a schedule starts, another agent writes. `end` is the message that
 * dealt with all before it: a person's, or closing lines that ask for something, but for those of a DONE. That one deals
 * only with what its own run asked, as `settles` says. A question that the person asked back is no answer, and what the
 * agent replies to it is none either.
 */
function searchPlain(evidence: ThreadEvidence, agentTurn = false, beside?: MessageMark[]): { ask: MessageMark | null; end: MessageMark | null } {
  const { marks, doneRuleFrom = Infinity } = evidence;
  const wrote = Math.max(wroteAt(evidence) ?? -Infinity, evidence.formAt);
  const asks = plainAsks(evidence, agentTurn);
  /** Where the DONE next after a message stands. */
  let done = -1;
  let offer: MessageMark | null = null;
  for (const mark of newestFirst(marks)) {
    const { closing } = mark;
    if (mark.human) return { ask: offer, end: mark };
    if (wrote > mark.at) break;
    if (closing && dealsWithPlain(closing)) {
      if (asksForSomething(closing) || closing.state === 'RUNNING' || !(mark.at >= doneRuleFrom)) return { ask: offer, end: mark };
      done = marks.indexOf(mark);
    }
    if (!asks.has(mark) || (done >= 0 && settles(evidence, { askId: mark.id }, done))) continue;
    // A point handed over from a reading neither replaces the first question nor waits behind it.
    if (mark.handed) {
      beside?.push(mark);
      continue;
    }
    if (!mark.plain!.offer) return { ask: mark, end: null };
    offer ??= mark;
  }
  return { ask: offer, end: null };
}

/**
 * What a thread still asks the person in plain words, or null. While the agent has yet to hear a message of theirs,
 * or works on it, nothing: it wrote its question before it read that, and may get past it.
 */
export function openPlainAsk(evidence: ThreadEvidence, beside?: MessageMark[], agentTurn = false): MessageMark | null {
  const unheard = evidence.marks.some((m) => m.human && m.runId && GOES_ON.has(evidence.runStatus?.(m)));
  return unheard ? null : searchPlain(evidence, agentTurn, beside).ask;
}

/** The latest finished closing block, whatever it says. */
export function latestClosing(evidence: ThreadEvidence): MessageMark | null {
  for (let i = evidence.marks.length - 1; i >= 0; i--) {
    const mark = evidence.marks[i];
    if (!mark.streaming && mark.closing) return mark;
  }
  return null;
}

/** Whether one time is after another. T3 writes them all in one form, and then the texts say it without being read as times, which is slow. */
const isAfter = (one: string, other: string) => (one.length === other.length && one.endsWith('Z') && other.endsWith('Z') ? one > other : time(one) > time(other));

/** What the agent wrote last, by when it began each message: T3 can touch an old one again. Every news of a machine asks it of every thread. */
export function lastSaid(marks: readonly MessageMark[]): MessageMark | null {
  let last: MessageMark | null = null;
  for (const mark of marks) if (mark.agent && !mark.streaming && mark.length && !(last && isAfter(last.writtenAt, mark.writtenAt))) last = mark;
  return last;
}
/** Whether a message ends with DONE, asks the person for nothing, and says nothing that could still be open. */
export const saysDone = ({ closing, asksBeside }: MessageMark): boolean => isDone(closing) && !asksBeside;

/**
 * The people's messages that T3's order lists before an ask and that were written the same moment as
 * it. Each answered something earlier, never this ask, even when it reached this inbox after the ask.
 * `marks` is a full read in T3's order, before any were dropped to the size limit.
 */
export function sameMomentBefore(marks: readonly MessageMark[], askId: string): Set<string> {
  const index = marks.findIndex((m) => m.id === askId);
  if (index < 0) return new Set();
  const { at } = marks[index];
  return new Set(marks.slice(0, index).filter((m) => m.human && m.at === at).map((m) => m.id));
}

/**
 * A person's message that a full read lists after the message a closed ask's answer was weighed
 * against, and that was written strictly later than it. Such a message makes an answer of that
 * message's own moment final. `marks` is the read in T3's order, before any were dropped to the size
 * limit. A run's placeholder is weighed against its report, so without the report nothing is found.
 * Nor is anything found in a read that holds that message still streaming, or holds a copy of it
 * older than the one stored: the ask's own message, or for a placeholder, the report its answer
 * recorded. T3 sent that read before the message was finished, so a person's message it lists after
 * the copy may have come before it.
 */
export function laterHuman(marks: readonly MessageMark[],
  ask: Pick<StoredAsk, 'askId' | 'askAt'> & { closure?: Closure | null }): MessageMark | null {
  const anchor = anchorOf(ask);
  const index = anchor ? marks.findIndex((m) => m.id === anchor) : -1;
  if (index < 0 && isPlaceholder(ask)) return null;
  const own = index >= 0 ? marks[index] : null;
  const finished = time(isPlaceholder(ask) ? ask.closure?.reportAt : ask.askAt);
  if (own && (own.streaming || own.at < finished)) return null;
  const from = own ? own.at : time(ask.askAt);
  return marks.slice(index + 1).find((m) => m.human && m.at > from) ?? null;
}

// ---- Runs ----

/** What a failed-run ask says of its run. */
type RunOf = Pick<AskContent, 'runId' | 'runStartedAt' | 'runEndedAt'>;
/** A run as T3 lists it, by its ID and the time it started. */
export interface RunStart { id: string; startedAt?: string | null }
/** A run as T3's thread projection lists it. */
export interface RunMark extends RunStart { status: string; userMessageId?: string | null; completedAt?: string | null; queueHeld?: boolean | null }
/** T3 holds back what waits when a run fails. It starts only with a person's next message, so until then nothing is under way. */
export const isHeld = ({ status, queueHeld }: Pick<RunMark, 'status' | 'queueHeld'>) => status === 'queued' && Boolean(queueHeld);
/** A run as an ask knows it: T3's ID for it, when it started, or both. */
export interface RunRef { id: string | null; startedAt: string | null }

/** The run a stored failed-run ask is about, from what was stored with it. Its own ID is never read for one. */
export function failedRunOf(ask: { content?: RunOf }): RunRef {
  return { id: ask.content?.runId || null, startedAt: ask.content?.runStartedAt || null };
}

const sameTime = (a: string | null | undefined, b: string | null | undefined) => Number.isFinite(time(a)) && time(a) === time(b);

/** Fills in, from a list of T3's runs, the half of a run an ask does not know: its start from its ID, or its ID from its start. */
export function resolveRun(run: RunRef, runs: Iterable<RunStart>): RunRef {
  if (run.id && run.startedAt) return run;
  for (const listed of runs) {
    if (run.id && listed.id === run.id && listed.startedAt) return { id: run.id, startedAt: listed.startedAt };
    if (!run.id && run.startedAt && sameTime(listed.startedAt, run.startedAt)) return { id: listed.id, startedAt: run.startedAt };
  }
  return run;
}

/** Whether two runs an ask knows are one: by T3's ID when both have it, or else by when they started. */
function sameRun(a: RunRef, b: RunRef): boolean {
  return a.id && b.id ? a.id === b.id : sameTime(a.startedAt, b.startedAt);
}

/**
 * Whether a closing block was written on a run: both name the run, or else it was written since the
 * run started. A run known by its ID alone holds only a block that names it, since nothing shows
 * when it started. With neither known, any block is, as for a thread list that names no run.
 */
export function onRun(mark: Pick<MessageMark, 'runId' | 'at'>, run: RunRef): boolean {
  if (mark.runId && run.id) return mark.runId === run.id;
  if (run.startedAt) return mark.at >= time(run.startedAt);
  return !run.id;
}

/**
 * Whether a reply that answered one failed-run ask also answers another open one on the thread. When
 * T3 names the answered ask's run by its ID, the other is on that run: both name it, or the other is a
 * report on no known run written since that run started. When T3 names it no run, the other has no run
 * ID from T3 either and was filed for no later moment: an ask for a run T3 names, or a later one, may be
 * a newer failure. A start alone names no run here, since a newer failure can be filed under the start
 * of the run before it while the thread list still names that one. It only rules out an ask on another
 * start, or a report written before it.
 */
export function replyCovers(answered: Pick<StoredAsk, 'askId' | 'askAt'> & { content?: RunOf },
  other: Pick<StoredAsk, 'askId' | 'askAt'> & { content?: RunOf }, runs: Iterable<RunStart> = []): boolean {
  const list = [...runs];
  const a = resolveRun(failedRunOf(answered), list);
  const b = resolveRun(failedRunOf(other), list);
  const named = (run: RunRef) => Boolean(run.id);
  if (named(a)) {
    if (b.id || b.startedAt) return sameRun(a, b);
    return !isPlaceholder(other) && time(other.askAt) >= time(a.startedAt);
  }
  if (named(b) || time(other.askAt) > time(answered.askAt)) return false;
  if (!a.startedAt) return true;
  return b.startedAt ? sameRun(a, b) : !isPlaceholder(other) && time(other.askAt) >= time(a.startedAt);
}

/**
 * Whether two failed-run asks are about one failure: the same FAILED report, or, when either names
 * none, the same run. A report names itself, and a run's placeholder the report its answer recorded.
 * Two different reports are two failures, whatever run the thread list gave them.
 */
export function sameFailure(a: Pick<StoredAsk, 'askId'> & { closure?: Closure | null; content?: RunOf },
  b: Pick<StoredAsk, 'askId'> & { closure?: Closure | null; content?: RunOf }, runs: Iterable<RunStart> = []): boolean {
  const reportA = anchorOf(a);
  const reportB = anchorOf(b);
  return reportA && reportB ? reportA === reportB : onOneRun(a, b, runs);
}

/** Whether two asks are known to come from one run of their thread. */
export function onOneRun(a: { content?: RunOf }, b: { content?: RunOf }, runs: Iterable<RunStart> = []): boolean {
  const list = [...runs];
  return sameRun(resolveRun(failedRunOf(a), list), resolveRun(failedRunOf(b), list));
}

/**
 * Where the agent's latest FAILED report on a run sits among the marks, or -1. A report is on the run
 * when both name it, or else when it was written since the run started, as `onRun` decides.
 */
function reportOnRun(evidence: ThreadEvidence, run: RunRef): number {
  return evidence.marks.findLastIndex((m) => !m.streaming && m.closing?.state === 'FAILED' && onRun(m, run));
}

// ---- Closures ----

/** Why an ask closed, with how, as far as the messages show. */
export type Closed = Closure & { note: string };
/** Nothing of it is left: the agent got past it, or a person went back to before it. */
export const OVER: Closed = { note: 'superseded_in_t3' };
/** The agent asked something after it, which took its place. */
export const REPLACED: Closed = { note: ASKED_AGAIN };
export type Closable = Pick<StoredAsk, 'kind' | 'askId' | 'askAt'> & {
  kind: Exclude<AskKind, 'request'>; content?: RunOf & Partial<Pick<AskContent, 'items' | 'body' | 'cardKind' | 'writtenAt' | 'offer' | 'agentTurn'>>;
  closure?: Closure | null; reopenedAt?: string | null;
};

/**
 * Why a stored ask that is no request of T3's own is closed, and how, or null while nothing shows that it
 * was dealt with. `stillFailed` is what T3 last reported for a failed run, and `runs` T3's run list,
 * which says when a run an ask names only by its ID started, or which run started when it says.
 * A run's placeholder that closed already passes its closure: a read holding a copy of the report its
 * answer recorded, older than the one recorded, finds no answer after that copy, as for `laterHuman`,
 * and never moves back the time recorded for when the report was finished. Nor does any read find an
 * answer written before that time, whatever time the thread list gave the placeholder.
 * One whose card a person opened again closes only with what a person did in T3 after that: they wrote, or
 * went back to before it. What an agent asked in passing has rules of its own.
 */
export function closureOf(ask: Closable, evidence: ThreadEvidence, stillFailed = true, runs: Iterable<RunStart> = [], onlyAnswers = false): Closed | null {
  if (isInPassing(ask)) return closureInPassing(ask, evidence);
  const { marks } = evidence;
  const humanAt = wroteAt(evidence) ?? -Infinity;
  const undone = isUndone(evidence, ask.content?.writtenAt ?? ask.askAt);
  if (ask.reopenedAt) {
    const since = time(ask.reopenedAt);
    const by = marks.find((m) => m.human && m.at > since);
    if (by) return { note: 'answered_in_t3', answered: true, by: by.id };
    return undone && evidence.undone.until > since ? OVER : null;
  }
  const index = marks.findIndex((m) => m.id === ask.askId);
  const own = index >= 0 ? marks[index] : null;
  // A placeholder filed before its run's report was finished is weighed from when that report was
  // finished, once its answer recorded it: a person's message written earlier answered something else.
  // An ask that an earlier version filed with the time of its run's end is weighed from when it was finished.
  // A failure is as old as the end of its run. What a person wrote before that dealt with the report at most, and T3
  // may still hold it.
  const endedAt = ask.kind === 'failed' ? time(ask.content?.runEndedAt) : -Infinity;
  const askAt = ask.kind === 'failed' ? Math.max(time(ask.askAt), endedAt, isPlaceholder(ask) ? time(ask.closure?.reportAt) : -Infinity)
    : Math.min(time(ask.askAt), own && !own.streaming ? own.at : Infinity);
  // A person's message answers the ask when written after it, or at the same moment and listed after
  // it, in T3's order. One written before it answers an earlier ask, never this one, wherever it sits.
  const answers = (mark: MessageMark, at: number) =>
    mark.human && (mark.at > askAt || (mark.at === askAt && index >= 0 && at > index));
  // A message of the anchor's own moment listed after it is all there is of an answer only while
  // nothing shows a person wrote strictly later.
  const wroteAfter = (from: number) => humanAt > from || marks.some((m) => m.human && m.at > from);
  const answered = (mark: MessageMark | null, anchorAt: number, report: string | null, reportAt: string | null = null): Closed => ({
    note: 'answered_in_t3', answered: true, by: mark?.id ?? null, ...(mark ? {} : { wroteAt: new Date(Math.max(humanAt, evidence.formAt)).toISOString() }),
    tie: Boolean(mark && mark.at === anchorAt && !wroteAfter(anchorAt)), report, reportAt: report ? reportAt : null,
  });
  if (ask.kind === 'failed') {
    if (!stillFailed) return { note: RECOVERED };
    // A placeholder stands for a failure without a report, timed by when T3 says the run ended. When T3
    // does not say, it is the thread's last change, which can be the answer itself. The agent's own
    // report on the run marks the failure instead.
    const reportAt = isPlaceholder(ask) ? reportOnRun(evidence, resolveRun(failedRunOf(ask), runs)) : index;
    const report = reportAt >= 0 ? marks[reportAt] : null;
    const reportId = isPlaceholder(ask) ? report?.id ?? null : ask.askId;
    // A read holding a copy of the recorded report older than the one recorded was sent before that
    // report was finished, so a person's message it lists after the copy may have come before it.
    const stale = Boolean(isPlaceholder(ask) && report && report.id === ask.closure?.report && report.at < time(ask.closure.reportAt));
    // When that report was finished: as this read holds it, or as recorded when the read's copy is older,
    // or for the report's own ask, when it was filed.
    const finished = isPlaceholder(ask) ? (stale ? ask.closure?.reportAt : report?.finishedAt) ?? null : ask.askAt;
    const first = marks.findIndex(answers);
    if (first >= 0) return answered(marks[first], askAt, reportId, finished);
    if (humanAt > askAt) return answered(null, askAt, reportId, finished);
    if (!isPlaceholder(ask) || !report || stale) return null;
    // A person's message written after the report, or at the same moment and listed after it, answers the run,
    // unless the run had not ended yet.
    const after = marks.slice(reportAt + 1).find((m) => m.human && m.at >= endedAt) ?? null;
    if (after || (humanAt > report.at && humanAt >= endedAt)) return answered(after, report.at, report.id, report.finishedAt);
    return null;
  }
  if (ask.kind === 'plain') {
    const answer = marks.find(answers);
    if (answer) return answered(answer, askAt, null);
    if (Math.max(humanAt, evidence.formAt) > askAt) return answered(null, askAt, null);
    // For a question already replaced, only a later answer can make that closure final.
    if (onlyAnswers) return null;
    const began = time(own?.writtenAt ?? ask.content?.writtenAt ?? ask.askAt);
    const isLater = (mark: MessageMark) => time(mark.writtenAt) > began ||
      (time(mark.writtenAt) === began && index >= 0 && marks.indexOf(mark) > index);
    const { ask: newest, end } = searchPlain(evidence, ask.content?.agentTurn);
    // One that a report said still waits gives way only to the same question.
    const stays = newest && evidence.plainKinds?.get(ask.askId) === 'reminded' && !asksSame({ body: newest.text ?? '' }, { body: ask.content?.body ?? '' });
    // It closes with what dealt with every question before it, with a newer one, which an offer is not, or with the
    // DONE of its own run.
    const isDealtWith = (end && !end.human && isLater(end)) || (newest && !stays && isLater(newest) && (!newest.plain?.offer || ask.content?.offer)) ||
      marks.some((mark, at) => !mark.streaming && mark.closing && isLater(mark) && dealsWithPlain(mark.closing) && settles(evidence, ask, at));
    // Or the agent changed the message into something else, or the person went back to before it.
    const isGone = own ? !own.streaming && !own.plain && !own.unread : undone;
    return isDealtWith || isGone ? OVER : null;
  }
  if (own) {
    // The ask message itself was edited into something else. One that cannot be read now does not show that.
    if (!own.streaming && !own.unread && !asksForSomething(own.closing)) return OVER;
    for (let at = index + 1; at < marks.length; at++) {
      const later = marks[at];
      if (answers(later, at)) return answered(later, askAt, null);
      const how = !later.streaming && later.closing ? settledBy(evidence, ask, at) : null;
      if (how) return how;
    }
  } else {
    // That the ask is not among the messages shows nothing: T3 leaves some out of a read, and only so many are kept.
    for (const [at, mark] of marks.entries()) {
      if (mark.human && mark.at > askAt) return answered(mark, askAt, null);
      const how = !mark.streaming && mark.closing && mark.at >= askAt ? settledBy(evidence, ask, at) : null;
      if (how) return how;
    }
    if (undone) return OVER;
  }
  return humanAt > askAt ? answered(null, askAt, null) : null;
}

/** Why a stored ask that is no request of T3's own is closed, or null while nothing shows that it was dealt with. */
export function closedBy(ask: Closable, evidence: ThreadEvidence, stillFailed = true): string | null {
  return closureOf(ask, evidence, stillFailed)?.note ?? null;
}

/**
 * Whether T3's runs show that a failed run is no longer the thread's latest word: it recovered, or a
 * newer run started or was queued after it. What T3 holds back since the failure is no such run. A run
 * the ask knows only by when it started is found in the list by that time. Without a run list nothing
 * is known, and the ask stands.
 */
export function runMovedOn(all: readonly RunMark[], run: RunRef): boolean {
  const runs = all.filter((listed) => !isHeld(listed));
  if (!runs.length) return false;
  // A run that has not started yet is the newest one.
  const start = (listed: RunMark) => (listed.startedAt ? time(listed.startedAt) : Infinity);
  const latest = runs.reduce((a, b) => (start(b) >= start(a) ? b : a));
  if (latest.status !== 'failed') return true;
  const { id, startedAt } = resolveRun(run, runs);
  if (id) return latest.id !== id;
  return startedAt !== null && !sameTime(latest.startedAt, startedAt);
}

/** The thread went on so far after an ask that nothing T3 sends shows whether a person answered it. */
export const OUT_OF_SIGHT = 'out_of_sight';
/** It went on so far that nothing shows whether the agent has asked something else since. */
export const MAYBE_ASKED_SINCE = 'maybe_asked_since';
/** The message with the ask says something else than what a person read. */
export const REWORDED = 'reworded_in_t3';

/**
 * Why an ask takes no answer, by messages read from T3 just now, or null while the thread still waits on it.
 * An answer goes out only then. Every message T3 sent counts, however many followed the ask, and `runs`, the
 * run list of the same read, says when the ask's run started.
 *
 * An ask older than the messages of the read takes no `bare` answer, one that does not say itself what it is
 * for: a yes would go to whatever the agent waits for by now. Nor does one with a message after it that cannot be
 * read, since that may ask something else. For other answers it still stands when the last
 * message the agent was sent came before it. When another agent sent that one, only T3's list says whether a
 * person wrote since, and only once it is as new as that message: `known` is what this inbox holds of the
 * thread. `asides` are our own messages there that answered nothing. `stays`: the person moved it to another day, and
 * nothing has taken its place since.
 *
 * What an agent asked in passing is soon older than that, because the agent works on. Each answer to it says what
 * it is for, so it goes out. A `bare` one does as long as this inbox holds all that was said since the ask.
 */
export function closedIn(ask: Pick<StoredAsk, 'kind' | 'askId' | 'askAt'> & { content?: Partial<AskContent>; reopenedAt?: string | null }, messages: readonly Message[],
  runs: readonly RunMark[] = [], known: ThreadEvidence = emptyEvidence(), asides: readonly Aside[] = [], bare = false, stays = false): string | null {
  // A question or an approval of T3's own is answered in T3.
  if (ask.kind === 'request') return NOT_PENDING;
  const evidence: ThreadEvidence = { ...emptyEvidence(known.threadId), ending: known.ending, plainSince: known.plainSince, doneRuleFrom: known.doneRuleFrom,
    agentSince: known.agentSince, plainKinds: known.plainKinds, waitingPlain: known.waitingPlain, begunBy: known.begunBy,
    sent: known.sent, runStatus: ({ runId }) => runs.find((run) => run.id === runId)?.status };
  const { marks } = noteRead(evidence, { messages, runs }, Infinity);
  const copies = copiesIn(evidence.marks, evidence.doneRuleFrom);
  const closed = stays ? null : closureOf({ ...ask, kind: ask.kind }, withAsides(withoutCopies(evidence), asides), true, runs);
  if (closed) return closed.note;
  const own = evidence.marks.find((m) => m.id === ask.askId);
  if (own) {
    if (ask.content?.body !== undefined && own.text !== ask.content.body) return REWORDED;
    return bare && evidence.marks.slice(evidence.marks.indexOf(own) + 1).some((m) => m.unread) ? MAYBE_ASKED_SINCE : null;
  }
  if (ask.kind === 'failed') return null;
  if (isInPassing(ask)) {
    const holdsAll = known.marks.some((m) => m.id === ask.askId && !(known.gap && m.at <= known.gap.at));
    return bare && !holdsAll ? MAYBE_ASKED_SINCE : null;
  }
  if (bare) return MAYBE_ASKED_SINCE;
  // One that waits for its run stands last in the list, however old it is.
  const last = marks.filter((m) => m.sent && !copies.has(m.id)).sort((a, b) => time(a.writtenAt) - time(b.writtenAt)).at(-1);
  if (!last) return OUT_OF_SIGHT;
  if (last.human) return null;
  if (known.listedAt < time(last.writtenAt)) return OUT_OF_SIGHT;
  const since = Math.max(time(ask.askAt), time(ask.reopenedAt));
  const wrote = known.humanAt > since ? wroteAt(withAsides(known, asides)) : known.humanAt;
  if (wrote === null || known.humanAt === -Infinity) return OUT_OF_SIGHT;
  return wrote > since ? 'answered_in_t3' : null;
}
