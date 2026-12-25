import { computeQuestionsHash, normalizeRuntimeQuestions, type RuntimeQuestion } from '@dusk/shared/decisions';
import { approvalLine, approvalVersion, combineApprovalVersion, isT3ApprovalKind, siblingVersion, type Approval } from '@dusk/shared/t3-approvals';
import { readQuestions } from '@dusk/shared/t3-asks';
import { signInLine, type CardSignIn } from '@dusk/shared/t3-sign-ins';
import { isValidThreadId } from '../actions/t3-dispatch.js';
import { classifyWorkspace } from '../config.js';
import type { Store } from '../db.js';
import { lineOf, withoutLongRuns } from '../long-texts.js';
import { approvalNow, howApprovalEnded, linkOfRawItem, resolvedApprovalKind, type KeptApproval } from '../t3-host/approvals.js';
import { NOT_PENDING } from '../t3-host/asks.js';
import { headline, howItEnded, keep, questionOf, signInEnd, told, UNREAD_QUESTION, type KeptQuestion } from '../t3-host/questions.js';
import { withoutCodes } from '../t3-host/sign-ins.js';
import { HostError, NON_ACTION_ITEMS, signInItem, type SignIn } from '../t3-host/types.js';
import type { InboxCard, NeedsOperatorItem, RuntimeConfig } from '../types.js';
import { buildSqlExclusionClauses, cardDeadline, itemDeadline, runT3Sql, SETTLED_THREAD_SQL, TOP_THREAD_SQL, withT3KeptReads } from './t3.js';
import { eligibleThread, restoreThreadLinks, safeRequestUrl } from './t3-sign-in-links.js';

export { unmaskThreadLinksViaCli } from './t3-sign-in-links.js';
export { computeQuestionsHash, normalizeRuntimeQuestions, type RuntimeQuestion };

type CardInput = Omit<InboxCard, 'id' | 'updatedAt'>;
export type RequestType = 'secret_request' | 'user_input_request' | 'approval_request';
type RequestStatus = 'waiting' | 'pending' | 'in_progress';

interface RuntimeRow {
  thread_id: string;
  run_id: string | null;
  thread_title: string;
  default_provider: string | null;
  turn_item_id: string;
  request_id: string | null;
  type: RequestType;
  status: RequestStatus;
  created_at: string;
  label: string | null;
  reason: string | null;
  url: string | null;
  placeholder: string | null;
  fields_json: string | null;
  request_kind: string | null;
  questions_json: string | null;
  /** The whole entry of an approval. Only which words it has is taken from it. */
  approval_json: string | null;
  /** The sibling entry of the same turn with the real command, tool input, or file change. Only its kind and hash are kept. */
  sibling_json: string | null;
}
const REQUEST_COLUMNS = [
  'thread_id', 'run_id', 'thread_title', 'default_provider', 'turn_item_id', 'request_id', 'type', 'status', 'created_at', 'label', 'reason', 'url',
  'placeholder', 'fields_json', 'request_kind', 'questions_json', 'approval_json', 'sibling_json',
] as const satisfies readonly (keyof RuntimeRow)[];

type RuntimeRequest = { turnItemId: string; status: RequestStatus } & (
  | { type: 'secret_request'; label: string }
  | { type: 'user_input_request'; requestId: string; questions: RuntimeQuestion[]; questionsHash: string }
  | { type: 'approval_request'; requestId: string; requestKind: string | null }
);

export type RuntimeCard = CardInput & {
  threadId: string;
  metadata: { t3RuntimeRequest: RuntimeRequest; t3Question?: KeptQuestion; t3Approval?: KeptApproval; t3SignIn?: CardSignIn };
};

export interface RuntimeCollection {
  cards: RuntimeCard[];
  activeRuntimeRequestIds: Set<string>;
  error: string | null;
  /** The reader ran out of time. */
  late?: boolean;
}

