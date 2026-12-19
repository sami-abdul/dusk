import { pr11Api } from './pr11-api';
import type { CardStatus, DashboardSnapshot, Priority, ThreadMessageItem } from './types';

let unauthorizedHandler: (() => void) | null = null;
export function setUnauthorizedHandler(fn: (() => void) | null): void {
  unauthorizedHandler = fn;
}
export function notifyUnauthorized(): void {
  unauthorizedHandler?.();
}

export class ApiError extends Error {
  readonly dispatchFailedBeforeDelivery: boolean;
  readonly uncertainConfirmation: boolean;
  constructor(
    message: string,
    readonly status: number,
    readonly isServerJsonError = true,
    dispatchFailedBeforeDelivery = false,
    uncertainConfirmation = false
  ) {
    super(message);
    this.name = 'ApiError';
    this.dispatchFailedBeforeDelivery = dispatchFailedBeforeDelivery;
    this.uncertainConfirmation = uncertainConfirmation;
  }
}

function isValidSnapshot(value: unknown): value is DashboardSnapshot {
  return Boolean(
    value &&
      typeof value === 'object' &&
      Array.isArray((value as DashboardSnapshot).cards) &&
      Array.isArray((value as DashboardSnapshot).comms)
  );
}

function assertMutationResult<T extends { ok?: boolean; error?: string; snapshot?: unknown }>(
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
  if (data.ok !== true || !isValidSnapshot(data.snapshot)) {
    throw new ApiError('Incomplete or malformed response from server', 200, false, false);
  }
  return data;
}

async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'same-origin',
    ...init,
    headers: {
      ...(init?.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      ...(init?.headers ?? {}),
    },
  });
  const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
  if (!res.ok) {
    if (res.status === 401 && !url.startsWith('/api/auth/session')) {
      notifyUnauthorized();
    }
    let msg = `HTTP ${res.status}`;
    let isServerJsonError = false;
    let dispatchFailedBeforeDelivery = false;
    let uncertainConfirmation = false;
    if (contentType.includes('application/json')) {
      try {
        const err = (await res.json()) as {
          error?: string;
          dispatchFailedBeforeDelivery?: boolean;
          uncertainConfirmation?: boolean;
        };
        if (err && typeof err === 'object' && typeof err.error === 'string' && err.error.trim()) {
          msg = err.error;
          isServerJsonError = res.status !== 504;
          dispatchFailedBeforeDelivery = err.dispatchFailedBeforeDelivery === true;
          uncertainConfirmation = err.uncertainConfirmation === true;
        }
      } catch {
        isServerJsonError = false;
      }
    }
    throw new ApiError(msg, res.status, isServerJsonError, dispatchFailedBeforeDelivery, uncertainConfirmation);
  }
  try {
    return (await res.json()) as T;
  } catch {
    throw new ApiError('Incomplete or malformed response from server', res.status, false, false);
  }
}

export type DecisionChoice = 'default' | 'approve' | 'override' | 'hold' | 'done';

export interface DecisionSelection {
  index: number;
  choice: DecisionChoice;
  overrideText?: string;
  /** Required for `default` and `approve`: the exact default the operator saw. */
  expectedDefaultAction?: string;
}

export interface ReplyAttachment {
  path: string;
}

