import { pr11Api } from './pr11-api';
import { NoAnswerError, reach } from './reach';
import type { CardMoved, CardQuestion, CardStateSnapshot, DecisionSelection, HealthResponse, Needed, ReplyFailure, SignInAnswer, T3Drafts } from '@dusk/shared';
import { BRAND, KEEP_NOTHING_HEADER, LATER_ACTIVITY_CODE, readDraftLaterActivity, type DraftLaterActivity } from '@dusk/shared';
import type { Approval, ApprovalAnswer, ApprovalNow } from '@dusk/shared/t3-approvals';
import { namesState, newestState, noteState, withWholeState } from './known-state';
import type { ActiveRunInfo, CardStatus, DashboardSnapshot, InboxCard, PlanChoice, PreferenceRule, Priority, ThreadMessageItem } from './types';

/** What a 401 means for the page. */
export interface Refusal {
  /** This browser is not let in, or no more, so nothing of the person's may stay in it. */
  keepNothing: boolean;
  /** The server cannot tell now whose device this is. The page can ask again after this long. */
  askAgainMs: number | null;
}

/** What the headers of a 401 say. One without the server's own headers may come from a proxy in front of it. */
function refusalOf({ headers }: Pick<Response, 'headers'>): Refusal {
  const seconds = Number(headers.get('retry-after'));
  return { keepNothing: headers.has(KEEP_NOTHING_HEADER), askAgainMs: seconds > 0 ? seconds * 1000 : null };
}

let unauthorizedHandler: ((refusal: Refusal) => void) | null = null;
export function setUnauthorizedHandler(fn: ((refusal: Refusal) => void) | null): void {
  unauthorizedHandler = fn;
}
/** For every answer with 401. */
export function notifyUnauthorized(answer: Pick<Response, 'headers'>): void {
  unauthorizedHandler?.(refusalOf(answer));
}

export class ApiError extends Error {
  readonly dispatchFailedBeforeDelivery: boolean;
  readonly uncertainConfirmation: boolean;
  readonly retryable: boolean;
  /**
   * Set when the server asks before a draft goes to T3 because something came after it in the thread.
   * Nothing was sent. Repeating the request with `sendAnyway: laterActivity.messageId` sends it.
   */
  laterActivity?: DraftLaterActivity;
  /** What the server says of a reply or a decision that did not go through. Missing when the answer was not its own. */
  outcome?: Omit<ReplyFailure, 'error'>;
  /**
   * Set when a pairing link leads over a home network that is not encrypted. Nothing was sent there.
   * Repeating the request with `unencrypted: true` sends it.
   */
  unencrypted?: boolean;
  /** Set for a 401. */
  refusal?: Refusal;
  constructor(
    message: string,
    readonly status: number,
    readonly isServerJsonError = true,
    dispatchFailedBeforeDelivery = false,
    uncertainConfirmation = false,
    readonly messageId?: string,
    retryable = true
  ) {
    super(message);
    this.name = 'ApiError';
    this.dispatchFailedBeforeDelivery = dispatchFailedBeforeDelivery;
    this.uncertainConfirmation = uncertainConfirmation;
    this.retryable = retryable;
  }
}

