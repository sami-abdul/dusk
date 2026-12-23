import type { DraftLaterActivity } from '@dusk/shared';
import { toast } from '@/components/liquid-glass/glass-toast';
import { ApiError, api } from '@/lib/api';
import { isPendingDraft } from '@/lib/comms';
import { clearScopedDraft, scopedDraftKey, sha256Hex, writeScopedDraft } from '@/lib/draft-store';
import type { CommsItem, DashboardSnapshot } from '@/lib/types';

/**
 * Asking an agent to change a draft, and what this browser remembers about requests on their way:
 * one request ID per draft, body and note, and every request whose outcome nobody knows. The
 * memory survives a reload, so a request is never repeated by accident.
 */

export interface UncertainCommsRevision {
  commsId: string;
  workspace: string;
  bodyHash: string;
  note: string;
  text: string;
  storageKey: string;
  clientRequestId: string;
  detail: string;
  duplicateConflict: boolean;
}

const UNCERTAIN_REVISION_PREFIX = 'ci.commsUncertainRev.';
const commsRequestIdMemory = new Map<string, string>();
const uncertainRevisionMemory = new Map<string, UncertainCommsRevision>();

export function commsUncertainRevisionStorageKey(workspaceId: string, commsId: string): string {
  return `${UNCERTAIN_REVISION_PREFIX}${workspaceId}::${commsId}`;
}

export function writeUncertainCommsRevision(record: UncertainCommsRevision): void {
  const key = commsUncertainRevisionStorageKey(record.workspace, record.commsId);
  const normalized: UncertainCommsRevision = {
    ...record,
    note: record.note,
    text: record.text || record.note,
  };
  uncertainRevisionMemory.set(key, normalized);
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      window.sessionStorage.setItem(key, JSON.stringify(normalized));
    }
  } catch {
    // Keep in-memory fallback when sessionStorage is unavailable.
  }
}

export function clearUncertainCommsRevision(workspaceId: string, commsId: string): void {
  const key = commsUncertainRevisionStorageKey(workspaceId, commsId);
  uncertainRevisionMemory.delete(key);
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      window.sessionStorage.removeItem(key);
    }
  } catch {
    // ignore storage restrictions
  }
}

export function readUncertainCommsRevision(
  workspaceId: string,
  commsId: string,
  currentBodyHash: string,
  isPending = true
): UncertainCommsRevision | null {
  if (!workspaceId || !commsId) return null;
  if (!isPending) {
    clearUncertainCommsRevision(workspaceId, commsId);
    return null;
  }
  const key = commsUncertainRevisionStorageKey(workspaceId, commsId);
  let parsed: UncertainCommsRevision | null = null;
  let readFromStorage = false;
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      readFromStorage = true;
      const raw = window.sessionStorage.getItem(key);
      if (raw) {
        const candidate = JSON.parse(raw) as Partial<UncertainCommsRevision> | null;
        const note =
          typeof candidate?.note === 'string'
            ? candidate.note
            : typeof candidate?.text === 'string'
              ? candidate.text
              : null;
        if (
          candidate &&
          typeof candidate === 'object' &&
          typeof candidate.clientRequestId === 'string' &&
          typeof candidate.detail === 'string' &&
          typeof candidate.bodyHash === 'string' &&
          note !== null &&
          note.trim().length > 0
        ) {
          parsed = {
            commsId: typeof candidate.commsId === 'string' ? candidate.commsId : commsId,
            workspace: typeof candidate.workspace === 'string' ? candidate.workspace : workspaceId,
            bodyHash: candidate.bodyHash,
            note,
            text: typeof candidate.text === 'string' ? candidate.text : note,
            storageKey:
              typeof candidate.storageKey === 'string'
                ? candidate.storageKey
                : commsRevisionRequestStorageKey(commsId, candidate.bodyHash, note.trim()),
            clientRequestId: candidate.clientRequestId,
            detail: candidate.detail,
            duplicateConflict: Boolean(candidate.duplicateConflict),
          };
          uncertainRevisionMemory.set(key, parsed);
        } else {
          window.sessionStorage.removeItem(key);
          uncertainRevisionMemory.delete(key);
        }
      } else {
        uncertainRevisionMemory.delete(key);
      }
    }
  } catch {
    readFromStorage = false;
  }
  if (!readFromStorage) {
    parsed = uncertainRevisionMemory.get(key) ?? null;
  }
  if (!parsed) return null;
  if (parsed.bodyHash !== currentBodyHash) {
    clearUncertainCommsRevision(workspaceId, commsId);
    return null;
  }
  return parsed;
}

