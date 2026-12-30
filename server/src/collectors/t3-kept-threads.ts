import { CUT_MARK } from '@dusk/shared/long-text';
import { asOne, type Row } from './t3-joined-reads.js';
import type { DraftBlock } from './t3.js';
import { DRAFT_START } from './thread-drafts.js';

/** Everything is read again after this long, for what no event would say. */
export const T3_READ_ALL_MS = 60 * 60_000;
/** So many looks in a row may get the list of threads without what is new in them. After that it is not asked for before everything is read again. */
const NEWS_FAILURES = 3;
/** The messages of a thread that are read first, and the most that are read of a long one. */
export const THREAD_MSG_WINDOW_SIZE = 60;
export const THREAD_DEEP_MSG_CEILING = 500;

export interface RawMsgRow {
  message_id: string;
  thread_id: string;
  role: string;
  created_by: string | null;
  created_at: string;
  text: string | null;
}

export interface RawCollectedMsgRow extends RawMsgRow {
  run_started_at?: string | null;
  run_id?: string | null;
  is_streaming?: number;
  msg_started_at?: string | null;
  msg_queue_position?: number | string | null;
  msg_input_intent?: string | null;
  msg_status?: string | null;
  msg_deleted_at?: string | null;
  msg_cancelled_at?: string | null;
  msg_canceled_at?: string | null;
  /** When an agent's message was finished, or when a person changed one of theirs that waited in T3's queue. */
  msg_updated_at?: string | null;
  /** Set on words that no agent has: they wait in T3's queue, or T3 took them back before one began on them. */
  reach?: 'waits' | 'never';
  /** How many characters an agent's message has from its first draft on, when `text` is only a part of it. */
  drafts_length?: number | null;
  drafts?: readonly DraftBlock[];
}
export const MESSAGE_COLUMNS = [
  'message_id', 'thread_id', 'role', 'created_by', 'created_at', 'run_id', 'is_streaming', 'msg_started_at', 'msg_queue_position',
  'msg_input_intent', 'msg_status', 'msg_deleted_at', 'msg_cancelled_at', 'msg_canceled_at', 'msg_updated_at', 'drafts_length', 'text',
] as const satisfies readonly (keyof RawCollectedMsgRow)[];
/** These columns, from T3's table of messages under the name `m`. */
export const MESSAGE_CELLS = `
          m.message_id,
          m.thread_id,
          m.role,
          json_extract(m.payload_json, '$.createdBy') AS created_by,
          m.created_at,
          json_extract(m.payload_json, '$.runId') AS run_id,
          COALESCE(json_extract(m.payload_json, '$.streaming'), 0) AS is_streaming,
          json_extract(m.payload_json, '$.startedAt') AS msg_started_at,
          json_extract(m.payload_json, '$.queuePosition') AS msg_queue_position,
          json_extract(m.payload_json, '$.inputIntent') AS msg_input_intent,
          json_extract(m.payload_json, '$.status') AS msg_status,
          json_extract(m.payload_json, '$.deletedAt') AS msg_deleted_at,
          json_extract(m.payload_json, '$.cancelledAt') AS msg_cancelled_at,
          json_extract(m.payload_json, '$.canceledAt') AS msg_canceled_at,
          json_extract(m.payload_json, '$.updatedAt') AS msg_updated_at,
          CASE
            WHEN m.role = 'assistant' AND length(COALESCE(json_extract(m.payload_json, '$.text'), '')) > 24000
              AND instr(json_extract(m.payload_json, '$.text'), '${DRAFT_START}') > 0
            THEN length(json_extract(m.payload_json, '$.text')) - instr(json_extract(m.payload_json, '$.text'), '${DRAFT_START}') + 1
          END AS drafts_length,
          CASE
            WHEN length(COALESCE(json_extract(m.payload_json, '$.text'), '')) > 24000
            THEN substr(json_extract(m.payload_json, '$.text'), 1, 10000) || char(10) || '${CUT_MARK}' || char(10) || substr(json_extract(m.payload_json, '$.text'), -13500)
            ELSE COALESCE(json_extract(m.payload_json, '$.text'), '')
          END AS text`;