/** With this many rows of its own it fits in one start of the reader with the other reads of a pass. */
const PAGE_SIZE = 150;
const REQUEST_TYPES = "('secret_request', 'user_input_request', 'approval_request')";
const ACTIVE_STATES = "('waiting', 'pending', 'in_progress')";
/** Where T3 keeps what was answered to a question. */
const ANSWERS_SQL = "json_extract(i.payload_json, '$.questionAnswer.answers')";
/** How a sign-in stands. The status of its entry is the same for one that was declined and one whose agent was stopped. */
const SECRET_SQL = "json_extract(i.payload_json, '$.secretStatus')";
const NON_ACTION_SQL = `(${[...NON_ACTION_ITEMS].map((kind) => `'${kind}'`).join(', ')})`;
/**
 * The sibling entry of an approval in the same turn, matched inside SQLite before `t3-history` masks high-entropy
 * tool IDs. Uses only columns present on every T3 and test schema (`thread_id`, `turn_item_id`, `type`, `payload_json`).
 */
const SIBLING_SQL = `(
  SELECT s.payload_json
  FROM orchestration_v2_projection_turn_items s
  WHERE s.thread_id = i.thread_id
    AND s.turn_item_id != i.turn_item_id
    AND s.type NOT IN ${NON_ACTION_SQL}
    AND json_extract(i.payload_json, '$.nativeItemRef.nativeId') IS NOT NULL
    AND TRIM(json_extract(i.payload_json, '$.nativeItemRef.nativeId')) != ''
    AND json_extract(s.payload_json, '$.nativeItemRef.nativeId') = json_extract(i.payload_json, '$.nativeItemRef.nativeId')
    AND COALESCE(json_extract(s.payload_json, '$.runId'), '') = COALESCE(json_extract(i.payload_json, '$.runId'), '')
    AND COALESCE(json_extract(s.payload_json, '$.providerTurnId'), '') = COALESCE(json_extract(i.payload_json, '$.providerTurnId'), '')
    AND (json_extract(i.payload_json, '$.nativeItemRef.driver') IS NULL
         OR json_extract(s.payload_json, '$.nativeItemRef.driver') IS NULL
         OR json_extract(s.payload_json, '$.nativeItemRef.driver') = json_extract(i.payload_json, '$.nativeItemRef.driver'))
  ORDER BY COALESCE(json_extract(s.payload_json, '$.ordinal'), 0) DESC, s.turn_item_id DESC
  LIMIT 1
)`;