export function pruneStaleUncertainCommsRevisions(items: CommsItem[]): void {
  for (const item of items) {
    const key = commsUncertainRevisionStorageKey(item.workspace, item.id);
    let hasStored = uncertainRevisionMemory.has(key);
    if (!hasStored) {
      try {
        hasStored =
          typeof window !== 'undefined' &&
          Boolean(window.sessionStorage) &&
          window.sessionStorage.getItem(key) !== null;
      } catch {
        hasStored = false;
      }
    }
    if (!hasStored) continue;
    readUncertainCommsRevision(item.workspace, item.id, sha256Hex(item.fullText), isPendingDraft(item));
  }
}

export function commsRevisionRequestStorageKey(
  commsId: string,
  bodyHash: string,
  trimmedNote: string
): string {
  return `ci.commsRev.${commsId}.${bodyHash}.${sha256Hex(trimmedNote).slice(0, 12)}`;
}

export function readOrCreateCommsRequestId(storageKey: string, prefix: string): string {
  const mem = commsRequestIdMemory.get(storageKey);
  if (mem) return mem;
  try {
    const existing = window.sessionStorage.getItem(storageKey);
    if (existing) {
      commsRequestIdMemory.set(storageKey, existing);
      return existing;
    }
    const next = `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    commsRequestIdMemory.set(storageKey, next);
    window.sessionStorage.setItem(storageKey, next);
    return next;
  } catch {
    const next = `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    commsRequestIdMemory.set(storageKey, next);
    return next;
  }
}

export function clearCommsRequestId(storageKey: string): void {
  commsRequestIdMemory.delete(storageKey);
  try {
    window.sessionStorage.removeItem(storageKey);
  } catch {
    // ignore
  }
}

export function clearAllCommsRequestIds(): void {
  commsRequestIdMemory.clear();
  uncertainRevisionMemory.clear();
  try {
    for (let i = window.sessionStorage.length - 1; i >= 0; i -= 1) {
      const key = window.sessionStorage.key(i);
      if (
        key &&
        (key.startsWith('ci.commsRev.') ||
          key.startsWith('ci.commsConfirm.') ||
          key.startsWith(UNCERTAIN_REVISION_PREFIX))
      ) {
        window.sessionStorage.removeItem(key);
      }
    }
  } catch {
    // ignore
  }
}

/**
 * Classifies a `/api/comms/:id/confirm` (`request_revision`) error into a definitive pre-dispatch
 * rejection (`dispatchFailedBeforeDelivery === true` or 4xx other than 409) vs an uncertain
 * outcome (network drop / `Failed to fetch`, 502, 504, 5xx without pre-delivery guarantee, 409,
 * or malformed response) where the revision may already have reached T3.
 */
export function classifyCommsRevisionError(err: unknown): {
  uncertain: boolean;
  duplicateConflict: boolean;
  definitePreDispatchFailure: boolean;
  message: string;
} {
  const isApiErr = err instanceof ApiError;
  const status = isApiErr ? err.status : 0;
  const rawMessage =
    err instanceof Error && err.message.trim() ? err.message.trim() : 'Request failed';
  if (status === 409) {
    return {
      uncertain: true,
      duplicateConflict: true,
      definitePreDispatchFailure: false,
      message: rawMessage,
    };
  }
  const definitePreDispatchFailure =
    isApiErr &&
    (err.dispatchFailedBeforeDelivery ||
      (status >= 400 && status < 500) ||
      (status === 200 && err.isServerJsonError));
  return {
    uncertain: !definitePreDispatchFailure,
    duplicateConflict: false,
    definitePreDispatchFailure,
    message: rawMessage,
  };
}

export interface CommsRevisionAttemptResult {
  outcome: 'sent' | 'uncertain' | 'failed' | 'blocked_uncertain' | 'skipped' | 'asked';
  /** For `asked`: what came after the draft. Nothing was sent. */
  laterActivity?: DraftLaterActivity;
  clientRequestId?: string;
  uncertainRevision?: UncertainCommsRevision;
  snapshot?: DashboardSnapshot;
}

/** How a revision was asked when the server answered with a question: a retry keeps its flags and ID. */
export interface CommsRevisionRetry {
  allowRetry: true;
  confirmNotDelivered?: boolean;
  overrideClientRequestId?: string;
}

/**
 * What "Ask for the change anyway" sends: the text in the box now. Only a question that came from
 * Retry revision, where the box was never the source, falls back to the asked text; otherwise an
 * empty box sends nothing and the button is off. A retry keeps its retry flags and request ID while
 * the text is the same, so it is not blocked as uncertain again; edited text is a new request.
 */