/** Why a call failed, as a sentence. The browser's own words for a failure are not one. */
export function failureText(err: unknown): string {
  const message = err instanceof NoAnswerError || (err instanceof Error && !(err instanceof TypeError)) ? err.message : '';
  if (/^HTTP \d+$/.test(message)) return `${BRAND.name} answered with an error, ${message}.`;
  if (err instanceof ApiError && err.status < 400 && !err.isServerJsonError) return `The answer of ${BRAND.name} did not arrive in full.`;
  return message || `${BRAND.name} did not answer.`;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function isValidArrayOf(
  value: unknown,
  itemGuard: (item: Record<string, unknown>) => boolean
): boolean {
  if (!Array.isArray(value)) return false;
  for (const entry of value) {
    if (!isPlainRecord(entry) || !itemGuard(entry)) return false;
  }
  return true;
}

export function isValidDashboardSnapshot(value: unknown): value is DashboardSnapshot {
  if (!isPlainRecord(value)) return false;
  if (typeof value.syncedAt !== 'string') return false;
  if (!isPlainRecord(value.counts)) return false;
  if (!isPlainRecord(value.pushStatus)) return false;
  if (!isPlainRecord(value.voiceStatus)) return false;
  if (
    !isValidArrayOf(
      value.workspaces,
      (w) => typeof w.id === 'string' && typeof w.label === 'string'
    )
  ) {
    return false;
  }
  if (
    !isValidArrayOf(
      value.cards,
      (c) =>
        typeof c.id === 'string' &&
        typeof c.status === 'string' &&
        typeof c.kind === 'string' &&
        typeof c.workspace === 'string' &&
        typeof c.title === 'string' &&
        typeof c.summary === 'string' &&
        isValidArrayOf(c.items, (item) => typeof item.ask === 'string') &&
        isPlainRecord(c.metadata)
    )
  ) {
    return false;
  }
  if (
    !isValidArrayOf(
      value.workstreams,
      (w) =>
        typeof w.id === 'string' &&
        typeof w.threadId === 'string' &&
        typeof w.workspace === 'string' &&
        typeof w.title === 'string' &&
        typeof w.status === 'string' &&
        (w.openPrs === undefined || isValidArrayOf(w.openPrs, (pr) => typeof pr.repository === 'string'))
    )
  ) {
    return false;
  }
  if (
    !isValidArrayOf(
      value.comms,
      (c) =>
        typeof c.id === 'string' &&
        typeof c.workspace === 'string' &&
        typeof c.state === 'string' &&
        typeof c.direction === 'string' &&
        typeof c.contact === 'string' &&
        (c.messages === undefined ||
          isValidArrayOf(c.messages, (m) => typeof m.id === 'string' && typeof m.text === 'string'))
    )
  ) {
    return false;
  }
  if (
    value.people !== undefined &&
    !isValidArrayOf(
      value.people,
      (p) =>
        typeof p.id === 'string' &&
        typeof p.name === 'string' &&
        typeof p.workspace === 'string' &&
        isValidArrayOf(p.conversations, (c) => typeof c.itemId === 'string' && typeof c.next === 'string')
    )
  ) {
    return false;
  }
  if (
    !isValidArrayOf(
      value.health,
      (h) => typeof h.id === 'string' && typeof h.name === 'string' && typeof h.state === 'string'
    )
  ) {
    return false;
  }
  if (
    !isValidArrayOf(
      value.subscriptions,
      (s) =>
        typeof s.id === 'string' &&
        s.id.trim().length > 0 &&
        typeof s.name === 'string' &&
        typeof s.provider === 'string' &&
        typeof s.providerId === 'string' &&
        s.providerId.trim().length > 0 &&
        typeof s.state === 'string'
    )
  ) {
    return false;
  }
  if (
    !isValidArrayOf(
      value.projects,
      (p) =>
        typeof p.id === 'string' &&
        typeof p.title === 'string' &&
        typeof p.workspace === 'string'
    )
  ) {
    return false;
  }
  if (
    !isValidArrayOf(
      value.trackers,
      (t) => typeof t.id === 'string' && typeof t.workspace === 'string'
    )
  ) {
    return false;
  }
  if (!isValidArrayOf(value.rules, (r) => typeof r.id === 'string')) {
    return false;
  }
  if (!isValidArrayOf(value.recentAudit, (a) => typeof a.id === 'string')) {
    return false;
  }
  const visibility = value.contextVisibility;
  if (
    visibility !== undefined &&
    !(
      isPlainRecord(visibility) &&
      Array.isArray(visibility.hiddenContextIds) &&
      Array.isArray(visibility.hiddenWorkspaceIds) &&
      isValidArrayOf(
        visibility.contexts,
        (v) =>
          typeof v.contextId === 'string' &&
          typeof v.label === 'string' &&
          typeof v.hidden === 'boolean' &&
          Array.isArray(v.workspaceIds)
      )
    )
  ) {
    return false;
  }
  return true;
}

export function assertSnapshotResult(data: unknown): DashboardSnapshot {
  if (!isValidDashboardSnapshot(data)) {
    throw new ApiError('Incomplete or malformed snapshot from server', 200, false, false);
  }
  return data;
}

export function assertMutationResult<T extends { ok?: boolean; error?: string; snapshot?: unknown }>(
  data: T
): T {
  if (!data || typeof data !== 'object') {
    throw new ApiError('Incomplete or malformed response from server', 200, false, false);
  }
  if (data.ok === false) {
    throw new ApiError(
      typeof data.error === 'string' && data.error.trim() ? data.error : 'Request rejected',
      200,
      true,
      false
    );
  }
  if (data.ok !== true || !isValidDashboardSnapshot(data.snapshot)) {
    throw new ApiError('Incomplete or malformed response from server', 200, false, false);
  }
  return data;
}

export function assertStartThreadResult<
  T extends { ok?: boolean; error?: string; threadId?: unknown; snapshot?: unknown },
>(data: T): T & { ok: true; threadId: string } {
  if (!data || typeof data !== 'object') {
    throw new ApiError('Incomplete or malformed response from server', 200, false, false);
  }
  if (data.ok === false) {
    throw new ApiError(
      typeof data.error === 'string' && data.error.trim()
        ? data.error
        : 'The thread did not start.',
      200,
      true,
      false
    );
  }
  if (data.ok !== true || typeof data.threadId !== 'string' || !data.threadId.trim()) {
    throw new ApiError(`${BRAND.name} did not say which thread it started.`, 200, false, false);
  }
  return data as T & { ok: true; threadId: string };
}

/** What to tell a person whose reply failed. Without an answer it may be through, and the same request is taken once. */
export function replyFailure(error: unknown): ReplyFailure {
  if (error instanceof ApiError && error.outcome) return { error: error.message, ...error.outcome };
  const why = error instanceof NoAnswerError ? error.message : 'The connection broke before an answer came.';
  return { error: why, repeat: true, mayHaveArrived: true };
}

/** The same answer, which calls `onPart` for each part of it that comes. */
function inParts(res: Response, onPart: () => void): Response {
  if (!res.body) return res;
  const parts = new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
    transform(part, on) {
      onPart();
      on.enqueue(part);
    },
  });
  return new Response(res.body.pipeThrough(parts), res);
}