function text(value: unknown, limit = 4000): string {
  return typeof value === 'string' ? withoutLongRuns(value.trim().slice(0, limit)) : '';
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

function toItem(question: RuntimeQuestion, index: number, createdAt: string): NeedsOperatorItem {
  const context = [
    question.header,
    ...question.options.map(({ label, description }) => description ? `${label} - ${description}` : label),
  ].filter(Boolean).join('\n');
  return {
    itemNumber: index + 1, ask: question.question, context: context || null,
    defaultAction: '', hasDefault: false, reversible: false,
    ...itemDeadline(question.question, null, createdAt),
  };
}

function toCard(config: RuntimeConfig, row: RuntimeRow): RuntimeCard {
  const { thread_id: threadId, thread_title: threadTitle, turn_item_id: turnItemId, type, status } = row;
  const requestId = validItemId(row.request_id) ? row.request_id : turnItemId;
  let request: RuntimeRequest;
  let summary: string;
  let body: string;
  let items: NeedsOperatorItem[] = [];
  let question: KeptQuestion | null = null;
  let approval: KeptApproval | null = null;
  let signIn: SignIn | null = null;
  if (type === 'secret_request') {
    signIn = readSignIn(row);
    request = { turnItemId, type, label: signIn.label, status };
    summary = body = signInLine(signIn);
  } else if (type === 'user_input_request') {
    const questions = normalizeRuntimeQuestions(row.questions_json);
    const questionsHash = computeQuestionsHash(questions);
    request = { turnItemId, requestId, type, questions, questionsHash, status };
    items = questions.map((one, index) => toItem(one, index, row.created_at));
    question = readQuestion(row.questions_json, requestId, turnItemId);
    summary = question ? headline(question.questions) : items[0]?.ask ?? UNREAD_QUESTION;
    body = items.map((item) => [item.ask, item.context].filter(Boolean).join('\n')).join('\n\n') || summary;
  } else {
    // What the agent wrote stays in T3, and the card reads it there when a person looks.
    const requestKind = text(row.request_kind, 200) || null;
    request = { turnItemId, requestId, type, requestKind, status };
    if (isT3ApprovalKind(requestKind)) {
      const said = parsed(row.approval_json);
      const sibling = parsed(row.sibling_json);
      const saidObj = said === null ? null : record(said);
      const siblingObj = sibling === null ? null : record(sibling);
      const driver = (saidObj ? linkOfRawItem({ type: 'approval_request', ...saidObj })?.driver : null) ?? (row.default_provider?.trim() || null);
      const siblingType = typeof siblingObj?.type === 'string' ? siblingObj.type : null;
      const kind = resolvedApprovalKind(requestKind, driver, siblingType);
      const requestVersion = saidObj === null ? null : approvalVersion(requestId, saidObj);
      const version = requestVersion === null ? null : combineApprovalVersion(requestVersion, siblingObj ? siblingVersion(siblingObj) : null);
      const siblingId = validItemId(siblingObj?.id) ? siblingObj.id : null;
      approval = { requestId, itemId: turnItemId, siblingId, kind, requestVersion, version };
    }
    summary = body = approval ? approvalLine(approval.kind) : 'Waits for your approval in T3';
  }

  const decision = type === 'user_input_request';
  const priority = type === 'secret_request' ? 'urgent' : 'high';
  return {
    fingerprint: `t3-request:${turnItemId}`,
    kind: decision ? 'decision' : 'auth_grant',
    workspace: classifyWorkspace(config, threadTitle),
    priority, basePriority: priority, score: { user_input_request: 85, approval_request: 91, secret_request: 116 }[type], status: 'open',
    title: `${threadTitle}: ${lineOf(summary, 300)}`, summary, body,
    recommendedDefault: null,
    ...cardDeadline(items),
    askMessageId: null, reversibleDefault: false, items, threadId, threadTitle,
    threadLink: `t3-thread://v2/${config.t3EnvironmentId}/${threadId}`,
    sourceRef: `t3:${threadId}:request:${turnItemId}`, sender: threadTitle, channel: 'T3 Thread',
    buriedTurns: 0, askCreatedAt: row.created_at, snoozedUntil: null,
    resolvedAt: null, resolutionNote: null, appliedRuleIds: [],
    metadata: { t3RuntimeRequest: request, ...(question ? { t3Question: question } : {}), ...(approval ? { t3Approval: approval } : {}),
      ...(signIn ? { t3SignIn: { id: turnItemId, kind: signIn.kind, label: signIn.label, words: signIn.words } } : {}) },
  };
}

/** What a sign-in asks for, by the rules of the link. What the history reader hides in a link leaves none that leads anywhere. */
function readSignIn({ type, label, reason, url, placeholder, fields_json: fields }: RuntimeRow): SignIn {
  // The card takes its ID from the row. One that the link would not take must not keep all other requests from being read.
  return signInItem.parse({ type, id: 'item', secretStatus: 'pending', label: label ?? '', reason: reason ?? '', placeholder,
    // Fields that cannot be read are not the same as none: then the card says that T3 has more.
    url: url && (safeRequestUrl(url) ?? '[masked:link]'), fields: fields == null ? null : parsed(fields) ?? [] });
}

/** The words of a question for its card, or null when the history reader does not have all of them. */
function readQuestion(json: string | null, requestId: string, turnItemId: string): KeptQuestion | null {
  const raw = parsed(json);
  // The reader can take T3's name of a question for a token. An answer finds its question by the place in the list.
  const questions = readQuestions(Array.isArray(raw) ? raw.map((one, index) => (
    text(record(one).id).includes('[masked:') ? { ...record(one), id: `question-${index + 1}` } : one)) : raw);
  return questions && keep(requestId, turnItemId, questions);
}

const quoted = (value: string) => `'${value.replaceAll("'", "''")}'`;

function parsed(json: string | null): unknown {
  try {
    return json === null ? null : JSON.parse(json);
  } catch {
    return null;
  }
}

export function activeRuntimeRequestIds(cards: readonly RuntimeCard[]): Set<string> {
  return new Set(cards.map((card) => card.metadata.t3RuntimeRequest.turnItemId));
}

/** Gives a sign-in its link again, also where its reason names the link. */
async function restoreRequestLinks(config: RuntimeConfig, rows: RuntimeRow[]): Promise<void> {
  const grouped = new Map<string, RuntimeRow[]>();
  const textsOf = ({ url, reason }: RuntimeRow) => [safeRequestUrl(url) ?? '', reason ?? ''];
  for (const row of rows) {
    if (row.type !== 'secret_request' || !textsOf(row).some((one) => one.includes('[masked:'))) continue;
    const group = grouped.get(row.thread_id) ?? [];
    group.push(row);
    grouped.set(row.thread_id, group);
  }
  const groups = [...grouped.entries()];
  // Bound simultaneous CLI processes, even if many accounts need a fresh sign-in at once.
  for (let i = 0; i < groups.length; i += 3) {
    await Promise.all(groups.slice(i, i + 3).map(async ([threadId, group]) => {
      const texts = await restoreThreadLinks(config, threadId, group.flatMap(textsOf), group.flatMap((row) => [row.run_id, row.run_id]));
      group.forEach((row, index) => {
        row.url = texts[2 * index] || row.url;
        row.reason = texts[2 * index + 1];
      });
    }));
  }
}

/** Every question, approval and sign-in T3 itself waits for a person in, also in a thread that an agent opened. */
export async function collectT3RuntimeRequests(config: RuntimeConfig): Promise<RuntimeCollection> {
  const rows = new Map<string, RuntimeRow>();
  const exclusions = buildSqlExclusionClauses(config, 't.title');
  let previousLastId: string | undefined;
  for (let offset = 0; ; offset += PAGE_SIZE) {
    // Keep the query independent of the normal thread age and message limits.
    // CROSS JOIN keeps SQLite on each thread's own steps. T3 keeps no statistics about its tables, and
    // without them SQLite would read every step of every thread, two seconds on a T3 with months of use.
    const result = await runT3Sql<RuntimeRow>(config, `SELECT
        t.thread_id, t.title AS thread_title, t.default_provider, i.turn_item_id, i.type, i.status,
        json_extract(i.payload_json, '$.requestId') AS request_id,
        json_extract(i.payload_json, '$.runId') AS run_id,
        COALESCE(json_extract(i.payload_json, '$.createdAt'), i.updated_at) AS created_at,
        json_extract(i.payload_json, '$.label') AS label,
        json_extract(i.payload_json, '$.reason') AS reason,
        json_extract(i.payload_json, '$.url') AS url,
        json_extract(i.payload_json, '$.placeholder') AS placeholder,
        json_extract(i.payload_json, '$.fields') AS fields_json,
        json_extract(i.payload_json, '$.requestKind') AS request_kind,
        json_extract(i.payload_json, '$.questions') AS questions_json,
        CASE i.type WHEN 'approval_request' THEN i.payload_json END AS approval_json,
        CASE i.type WHEN 'approval_request' THEN ${SIBLING_SQL} END AS sibling_json
      FROM orchestration_v2_projection_threads t
      CROSS JOIN orchestration_v2_projection_turn_items i ON i.thread_id = t.thread_id
      WHERE t.deleted_at IS NULL AND t.archived_at IS NULL
        AND NOT ${SETTLED_THREAD_SQL}
        AND ${TOP_THREAD_SQL}
        ${exclusions}
        AND i.type IN ${REQUEST_TYPES}
        AND i.status IN ${ACTIVE_STATES}
      ORDER BY t.thread_id, i.turn_item_id
      LIMIT ${PAGE_SIZE} OFFSET ${offset}`, PAGE_SIZE, REQUEST_COLUMNS);
    const lastId = result.rows.at(-1)?.turn_item_id;
    if (result.error || result.rows.length > PAGE_SIZE ||
        (result.rows.length === PAGE_SIZE && (!lastId || lastId === previousLastId))) {
      return { cards: [], activeRuntimeRequestIds: new Set(), error: 'Could not read pending T3 requests', late: result.late };
    }
    previousLastId = lastId;
    for (const row of result.rows) {
      if (!row || typeof row.thread_id !== 'string' || typeof row.thread_title !== 'string' ||
          !eligibleThread(config, row.thread_id, row.thread_title) ||
          !validItemId(row.turn_item_id) || !Number.isFinite(Date.parse(row.created_at)) ||
          !['secret_request', 'user_input_request', 'approval_request'].includes(row.type) ||
          !['waiting', 'pending', 'in_progress'].includes(row.status)) continue;
      rows.set(row.turn_item_id, row);
    }
    if (result.rows.length < PAGE_SIZE) break;
  }
  const active = [...rows.values()];
  await restoreRequestLinks(config, active);
  const cards = active.map((row) => toCard(config, row));
  return { cards, activeRuntimeRequestIds: activeRuntimeRequestIds(cards), error: null };
}

function validItemId(id: unknown): id is string {
  return typeof id === 'string' && id.length > 0 && id.length <= 1024 &&
    !/[\u0000-\u001f\u007f]/.test(id) && !id.includes('[masked:');
}

export function isValidRuntimeRequestId(id: unknown): id is string {
  return validItemId(id) && !id.includes('..') && !id.includes('/') && !id.includes('\\');
}

export interface LiveRuntimeRequestLookup {
  found: boolean;
  turnItemId?: string;
  requestId?: string;
  type?: RequestType;
  status?: string;
  terminal?: boolean;
  questions?: RuntimeQuestion[];
  questionsHash?: string;
  /** What was answered, once it was. */
  answers?: Record<string, unknown> | null;
  error?: string;
}

/** Read-only lookup of a single T3 runtime request by either payload `requestId` or `turn_item_id`. */
export async function lookupT3RuntimeRequest(
  config: RuntimeConfig,
  threadId: string,
  requestId: string
): Promise<LiveRuntimeRequestLookup> {
  if (!isValidThreadId(threadId) || !isValidRuntimeRequestId(requestId)) {
    return { found: false, error: 'Invalid thread or request identifier' };
  }
  const result = await runT3Sql<{
    turn_item_id: string;
    request_id: string | null;
    type: string;
    status: string;
    questions_json: string | null;
    answers_json: string | null;
    archived: number;
  }>(
    config,
    `SELECT
        i.turn_item_id,
        json_extract(i.payload_json, '$.requestId') AS request_id,
        i.type,
        i.status,
        json_extract(i.payload_json, '$.questions') AS questions_json,
        ${ANSWERS_SQL} AS answers_json,
        (t.archived_at IS NOT NULL OR t.deleted_at IS NOT NULL) AS archived
      FROM orchestration_v2_projection_turn_items i
      JOIN orchestration_v2_projection_threads t ON t.thread_id = i.thread_id
      WHERE i.thread_id = ${quoted(threadId)}
        AND i.type IN ${REQUEST_TYPES}
        AND (json_extract(i.payload_json, '$.requestId') = ${quoted(requestId)} OR i.turn_item_id = ${quoted(requestId)})
      LIMIT 1`
  );
  if (result.error) {
    return { found: false, error: result.error };
  }
  const row = result.rows[0];
  if (!row) return { found: false };
  const type =
    row.type === 'secret_request' || row.type === 'user_input_request' || row.type === 'approval_request'
      ? row.type
      : undefined;
  const terminal = Boolean(row.archived) || TERMINAL_RUNTIME_STATES.has(row.status);
  if (type === 'user_input_request') {
    const questions = normalizeRuntimeQuestions(row.questions_json);
    return {
      found: true,
      turnItemId: row.turn_item_id,
      requestId: validItemId(row.request_id) ? row.request_id : row.turn_item_id,
      type,
      status: row.archived ? 'archived' : row.status,
      terminal,
      questions,
      questionsHash: computeQuestionsHash(questions),
      answers: readAnswers(row.answers_json),
    };
  }
  return {
    found: true,
    turnItemId: row.turn_item_id,
    requestId: validItemId(row.request_id) ? row.request_id : row.turn_item_id,
    type,
    status: row.archived ? 'archived' : row.status,
    terminal,
  };
}

/**
 * What T3 has of an approval just now, as the history reader shows it. `approval` is null when a card cannot show all of
 * it. It offers no answer, as none can go out this way.
 */
export async function readT3Approval(config: RuntimeConfig, threadId: string, requestId: string, itemId: string
): Promise<{ isOver: boolean; approval: Approval | null }> {
  if (!isValidThreadId(threadId) || !validItemId(itemId)) return { isOver: true, approval: null };
  const { rows: [row], error } = await runT3Sql<{
    thread_title: string; default_provider: string | null; status: string; approval_json: string; sibling_json: string | null; folder: string | null;
  }>(config,
    `SELECT t.title AS thread_title, t.default_provider, r.status, i.payload_json AS approval_json,
        ${SIBLING_SQL} AS sibling_json,
        json_extract(s.payload_json, '$.cwd') AS folder
      FROM orchestration_v2_projection_turn_items i
      JOIN orchestration_v2_projection_threads t ON t.thread_id = i.thread_id
      JOIN orchestration_v2_projection_runtime_requests r ON r.runtime_request_id = json_extract(i.payload_json, '$.requestId')
      LEFT JOIN orchestration_v2_projection_provider_sessions s
        ON s.provider_session_id = json_extract(r.payload_json, '$.responseCapability.providerSessionId')
      WHERE i.turn_item_id = ${quoted(itemId)} AND i.thread_id = ${quoted(threadId)} AND i.type = 'approval_request' AND t.deleted_at IS NULL`, 1);
  if (error) throw new HostError('What the agent wants cannot be read right now.', 503);
  if (!row || !eligibleThread(config, threadId, row.thread_title)) return { isOver: true, approval: null };
  // The reader can take T3's name of the request for a token.
  const said = { type: 'approval_request', ...record(parsed(row.approval_json)), requestId };
  const sibling = parsed(row.sibling_json);
  return {
    isOver: row.status !== 'pending',
    approval: approvalNow({ id: requestId, createdAt: '' }, said, row.folder, sibling, { trustedSibling: true, fallbackDriver: row.default_provider }),
  };
}

function readAnswers(json: string | null | undefined): Record<string, unknown> | null {
  const answers = record(parsed(json ?? null));
  return Object.keys(answers).length ? answers : null;
}

/** Only a fresh copy of the exact question we answered may be closed. */
export function matchesPendingQuestion(
  card: InboxCard, threadId: string, requestId: string, expectedHash: string
): boolean {
  if (card.threadId !== threadId || (card.status !== 'open' && card.status !== 'snoozed')) return false;
  const request = record(card.metadata.t3RuntimeRequest);
  return request.type === 'user_input_request' && request.requestId === requestId &&
    request.questionsHash === expectedHash;
}

/** Backfills `questionsHash` and `requestId` on previously persisted user-input cards during snapshot reads. */
export function ensureRuntimeRequestMetadata(card: InboxCard): InboxCard {
  const rawReq = record(card.metadata?.t3RuntimeRequest);
  const kind = typeof rawReq.type === 'string' ? rawReq.type : typeof rawReq.kind === 'string' ? rawReq.kind : '';
  if (kind !== 'user_input_request') return card;
  const hasHash = typeof rawReq.questionsHash === 'string' && rawReq.questionsHash.length === 64;
  const hasReqId = typeof rawReq.requestId === 'string' && rawReq.requestId.length > 0;
  if (hasHash && hasReqId) return card;
  const questions = normalizeRuntimeQuestions(rawReq.questions);
  const requestId = hasReqId
    ? String(rawReq.requestId)
    : typeof rawReq.turnItemId === 'string' && rawReq.turnItemId
      ? rawReq.turnItemId
      : typeof rawReq.id === 'string' && rawReq.id
        ? rawReq.id
        : '';
  return {
    ...card,
    metadata: {
      ...card.metadata,
      t3RuntimeRequest: {
        ...rawReq,
        ...(requestId ? { requestId } : {}),
        questionsHash: hasHash ? rawReq.questionsHash : computeQuestionsHash(questions),
      },
    },
  };
}

/** Keep device codes, sign-in URLs and secret request details on live cards only (never SQLite, archives, or push). */
export function runtimeCardForStorage(card: RuntimeCard): CardInput {
  const { t3SignIn, t3RuntimeRequest: { turnItemId, type, status } } = card.metadata;
  if (type !== 'secret_request' || !t3SignIn) return card;
  const { id, kind, words } = t3SignIn;
  const clean = (text: string) => withoutCodes(text, words?.code, words?.url);
  const [threadTitle, summary, label] = [card.threadTitle ?? 'T3 Thread', card.summary, t3SignIn.label].map(clean);
  return {
    ...card, threadTitle, sender: threadTitle, title: `${threadTitle}: ${summary}`, summary, body: summary,
    metadata: { t3RuntimeRequest: { turnItemId, type, label, status }, t3SignIn: { id, kind, label } },
  };
}

export function withLiveRequest(card: InboxCard, live: ReadonlyMap<string, RuntimeCard>): InboxCard {
  const current = live.get(card.fingerprint);
  if ((card.status !== 'open' && card.status !== 'snoozed') || !current || current.threadId !== card.threadId) return card;
  return { ...card, body: current.body, metadata: { ...card.metadata, ...current.metadata } };
}

const TERMINAL_RUNTIME_STATES = new Set([
  'completed', 'cancelled', 'canceled', 'interrupted', 'approved', 'denied', 'rejected', 'dismissed', 'expired', 'failed',
]);

/** T3's name of the request on a card, also when the card cannot show its words. An answer to earlier words is kept by it. */
function requestIdOf(card: InboxCard): string | undefined {
  const { requestId } = record(card.metadata.t3RuntimeRequest);
  return typeof requestId === 'string' ? requestId : questionOf(card)?.requestId;
}

/** How approvals ended, by their entries. T3 keeps what a person said to them in a table next to the entries. */
async function decisionsOn(config: RuntimeConfig, itemIds: readonly string[]) {
  const { rows } = itemIds.length ? await withT3KeptReads(null, () => runT3Sql<{
    turn_item_id: string; status: string; created_at: string | null; resolved_at: string | null; decision: string | null; feedback: string | null;
  }>(config, `SELECT i.turn_item_id, r.status, r.created_at, r.resolved_at, json_extract(r.payload_json, '$.decision') AS decision,
      json_extract(r.payload_json, '$.feedback') AS feedback
    FROM orchestration_v2_projection_turn_items i
    JOIN orchestration_v2_projection_runtime_requests r ON r.runtime_request_id = json_extract(i.payload_json, '$.requestId')
    WHERE i.turn_item_id IN (${itemIds.map(quoted).join(',')})`)) : { rows: [] };
  return new Map(rows.map((row) => [row.turn_item_id, row]));
}

/** Request rows a by-ID read did not find, keyed by card and row, with how many reads in a row missed them. */
const missingRequestReads = new Map<string, number>();

/**
 * Closes cards whose request finished, whose thread was archived or deleted, or whose request row is
 * gone from T3, as a revert leaves it. A row counts as gone once two by-ID reads in a row miss it, so a
 * database rebuilt or replaced for a moment does not close every request; a card closed this way returns
 * to the state it had when T3 lists the same request as active. Absence from the list of open requests can mean a failed read
 * or a pagination race, so each one is confirmed by ID first; a row missing from a read by ID that
 * worked is gone. What a person typed as an answer goes with it, also when they closed the card themselves
 * before T3 was done. Returns true when a lookup failed or a first miss waits for its second read, so the
 * caller reads again on its next tick.
 */
export async function resolveFinishedRuntimeRequests(
  config: RuntimeConfig, store: Store, activeIds: ReadonlySet<string>
): Promise<boolean> {
  let readAgain = false;
  const pending = new Map<string, InboxCard>();
  const unresolved: InboxCard['status'][] = ['open', 'snoozed', 'hidden'];
  const typed = new Set(store.answers.typed().map(({ threadId, requestId }) => `${threadId}\0${requestId}`));
  const answered = typed.size ? store.listCards('done').filter((card) => typed.has(`${card.threadId}\0${requestIdOf(card)}`)) : [];
  for (const card of [...answered, ...unresolved.flatMap((status) => store.listCards(status))]) {
    const id = record(card.metadata.t3RuntimeRequest).turnItemId;
    if (card.threadId && validItemId(id) && !activeIds.has(id)) pending.set(id, card);
  }

  const ids = [...pending.keys()];
  // A miss counts only next to the read right after it: a request listed as active in between starts over.
  const pendingKeys = new Set(ids.map((id) => `${pending.get(id)!.id}\0${id}`));
  for (const key of missingRequestReads.keys()) if (!pendingKeys.has(key)) missingRequestReads.delete(key);
  for (let start = 0; start < ids.length; start += 40) {
    const batch = ids.slice(start, start + 40);
    // Read past kept answers: each miss must come from its own read of T3.
    const result = await withT3KeptReads(null, () => runT3Sql<{
      turn_item_id: string; thread_id: string; status: string; archived: number; answers_json: string | null; secret_status: string | null;
    }>(config, `SELECT i.turn_item_id, i.thread_id, i.status, ${ANSWERS_SQL} AS answers_json, ${SECRET_SQL} AS secret_status,
        (t.archived_at IS NOT NULL OR t.deleted_at IS NOT NULL) AS archived
      FROM orchestration_v2_projection_turn_items i
      LEFT JOIN orchestration_v2_projection_threads t ON t.thread_id = i.thread_id
      WHERE i.turn_item_id IN (${batch.map(quoted).join(',')})`, 1000));
    if (result.error) {
      readAgain = true;
      continue;
    }
    const rows = new Map(result.rows.map((row) => [row.turn_item_id, row]));
    const decisions = await decisionsOn(config, batch.filter((id) => {
      const row = rows.get(id);
      return row && !row.archived && TERMINAL_RUNTIME_STATES.has(row.status) &&
        record(pending.get(id)!.metadata.t3RuntimeRequest).type === 'approval_request';
    }));
    for (const id of batch) {
      const card = pending.get(id)!;
      const row = rows.get(id);
      const missKey = `${card.id}\0${id}`;
      let status: string;
      if (!row) {
        const misses = (missingRequestReads.get(missKey) ?? 0) + 1;
        missingRequestReads.set(missKey, misses);
        // The second read that confirms the miss comes on the next tick, with or without a change.
        if (misses < 2) {
          readAgain = true;
          continue;
        }
        missingRequestReads.delete(missKey);
        status = 'removed';
      } else {
        missingRequestReads.delete(missKey);
        if (row.thread_id !== card.threadId) continue;
        if (row.archived) status = 'archived';
        else if (TERMINAL_RUNTIME_STATES.has(row.status)) status = row.status;
        else continue;
      }
      const asked = requestIdOf(card);
      const tried = asked === undefined ? null : store.answers.get(card.threadId!, asked);
      if (asked !== undefined) store.answers.settle(card.threadId!, asked);
      const fresh = store.getCardById(card.id);
      if (!fresh || !unresolved.includes(fresh.status) || fresh.threadId !== card.threadId ||
          record(fresh.metadata.t3RuntimeRequest).turnItemId !== id) continue;
      // T3 may list the same request again, and the card then returns to the state it had.
      const before = { status: fresh.status, snoozedUntil: fresh.snoozedUntil, note: fresh.resolutionNote };
      const question = questionOf(fresh);
      const answers = question && status === 'completed' ? readAnswers(row?.answers_json) : null;
      const decided = decisions.get(id);
      // T3 writes "cancelled" on the entry of an approval that a person declined too, so that alone says no more than that it is over.
      const note = question && answers ? howItEnded({ status: 'resolved', answers }, tried, question.questions)
        : decided ? howApprovalEnded({ ...decided, createdAt: decided.created_at }, tried, null)
          : row?.secret_status && status === row.status ? signInEnd(row.secret_status)
            : !question && /^cancell?ed$/.test(status) ? NOT_PENDING : `t3_request_${status}`;
      store.updateCardMetadata(card.id, {
        ...fresh.metadata,
        ...(question && answers ? { t3Question: { ...question, told: told(question.questions, answers) } } : {}),
        t3RuntimeRequest: { ...record(fresh.metadata.t3RuntimeRequest), status, ...(status === 'removed' ? { before } : {}) },
      });
      // An agent can go on to its next step before this is read, and what it asks then came after this time.
      store.updateCardStatus(card.id, 'done', { resolutionNote: note, resolvedAt: decided?.resolved_at ?? undefined });
    }
  }
  return readAgain;
}
