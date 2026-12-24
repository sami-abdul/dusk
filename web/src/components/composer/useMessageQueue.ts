import { useCallback, useEffect, useRef, useState } from 'react';
import type { DraftLaterActivity } from '@dusk/shared';
import {
  api,
  ApiError,
  type DecisionSelection,
  type ExpectedReplyItem,
  type ReplyAttachment,
} from '@/lib/api';
import { cardToast, cardToastRef } from '@/lib/cardToast';
import { NoAnswerError, unreachable } from '@/lib/reach';
import type { ActiveRunInfo, DashboardSnapshot, InboxCard, ThreadMessageItem } from '@/lib/types';
import {
  FILES_ONLY_MESSAGE,
  matchesDelivery,
  replyNeedle,
} from './reply-matching';

export type OptimisticDeliveryState = 'queued' | 'sending' | 'sent' | 'failed';

export interface QueueDispatchPayload {
  kind: 'reply' | 'decide';
  /** Raw typed text (used when restoring back to composer via Edit). */
  text: string;
  /** Exact outgoing message expected in T3 (used to reconcile against timeline). */
  outgoingText: string;
  expectedAskMessageId: string | null;
  /** Native T3 `user_input_request` `questionsHash` captured when queuing a plain `/reply`. */
  expectedQuestionsHash?: string | null;
  /** Decision item asks & proposed defaults captured when queuing a plain `/reply`. */
  expectedItems?: ExpectedReplyItem[];
  /** Original proposed default string per decision row index (preserved across Edit & reload). */
  decisionBaseDefaults?: Record<string, string>;
  /** `false` keeps the card open for chat follow-ups; `true` marks the card done on reply. */
  markDone: boolean;
  lane: 'min' | 'max' | null;
  attachments: ReplyAttachment[];
  decisions?: DecisionSelection[];
  /** The number of every item the ask had. A refused answer comes back with its own, whatever the card asks by then. */
  itemNumbers?: number[];
  /** Optional counts for decide toast wording. */
  remainingAfterDecide?: number;
  /** Message IDs present before enqueue, used to verify delivery safely across timeouts/reloads. */
  preSendMessageIds?: string[];
  hasPreSendBaseline?: boolean;
  /** Stable idempotency token reused if this queued item enters Verify -> Retry. */
  clientRequestId?: string;
  messageId?: string | null;
  startedAt?: number;
  /** Original File objects retained so clicking Edit on a failed bubble restores attachments too. */
  files?: File[];
  /** Newest later T3 message the operator saw when choosing Ask for the change anyway on a draft card. */
  sendAnyway?: string;
}

export interface QueuedMessageItem {
  id: string;
  cardId: string;
  text: string;
  outgoingText: string;
  needle: string;
  createdAt: string;
  /** When the person sent it again, as it was or changed. */
  againAt?: number;
  sentAtMs: number | null;
  delivery: OptimisticDeliveryState;
  errorMessage: string | null;
  errorStatus: number | null;
  timedOut: boolean;
  nonRetryable?: boolean;
  /** Set when the server asked before sending: something came after the draft in its thread. */
  laterActivity?: DraftLaterActivity | null;
  payload: QueueDispatchPayload;
}

export const AGENT_POLL_INTERVAL_MS = 2_000;
export const AGENT_POLL_MAX_MS = 90_000;

let seqCounter = 0;
function nextOptimisticId(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid) return `opt-${uuid}`;
  seqCounter += 1;
  return `opt-${Date.now().toString(36)}-${seqCounter.toString(36)}`;
}

/**
 * Pure helper: formats a user-facing error reason for network errors, HTTP 502/504/409, or offline.
 */
export function formatQueueErrorMessage(
  err: unknown,
  online = true,
  dispatched = false
): { message: string; status: number | null; timedOut: boolean; nonRetryable?: boolean } {
  if (!dispatched && !online) {
    return {
      message: `Not sent. ${unreachable()}`,
      status: 0,
      timedOut: false,
    };
  }
  const isApiErr = err instanceof ApiError;
  const status = isApiErr ? err.status : null;
  const raw = err instanceof Error && err.message ? err.message : 'Request failed';
  if (status === 409 && /already dispatched/i.test(raw)) {
    return { message: 'This request may have reached the thread. Verify delivery before retrying.', status, timedOut: true };
  }
  if (status === 504) {
    return {
      message: 'Timed out waiting for T3 (504) — check the thread before retrying.',
      status: 504,
      timedOut: true,
    };
  }
  // After a POST left the browser, treat any non-JSON gateway response, truncated 200 JSON,
  // connection/offline drop, OR generic 5xx without an explicit pre-delivery failure flag from
  // our server as delivery-unknown so the operator verifies in the thread before retrying.
  const isUncertain5xx =
    dispatched &&
    isApiErr &&
    status !== null &&
    status >= 500 &&
    !err.dispatchFailedBeforeDelivery;
  if (dispatched && (!isApiErr || !err.isServerJsonError || isUncertain5xx)) {
    return {
      message: !online
        ? 'Connection went offline after sending — verify in the thread before retrying.'
        : status
          ? `Unconfirmed server/gateway response (${status}) — verify in the thread before retrying.`
          : 'Connection lost after sending — verify in the thread before retrying.',
      status: status ?? 0,
      timedOut: true,
    };
  }
  if (status === 502) {
    return {
      message: raw.includes('502') ? raw : `Gateway error (502): ${raw}`,
      status: 502,
      timedOut: false,
    };
  }
  if (status === 409) {
    return {
      message: raw || 'This card updated while sending — review the new ask before retrying.',
      status: 409,
      timedOut: false,
      ...(isApiErr && err.retryable === false ? { nonRetryable: true } : {}),
    };
  }
  if (err instanceof NoAnswerError) {
    return {
      message: 'Connection lost after sending — verify in the thread before retrying.',
      status: 0,
      timedOut: true,
    };
  }
  return {
    message: raw,
    status,
    timedOut: false,
    ...(isApiErr && err.retryable === false ? { nonRetryable: true } : {}),
  };
}

// ---------------------------------------------------------------------------
// Pure FIFO Queue Transitions (shared by `useMessageQueue` and unit tests)
// ---------------------------------------------------------------------------