export interface RawRunMetaRow {
  run_id: string;
  thread_id: string;
  status: string;
  requested_at: string;
  completed_at: string | null;
  provider: string | null;
  user_message_id: string | null;
  started_at: string | null;
  work_started_at: string | null;
  payload_completed_at: string | null;
  queue_position: number | string | null;
  queue_held: number | boolean | null;
  /** Where T3 keeps it, which keeps masked runs apart. */
  place?: number;
}
export const RUN_COLUMNS = [
  'run_id', 'thread_id', 'status', 'requested_at', 'completed_at', 'provider', 'user_message_id', 'started_at', 'work_started_at',
  'payload_completed_at', 'queue_position', 'queue_held', 'place',
] as const satisfies readonly (keyof RawRunMetaRow)[];
export const RUN_CELLS = `
        run_id,
        thread_id,
        status,
        requested_at,
        completed_at,
        provider,
        json_extract(payload_json, '$.userMessageId') AS user_message_id,
        json_extract(payload_json, '$.startedAt') AS started_at,
        json_extract(payload_json, '$.workStartedAt') AS work_started_at,
        json_extract(payload_json, '$.completedAt') AS payload_completed_at,
        json_extract(payload_json, '$.queuePosition') AS queue_position,
        json_extract(payload_json, '$.queueHeld') AS queue_held,
        rowid AS place`;

export interface RawTurnItemMetaRow {
  turn_item_id: string;
  thread_id?: string | null;
  type: string;
  status: string;
  updated_at: string;
  run_id: string | null;
  turn_id: string | null;
  message_id: string | null;
  input_intent: string | null;
  started_at: string | null;
  completed_at: string | null;
  queue_position: number | string | null;
  promoted_to_steer: number | boolean | null;
  promoted_to_steering: number | boolean | null;
  /** Where T3 keeps it, which decides between two steps of one message. */
  place?: number;
}
export const STEP_COLUMNS = [
  'turn_item_id', 'thread_id', 'type', 'status', 'updated_at', 'run_id', 'turn_id', 'message_id', 'input_intent', 'started_at',
  'completed_at', 'queue_position', 'promoted_to_steer', 'promoted_to_steering', 'place',
] as const satisfies readonly (keyof RawTurnItemMetaRow)[];
export const STEP_CELLS = `
        turn_item_id,
        thread_id,
        type,
        status,
        updated_at,
        json_extract(payload_json, '$.runId') AS run_id,
        json_extract(payload_json, '$.turnId') AS turn_id,
        json_extract(payload_json, '$.messageId') AS message_id,
        json_extract(payload_json, '$.inputIntent') AS input_intent,
        json_extract(payload_json, '$.startedAt') AS started_at,
        json_extract(payload_json, '$.completedAt') AS completed_at,
        json_extract(payload_json, '$.queuePosition') AS queue_position,
        json_extract(payload_json, '$.promotedToSteer') AS promoted_to_steer,
        json_extract(payload_json, '$.promotedToSteering') AS promoted_to_steering,
        rowid AS place`;

/** What T3 has of a thread, from which the messages that count are found. */
export interface ThreadRows {
  /** The newest messages, oldest first, with no gap between them. */
  messages: RawCollectedMsgRow[];
  steps: Map<string, RawTurnItemMetaRow>;
  runs: Map<string, RawRunMetaRow>;
  /** The messages of which T3 has no other step than these. */
  stepsKnown: Set<string>;
  /** The messages of which T3 has no other run than these, and the runs that were looked up, also where T3 had none. */
  runsKnown: Set<string>;
  /** Whether T3 keeps steps of this thread, and whether an agent's messages are among them. */
  hasSteps: boolean;
  hasAssistantSteps: boolean;
}
export const threadRows = (messages: RawCollectedMsgRow[]): ThreadRows =>
  ({ messages: messages.map((message) => ({ ...message })), steps: new Map(), runs: new Map(), stepsKnown: new Set(), runsKnown: new Set(), hasSteps: false, hasAssistantSteps: false });