export function laterRevisionRequest(
  ask: { note?: string; retry?: CommsRevisionRetry; activity: { messageId: string } },
  boxNote: string
): { note: string; opts: { sendAnyway: string; allowRetry?: boolean; confirmNotDelivered?: boolean; overrideClientRequestId?: string } } {
  const asked = (ask.note ?? '').trim();
  const note = boxNote.trim() || (ask.retry ? asked : '');
  const sameRequest = note === asked && ask.retry;
  return {
    note,
    opts: { sendAnyway: ask.activity.messageId, ...(sameRequest ? ask.retry : {}) },
  };
}

/**
 * Executes a single Comms revision attempt with strict uncertain-outcome protection:
 * - Blocks blind Enter re-dispatch while an uncertain attempt for the same note is pending.
 * - Preserves the exact `clientRequestId` across retries for uncertain errors (Failed to fetch, 502, 504, 409).
 * - Emits a warning (never definite-failure copy) for uncertain outcomes.
 * - Clears `clientRequestId` only on success or definite pre-dispatch failure (`dispatchFailedBeforeDelivery`).
 */
export async function executeCommsRevisionRequest(args: {
  item: CommsItem;
  note: string;
  currentUncertain: UncertainCommsRevision | null;
  allowRetry?: boolean;
  confirmNotDelivered?: boolean;
  overrideClientRequestId?: string;
  /** After the person answered a question about later activity: the newest later message they saw. */
  sendAnyway?: string;
  confirmComms?: typeof api.confirmComms;
}): Promise<CommsRevisionAttemptResult> {
  const text = args.note.trim();
  if (!text) return { outcome: 'skipped' };
  const bodyHash = sha256Hex(args.item.fullText);
  const storageKey = commsRevisionRequestStorageKey(args.item.id, bodyHash, text);
  const revKey = scopedDraftKey(args.item.workspace, 'comms-revision', args.item.id);
  const existingUncertain =
    args.currentUncertain ??
    readUncertainCommsRevision(args.item.workspace, args.item.id, bodyHash, isPendingDraft(args.item));
  const hasPendingUncertain =
    existingUncertain !== null &&
    existingUncertain.commsId === args.item.id &&
    existingUncertain.workspace === args.item.workspace &&
    existingUncertain.bodyHash === bodyHash &&
    existingUncertain.note === text;

  if (hasPendingUncertain && !args.allowRetry) {
    toast.warning('Revision request outcome is uncertain', {
      description:
        'This revision may already have reached T3. Check the thread before using Retry revision.',
    });
    return {
      outcome: 'blocked_uncertain',
      clientRequestId: existingUncertain?.clientRequestId,
      uncertainRevision: existingUncertain ?? undefined,
    };
  }

  const clientRequestId =
    args.overrideClientRequestId ?? readOrCreateCommsRequestId(storageKey, 'rev');
  const sendComms = args.confirmComms ?? api.confirmComms;
  const sendConfirmNotDelivered = Boolean(args.allowRetry && args.confirmNotDelivered);
  try {
    const res = await sendComms(args.item.id, 'request_revision', text, {
      expectedBodyHash: bodyHash,
      clientRequestId,
      ...(sendConfirmNotDelivered ? { confirmNotDelivered: true } : {}),
      ...(args.sendAnyway ? { sendAnyway: args.sendAnyway } : {}),
    });
    clearCommsRequestId(storageKey);
    clearUncertainCommsRevision(args.item.workspace, args.item.id);
    clearScopedDraft(revKey);
    toast.success('Revision request sent to thread');
    return { outcome: 'sent', clientRequestId, snapshot: res.snapshot };
  } catch (err) {
    // A question, not a failure: nothing was sent, and the person decides.
    if (err instanceof ApiError && err.laterActivity) {
      clearCommsRequestId(storageKey);
      return { outcome: 'asked', clientRequestId, laterActivity: err.laterActivity };
    }
    const classified = classifyCommsRevisionError(err);
    if (classified.definitePreDispatchFailure) {
      clearCommsRequestId(storageKey);
      clearUncertainCommsRevision(args.item.workspace, args.item.id);
      toast.error('Revision request failed', { description: classified.message });
      return { outcome: 'failed', clientRequestId };
    }
    const uncertainRevision: UncertainCommsRevision = {
      commsId: args.item.id,
      workspace: args.item.workspace,
      bodyHash,
      note: text,
      text,
      storageKey,
      clientRequestId,
      detail: classified.message,
      duplicateConflict: classified.duplicateConflict,
    };
    writeScopedDraft(revKey, text, bodyHash, '');
    writeUncertainCommsRevision(uncertainRevision);
    toast.warning('Revision request outcome is uncertain', {
      description: classified.duplicateConflict
        ? `${classified.message} Check the thread before retrying.`
        : 'The revision may already have reached T3. Check the thread before retrying.',
    });
    return { outcome: 'uncertain', clientRequestId, uncertainRevision };
  }
}