export function createQueuedMessageItem(
  cardId: string,
  payload: QueueDispatchPayload,
  nowIso = new Date().toISOString(),
  id = nextOptimisticId()
): QueuedMessageItem {
  const decisions = payload.decisions?.map((sel) => ({ ...sel }));
  const decisionBaseDefaults = payload.decisionBaseDefaults
    ? { ...payload.decisionBaseDefaults }
    : decisions && decisions.some((sel) => sel.expectedDefaultAction !== undefined && !sel.awaitOperator)
      ? Object.fromEntries(
          decisions
            .filter((sel) => sel.expectedDefaultAction !== undefined && !sel.awaitOperator)
            .map((sel) => [String(sel.index), sel.expectedDefaultAction!])
        )
      : undefined;
  const expectedItems = payload.expectedItems?.map((it) => ({ ...it }));
  return {
    id,
    cardId,
    text: payload.text,
    outgoingText: payload.outgoingText,
    needle: replyNeedle(payload.outgoingText),
    createdAt: nowIso,
    sentAtMs: null,
    delivery: 'queued',
    errorMessage: null,
    errorStatus: null,
    timedOut: false,
    payload: {
      ...payload,
      ...(decisions ? { decisions } : {}),
      ...(decisionBaseDefaults ? { decisionBaseDefaults } : {}),
      ...(expectedItems ? { expectedItems } : {}),
      clientRequestId: payload.clientRequestId ?? id,
    },
  };
}

/**
 * Returns the next FIFO item eligible to dispatch.
 * Holds queued items behind any currently `'sending'`, head-of-line `'failed'`, or actively
 * edited item so message order is strictly preserved until that item settles or finishes editing.
 */
export function nextDispatchableItem(
  items: QueuedMessageItem[],
  editingItemId?: string | null
): QueuedMessageItem | null {
  for (const item of items) {
    if (item.delivery === 'sending') return null;
    if (item.delivery === 'failed') return null;
    if (editingItemId && item.id === editingItemId) return null;
    if (item.delivery === 'queued') return item;
  }
  return null;
}

/**
 * Updates an existing `'queued'` or `'failed'` item IN PLACE at its exact slot index so editing
 * a head or middle queue entry never removes its slot or reorders it behind later messages.
 */
export function updateQueueItemInPlace(
  items: QueuedMessageItem[],
  id: string,
  payload: QueueDispatchPayload,
  freshClientRequestId?: string
): QueuedMessageItem[] {
  return items.map((item) => {
    if (item.id !== id || (item.delivery !== 'queued' && item.delivery !== 'failed')) {
      return item;
    }
    const nextRequestId =
      freshClientRequestId ??
      (payload.clientRequestId && payload.clientRequestId !== item.payload.clientRequestId
        ? payload.clientRequestId
        : nextOptimisticId());
    const decisions = payload.decisions?.map((sel) => ({ ...sel }));
    const decisionBaseDefaults = payload.decisionBaseDefaults
      ? { ...payload.decisionBaseDefaults }
      : decisions && decisions.some((sel) => sel.expectedDefaultAction !== undefined && !sel.awaitOperator)
        ? Object.fromEntries(
            decisions
              .filter((sel) => sel.expectedDefaultAction !== undefined && !sel.awaitOperator)
              .map((sel) => [String(sel.index), sel.expectedDefaultAction!])
          )
        : undefined;
    const expectedItems = payload.expectedItems?.map((it) => ({ ...it }));
    return {
      ...item,
      text: payload.text,
      outgoingText: payload.outgoingText,
      needle: replyNeedle(payload.outgoingText),
      sentAtMs: null,
      delivery: 'queued',
      errorMessage: null,
      errorStatus: null,
      timedOut: false,
      againAt: Date.now(),
      payload: {
        ...payload,
        ...(decisions ? { decisions } : {}),
        ...(decisionBaseDefaults ? { decisionBaseDefaults } : {}),
        ...(expectedItems ? { expectedItems } : {}),
        clientRequestId: nextRequestId,
        messageId: undefined,
        startedAt: undefined,
      },
    };
  });
}

export function markQueueItemSending(
  items: QueuedMessageItem[],
  id: string,
  startedAt = Date.now(),
  baseline?: string[]
): QueuedMessageItem[] {
  return items.map((item) => {
    if (item.id !== id) return item;
    // An answer to a question is good for this one attempt: a later Retry, also after a reload,
    // asks again instead of reusing it.
    const { sendAnyway: _answered, ...payload } = item.payload;
    return {
      ...item,
      payload: { ...payload, startedAt, preSendMessageIds: baseline ?? item.payload.preSendMessageIds },
      delivery: 'sending' as const,
      errorMessage: null,
      errorStatus: null,
      timedOut: false,
      nonRetryable: false,
    };
  });
}

export function markQueueItemSent(
  items: QueuedMessageItem[],
  id: string,
  sentAtMs = Date.now(),
  result?: { messageId?: string | null; dispatchedMessage: string }
): QueuedMessageItem[] {
  return items.map((item) => {
    if (item.id !== id) return item;
    const outgoingText = result?.dispatchedMessage ?? item.outgoingText;
    return {
      ...item, delivery: 'sent', sentAtMs, outgoingText, needle: replyNeedle(outgoingText),
      payload: { ...item.payload, outgoingText, messageId: result?.messageId },
    };
  });
}

export function markQueueItemFailed(
  items: QueuedMessageItem[],
  id: string,
  error: { message: string; status: number | null; timedOut: boolean; nonRetryable?: boolean },
  messageId?: string
): QueuedMessageItem[] {
  return items.map((item) =>
    item.id === id
      ? {
          ...item,
          delivery: 'failed',
          payload: { ...item.payload, messageId: messageId ?? item.payload.messageId },
          errorMessage: error.message,
          errorStatus: error.status,
          timedOut: error.timedOut,
          nonRetryable: error.nonRetryable === true,
        }
      : item
  );
}

export function resetFailedItemForRetry(
  items: QueuedMessageItem[],
  id: string
): QueuedMessageItem[] {
  return items.map((item) =>
    item.id === id && item.delivery === 'failed'
      ? {
          ...item,
          delivery: 'queued',
          errorMessage: null,
          errorStatus: null,
          timedOut: false,
          nonRetryable: false,
          laterActivity: null,
        }
      : item
  );
}

export function removeRemovableQueueItem(
  items: QueuedMessageItem[],
  id: string
): QueuedMessageItem[] {
  return items.filter(
    (item) => !(item.id === id && (item.delivery === 'queued' || item.delivery === 'failed'))
  );
}