/** The reader prints the same words for every ID that looks like a key to it. */
export const isMasked = (id: unknown): boolean => typeof id === 'string' && id.includes('[masked:');
export function addStep(rows: ThreadRows, step: RawTurnItemMetaRow): void {
  rows.steps.set(isMasked(step.turn_item_id) ? String(step.place) : step.turn_item_id, step);
  if (step.type === 'assistant_message') rows.hasAssistantSteps = true;
}
export function addRun(rows: ThreadRows, run: RawRunMetaRow): void {
  rows.runs.set(isMasked(run.run_id) ? String(run.place) : run.run_id, run);
}

/** What the list of threads says of a thread, which its rows have to fit. */
export interface ListedThread {
  thread_id: string;
  updated_at: string;
  msg_count: number;
  /** The number of the newest event T3 recorded for the thread. Null on a T3 without its event log. */
  last_event?: number | null;
}

export interface KeptThread {
  /** The thread's number and whatever else decides which rows are read, and which of them count. */
  key: string;
  listed: ListedThread;
  rows: ThreadRows;
  /** The messages that count (still including set-apart user messages carrying `reach`). */
  counted: RawCollectedMsgRow[];
  /** How many of the thread's messages were read to find them. */
  scanned: number;
  /** The messages that T3 says are no part of the thread any more. */
  gone: ReadonlySet<string>;
}

/**
 * The messages of each thread, kept until T3 writes to that thread again, and brought up to date from
 * what it wrote. T3 records every change of a thread as an event with a number that only grows, and
 * writes its messages, steps and runs from it in the same transaction. The same last number therefore
 * means the same rows.
 *
 * Reading every listed thread again takes the history reader about ten seconds of processor time.
 * In a day with agents at work, a few threads change between two reads.
 */
export class KeptThreads {
  private profile: string | null = null;
  /** No row is older than this. */
  since = -Infinity;
  /** T3's number up to which the kept rows hold everything it wrote to these threads. */
  through = 0;
  /** Only ever replaced as a whole. */
  threads: ReadonlyMap<string, KeptThread> = new Map();
  private failures = 0;

  /**
   * Starts over after an hour, or when the reader, the database file, the T3 profile or T3's own tables
   * are others, and says so. `at` is when the reads began that this pass goes by. For a pass that
   * reuses the answers of an earlier one that is when the earlier one began, so in a quiet hour no
   * thread grows too old between two passes and is read alone.
   */
  startOver(profile: string | null, at: number): boolean {
    if (profile === this.profile && at - this.since < T3_READ_ALL_MS) return false;
    this.profile = profile;
    this.since = at;
    this.threads = new Map();
    this.failures = 0;
    return true;
  }

  /** Whether a pass whose reads begin at `at` asks T3 what it wrote since the last one. */
  asksForNews(at: number): boolean {
    return this.threads.size > 0 && Number.isFinite(this.through) && at - this.since < T3_READ_ALL_MS && this.failures < NEWS_FAILURES;
  }

  /** The list of threads came, and what is new in them came with it or did not. */
  gotNews(news: boolean): void {
    this.failures = news ? 0 : this.failures + 1;
    if (this.failures === NEWS_FAILURES) console.warn('[t3] T3 cannot say what it wrote since the last look. Threads that changed are read whole for up to an hour.');
  }

  keep(through: number, threads: ReadonlyMap<string, KeptThread>): void {
    this.through = through;
    this.threads = threads;
  }
}

/** In the order T3 itself puts messages in. */
const byAge = (a: RawCollectedMsgRow, b: RawCollectedMsgRow): number => {
  if (a.created_at !== b.created_at) return a.created_at < b.created_at ? -1 : 1;
  if (a.message_id !== b.message_id) return a.message_id < b.message_id ? -1 : 1;
  return 0;
};
export const sortCollectedMsgsAsc = (rows: RawCollectedMsgRow[]): RawCollectedMsgRow[] => rows.sort(byAge);