/** What a good answer holds, for a page that asked with the state `known`. A state in it comes out whole. */
export async function readAnswer<T>(res: Response, known: DashboardSnapshot | null): Promise<T> {
  let answer: unknown;
  try {
    answer = withWholeState(await res.json(), known);
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new ApiError('Incomplete or malformed response from server', res.status, false, false);
  }
  const state = (answer as { snapshot?: unknown } | null)?.snapshot ?? answer;
  if (isValidDashboardSnapshot(state)) noteState(state);
  return answer as T;
}

/** `onPart` is called when the server answers and for each part of the answer that comes. */
export async function apiFetch<T>(url: string, init?: RequestInit, onPart?: () => void): Promise<T> {
  const known = newestState();
  const res = await reach(url, {
    credentials: 'same-origin',
    ...init,
    headers: {
      // A request that says it carries JSON and brings no body is refused by the server.
      ...(typeof init?.body === 'string' ? { 'Content-Type': 'application/json' } : {}),
      ...namesState(known),
      ...(init?.headers ?? {}),
    },
  });
  onPart?.();
  const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
  if (!res.ok) {
    if (res.status === 401 && !url.startsWith('/api/auth/session')) {
      notifyUnauthorized(res);
    }
    let msg = `HTTP ${res.status}`;
    let isServerJsonError = false;
    let dispatchFailedBeforeDelivery = false;
    let uncertainConfirmation = false;
    let retryable = true;
    let messageId: string | undefined;
    let laterActivity: DraftLaterActivity | undefined;
    let outcome: ApiError['outcome'];
    let unencrypted = false;
    if (contentType.includes('application/json')) {
      try {
        const err = (await res.json()) as {
          error?: string;
          dispatchFailedBeforeDelivery?: boolean;
          uncertainConfirmation?: boolean;
          retryable?: boolean;
          messageId?: string;
          code?: string;
          laterActivity?: unknown;
          unencrypted?: boolean;
        } & Partial<ReplyFailure>;
        if (err && typeof err === 'object' && typeof err.error === 'string' && err.error.trim()) {
          msg = err.error;
          isServerJsonError = res.status !== 504;
          dispatchFailedBeforeDelivery = err.dispatchFailedBeforeDelivery === true;
          uncertainConfirmation = err.uncertainConfirmation === true;
          if (err.retryable === false) retryable = false;
          if (typeof err.messageId === 'string' && err.messageId) messageId = err.messageId;
          outcome = {
            repeat: err.repeat === true, mayHaveArrived: typeof err.mayHaveArrived === 'boolean' ? err.mayHaveArrived : undefined,
            isOver: err.isOver === true, ...(err.needsEdit === true && { needsEdit: true }),
          };
          unencrypted = err.unencrypted === true;
          if (err.code === LATER_ACTIVITY_CODE) {
            laterActivity = readDraftLaterActivity(err.laterActivity) ?? undefined;
          }
        }
      } catch {
        isServerJsonError = false;
      }
    }
    const error = new ApiError(msg, res.status, isServerJsonError, dispatchFailedBeforeDelivery, uncertainConfirmation, messageId, retryable);
    if (laterActivity) error.laterActivity = laterActivity;
    error.outcome = outcome;
    error.unencrypted = unencrypted;
    if (res.status === 401) error.refusal = refusalOf(res);
    throw error;
  }
  return readAnswer(onPart ? inParts(res, onPart) : res, known);
}