export function matchesQueueItem(item: QueuedMessageItem, turn: ThreadMessageItem): boolean {
  const { payload } = item;
  return matchesDelivery(turn, item.cardId, {
    ...payload,
    clientRequestId: payload.clientRequestId ?? item.id,
    startedAt: payload.startedAt ?? Date.parse(item.createdAt),
    outgoing: item.outgoingText,
    needle: item.needle,
    attachments: payload.attachments.map((file) => file.path),
  }, item.delivery === 'sent');
}

/** Consume each echo once. A negative response can still be followed by a verified T3 turn. */
export function reconcileOptimisticWithTimeline(
  items: QueuedMessageItem[],
  timelineMessages: ThreadMessageItem[]
): QueuedMessageItem[] {
  if (items.length === 0 || timelineMessages.length === 0) return items;
  const used = new Set<string>();
  return items.filter((item) => {
    if (item.delivery !== 'sent' && item.delivery !== 'failed') return true;
    // Older outboxes stored a rejected idempotent retry as an ordinary 409.
    if (item.delivery === 'failed' && !item.timedOut && item.errorStatus !== 409) return true;
    const echo = timelineMessages.find((turn) => !used.has(turn.id) && matchesQueueItem(item, turn));
    if (!echo) return true;
    used.add(echo.id);
    return false;
  });
}

/** A queue can drain without ever starting a run when T3 deletes the last turn. */
export function hasAgentWorkEnded(
  activeRun: ActiveRunInfo | null, hasQueuedMessages: boolean, sawActiveRun: boolean, sawQueuedMessage: boolean
): boolean {
  return activeRun === null && !hasQueuedMessages && (sawActiveRun || sawQueuedMessage);
}

/**
 * Detects whether a fresh assistant reply arrived after the operator's send.
 */
export function hasNewerAssistantReply(
  timelineMessages: ThreadMessageItem[],
  sinceMs: number,
  baselineAssistantIds: ReadonlySet<string>
): boolean {
  return timelineMessages.some((m) => {
    if (m.role !== 'assistant') return false;
    if (baselineAssistantIds.has(m.id)) return false;
    const at = Date.parse(m.createdAt);
    return Number.isFinite(at) ? at >= sinceMs - 2_000 : true;
  });
}

export interface CardOutboxBadge {
  /** `unconfirmed`: one of them stopped, and may have arrived. */
  status: 'sending' | 'queued' | 'failed' | 'unconfirmed';
  count: number;
}

const OUTBOX_STORAGE_KEY = 'command-inbox:outbox:v1';

interface PersistedOutboxPayload {
  itemsByCard: Record<string, QueuedMessageItem[]>;
  pausedCards: string[];
  editingByCard?: Record<string, string>;
}