/** What T3 wrote to a thread after its number `since`, up to its number `through`. */
export interface News {
  since: number;
  through: number;
  messages: RawCollectedMsgRow[];
  steps: RawTurnItemMetaRow[];
  runs: RawRunMetaRow[];
}

/** The events that name a message, a step or a run, by the ID in their payload. */
const NAMING_EVENTS = ['message.updated', 'turn-item.updated', 'run.created', 'run.updated'];
/**
 * The events of a thread that change none of its messages, of their steps and of its runs, or only what
 * is not read here. A thread with an event of any other kind is read whole.
 */
const OTHER_EVENTS = [
  ...['created', 'deleted', 'archived', 'unarchived', 'settled', 'unsettled', 'auto-settle-set', 'snoozed', 'unsnoozed', 'pinned', 'unpinned',
    'pin-reordered', 'active-reordered', 'visited', 'visit-recorded', 'marked-unread', 'metadata-updated', 'tags-updated', 'tool-overrides-updated',
    'pull-request-synced', 'pull-request-link-updated', 'issue-synced', 'runtime-mode-updated', 'interaction-mode-updated',
    'model-selection-updated', 'provider-switched', 'guest-share-updated'].map((kind) => `thread.${kind}`),
  'run.background-work-cancelled', 'run.output-submitted', 'run-attempt.created', 'run-attempt.updated', 'node.updated', 'subagent.updated',
  'provider-session.attached', 'provider-session.updated', 'provider-session.detached', 'provider-thread.updated', 'provider-turn.updated',
  'runtime-request.updated', 'plan.updated', 'checkpoint-scope.created', 'checkpoint.captured',
  'context-handoff.updated', 'context-transfer.created', 'context-transfer.updated',
];
const list = (values: readonly string[]) => values.map((value) => `'${value.replace(/'/g, "''")}'`).join(', ');

/**
 * Asks T3 what it wrote to these threads after its number `since`, in one question, so all of it is from
 * one moment. T3's events name the rows, and the rows come as they are now. T3 also trims its log, and
 * `trimmed` is the number up to which it did.
 */
export function newsQuestion(since: number, threadIds: readonly string[]) {
  const changed = `WITH changed AS (
      SELECT e.stream_id AS thread_id, e.event_type AS type,
        CASE WHEN e.event_type IN (${list(NAMING_EVENTS)}) THEN COALESCE(json_extract(e.payload_json, '$.id'), '') END AS id
      FROM orchestration_events e
      WHERE e.application_event_version = 2 AND e.aggregate_kind = 'thread' AND e.sequence > ${since} AND e.stream_id IN (${list(threadIds)}))`;
  const named = (...types: string[]) => `(SELECT id FROM changed WHERE type IN (${list(types)}))`;
  const all = asOne([
    { columns: ['through', 'trimmed'], query: `SELECT (SELECT MAX(sequence) FROM orchestration_events) AS through,
        (SELECT last_sequence FROM orchestration_v2_projection_metadata WHERE projection_name = 'event-log-pruned-through') AS trimmed` },
    { columns: ['thread_id'], query: `SELECT DISTINCT thread_id FROM changed WHERE id = '' OR type NOT IN (${list([...NAMING_EVENTS, ...OTHER_EVENTS])})` },
    { columns: MESSAGE_COLUMNS, query: `SELECT ${MESSAGE_CELLS} FROM orchestration_v2_projection_messages m WHERE m.message_id IN ${named('message.updated')}` },
    { columns: STEP_COLUMNS, query: `SELECT ${STEP_CELLS} FROM orchestration_v2_projection_turn_items
        WHERE turn_item_id IN ${named('turn-item.updated')} AND type IN ('user_message', 'assistant_message')` },
    { columns: RUN_COLUMNS, query: `SELECT ${RUN_CELLS} FROM orchestration_v2_projection_runs WHERE run_id IN ${named('run.created', 'run.updated')}` },
  ]);
  return { ...all, query: `${changed}\n${all.query}` };
}