export type { DecisionChoice, DecisionSelection } from '@dusk/shared';

export interface ReplyAttachment {
  path: string;
}

/** Where words on a card that no thread waits behind start an agent. Without a plan T3 picks one. */
export interface AgentStart {
  environmentId: string;
  projectId: string;
  plan?: PlanChoice;
}

export interface ExpectedReplyItem {
  ask: string;
  context?: string | null;
  defaultAction: string;
  deadlinePkt: string | null;
  mark?: string;
}

export interface CardReplyResult {
  ok: boolean;
  askSuperseded: boolean;
  keptOpen?: boolean;
  dispatchedMessage: string;
  messageId?: string | null;
  /** What the app did with the card itself, because the words asked for that. `messageId` is null when that was all of it. */
  moved?: CardMoved;
  snapshot: DashboardSnapshot;
}

export interface CardDecideResult extends CardReplyResult {
  allResolved: boolean;
}

export interface UploadedFile {
  ok: boolean;
  path: string;
  name: string;
  mime: string;
  size: number;
  isImage: boolean;
  url: string;
}

export interface MediaText {
  ok: boolean;
  path: string;
  name: string;
  ext: string;
  mime: string;
  size: number;
  content: string;
}

/** Same-origin URL for a local image or PDF the server is allowed to serve. */
export function mediaUrl(path: string): string {
  return `/api/media?path=${encodeURIComponent(path)}`;
}

export type { CardStateSnapshot };

export interface ExpectedCardState {
  status: CardStatus;
  updatedAt: string;
  askMessageId: string | null;
}