function saveOutboxToStorage(): void {
  if (typeof window === 'undefined' || !window.sessionStorage) return;
  try {
    const itemsByCard: Record<string, QueuedMessageItem[]> = {};
    for (const [cardId, list] of outboxByCard.entries()) {
      const serializable = list
        .filter((item) => item.delivery !== 'sent')
        .map((item) => ({
          ...item,
          payload: {
            ...item.payload,
            files: undefined,
          },
        }));
      if (serializable.length > 0) itemsByCard[cardId] = serializable;
    }
    if (Object.keys(itemsByCard).length === 0) {
      window.sessionStorage.removeItem(OUTBOX_STORAGE_KEY);
      return;
    }
    const editingByCard: Record<string, string> = {};
    for (const [cardId, itemId] of outboxEditingItemByCard.entries()) {
      const cardItems = itemsByCard[cardId];
      if (
        cardItems &&
        cardItems.some(
          (entry) =>
            entry.id === itemId && (entry.delivery === 'queued' || entry.delivery === 'failed')
        )
      ) {
        editingByCard[cardId] = itemId;
      }
    }
    const payload: PersistedOutboxPayload = {
      itemsByCard,
      pausedCards: Array.from(outboxPausedCards),
      ...(Object.keys(editingByCard).length > 0 ? { editingByCard } : {}),
    };
    window.sessionStorage.setItem(OUTBOX_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // ignore storage quota/privacy errors
  }
}

let outboxHydrated = false;
function ensureOutboxHydrated(): void {
  if (outboxHydrated) return;
  outboxHydrated = true;
  if (typeof window === 'undefined' || !window.sessionStorage) return;
  try {
    const raw = window.sessionStorage.getItem(OUTBOX_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Partial<PersistedOutboxPayload>;
    if (!parsed || typeof parsed !== 'object' || !parsed.itemsByCard) return;
    for (const [cardId, list] of Object.entries(parsed.itemsByCard)) {
      if (!Array.isArray(list) || list.length === 0) continue;
      const restored: QueuedMessageItem[] = [];
      for (const item of list) {
        if (!item || typeof item !== 'object' || typeof item.id !== 'string') continue;
        if (item.delivery === 'sent') continue;
        if (item.delivery === 'sending') {
          // A reload interrupted an in-flight request: treat delivery as unknown and never replay.
          restored.push({
            ...item,
            delivery: 'failed',
            timedOut: true,
            errorStatus: 0,
            errorMessage: 'Page reloaded while sending — verify in the thread before retrying.',
          });
        } else {
          restored.push(item);
        }
      }
      if (restored.length > 0) {
        outboxByCard.set(cardId, restored);
        // Pause restored cards so reloading never auto-dispatches uncertain or queued messages.
        outboxPausedCards.add(cardId);
      }
    }
    if (Array.isArray(parsed.pausedCards)) {
      for (const id of parsed.pausedCards) {
        if (outboxByCard.has(id)) outboxPausedCards.add(id);
      }
    }
    if (parsed.editingByCard && typeof parsed.editingByCard === 'object') {
      for (const [cardId, itemId] of Object.entries(parsed.editingByCard)) {
        if (typeof itemId !== 'string') continue;
        const cardItems = outboxByCard.get(cardId);
        if (
          cardItems &&
          cardItems.some(
            (entry) =>
              entry.id === itemId &&
              (entry.delivery === 'queued' || (entry.delivery === 'failed' && !entry.timedOut))
          )
        ) {
          outboxEditingItemByCard.set(cardId, itemId);
        }
      }
    }
    saveOutboxToStorage();
  } catch {
    // ignore malformed storage
  }
}

const outboxByCard = new Map<string, QueuedMessageItem[]>();
const outboxDispatching = new Set<string>();
const outboxPausedCards = new Set<string>();
const outboxEditingItemByCard = new Map<string, string>();
const outboxListeners = new Set<() => void>();

function notifyOutboxListeners(): void {
  for (const fn of outboxListeners) {
    try {
      fn();
    } catch {
      // ignore listener errors
    }
  }
}

export function getCardOutboxItems(cardId: string): QueuedMessageItem[] {
  ensureOutboxHydrated();
  return outboxByCard.get(cardId) ?? [];
}

export function isCardOutboxPaused(cardId: string): boolean {
  ensureOutboxHydrated();
  return outboxPausedCards.has(cardId);
}

export function getCardEditingItemId(cardId: string): string | null {
  ensureOutboxHydrated();
  return outboxEditingItemByCard.get(cardId) ?? null;
}

export function setCardOutboxItems(
  cardId: string,
  updater: (prev: QueuedMessageItem[]) => QueuedMessageItem[]
): QueuedMessageItem[] {
  ensureOutboxHydrated();
  const prev = outboxByCard.get(cardId) ?? [];
  const next = updater(prev);
  if (next.length === 0) {
    outboxByCard.delete(cardId);
    outboxPausedCards.delete(cardId);
    outboxEditingItemByCard.delete(cardId);
  } else {
    outboxByCard.set(cardId, next);
    const editingId = outboxEditingItemByCard.get(cardId);
    if (
      editingId &&
      !next.some(
        (item) =>
          item.id === editingId &&
          (item.delivery === 'queued' || (item.delivery === 'failed' && !item.timedOut))
      )
    ) {
      outboxEditingItemByCard.delete(cardId);
    }
  }
  saveOutboxToStorage();
  notifyOutboxListeners();
  return next;
}

export function clearAllCardOutboxes(): void {
  outboxHydrated = true;
  outboxByCard.clear();
  outboxDispatching.clear();
  outboxPausedCards.clear();
  outboxEditingItemByCard.clear();
  saveOutboxToStorage();
  notifyOutboxListeners();
}

/** Resets in-memory outbox cache without touching `sessionStorage` (simulates a browser reload in tests). */
export function resetOutboxMemoryForTest(): void {
  outboxHydrated = false;
  outboxByCard.clear();
  outboxDispatching.clear();
  outboxPausedCards.clear();
  outboxEditingItemByCard.clear();
}

/** Clears timed-out unconfirmed bubbles for a card once Verify, Retry, or Dismiss resolves them. */
export function resolveUnconfirmedOutboxItems(cardId: string, requestId?: string): void {
  ensureOutboxHydrated();
  const next = setCardOutboxItems(cardId, (prev) =>
    prev.filter((item) => !(item.delivery === 'failed' && item.timedOut &&
      (!requestId || (item.payload.clientRequestId ?? item.id) === requestId)))
  );
  // Whenever trailing queued messages remain after an uncertain timeout is resolved, explicitly
  // pause the card so they never auto-dispatch unexpectedly AND immediately show Send/Edit/Cancel.
  if (next.some((item) => item.delivery === 'queued')) {
    outboxPausedCards.add(cardId);
  } else {
    outboxPausedCards.delete(cardId);
  }
  saveOutboxToStorage();
  notifyOutboxListeners();
}

/**
 * Drops stale timed-out bubbles AND stale queued bubbles bound to an older ask when a newer ask
 * arrives (or on mount/hydration), so ask B is never blocked by an un-verifiable timed-out item
 * or answered by an old queued message. Non-timed-out failed bubbles (e.g. HTTP 409) remain
 * visible with Edit and Dismiss controls so the operator's text is never lost.
 */
export function clearStaleOutboxForAsk(
  cardId: string,
  nextAskMessageId: string | null,
  nextQuestionsHash?: string | null
): void {
  ensureOutboxHydrated();
  const next = setCardOutboxItems(cardId, (prev) =>
    prev.filter((item) => {
      const staleAsk = (item.payload.expectedAskMessageId ?? null) !== (nextAskMessageId ?? null);
      const staleQuestions = Boolean(
        nextQuestionsHash !== undefined &&
          item.payload.expectedQuestionsHash &&
          item.payload.expectedQuestionsHash !== nextQuestionsHash
      );
      if (!staleAsk && !staleQuestions) return true;
      if (item.delivery === 'failed' && item.timedOut) return false;
      if (staleAsk && item.delivery === 'queued') return false;
      return true;
    })
  );
  if (!next.some((item) => item.delivery === 'queued' || item.delivery === 'failed')) {
    outboxPausedCards.delete(cardId);
    saveOutboxToStorage();
    notifyOutboxListeners();
  }
}

export function getCardOutboxBadgeMap(): Map<string, CardOutboxBadge> {
  ensureOutboxHydrated();
  const map = new Map<string, CardOutboxBadge>();
  for (const [cardId, list] of outboxByCard.entries()) {
    const failed = list.filter((i) => i.delivery === 'failed').length;
    const sending = list.filter((i) => i.delivery === 'sending').length;
    const queued = list.filter((i) => i.delivery === 'queued').length;
    if (failed > 0) {
      map.set(cardId, { status: 'failed', count: failed });
    } else if (sending > 0) {
      map.set(cardId, { status: 'sending', count: sending + queued });
    } else if (queued > 0) {
      map.set(cardId, { status: 'queued', count: queued });
    }
  }
  return map;
}

/** Subscribes to background send/queue/failure badges across all cards for queue rows. */
export function useCardOutboxBadges(): Map<string, CardOutboxBadge> {
  const [badges, setBadges] = useState<Map<string, CardOutboxBadge>>(() => getCardOutboxBadgeMap());
  useEffect(() => {
    const sync = () => setBadges(getCardOutboxBadgeMap());
    outboxListeners.add(sync);
    sync();
    return () => {
      outboxListeners.delete(sync);
    };
  }, []);
  return badges;
}

// ---------------------------------------------------------------------------
// React Hook
// ---------------------------------------------------------------------------

export interface UseMessageQueueArgs {
  card: Pick<InboxCard, 'id' | 'title' | 'summary' | 'threadId' | 'askMessageId'>;
  timelineMessages: ThreadMessageItem[];
  /** Called immediately after enqueue so the composer clears without waiting for the network. */
  onClearComposer?: () => void;
  /** Called when the operator taps Edit on a failed/queued bubble to restore text, files, decisions, and uploaded attachment paths. */
  onRestoreDraft?: (
    text: string,
    files: File[],
    decisions?: DecisionSelection[],
    attachments?: ReplyAttachment[],
    opts?: {
      replaceExisting?: boolean;
      decisionBaseDefaults?: Record<string, string>;
      expectedQuestionsHash?: string | null;
      /** The ask the bubble was written for. */
      expectedAskMessageId?: string | null;
    }
  ) => void;
  /** Updates the app's live DashboardSnapshot after each reply/decide response. */
  onSnapshot: (snapshot: DashboardSnapshot) => void;
  /** Fetches fresh thread messages from `/api/threads/:id/messages`. */
  onRefreshTimeline?: () => Promise<void> | void;
  /** Optional callback when a send times out or drops connection (504 / network loss) so the Verify banner persists across reloads. */
  onUnconfirmedTimeout?: (payload: QueueDispatchPayload, startedAt: number) => void;
  /** Optional callback when a message is delivered successfully (e.g. to update scoped Up-arrow recall). */
  onDelivered?: (payload: QueueDispatchPayload) => void;
  /** Optional connectivity flag; defaults to `navigator.onLine`. */
  online?: boolean;
  /** Optional active T3 run for this thread so working state never stops prematurely on progress updates. */
  activeRun?: ActiveRunInfo | null;
  /** True when the thread still has queued user messages awaiting execution. */
  hasQueuedMessages?: boolean;
  /** When true, delegate timeline refresh polling to `useThreadTimeline` to avoid duplicate intervals. */
  disableInternalPolling?: boolean;
  /** Override poll interval / timeout in tests. */
  pollIntervalMs?: number;
  maxPollMs?: number;
}

/**
 * True T3-parity persistent optimistic chat queue for CardDetail:
 * 1. Enqueues outgoing bubbles immediately into a persistent per-card outbox store so switching
 *    to another card never drops in-flight loaders, queued items, or failure/retry states.
 * 2. Dispatches strictly FIFO via `api.replyCard` or `api.decideCard`, continuing in the
 *    background even if the operator switches to another card.
 * 3. Reconciles `'sent'` bubbles cleanly when the real user message appears from `/api/threads/:id/messages`.
 * 4. Polls every 2s (up to 90s or until a newer assistant turn arrives) with `agentWorking: true`
 *    so fresh assistant responses appear live in the conversation.
 * 5. On error (offline, network, 502, 504, 409): transitions bubble to `'failed'` with exact reason,
 *    one-tap Retry & Edit controls, and a card-linked toast.
 */
export function useMessageQueue({
  card,
  timelineMessages,
  onClearComposer,
  onRestoreDraft,
  onSnapshot,
  onRefreshTimeline,
  onUnconfirmedTimeout,
  onDelivered,
  online = typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean' ? navigator.onLine : true,
  activeRun = null,
  hasQueuedMessages = false,
  disableInternalPolling = false,
  pollIntervalMs = AGENT_POLL_INTERVAL_MS,
  maxPollMs = AGENT_POLL_MAX_MS,
}: UseMessageQueueArgs) {
  const [items, setItems] = useState<QueuedMessageItem[]>(() => getCardOutboxItems(card.id));
  const [paused, setPaused] = useState<boolean>(() => isCardOutboxPaused(card.id));
  const [editingItemId, setEditingItemId] = useState<string | null>(() => getCardEditingItemId(card.id));
  const [agentWorking, setAgentWorking] = useState(false);
  const [agentWorkingSince, setAgentWorkingSince] = useState<number | null>(null);

  const timelineRef = useRef<ThreadMessageItem[]>(timelineMessages);
  timelineRef.current = timelineMessages;
  const onlineRef = useRef(online);
  onlineRef.current = online;
  const activeRunRef = useRef<ActiveRunInfo | null>(activeRun);
  activeRunRef.current = activeRun;
  const hasQueuedMessagesRef = useRef<boolean>(hasQueuedMessages);
  hasQueuedMessagesRef.current = hasQueuedMessages;
  const sawActiveRunRef = useRef(false);
  const sawQueuedMessageRef = useRef(false);
  const mountedRef = useRef(true);
  const cardRef = useRef(card);
  cardRef.current = card;
  const onSnapshotRef = useRef(onSnapshot);
  onSnapshotRef.current = onSnapshot;
  const onRefreshTimelineRef = useRef(onRefreshTimeline);
  onRefreshTimelineRef.current = onRefreshTimeline;
  const onUnconfirmedTimeoutRef = useRef(onUnconfirmedTimeout);
  onUnconfirmedTimeoutRef.current = onUnconfirmedTimeout;
  const onDeliveredRef = useRef(onDelivered);
  onDeliveredRef.current = onDelivered;

  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const pollStopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pollBaselineIdsRef = useRef<Set<string>>(new Set());
  const pollStartedAtRef = useRef<number>(0);

  const updateItems = useCallback(
    (updater: (prev: QueuedMessageItem[]) => QueuedMessageItem[], targetCardId = cardRef.current.id) => {
      return setCardOutboxItems(targetCardId, updater);
    },
    []
  );

  const stopAgentPolling = useCallback(() => {
    sawActiveRunRef.current = false;
    sawQueuedMessageRef.current = false;
    if (pollTimerRef.current !== null) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    if (pollStopTimerRef.current !== null) {
      clearTimeout(pollStopTimerRef.current);
      pollStopTimerRef.current = null;
    }
    if (mountedRef.current) {
      setAgentWorking(false);
      setAgentWorkingSince(null);
    }
  }, []);

  // Subscribe to persistent outbox updates for the active card (survives card switches & reloads).
  useEffect(() => {
    const sync = () => {
      if (mountedRef.current) {
        setItems(getCardOutboxItems(card.id));
        setPaused(isCardOutboxPaused(card.id));
        setEditingItemId(getCardEditingItemId(card.id));
      }
    };
    outboxListeners.add(sync);
    sync();
    // If a reload interrupted an in-flight message, ensure the Verify banner is restored too.
    const restoredTimedOut = getCardOutboxItems(card.id).find(
      (item) => item.delivery === 'failed' && item.timedOut
    );
    if (restoredTimedOut && card.threadId && onUnconfirmedTimeoutRef.current) {
      onUnconfirmedTimeoutRef.current(
        {
          ...restoredTimedOut.payload,
          clientRequestId: restoredTimedOut.payload.clientRequestId ?? restoredTimedOut.id,
        },
        restoredTimedOut.payload.startedAt ?? Date.parse(restoredTimedOut.createdAt)
      );
    }
    stopAgentPolling();
    return () => {
      outboxListeners.delete(sync);
    };
  }, [card.id, card.threadId, stopAgentPolling]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stopAgentPolling();
    };
  }, [stopAgentPolling]);

  // Reconcile sent optimistic messages and detect live run completion whenever timeline or run state updates.
  // Never stop working on an intermediate progress update while a T3 run is still active or queued turns remain.
  useEffect(() => {
    const currentList = getCardOutboxItems(card.id);
    const reconciled = reconcileOptimisticWithTimeline(currentList, timelineMessages);
    if (reconciled.length !== currentList.length) {
      const recovered = currentList.find((item) => item.delivery === 'failed' && !reconciled.includes(item));
      if (recovered) {
        // Recovery must not release trailing replies without a deliberate resume.
        if (reconciled.some((item) => item.delivery === 'queued')) outboxPausedCards.add(card.id);
        onDeliveredRef.current?.({
          ...recovered.payload, clientRequestId: recovered.payload.clientRequestId ?? recovered.id,
        });
        void api.syncNow().then(onSnapshotRef.current).catch(() => undefined);
      }
      setCardOutboxItems(card.id, () => reconciled);
    }
    if (!agentWorking) return;
    if (activeRun !== null) sawActiveRunRef.current = true;
    if (hasQueuedMessages) sawQueuedMessageRef.current = true;
    if (activeRun !== null || hasQueuedMessages) return;
    if (
      hasAgentWorkEnded(activeRun, hasQueuedMessages, sawActiveRunRef.current, sawQueuedMessageRef.current) ||
      Date.now() - pollStartedAtRef.current >= maxPollMs ||
      hasNewerAssistantReply(timelineMessages, pollStartedAtRef.current, pollBaselineIdsRef.current)
    ) {
      stopAgentPolling();
    }
  }, [card.id, timelineMessages, items, agentWorking, activeRun, hasQueuedMessages, maxPollMs, stopAgentPolling]);

  // A lost POST response may precede the projection by several seconds. Only read
  // history here, never retry a write on a timer.
  const uncertainId = items.find((item) => item.delivery === 'failed' && item.timedOut)?.id;
  useEffect(() => {
    if (!uncertainId || !online || !card.threadId) return;
    const refresh = () => void Promise.resolve(onRefreshTimelineRef.current?.()).catch(() => undefined);
    refresh();
    const timer = setInterval(refresh, pollIntervalMs);
    const stop = setTimeout(() => clearInterval(timer), maxPollMs);
    return () => { clearInterval(timer); clearTimeout(stop); };
  }, [card.threadId, uncertainId, online, pollIntervalMs, maxPollMs]);

  const startAgentPolling = useCallback(() => {
    if (!cardRef.current.threadId || !mountedRef.current) return;
    stopAgentPolling();
    const now = Date.now();
    pollStartedAtRef.current = now;
    sawActiveRunRef.current = activeRunRef.current !== null;
    sawQueuedMessageRef.current = hasQueuedMessagesRef.current;
    pollBaselineIdsRef.current = new Set(
      timelineRef.current.filter((m) => m.role === 'assistant').map((m) => m.id)
    );
    if (mountedRef.current) {
      setAgentWorking(true);
      setAgentWorkingSince(now);
    }
    if (!disableInternalPolling) {
      pollTimerRef.current = setInterval(() => {
        if (!mountedRef.current) {
          stopAgentPolling();
          return;
        }
        if (
          activeRunRef.current === null &&
          !hasQueuedMessagesRef.current &&
          Date.now() - pollStartedAtRef.current >= maxPollMs
        ) {
          stopAgentPolling();
          return;
        }
        void Promise.resolve(onRefreshTimelineRef.current?.()).catch(() => undefined);
      }, pollIntervalMs);
    }

    pollStopTimerRef.current = setTimeout(() => {
      if (activeRunRef.current === null && !hasQueuedMessagesRef.current) {
        stopAgentPolling();
      }
    }, maxPollMs);
  }, [stopAgentPolling, disableInternalPolling, pollIntervalMs, maxPollMs]);

  const pumpQueue = useCallback(async (targetCard: Pick<InboxCard, 'id' | 'title' | 'summary' | 'threadId' | 'askMessageId'> = cardRef.current) => {
    const dispatchCardId = targetCard.id;
    if (outboxDispatching.has(dispatchCardId) || outboxPausedCards.has(dispatchCardId)) return;
    const candidate = nextDispatchableItem(
      getCardOutboxItems(dispatchCardId),
      getCardEditingItemId(dispatchCardId)
    );
    if (!candidate) return;

    outboxDispatching.add(dispatchCardId);
    const toastLink = cardToastRef(targetCard);
    const dispatchStartedAt = Date.now();

    const baseline = cardRef.current.id === dispatchCardId ? timelineRef.current.map((turn) => turn.id) : undefined;
    // Read before marking: marking the item as sending drops the answer from what is kept.
    const sendAnyway = candidate.payload.sendAnyway;
    const sending = setCardOutboxItems(dispatchCardId, (prev) =>
      markQueueItemSending(prev, candidate.id, dispatchStartedAt, baseline)
    );
    const payload = sending.find((item) => item.id === candidate.id)!.payload;
    const waitedMs = Math.max(0, dispatchStartedAt - (candidate.againAt ?? Date.parse(candidate.createdAt)));
    let dispatched = false;

    try {
      if (!onlineRef.current) {
        throw new Error(unreachable());
      }
      dispatched = true;

      let receipt: { messageId?: string | null; dispatchedMessage: string };
      if (payload.kind === 'decide' && payload.decisions && payload.decisions.length > 0) {
        const result = await api.decideCard(dispatchCardId, {
          decisions: payload.decisions,
          expectedAskMessageId: payload.expectedAskMessageId,
          note: payload.text || undefined,
          lane: payload.lane,
          attachments: payload.attachments,
          markDone: payload.markDone,
          clientRequestId: payload.clientRequestId ?? candidate.id,
          waitedMs,
        });
        receipt = result;
        onSnapshotRef.current(result.snapshot);
        const count = payload.decisions.length;
        if (result.allResolved) {
          cardToast.success(count === 1 ? 'Answer sent' : `${count} answers sent`, {
            ...toastLink,
            description: 'Card closed.',
          });
        } else {
          const left = payload.remainingAfterDecide ?? 0;
          cardToast.success(count === 1 ? 'Answer sent' : `${count} answers sent`, {
            ...toastLink,
            description:
              left > 0
                ? `${left} ${left === 1 ? 'item is' : 'items are'} still open on this card.`
                : undefined,
          });
        }
        if (result.askSuperseded) {
          cardToast.warning('The agent asked again while you answered', {
            ...toastLink,
            description: 'Your reply went through. The card stays open with the newer ask.',
          });
        }
      } else {
        const result = await api.replyCard(
          dispatchCardId,
          payload.text || FILES_ONLY_MESSAGE,
          {
            expectedAskMessageId: payload.expectedAskMessageId,
            expectedQuestionsHash: payload.expectedQuestionsHash,
            expectedItems: payload.expectedItems,
            markDone: payload.markDone,
            lane: payload.lane,
            attachments: payload.attachments,
            clientRequestId: payload.clientRequestId ?? candidate.id,
            waitedMs,
            ...(sendAnyway ? { sendAnyway } : {}),
          }
        );
        receipt = result;
        onSnapshotRef.current(result.snapshot);
        cardToast.success(
          targetCard.threadId
            ? result.keptOpen
              ? 'Message sent to thread'
              : 'Reply sent to T3 thread'
            : 'Marked done locally (no T3 thread linked)',
          toastLink
        );
        if (result.askSuperseded) {
          cardToast.warning('The agent asked again while you replied', {
            ...toastLink,
            description: 'Your reply went through. The card stays open with the newer ask.',
          });
        }
      }

      const sentAtMs = Date.now();
      onDeliveredRef.current?.(payload);
      setCardOutboxItems(dispatchCardId, (prev) => {
        const updated = markQueueItemSent(prev, candidate.id, sentAtMs, receipt);
        if (cardRef.current.id === dispatchCardId && targetCard.threadId) {
          return reconcileOptimisticWithTimeline(updated, timelineRef.current);
        }
        return updated;
      });

      if (mountedRef.current && cardRef.current.id === dispatchCardId) {
        void Promise.resolve(onRefreshTimelineRef.current?.()).catch(() => undefined);
        startAgentPolling();
      }
    } catch (err) {
      const formatted = formatQueueErrorMessage(err, onlineRef.current, dispatched);
      if (err instanceof ApiError && err.laterActivity) {
        // Nothing was sent: hold the bubble at the head of the queue and let the card ask.
        const laterActivity = err.laterActivity;
        setCardOutboxItems(dispatchCardId, (prev) =>
          markQueueItemFailed(prev, candidate.id, formatted).map((item) =>
            item.id === candidate.id ? { ...item, laterActivity } : item
          )
        );
        return;
      }
      const askChangedDuringFlight =
        cardRef.current.id === dispatchCardId &&
        (cardRef.current.askMessageId ?? null) !== (candidate.payload.expectedAskMessageId ?? null);
      if (formatted.timedOut && askChangedDuringFlight) {
        // Drop the in-flight timed-out ask-A item itself (still marked 'sending') plus any
        // other stale ask-A items so ask B's queue is never blocked permanently.
        setCardOutboxItems(dispatchCardId, (prev) => prev.filter((item) => item.id !== candidate.id));
        clearStaleOutboxForAsk(dispatchCardId, cardRef.current.askMessageId ?? null);
        // Its text goes back to the composer with the line that says it may have reached the agent.
        onUnconfirmedTimeoutRef.current?.({ ...payload, clientRequestId: payload.clientRequestId ?? candidate.id }, dispatchStartedAt);
        cardToast.warning('Previous reply could not be confirmed before a newer ask arrived', {
          ...toastLink,
          description: 'Review the thread and the new ask before responding.',
        });
      } else {
        // Keep the failed/timed-out item at the head of the queue so any subsequent queued messages
        // stay blocked in strict FIFO order and never send ahead of an unconfirmed or failed turn.
        const messageId = err instanceof ApiError ? err.messageId : undefined;
        setCardOutboxItems(dispatchCardId, (prev) => markQueueItemFailed(prev, candidate.id, formatted, messageId));
        if (formatted.timedOut && targetCard.threadId && onUnconfirmedTimeoutRef.current) {
          onUnconfirmedTimeoutRef.current(
            { ...payload, messageId, clientRequestId: payload.clientRequestId ?? candidate.id },
            dispatchStartedAt
          );
          cardToast.warning('Delivery could not be confirmed', {
            ...toastLink,
            description: 'Open this card to verify in the thread before sending anything else.',
          });
        } else {
          cardToast.error(
            formatted.nonRetryable
              ? 'Check original thread in T3'
              : formatted.status === 409
                ? 'This card changed'
                : formatted.timedOut
                  ? 'Delivery unconfirmed'
                  : 'Reply not sent',
            {
              ...toastLink,
              description: formatted.message,
            }
          );
        }
      }
      if (formatted.status === 409) {
        void api.getSnapshot().then(onSnapshotRef.current).catch(() => undefined);
      }
    } finally {
      outboxDispatching.delete(dispatchCardId);
      if (
        nextDispatchableItem(
          getCardOutboxItems(dispatchCardId),
          getCardEditingItemId(dispatchCardId)
        )
      ) {
        queueMicrotask(() => {
          void pumpQueue(targetCard);
        });
      }
    }
  }, [startAgentPolling]);

  /**
   * Immediately updates the edited bubble IN PLACE at its original slot when `editingItemId` is
   * active, or appends a new optimistic outgoing bubble (`'sending'` if idle, `'queued'` if busy),
   * clears the composer, and kicks the FIFO dispatcher unless the card's queue is paused.
   */
  const enqueue = useCallback(
    (payload: QueueDispatchPayload): QueuedMessageItem => {
      const targetCard = cardRef.current;
      const existing = getCardOutboxItems(targetCard.id);
      const activeEditId = getCardEditingItemId(targetCard.id);
      const editingTarget = activeEditId
        ? existing.find(
            (entry) =>
              entry.id === activeEditId &&
              (entry.delivery === 'queued' || (entry.delivery === 'failed' && !entry.timedOut))
          )
        : undefined;

      if (editingTarget) {
        outboxEditingItemByCard.delete(targetCard.id);
        const nextList = updateItems(
          (prev) => updateQueueItemInPlace(prev, editingTarget.id, payload),
          targetCard.id
        );
        onClearComposer?.();
        const stillPaused =
          outboxPausedCards.has(targetCard.id) &&
          nextList.some((entry) => entry.delivery === 'queued' || entry.delivery === 'failed');
        if (stillPaused) {
          const pendingCount = nextList.filter(
            (entry) => entry.delivery === 'queued' || entry.delivery === 'failed'
          ).length;
          cardToast.info('Updated queued message', {
            ...cardToastRef(targetCard),
            description:
              pendingCount > 1
                ? `Kept in its original queue slot. Send queue (${pendingCount}) to dispatch in order.`
                : 'Send the paused message when ready.',
          });
        } else {
          outboxPausedCards.delete(targetCard.id);
          void pumpQueue(targetCard);
        }
        return nextList.find((entry) => entry.id === editingTarget.id) ?? editingTarget;
      }

      const item = createQueuedMessageItem(targetCard.id, payload);
      const hasPausedHold =
        outboxPausedCards.has(targetCard.id) &&
        existing.some((entry) => entry.delivery === 'queued' || entry.delivery === 'failed');
      // Never unpause or leapfrog ahead of paused items A and B when submitting C; append in
      // strict FIFO order and let the operator explicitly send/edit/cancel paused messages.
      if (!hasPausedHold) {
        outboxPausedCards.delete(targetCard.id);
      }
      updateItems((prev) => [...prev, item], targetCard.id);
      onClearComposer?.();
      if (hasPausedHold) {
        cardToast.info('Added to paused queue', {
          ...cardToastRef(targetCard),
          description: 'Send or clear earlier paused messages in order to resume dispatch.',
        });
      } else {
        void pumpQueue(targetCard);
      }
      return getCardOutboxItems(targetCard.id).find((entry) => entry.id === item.id) ?? item;
    },
    [updateItems, onClearComposer, pumpQueue]
  );

  /**
   * Retries a failed bubble (or resumes a paused queued bubble) in place and resumes FIFO dispatch.
   * `sendAnyway` names the newest later message the operator saw when the server asked first.
   */
  const retryItem = useCallback(
    (id: string, opts?: { sendAnyway?: string }) => {
      const targetCard = cardRef.current;
      if (outboxEditingItemByCard.get(targetCard.id) === id) {
        outboxEditingItemByCard.delete(targetCard.id);
      }
      outboxPausedCards.delete(targetCard.id);
      updateItems(
        (prev) =>
          resetFailedItemForRetry(prev, id).map((item) =>
            item.id === id
              ? { ...item, againAt: Date.now(), payload: { ...item.payload, ...(opts?.sendAnyway && { sendAnyway: opts.sendAnyway }) } }
              : item
          ),
        targetCard.id
      );
      void pumpQueue(targetCard);
    },
    [updateItems, pumpQueue]
  );

  /**
   * Opens a failed or queued bubble for editing IN PLACE (keeping its exact slot index in the
   * queue and persisting `editingItemId` across reloads) and restores its text, decisions, and
   * attachments into the composer. Pauses dispatch behind a failed/paused edit so subsequent
   * queued messages never jump ahead.
   */
  const editItem = useCallback(
    (id: string) => {
      const targetCard = cardRef.current;
      const list = getCardOutboxItems(targetCard.id);
      const found = list.find(
        (item) =>
          item.id === id &&
          (item.delivery === 'queued' || (item.delivery === 'failed' && !item.timedOut))
      );
      if (!found) return;
      const prevEditingId = outboxEditingItemByCard.get(targetCard.id) ?? null;
      const hasSending = list.some((item) => item.delivery === 'sending');
      const hasOtherPending = list.some(
        (item) => item.id !== id && (item.delivery === 'queued' || item.delivery === 'failed')
      );
      if (!hasSending && hasOtherPending) {
        outboxPausedCards.add(targetCard.id);
      }
      outboxEditingItemByCard.set(targetCard.id, id);
      saveOutboxToStorage();
      notifyOutboxListeners();
      if (prevEditingId !== id) {
        onRestoreDraft?.(
          found.text,
          found.payload.files ?? [],
          found.payload.decisions,
          found.payload.attachments,
          {
            replaceExisting: prevEditingId !== null,
            decisionBaseDefaults: found.payload.decisionBaseDefaults,
            expectedQuestionsHash: found.payload.expectedQuestionsHash,
            expectedAskMessageId: found.payload.expectedAskMessageId,
          }
        );
      }
    },
    [onRestoreDraft]
  );

  /** Exits in-place edit mode without removing or reordering the queued bubble. */
  const cancelEdit = useCallback(() => {
    const targetCard = cardRef.current;
    if (!outboxEditingItemByCard.has(targetCard.id)) return;
    outboxEditingItemByCard.delete(targetCard.id);
    saveOutboxToStorage();
    notifyOutboxListeners();
    if (!outboxPausedCards.has(targetCard.id)) {
      void pumpQueue(targetCard);
    }
  }, [pumpQueue]);

  /** Cancels a queued (or dismisses a failed) bubble before it dispatches. */
  const cancelQueued = useCallback(
    (id: string) => {
      const targetCard = cardRef.current;
      const wasPaused = outboxPausedCards.has(targetCard.id);
      if (outboxEditingItemByCard.get(targetCard.id) === id) {
        outboxEditingItemByCard.delete(targetCard.id);
      }
      const next = updateItems((prev) => removeRemovableQueueItem(prev, id), targetCard.id);
      if (!wasPaused && !next.some((item) => item.delivery === 'failed')) {
        outboxPausedCards.delete(targetCard.id);
        saveOutboxToStorage();
        notifyOutboxListeners();
        void pumpQueue(targetCard);
      }
    },
    [updateItems, pumpQueue]
  );

  const sending = items.some((item) => item.delivery === 'sending');
  const queuedCount = items.filter((item) => item.delivery === 'queued').length;
  const failedCount = items.filter((item) => item.delivery === 'failed').length;

  return {
    // Hide a projected turn even when its POST is still completing. Keep the
    // in-flight entry in the FIFO until its original request settles.
    items: items.filter((item) => item.delivery !== 'sending' ||
      !timelineMessages.some((turn) => matchesQueueItem(item, turn))),
    paused,
    editingItemId,
    sending,
    queuedCount,
    failedCount,
    agentWorking,
    agentWorkingSince,
    enqueue,
    retryItem,
    editItem,
    cancelEdit,
    cancelQueued,
    stopAgentPolling,
  };
}

export type MessageQueueState = ReturnType<typeof useMessageQueue>;