export interface CardReplyResult {
  ok: boolean;
  askSuperseded: boolean;
  keptOpen?: boolean;
  dispatchedMessage: string;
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

export interface CardStateSnapshot {
  id: string;
  status: CardStatus;
  snoozedUntil: string | null;
  resolvedAt: string | null;
  resolutionNote: string | null;
  expectedStatus?: CardStatus;
  expectedSnoozedUntil?: string | null;
  expectedResolutionNote?: string | null;
}

export const api = {
  authenticateSession: (token: string) =>
    apiFetch<{ ok: boolean; authRequired: boolean }>('/api/auth/session', {
      method: 'POST',
      body: JSON.stringify({ token }),
    }),
  getSnapshot: () => apiFetch<DashboardSnapshot>('/api/snapshot'),
  syncNow: () => apiFetch<DashboardSnapshot>('/api/sync', { method: 'POST', body: '{}' }),

  /**
   * Free-text reply to the card's thread. Always pass `expectedAskMessageId` from the card the
   * operator is looking at, so a reply to an ask that changed underneath is refused with 409.
   */
  replyCard: (
    id: string,
    message: string,
    opts: {
      expectedAskMessageId: string | null;
      markDone?: boolean;
      confirmSent?: boolean;
      confirmNotDelivered?: boolean;
      lane?: 'min' | 'max' | null;
      attachments?: ReplyAttachment[];
      clientRequestId?: string;
    }
  ) =>
    apiFetch<CardReplyResult>(`/api/cards/${id}/reply`, {
      method: 'POST',
      body: JSON.stringify({
        message,
        markDone: opts.markDone ?? true,
        confirmSent: opts.confirmSent ?? false,
        ...(opts.confirmNotDelivered ? { confirmNotDelivered: true } : {}),
        lane: opts.lane ?? null,
        expectedAskMessageId: opts.expectedAskMessageId,
        attachments: opts.attachments ?? [],
        ...(opts.clientRequestId ? { clientRequestId: opts.clientRequestId } : {}),
      }),
    }).then(assertMutationResult),

  takeDefault: (id: string, expectedAskMessageId: string | null) =>
    apiFetch<CardReplyResult>(`/api/cards/${id}/take-default`, {
      method: 'POST',
      body: JSON.stringify({ expectedAskMessageId }),
    }).then(assertMutationResult),

  /** Per-item answers plus an optional note, sent as one message to the card's thread. */
  decideCard: (
    id: string,
    payload: {
      decisions: DecisionSelection[];
      expectedAskMessageId: string | null;
      note?: string;
      lane?: 'min' | 'max' | null;
      attachments?: ReplyAttachment[];
      markDone?: boolean;
      clientRequestId?: string;
    }
  ) =>
    apiFetch<CardDecideResult>(`/api/cards/${id}/decide`, {
      method: 'POST',
      body: JSON.stringify({
        decisions: payload.decisions,
        expectedAskMessageId: payload.expectedAskMessageId,
        note: payload.note?.trim() ? payload.note.trim() : undefined,
        lane: payload.lane ?? null,
        attachments: payload.attachments ?? [],
        markDone: payload.markDone,
        clientRequestId: payload.clientRequestId,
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
      expectedAskMessageId?: string | null;
      rememberRule?: {
        matchField: 'thread_id' | 'source' | 'sender' | 'keyword' | 'kind';
        matchValue: string;
        reason: string;
        workspace?: string;
      };
    }
  ) =>
    apiFetch<{ ok: boolean; createdRuleId?: string; snapshot: DashboardSnapshot }>(
      `/api/cards/${id}/status`,
      {
        method: 'POST',
        body: JSON.stringify({ status, ...opts }),
      }
    ),

  setCardPriority: (id: string, priority: Priority, remember = true) =>
    apiFetch<{ ok: boolean; snapshot: DashboardSnapshot }>(`/api/cards/${id}/priority`, {
      method: 'POST',
      body: JSON.stringify({ priority, remember }),
    }),

  batchSetCardStatus: (
    ids: string[],
    status: CardStatus,
    opts?: { snoozedUntil?: string | null; note?: string | null }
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
    }),

  batchRestoreCardStates: (entries: CardStateSnapshot[]) =>
    apiFetch<{
      ok: boolean;
      restoredCount: number;
      skippedCount: number;
      snapshot: DashboardSnapshot;
    }>('/api/cards/batch-restore', {
      method: 'POST',
      body: JSON.stringify({ entries }),
    }),

  startThread: (payload: {
    projectId: string;
    message: string;
    title?: string;
    provider?: string;
    model?: string;
    worktree?: string;
    branch?: string;
  }) =>
    apiFetch<{
      ok: boolean;
      threadId: string | null;
      threadLink: string | null;
      snapshot: DashboardSnapshot;
    }>('/api/threads/start', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  /** Oldest first. `before` is an ISO time: pass the oldest loaded message's time to page back. */
  getThreadMessages: (threadId: string, limit = 16, before?: string) =>
    apiFetch<{ ok: boolean; threadId: string; messages: ThreadMessageItem[] }>(
      `/api/threads/${encodeURIComponent(threadId)}/messages?limit=${limit}${
        before ? `&before=${encodeURIComponent(before)}` : ''
      }`
    ),

  /** One message in full, for a timeline row the list endpoint returned truncated. */
  getThreadMessage: (threadId: string, messageId: string) =>
    apiFetch<{ ok: boolean; threadId: string; message: ThreadMessageItem }>(
      `/api/threads/${encodeURIComponent(threadId)}/messages/${encodeURIComponent(messageId)}`
    ),

  configureThread: (threadId: string, provider: string, model: string, skipSync = false) =>
    apiFetch<{ ok: boolean; snapshot: DashboardSnapshot }>(
      `/api/threads/${encodeURIComponent(threadId)}/configure`,
      {
        method: 'POST',
        body: JSON.stringify({ provider, model, skipSync }),
      }
    ),

  setThreadLane: (threadId: string, lane: 'min' | 'max') =>
    apiFetch<{ ok: boolean; snapshot: DashboardSnapshot }>(
      `/api/threads/${encodeURIComponent(threadId)}/lane`,
      {
        method: 'POST',
        body: JSON.stringify({ lane }),
      }
    ),

  confirmComms: (
    id: string,
    action: 'approved_sent' | 'archive' | 'request_revision',
    revisionNote?: string,
    opts?: {
      expectedBodyHash?: string;
      expectedEventId?: string | null;
      expectedLastInboundAt?: string | null;
      clientRequestId?: string;
      confirmNotDelivered?: boolean;
    }
  ) =>
    apiFetch<{ ok: boolean; snapshot: DashboardSnapshot }>(`/api/comms/${id}/confirm`, {
      method: 'POST',
      body: JSON.stringify({
        action,
        revisionNote,
        ...(opts?.expectedBodyHash ? { expectedBodyHash: opts.expectedBodyHash } : {}),
        ...(opts?.expectedEventId !== undefined ? { expectedEventId: opts.expectedEventId } : {}),
        ...(opts?.expectedLastInboundAt !== undefined
          ? { expectedLastInboundAt: opts.expectedLastInboundAt }
          : {}),
        ...(opts?.clientRequestId ? { clientRequestId: opts.clientRequestId } : {}),
        ...(opts?.confirmNotDelivered ? { confirmNotDelivered: true } : {}),
      }),
    }).then(assertMutationResult),

  mutateTracker: (id: string, mutation: { close?: boolean; dueDate?: string }) =>
    apiFetch<{ ok: boolean; snapshot: DashboardSnapshot }>(
      `/api/trackers/${encodeURIComponent(id)}/mutate`,
      {
        method: 'POST',
        body: JSON.stringify(mutation),
      }
    ),

  toggleRule: (id: string, active: boolean) =>
    apiFetch<{ ok: boolean; snapshot: DashboardSnapshot }>(`/api/rules/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ active }),
    }),

  deleteRule: (id: string) =>
    apiFetch<{ ok: boolean; snapshot: DashboardSnapshot }>(`/api/rules/${id}`, {
      method: 'DELETE',
    }),

  subscribePush: (sub: { endpoint: string; keys: { p256dh: string; auth: string } }) =>
    apiFetch<{ ok: boolean; snapshot: DashboardSnapshot }>('/api/push/subscribe', {
      method: 'POST',
      body: JSON.stringify(sub),
    }),

  testPush: () =>
    apiFetch<{ sent: number; failed: number }>('/api/push/test', {
      method: 'POST',
      body: '{}',
    }),

  transcribeAudio: async (blob: Blob) => {
    const fd = new FormData();
    fd.append('file', blob, 'voice.webm');
    return apiFetch<{ ok: boolean; text: string; durationSeconds: number; model: string }>(
      '/api/voice/transcribe',
      { method: 'POST', body: fd }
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

export function formatPktTime(iso: string | null | undefined): string {
  if (!iso) return '';
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Karachi',
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(iso)) + ' PKT';
  } catch {
    return iso;
  }
}

export function pktDateOffset(days: number, nowMs = Date.now()): string {
  const pkt = new Date(nowMs + 5 * 3600 * 1000 + days * 24 * 3600 * 1000);
  return pkt.toISOString().slice(0, 10);
}

export function tomorrowPktDate(): string {
  return pktDateOffset(1);
}

export function tomorrowMorningPktIso(): string {
  // PKT is fixed UTC+5 with no DST; 04:00 UTC is 09:00 PKT.
  return `${tomorrowPktDate()}T04:00:00.000Z`;
}

export function nextMondayPktDate(): string {
  const nowMs = Date.now();
  const pkt = new Date(nowMs + 5 * 3600 * 1000);
  const dow = pkt.getUTCDay(); // 0=Sun .. 6=Sat
  const daysUntilMon = dow === 0 ? 1 : 8 - dow;
  return pktDateOffset(daysUntilMon, nowMs);
}

export function safeHttpUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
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