export const api = {
  /** Answers without a sign-in, so the page can ask it why everything else is refused. */
  getHealth: (signal?: AbortSignal) => apiFetch<HealthResponse>('/api/health', { signal }),
  getSnapshot: (signal?: AbortSignal, onPart?: () => void) =>
    apiFetch<DashboardSnapshot>('/api/snapshot', signal ? { signal } : undefined, onPart).then(
      assertSnapshotResult
    ),
  /** With `everything`, T3's threads are read again even where T3 says nothing changed. */
  syncNow: (options: { everything?: boolean } = {}) =>
    apiFetch<DashboardSnapshot>('/api/sync', { method: 'POST', body: JSON.stringify(options) }).then(
      assertSnapshotResult
    ),

  /** Answers the questions of a card that T3 itself waits on. */
  answerCard: (id: string, { requestId, mark }: CardQuestion, answers: T3Drafts) =>
    apiFetch<{ ok: true; snapshot: DashboardSnapshot }>(`/api/cards/${encodeURIComponent(id)}/answer`, {
      method: 'POST',
      body: JSON.stringify({ requestId, mark, answers }),
    }).then(assertMutationResult),

  /** Cards that this page does not have, by ID, at most 100. `gone` are those that Dusk has no more. One of a hidden group is in neither. */
  closedCards: (ids: readonly string[]) =>
    apiFetch<{ cards: InboxCard[]; gone: string[] }>(`/api/cards/closed?${new URLSearchParams(ids.map((id) => ['id', id]))}`, { signal: AbortSignal.timeout(20_000) }),

  /** What an agent asks leave for on a card, as T3 has it now. */
  approval: (id: string, signal: AbortSignal) => apiFetch<ApprovalNow>(`/api/cards/${encodeURIComponent(id)}/approval`, { signal }),

  /** Allows or declines what an agent asks leave for. `mark` names all that the page showed of it. */
  answerApproval: (id: string, { requestId, mark }: Pick<Approval, 'requestId' | 'mark'>, answer: ApprovalAnswer) =>
    apiFetch<{ ok: true; snapshot: DashboardSnapshot }>(`/api/cards/${encodeURIComponent(id)}/approval`, {
      method: 'POST',
      body: JSON.stringify({ requestId, mark, ...answer }),
    }).then(assertMutationResult),

  /** What a person gives for a sign-in that T3 asks for. The server hands it to that T3 alone, and nobody here keeps it. */
  answerSignIn: (id: string, { id: signInId, mark }: { id: string; mark: string }, answer: SignInAnswer) =>
    apiFetch<{ ok: true; snapshot: DashboardSnapshot }>(`/api/cards/${encodeURIComponent(id)}/sign-in`, {
      method: 'POST',
      body: JSON.stringify({ signInId, mark, answer }),
    }).then(assertMutationResult),

  /**
   * Free-text reply to the card's thread. Always pass `expectedAskMessageId` from the card the
   * operator is looking at, so a reply to an ask that changed underneath is refused with 409.
   */
  replyCard: (
    id: string,
    message: string,
    opts: {
      expectedAskMessageId: string | null;
      /** The hash of the text a linked machine's card showed. */
      expectedTextHash?: string;
      expectedItems?: ExpectedReplyItem[];
      expectedItemHashes?: string[];
      /** The questions of the row that the words were typed on, when the card has others as well. */
      questions?: number[];
      /** The agent's words behind each of them. */
      questionsQuoted?: string[];
      expectedDraftId?: string | null;
      expectedDraftContact?: string | null;
      expectedDraftChannel?: string | null;
      expectedDraftBody?: string;
      expectedBodyHash?: string;
      markDone?: boolean;
      confirmSent?: boolean;
      confirmNotDelivered?: boolean;
      sendAnyway?: string;
      lane?: 'min' | 'max' | null;
      attachments?: ReplyAttachment[];
      /** On a card that no thread waits behind: where the words start an agent. */
      start?: AgentStart;
      /** The tasks that such a card showed, by ID. */
      tasks?: string[];
      clientRequestId?: string;
      /** How long ago the person sent it. What they have written to the agent since then counts more. */
      waitedMs?: number;
      signal?: AbortSignal;
    }
  ) =>
    apiFetch<CardReplyResult>(`/api/cards/${encodeURIComponent(id)}/reply`, {
      method: 'POST',
      signal: opts.signal,
      body: JSON.stringify({
        message,
        markDone: opts.markDone ?? true,
        confirmSent: opts.confirmSent ?? false,
        ...(opts.confirmNotDelivered ? { confirmNotDelivered: true } : {}),
        ...(opts.sendAnyway ? { sendAnyway: opts.sendAnyway } : {}),
        lane: opts.lane ?? null,
        questions: opts.questions,
        questionsQuoted: opts.questionsQuoted,
        expectedAskMessageId: opts.expectedAskMessageId,
        expectedTextHash: opts.expectedTextHash,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        ...(opts.expectedItems && opts.expectedItems.length > 0
          ? { expectedItems: opts.expectedItems }
          : {}),
        ...(opts.expectedItemHashes && opts.expectedItemHashes.length > 0
          ? { expectedItemHashes: opts.expectedItemHashes }
          : {}),
        ...(opts.expectedDraftId !== undefined ? { expectedDraftId: opts.expectedDraftId } : {}),
        ...(opts.expectedDraftContact !== undefined
          ? { expectedDraftContact: opts.expectedDraftContact }
          : {}),
        ...(opts.expectedDraftChannel !== undefined
          ? { expectedDraftChannel: opts.expectedDraftChannel }
          : {}),
        ...(opts.expectedDraftBody !== undefined
          ? { expectedDraftBody: opts.expectedDraftBody }
          : {}),
        ...(opts.expectedBodyHash ? { expectedBodyHash: opts.expectedBodyHash } : {}),
        attachments: opts.attachments ?? [],
        ...(opts.start ? { start: opts.start } : {}),
        ...(opts.tasks ? { tasks: opts.tasks } : {}),
        ...(opts.clientRequestId ? { clientRequestId: opts.clientRequestId } : {}),
        waitedMs: opts.waitedMs,
      }),
    }).then(assertMutationResult),

  takeDefault: (id: string, expectedAskMessageId: string | null) =>
    apiFetch<CardReplyResult>(`/api/cards/${encodeURIComponent(id)}/take-default`, {
      method: 'POST',
      body: JSON.stringify({ expectedAskMessageId }),
    }).then(assertMutationResult),

  /** Per-item answers plus an optional note, sent as one message to the card's thread. */
  decideCard: (
    id: string,
    payload: {
      decisions: DecisionSelection[];
      /** The questions of the row that the note was typed on, when the card has others as well. */
      questions?: number[];
      /** The agent's words behind each of them. */
      questionsQuoted?: string[];
      expectedAskMessageId: string | null;
      /** The hash of the text a linked machine's card showed. */
      expectedTextHash?: string;
      note?: string;
      lane?: 'min' | 'max' | null;
      attachments?: ReplyAttachment[];
      markDone?: boolean;
      confirmNotDelivered?: boolean;
      clientRequestId?: string;
      /** How long ago the person pressed. What they have written to the agent since then counts more. */
      waitedMs: number;
      signal?: AbortSignal;
    }
  ) =>
    apiFetch<CardDecideResult>(`/api/cards/${encodeURIComponent(id)}/decide`, {
      method: 'POST',
      signal: payload.signal,
      body: JSON.stringify({
        decisions: payload.decisions,
        questions: payload.questions,
        questionsQuoted: payload.questionsQuoted,
        expectedAskMessageId: payload.expectedAskMessageId,
        expectedTextHash: payload.expectedTextHash,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        note: payload.note?.trim() ? payload.note.trim() : undefined,
        lane: payload.lane ?? null,
        attachments: payload.attachments ?? [],
        markDone: payload.markDone,
        ...(payload.confirmNotDelivered ? { confirmNotDelivered: true } : {}),
        clientRequestId: payload.clientRequestId,
        waitedMs: payload.waitedMs,
      }),
    }).then(assertMutationResult),

  uploadFile: (file: File, signal?: AbortSignal) => {
    const fd = new FormData();
    fd.append('file', file, file.name || 'attachment.bin');
    return apiFetch<UploadedFile>('/api/uploads', { method: 'POST', body: fd, signal });
  },

  getMediaText: (path: string, signal?: AbortSignal) =>
    apiFetch<MediaText>(`/api/media/text?path=${encodeURIComponent(path)}`, { signal }),

  setCardStatus: (
    id: string,
    status: CardStatus,
    opts?: {
      snoozedUntil?: string | null;
      note?: string | null;
      expectedStatus?: CardStatus;
      expectedUpdatedAt?: string | null;
      expectedAskMessageId?: string | null;
      expectedResolutionNote?: string | null;
      expectedSnoozedUntil?: string | null;
    }
  ) =>
    apiFetch<{ ok: boolean; snapshot: DashboardSnapshot }>(
      `/api/cards/${encodeURIComponent(id)}/status`,
      {
        method: 'POST',
        body: JSON.stringify({ status, ...opts }),
      }
    ).then(assertMutationResult),

  /** Looks again now at what an alert is about. The card closes when it works. */
  checkAlert: (id: string) =>
    apiFetch<{ state: 'works' | 'same' | 'checking'; checkedAt: string | null; snapshot: DashboardSnapshot }>(
      `/api/cards/${encodeURIComponent(id)}/check`,
      { method: 'POST', body: '{}' }
    ),

  setCardPriority: (
    id: string,
    priority: Priority,
    remember = true,
    opts?: {
      expectedStatus?: CardStatus;
      expectedUpdatedAt?: string | null;
      expectedAskMessageId?: string | null;
    }
  ) =>
    apiFetch<{ ok: boolean; snapshot: DashboardSnapshot }>(`/api/cards/${encodeURIComponent(id)}/priority`, {
      method: 'POST',
      body: JSON.stringify({
        priority,
        remember,
        ...(opts?.expectedStatus !== undefined ? { expectedStatus: opts.expectedStatus } : {}),
        ...(opts?.expectedUpdatedAt !== undefined ? { expectedUpdatedAt: opts.expectedUpdatedAt } : {}),
        ...(opts?.expectedAskMessageId !== undefined
          ? { expectedAskMessageId: opts.expectedAskMessageId }
          : {}),
      }),
    }).then(assertMutationResult),

  /**
   * Gives an item its old day back, or with the message alone says that its words move nothing. Takes what the person sees, so that
   * another move stays.
   */
  undoMove: (id: string, seen: { messageId: string | null } & Partial<{ index: number } & Pick<Needed, 'day'>>) =>
    apiFetch<{ ok: boolean; snapshot: DashboardSnapshot }>(`/api/cards/${encodeURIComponent(id)}/undo-move`, {
      method: 'POST',
      body: JSON.stringify(seen),
    }).then(assertMutationResult),

  /** Closes some questions of a card, or takes that back. The card and its other questions stay. */
  closeQuestions: (id: string, body: {
    /** Each with the time when it was last answered, put off or closed, as the page shows it. */
    questions: { index: number; revision: string | null }[];
    undo?: boolean;
    expectedAskMessageId: string | null;
    expectedItems?: ExpectedReplyItem[];
    expectedItemHashes?: string[];
  }) =>
    apiFetch<{ ok: boolean; snapshot: DashboardSnapshot }>(`/api/cards/${encodeURIComponent(id)}/close-questions`, {
      method: 'POST',
      body: JSON.stringify(body),
    }).then(assertMutationResult),

  batchSetCardStatus: (
    ids: string[],
    status: CardStatus,
    opts?: {
      snoozedUntil?: string | null;
      note?: string | null;
      expectedCardStates?: Record<string, ExpectedCardState>;
    }
  ) =>
    apiFetch<{
      ok: boolean;
      updatedCount: number;
      updatedIds: string[];
      previousStates: CardStateSnapshot[];
      snapshot: DashboardSnapshot;
    }>('/api/cards/batch-status', {
      method: 'POST',
      body: JSON.stringify({ ids, status, ...opts }),
    }).then(assertMutationResult),

  batchRestoreCardStates: (entries: CardStateSnapshot[]) =>
    apiFetch<{
      ok: boolean;
      restoredCount: number;
      skippedCount: number;
      snapshot: DashboardSnapshot;
    }>('/api/cards/batch-restore', {
      method: 'POST',
      body: JSON.stringify({ entries }),
    }).then(assertMutationResult),

  /** Oldest first. `before` is an ISO time: pass the oldest loaded message's time to page back. */
  getThreadMessages: (threadId: string, limit = 16, before?: string, beforeId?: string, retry = false) =>
    apiFetch<{
      ok: boolean;
      threadId: string;
      messages: ThreadMessageItem[];
      /** Waited user messages written before this page whose run began inside it, for display only. */
      held?: ThreadMessageItem[];
      activeRun?: ActiveRunInfo | null;
      /** What was said before these did not come, so nobody knows yet whether there is more. */
      more?: boolean;
    }>(
      `/api/threads/${encodeURIComponent(threadId)}/messages?limit=${limit}${
        before ? `&before=${encodeURIComponent(before)}` : ''
      }${before && beforeId ? `&beforeId=${encodeURIComponent(beforeId)}` : ''}${retry ? '&retry=1' : ''}`
    ),

  /** One message in full, for a timeline row the list endpoint returned truncated. */
  getThreadMessage: (threadId: string, messageId: string) =>
    apiFetch<{ ok: boolean; threadId: string; message: ThreadMessageItem }>(
      `/api/threads/${encodeURIComponent(threadId)}/messages/${encodeURIComponent(messageId)}`
    ),

  settleThread: (threadId: string) =>
    apiFetch<{ ok: boolean; snapshot: DashboardSnapshot }>(
      `/api/threads/${encodeURIComponent(threadId)}/settle`,
      { method: 'POST', body: '{}' }
    ).then(assertMutationResult),

  configureThread: (threadId: string, provider: string, model: string, skipSync = false) =>
    apiFetch<{ ok: boolean; snapshot: DashboardSnapshot }>(
      `/api/threads/${encodeURIComponent(threadId)}/configure`,
      {
        method: 'POST',
        body: JSON.stringify({ provider, model, skipSync }),
      }
    ).then(assertMutationResult),

  setThreadLane: (threadId: string, lane: 'min' | 'max') =>
    apiFetch<{ ok: boolean; snapshot: DashboardSnapshot }>(
      `/api/threads/${encodeURIComponent(threadId)}/lane`,
      {
        method: 'POST',
        body: JSON.stringify({ lane }),
      }
    ).then(assertMutationResult),

  confirmComms: (
    id: string,
    action: 'approved_sent' | 'archive' | 'request_revision' | 'dismiss' | 'undismiss',
    revisionNote?: string,
    opts?: {
      expectedBodyHash?: string;
      expectedEventId?: string | null;
      expectedContact?: string | null;
      expectedChannel?: string | null;
      expectedLastInboundAt?: string | null;
      clientRequestId?: string;
      confirmNotDelivered?: boolean;
      sendAnyway?: string;
      arrivedReply?: { text: string; at: string };
    }
  ) =>
    apiFetch<{ ok: boolean; snapshot: DashboardSnapshot }>(`/api/comms/${id}/confirm`, {
      method: 'POST',
      body: JSON.stringify({
        action,
        revisionNote,
        ...(opts?.expectedBodyHash ? { expectedBodyHash: opts.expectedBodyHash } : {}),
        ...(opts?.expectedEventId !== undefined ? { expectedEventId: opts.expectedEventId } : {}),
        ...(opts?.expectedContact !== undefined ? { expectedContact: opts.expectedContact } : {}),
        ...(opts?.expectedChannel !== undefined ? { expectedChannel: opts.expectedChannel } : {}),
        ...(opts?.expectedLastInboundAt !== undefined
          ? { expectedLastInboundAt: opts.expectedLastInboundAt }
          : {}),
        ...(opts?.clientRequestId ? { clientRequestId: opts.clientRequestId } : {}),
        ...(opts?.confirmNotDelivered ? { confirmNotDelivered: true } : {}),
        ...(opts?.sendAnyway ? { sendAnyway: opts.sendAnyway } : {}),
        ...(opts?.arrivedReply ? { arrivedReply: opts.arrivedReply } : {}),
      }),
    }).then(assertMutationResult),

  mutateTracker: (id: string, mutation: { close?: boolean; dueDate?: string }) =>
    apiFetch<{ ok: boolean; snapshot: DashboardSnapshot }>(
      `/api/trackers/${encodeURIComponent(id)}/mutate`,
      {
        method: 'POST',
        body: JSON.stringify(mutation),
      }
    ).then(assertMutationResult),

  addRule: (rule: Pick<PreferenceRule, 'ruleType' | 'matchField' | 'matchValue'> & Partial<PreferenceRule>) =>
    apiFetch<{ ok: boolean; rule: PreferenceRule; snapshot: DashboardSnapshot }>('/api/rules', {
      method: 'POST',
      body: JSON.stringify(rule),
    }).then(assertMutationResult),

  toggleRule: (id: string, active: boolean) =>
    apiFetch<{ ok: boolean; snapshot: DashboardSnapshot }>(`/api/rules/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ active }),
    }).then(assertMutationResult),

  deleteRule: (id: string) =>
    apiFetch<{ ok: boolean; snapshot: DashboardSnapshot }>(`/api/rules/${id}`, {
      method: 'DELETE',
    }).then(assertMutationResult),

  transcribeAudio: async (blob: Blob, signal?: AbortSignal) => {
    const fd = new FormData();
    fd.append('file', blob, 'voice.webm');
    return apiFetch<{ ok: boolean; text: string; durationSeconds: number; model: string }>(
      '/api/voice/transcribe',
      { method: 'POST', body: fd, signal }
    );
  },

  ...pr11Api,
};

export function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return 'syncing...';
  const ts = new Date(iso).getTime();
  if (!Number.isFinite(ts) || ts < 946684800000) return 'syncing...';
  const diffSec = Math.round((Date.now() - ts) / 1000);
  if (diffSec < 0) {
    const mins = Math.round(-diffSec / 60);
    if (mins < 60) return `in ${mins}m`;
    const hrs = Math.round(mins / 60);
    if (hrs < 48) return `in ${hrs}h`;
    return `in ${Math.round(hrs / 24)}d`;
  }
  if (diffSec < 60) return 'just now';
  const mins = Math.round(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 48) return `${hrs}h ago`;
  return `${Math.round(hrs / 24)}d ago`;
}

/** A time on the viewer's own clock, such as `21 Dec, 14:05`. Pass `timeZone` to show another zone. */
export function formatLocalTime(iso: string | null | undefined, timeZone?: string): string {
  if (!iso) return '';
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone,
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

const pad2 = (value: number) => String(value).padStart(2, '0');

/** The viewer's calendar date `days` from now, as `YYYY-MM-DD`. */
export function localDateOffset(days: number, nowMs = Date.now()): string {
  const day = new Date(nowMs);
  day.setDate(day.getDate() + days);
  return `${day.getFullYear()}-${pad2(day.getMonth() + 1)}-${pad2(day.getDate())}`;
}

export function tomorrowLocalDate(nowMs = Date.now()): string {
  return localDateOffset(1, nowMs);
}

/** 09:00 tomorrow on the viewer's clock, as an instant. */
export function tomorrowMorningIso(nowMs = Date.now()): string {
  const morning = new Date(nowMs);
  morning.setDate(morning.getDate() + 1);
  morning.setHours(9, 0, 0, 0);
  return morning.toISOString();
}

export function nextMondayLocalDate(nowMs = Date.now()): string {
  const weekday = new Date(nowMs).getDay(); // 0=Sun .. 6=Sat
  return localDateOffset(weekday === 0 ? 1 : 8 - weekday, nowMs);
}

export function safeHttpUrl(raw: string | null | undefined): string | null {
  if (!raw || /(?:\[|%5b)masked:/i.test(raw)) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    // invalid URL
  }
  return null;
}

/** Whose page an address opens, as a person reads it. One that is not encrypted says so in front. */
export const siteOf = ({ protocol, host }: URL): string => (protocol === 'http:' ? `http://${host}` : host);