/** The answer by thread. A thread that is missing in it has to be read whole. */
export function newsByThread(rows: readonly Row[], { answers }: ReturnType<typeof newsQuestion>, since: number, threadIds: readonly string[]): Map<string, News> {
  const [[log], unknown, messages, steps, runs] = answers(rows) ?? [[]];
  const news = new Map<string, News>();
  if (typeof log?.through !== 'number' || Number(log.trimmed ?? 0) > since) return news;
  for (const id of threadIds) news.set(id, { since, through: log.through, messages: [], steps: [], runs: [] });
  for (const { thread_id } of unknown) news.delete(String(thread_id));
  for (const row of messages as unknown as RawCollectedMsgRow[]) {
    if (typeof row?.thread_id === 'string') news.get(row.thread_id)?.messages.push(row);
  }
  for (const row of steps as unknown as RawTurnItemMetaRow[]) {
    if (typeof row?.thread_id === 'string') news.get(row.thread_id)?.steps.push(row);
  }
  for (const row of runs as unknown as RawRunMetaRow[]) {
    if (typeof row?.thread_id === 'string') news.get(row.thread_id)?.runs.push(row);
  }
  return news;
}

/** The rows of a thread as new as the list, from the kept ones and what T3 wrote since. Null when it has to be read whole. */
export function broughtUpToDate({ listed, rows }: KeptThread, thread: ListedThread, news: News | undefined): ThreadRows | null {
  const now: ThreadRows = {
    ...rows,
    messages: rows.messages.map((message) => ({ ...message })),
    steps: new Map(rows.steps),
    runs: new Map(rows.runs),
    stepsKnown: new Set(rows.stepsKnown),
    runsKnown: new Set(rows.runsKnown),
  };
  if (thread.last_event === listed.last_event) {
    return thread.updated_at === listed.updated_at && thread.msg_count === listed.msg_count ? now : null;
  }
  if (!news || !rows.hasSteps || !(Number(thread.last_event) > news.since && Number(thread.last_event) <= news.through)) return null;
  if (
    news.messages.some((message) => typeof message.message_id !== 'string' || typeof message.created_at !== 'string') ||
    news.steps.some((step) => typeof step.turn_item_id !== 'string') ||
    news.runs.some((run) => typeof run.run_id !== 'string')
  ) return null;
  const known = new Set(now.messages.map((message) => message.message_id));
  const messages = new Map([...now.messages, ...news.messages].map((message) => [message.message_id, message]));
  if (
    [...messages.keys()].some(isMasked) ||
    [...now.runs.values()].some((run) => isMasked(run.run_id) || isMasked(run.user_message_id)) ||
    news.runs.some((run) => isMasked(run.run_id) || isMasked(run.user_message_id)) ||
    news.steps.some((step) => isMasked(step.message_id) || isMasked(step.run_id) || isMasked(step.turn_id))
  ) return null;
  // One that is older than those that were read says nothing of what lies between.
  const [oldest] = now.messages;
  const inReach = sortCollectedMsgsAsc([...messages.values()]).filter((message) => !oldest || byAge(message, oldest) >= 0);
  const written = new Set(inReach.map((message) => message.message_id).filter((id) => !known.has(id)));
  if (inReach.length !== known.size + written.size || thread.msg_count !== listed.msg_count + written.size) return null;
  now.messages = inReach.slice(-THREAD_DEEP_MSG_CEILING);
  // T3 names every step and run of a message it wrote meanwhile. One from before may have more than it names now.
  for (const step of news.steps) {
    addStep(now, step);
    const message = (typeof step.message_id === 'string' && step.message_id) || step.turn_item_id;
    if (written.has(message)) now.stepsKnown.add(message);
  }
  for (const run of news.runs) {
    addRun(now, run);
    if (typeof run.user_message_id === 'string' && written.has(run.user_message_id)) now.runsKnown.add(run.user_message_id);
  }
  return now;
}
