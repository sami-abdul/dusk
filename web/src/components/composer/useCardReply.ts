import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from '@/components/liquid-glass/glass-toast';
import { previewReply, remainingAfter } from '@/components/decision/logic';
import type { DecisionDraftState } from '@/components/decision/useDecisionDraft';
import { api, ApiError, type DecisionSelection } from '@/lib/api';
import type { DashboardSnapshot, InboxCard } from '@/lib/types';

/** What the uploads endpoint takes, in the form the composer's file picker and drop zone read. */
export const COMPOSER_ACCEPT =
  'image/png,image/jpeg,image/webp,image/gif,application/pdf,.csv,.tsv,.txt,.md,.html';
export const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
const ACCEPTED_EXTENSIONS = /\.(png|jpe?g|webp|gif|pdf|csv|tsv|txt|md|html)$/i;
/** A reply with files and no words still needs a line for the agent to read. */
export const FILES_ONLY_MESSAGE = 'See the attached files.';

export type UploadState =
  | { status: 'uploading' }
  | { status: 'ready'; path: string }
  | { status: 'error'; message: string };

export const fileKey = (file: File): string => `${file.name}-${file.size}-${file.lastModified}`;

export function isAcceptedFile(file: File): boolean {
  return ACCEPTED_EXTENSIONS.test(file.name);
}

interface PendingSend {
  selections: DecisionSelection[];
  note: string;
  lane: 'min' | 'max' | null;
  attachments: string[];
  /** Ask version bound when the operator originally submitted this payload. */
  expectedAskMessageId: string | null;
}

/** A send T3 did not confirm in time. It may or may not have reached the thread. */
export interface UnconfirmedSend extends PendingSend {
  startedAt: number;
  /** Exact outgoing message built for the original send. */
  outgoing: string;
  /** A distinctive line of the message, used to look for it in the thread. */
  needle: string;
  /** Thread message IDs already present BEFORE this send was dispatched, so older identical replies never false-match Verify. */
  preSendMessageIds: string[];
  /** True only when the thread timeline was loaded before send; without a baseline, Verify rejects pre-send timestamps strictly. */
  hasPreSendBaseline?: boolean;
  /** `missing` once a check of the thread did not find it. */
  checked: 'not_yet' | 'missing';
}

const sentHistoryByScope = new Map<string, string[]>();

export function sentHistoryScopeKey(card: Pick<InboxCard, 'workspace' | 'threadId' | 'id'>): string {
  return `${card.workspace}::${card.threadId ?? card.id}`;
}

export function getScopedSentHistory(scopeKey: string): string[] {
  return (sentHistoryByScope.get(scopeKey) ?? []).slice();
}

export function rememberSentForScope(scopeKey: string, text: string): void {
  const value = text.trim();
  if (!value) return;
  const list = sentHistoryByScope.get(scopeKey) ?? [];
  const at = list.indexOf(value);
  if (at !== -1) list.splice(at, 1);
  list.push(value);
  if (list.length > 30) list.shift();
  sentHistoryByScope.set(scopeKey, list);
}

const UNCONFIRMED_KEY = (cardId: string) => `ci.unconfirmed.${cardId}`;
const unconfirmedMemory = new Map<string, UnconfirmedSend>();
const inFlightCardSends = new Set<string>();
const unconfirmedListeners = new Set<(cardId: string, value: UnconfirmedSend | null) => void>();

function notifyUnconfirmed(cardId: string, value: UnconfirmedSend | null): void {
  for (const fn of unconfirmedListeners) {
    try {
      fn(cardId, value);
    } catch {
      // ignore listener errors
    }
  }
}

export function clearAllSentHistory(): void {
  sentHistoryByScope.clear();
  for (const cardId of Array.from(unconfirmedMemory.keys())) {
    unconfirmedMemory.delete(cardId);
    notifyUnconfirmed(cardId, null);
  }
  try {
    for (let i = window.sessionStorage.length - 1; i >= 0; i--) {
      const k = window.sessionStorage.key(i);
      if (k && k.startsWith('ci.unconfirmed.')) window.sessionStorage.removeItem(k);
    }
  } catch {
    // ignore storage restrictions
  }
}

const squash = (value: string): string => value.replace(/\s+/g, ' ').trim();

/** The line of an outgoing message that is easiest to recognise again in the thread. */
export function replyNeedle(message: string): string {
  const lines = message
    .split('\n')
    .map(squash)
    .filter((line) => line && !/^(min|max) lane$/.test(line) && line !== 'Attached files:');
  const longest = lines.reduce((best, line) => (line.length > best.length ? line : best), '');
  return longest.slice(0, 120);
}

function readUnconfirmed(cardId: string, askMessageId: string | null): UnconfirmedSend | null {
  const mem = unconfirmedMemory.get(cardId);
  if (mem) {
    if ((mem.expectedAskMessageId ?? null) === (askMessageId ?? null)) return mem;
    unconfirmedMemory.delete(cardId);
  }
  try {
    const raw = window.sessionStorage.getItem(UNCONFIRMED_KEY(cardId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as UnconfirmedSend;
    if (!parsed || typeof parsed !== 'object' || typeof parsed.outgoing !== 'string') return null;
    if ((parsed.expectedAskMessageId ?? null) !== (askMessageId ?? null)) {
      window.sessionStorage.removeItem(UNCONFIRMED_KEY(cardId));
      return null;
    }
    unconfirmedMemory.set(cardId, parsed);
    return parsed;
  } catch {
    return null;
  }
}

function writeUnconfirmed(cardId: string, value: UnconfirmedSend | null): void {
  if (value === null) {
    unconfirmedMemory.delete(cardId);
    try {
      window.sessionStorage.removeItem(UNCONFIRMED_KEY(cardId));
    } catch {
      // ignore storage restrictions
    }
    notifyUnconfirmed(cardId, null);
    return;
  }
  unconfirmedMemory.set(cardId, value);
  try {
    window.sessionStorage.setItem(UNCONFIRMED_KEY(cardId), JSON.stringify(value));
  } catch {
    // ignore storage restrictions
  }
  notifyUnconfirmed(cardId, value);
}

function basenameOf(filePath: string): string {
  const parts = filePath.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? filePath;
}

function stripEnvelopeForMatch(message: string): string {
  const lines = message
    .split('\n')
    .map(squash)
    .filter(Boolean);
  const kept: string[] = [];
  let inAttachments = false;
  for (const line of lines) {
    if (/^(?:min|max)\s+lane$/i.test(line)) continue;
    if (/^Attached files:$/i.test(line)) {
      inAttachments = true;
      continue;
    }
    if (inAttachments && line.startsWith('- ')) continue;
    inAttachments = false;
    kept.push(line);
  }
  return kept.join('\n').trim();
}

/**
 * Verifies whether a user turn in the thread matches a timed-out outgoing send.
 * - When attachments are present, every uploaded attachment basename must appear in the thread
 *   message (works even when the server resolves a symlinked uploads path, and prevents files-only
 *   replies from matching unrelated attachments).
 * - Short replies (< 24 chars, e.g. "yes") require an exact full-message or whole-line match so
 *   they never match unrelated words like "yesterday was fine".
 */
export function matchesOutgoingMessage(
  threadMessageText: string,
  outgoingText: string,
  _needle: string,
  attachments: string[] = []
): boolean {
  const msgSq = squash(threadMessageText);
  const outSq = squash(outgoingText);
  if (!msgSq || !outSq) return false;

  if (attachments.length > 0) {
    for (const att of attachments) {
      const base = basenameOf(att);
      if (!base || !threadMessageText.includes(base)) return false;
    }
  }

  if (msgSq === outSq) return true;

  const coreMsgSq = squash(stripEnvelopeForMatch(threadMessageText));
  const coreOutSq = squash(stripEnvelopeForMatch(outgoingText));
  if (!coreOutSq) {
    return attachments.length > 0 && coreMsgSq === '';
  }
  return coreMsgSq === coreOutSq;
}

interface UseCardReplyArgs {
  card: InboxCard;
  decision: DecisionDraftState;
  onSnapshot: (snapshot: DashboardSnapshot) => void;
  /** Called after a reply went out, so the thread view can load it. */
  onSent?: () => void;
  /** Known thread message IDs loaded before dispatch, used as a pre-send cursor for 504 Verify. */
  knownMessageIds?: string[];
  /** True when the thread timeline successfully loaded before send. */
  timelineReady?: boolean;
}

/**
 * Everything that leaves the detail pane goes through here: one `submit` shared by the decision
 * panel's Send button, Enter in the composer and Cmd+Enter from anywhere. Answers go to the
 * decide endpoint, a reply with no answers to the reply endpoint, and both carry the ask the
 * operator was looking at, so the server refuses a reply to an ask that has since changed.
 */
export function useCardReply({
  card,
  decision,
  onSnapshot,
  onSent,
  knownMessageIds = [],
  timelineReady = false,
}: UseCardReplyArgs) {
  const [files, setFilesState] = useState<File[]>([]);
  const [uploads, setUploads] = useState<Record<string, UploadState>>({});
  const [lane, setLane] = useState<'min' | 'max' | null>(null);
  const [sending, setSending] = useState(false);
  const [unconfirmed, setUnconfirmedState] = useState<UnconfirmedSend | null>(() =>
    readUnconfirmed(card.id, card.askMessageId ?? null)
  );
  const historyScopeKey = sentHistoryScopeKey(card);
  const [checking, setChecking] = useState(false);
  const [history, setHistory] = useState<string[]>(() => getScopedSentHistory(historyScopeKey));

  const setUnconfirmed = useCallback(
    (next: UnconfirmedSend | null | ((prev: UnconfirmedSend | null) => UnconfirmedSend | null)) => {
      setUnconfirmedState((prev) => {
        const resolved = typeof next === 'function' ? next(prev) : next;
        writeUnconfirmed(card.id, resolved);
        return resolved;
      });
    },
    [card.id]
  );

  const inFlight = useRef(false);
  const filesRef = useRef<File[]>([]);
  const knownMessageIdsRef = useRef<string[]>(knownMessageIds);
  knownMessageIdsRef.current = knownMessageIds;
  const timelineReadyRef = useRef<boolean>(timelineReady);
  timelineReadyRef.current = timelineReady;
  const controllers = useRef(new Map<string, AbortController>());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    const live = controllers.current;
    const onUnconfirmed = (changedCardId: string, value: UnconfirmedSend | null) => {
      if (changedCardId !== boundAskRef.current.cardId) return;
      if (value && (value.expectedAskMessageId ?? null) !== (boundAskRef.current.askMessageId ?? null)) {
        return;
      }
      setUnconfirmedState(value);
    };
    unconfirmedListeners.add(onUnconfirmed);
    return () => {
      mounted.current = false;
      unconfirmedListeners.delete(onUnconfirmed);
      for (const controller of live.values()) controller.abort();
      live.clear();
    };
  }, []);

  const upload = useCallback((file: File) => {
    const key = fileKey(file);
    const controller = new AbortController();
    controllers.current.get(key)?.abort();
    controllers.current.set(key, controller);
    setUploads((current) => ({ ...current, [key]: { status: 'uploading' } }));
    api
      .uploadFile(file, controller.signal)
      .then((res) => {
        if (controller.signal.aborted || !mounted.current) return;
        setUploads((current) => ({ ...current, [key]: { status: 'ready', path: res.path } }));
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || !mounted.current) return;
        const message = err instanceof Error && err.message ? err.message : 'Upload failed';
        setUploads((current) => ({ ...current, [key]: { status: 'error', message } }));
      })
      .finally(() => {
        if (controllers.current.get(key) === controller) controllers.current.delete(key);
      });
  }, []);

  /** The composer's file list changed: start what is new, drop what was removed. */
  const setFiles = useCallback(
    (next: File[]) => {
      const accepted: File[] = [];
      let refused: string | null = null;
      for (const file of next) {
        if (!isAcceptedFile(file)) refused = `${file.name} is not a file type the agent can read here.`;
        else if (file.size > MAX_UPLOAD_BYTES) refused = `${file.name} is over 15 MB.`;
        else accepted.push(file);
      }
      if (refused) toast.warning('File not attached', { description: refused });

      const current = filesRef.current;
      const before = new Set(current.map(fileKey));
      const after = new Set(accepted.map(fileKey));
      for (const file of current) {
        const key = fileKey(file);
        if (after.has(key)) continue;
        controllers.current.get(key)?.abort();
        controllers.current.delete(key);
      }
      filesRef.current = accepted;
      setFilesState(accepted);
      setUploads((state) => {
        const kept: Record<string, UploadState> = {};
        for (const key of after) if (state[key]) kept[key] = state[key];
        return kept;
      });
      for (const file of accepted) if (!before.has(fileKey(file))) upload(file);
    },
    [upload]
  );

  const clearFiles = useCallback(() => {
    for (const controller of controllers.current.values()) controller.abort();
    controllers.current.clear();
    filesRef.current = [];
    setFilesState([]);
    setUploads({});
  }, []);

  // Bind pending timeouts, staged attachments, and lane switches strictly to the ask they were
  // created against. When a newer ask arrives on the same card, clear stale state so a retry can
  // never answer ask B with ask A's reply.
  const boundAskRef = useRef<{ cardId: string; askMessageId: string | null }>({
    cardId: card.id,
    askMessageId: card.askMessageId ?? null,
  });
  useEffect(() => {
    const nextAsk = card.askMessageId ?? null;
    if (boundAskRef.current.cardId === card.id && boundAskRef.current.askMessageId !== nextAsk) {
      boundAskRef.current = { cardId: card.id, askMessageId: nextAsk };
      clearFiles();
      setLane(null);
      setUnconfirmed((prev) => {
        if (prev) {
          toast.warning('This card updated with a newer ask', {
            description: 'Cleared the previous unconfirmed reply. Review the new ask before responding.',
          });
        }
        return null;
      });
    } else if (boundAskRef.current.cardId !== card.id) {
      boundAskRef.current = { cardId: card.id, askMessageId: nextAsk };
      clearFiles();
      setLane(null);
      setUnconfirmedState(readUnconfirmed(card.id, nextAsk));
      setHistory(getScopedSentHistory(historyScopeKey));
    }
  }, [card.id, card.askMessageId, clearFiles, setUnconfirmed, historyScopeKey]);

  const addFiles = useCallback(
    (incoming: File[]) => {
      if (incoming.length === 0) return;
      const have = new Set(filesRef.current.map(fileKey));
      const fresh = incoming.filter((file) => !have.has(fileKey(file)));
      if (fresh.length > 0) setFiles([...filesRef.current, ...fresh]);
    },
    [setFiles]
  );

  const retryUpload = useCallback(
    (file: File) => {
      upload(file);
    },
    [upload]
  );

  const uploadingCount = files.filter((file) => uploads[fileKey(file)]?.status !== 'ready' && uploads[fileKey(file)]?.status !== 'error').length;
  const failedFiles = files.filter((file) => uploads[fileKey(file)]?.status === 'error');
  const readyPaths = useMemo(
    () =>
      files
        .map((file) => uploads[fileKey(file)])
        .filter((state): state is { status: 'ready'; path: string } => state?.status === 'ready')
        .map((state) => state.path),
    [files, uploads]
  );

  const note = decision.draft.note;
  const hasNote = note.trim().length > 0;
  const open = card.status === 'open';

  /** The message the agent receives if the operator sends now, for the live preview. */
  const previewText = useMemo(
    () =>
      previewReply(decision.rows, decision.selections, {
        note,
        lane,
        attachments: files.map((file) => {
          const state = uploads[fileKey(file)];
          return state?.status === 'ready' ? state.path : file.name;
        }),
      }),
    [decision.rows, decision.selections, note, lane, files, uploads]
  );

  const refresh = useCallback(async () => {
    try {
      onSnapshot(await api.getSnapshot());
    } catch {
      // The regular poll will catch up.
    }
  }, [onSnapshot]);

  const dispatch = useCallback(
    async (payload: PendingSend): Promise<boolean> => {
      if (inFlight.current || inFlightCardSends.has(card.id)) return false;
      inFlight.current = true;
      inFlightCardSends.add(card.id);
      setSending(true);
      const startedAt = Date.now();
      const preSendMessageIds = knownMessageIdsRef.current.slice(-60);
      const hasPreSendBaseline = timelineReadyRef.current;
      const expectedAskMessageId = payload.expectedAskMessageId;
      const attachments = payload.attachments.map((path) => ({ path }));
      const outgoing =
        payload.selections.length > 0
          ? previewReply(decision.rows, payload.selections, payload)
          : [
              payload.lane ? `${payload.lane} lane` : '',
              payload.note || FILES_ONLY_MESSAGE,
              payload.attachments.length > 0
                ? `Attached files:\n${payload.attachments.map((p) => `- ${p}`).join('\n')}`
                : '',
            ]
              .filter(Boolean)
              .join('\n\n');
      try {
        if (payload.selections.length > 0) {
          const result = await api.decideCard(card.id, {
            decisions: payload.selections,
            expectedAskMessageId,
            note: payload.note || undefined,
            lane: payload.lane,
            attachments,
          });
          onSnapshot(result.snapshot);
          const count = payload.selections.length;
          if (result.allResolved) {
            toast.success(count === 1 ? 'Answer sent' : `${count} answers sent`, { description: 'Card closed.' });
          } else {
            const left = remainingAfter(decision.rows, payload.selections);
            toast.success(count === 1 ? 'Answer sent' : `${count} answers sent`, {
              description: left > 0 ? `${left} ${left === 1 ? 'item is' : 'items are'} still open on this card.` : undefined,
            });
          }
          if (result.askSuperseded) {
            toast.warning('The agent asked again while you answered', {
              description: 'Your reply went through. The card stays open with the newer ask.',
            });
          }
        } else {
          const result = await api.replyCard(card.id, payload.note || FILES_ONLY_MESSAGE, {
            expectedAskMessageId,
            markDone: true,
            lane: payload.lane,
            attachments,
          });
          onSnapshot(result.snapshot);
          toast.success(card.threadId ? 'Reply sent to T3 thread' : 'Reply recorded');
          if (result.askSuperseded) {
            toast.warning('The agent asked again while you replied', {
              description: 'Your reply went through. The card stays open with the newer ask.',
            });
          }
        }
        rememberSentForScope(historyScopeKey, payload.note);
        writeUnconfirmed(card.id, null);
        if (mounted.current) {
          setHistory(getScopedSentHistory(historyScopeKey));
          decision.clear();
          clearFiles();
          setLane(null);
          setUnconfirmedState(null);
        }
        onSent?.();
        return true;
      } catch (err) {
        const status = err instanceof ApiError ? err.status : 0;
        const message = err instanceof Error && err.message ? err.message : 'Request failed';
        if ((status === 504 || status === 0) && card.threadId) {
          const record: UnconfirmedSend = {
            ...payload,
            startedAt,
            outgoing,
            needle: replyNeedle(outgoing),
            preSendMessageIds,
            hasPreSendBaseline,
            checked: 'not_yet',
          };
          writeUnconfirmed(card.id, record);
          if (mounted.current && boundAskRef.current.cardId === card.id && boundAskRef.current.askMessageId === expectedAskMessageId) {
            setUnconfirmedState(record);
          } else {
            toast.warning('Delivery could not be confirmed on another card', {
              description: 'Return to that card to verify before sending again.',
            });
          }
        } else if (status === 409) {
          writeUnconfirmed(card.id, null);
          if (mounted.current) setUnconfirmedState(null);
          toast.error('This card changed', { description: message });
          void refresh();
        } else {
          toast.error('Reply not sent', { description: message });
        }
        return false;
      } finally {
        inFlight.current = false;
        inFlightCardSends.delete(card.id);
        if (mounted.current) setSending(false);
      }
    },
    [card.id, card.threadId, decision, onSnapshot, onSent, refresh, clearFiles, historyScopeKey]
  );

  /**
   * Send what the operator has prepared. With `only`, send exactly those answers (the "Take all
   * defaults" button) together with the note and files. Returns whether it went out.
   */
  const submit = useCallback(
    async (only?: DecisionSelection[]): Promise<boolean> => {
      if (inFlight.current || inFlightCardSends.has(card.id) || !open) return false;
      const liveUnconfirmed = unconfirmed ?? readUnconfirmed(card.id, card.askMessageId ?? null);
      if (liveUnconfirmed !== null) {
        if (!unconfirmed) setUnconfirmedState(liveUnconfirmed);
        toast.warning('Previous reply was not confirmed in time', {
          description: 'Click Verify, Retry, or Dismiss in the banner before sending again.',
        });
        return false;
      }
      if (!only && decision.problems.length > 0) {
        toast.warning(decision.problems[0].message);
        return false;
      }
      if (uploadingCount > 0) {
        toast.warning('Files are still uploading', { description: 'Send again in a moment.' });
        return false;
      }
      if (failedFiles.length > 0) {
        toast.warning('A file did not upload', { description: 'Remove it or attach it again before sending.' });
        return false;
      }
      const selections = only ?? decision.selections;
      const text = note.trim();
      if (selections.length === 0 && !text && readyPaths.length === 0) return false;
      return dispatch({
        selections,
        note: text,
        lane,
        attachments: readyPaths,
        expectedAskMessageId: card.askMessageId ?? null,
      });
    },
    [
      open,
      unconfirmed,
      decision.problems,
      decision.selections,
      uploadingCount,
      failedFiles.length,
      note,
      readyPaths,
      lane,
      card.askMessageId,
      dispatch,
    ]
  );

  /** After a timeout: look in the thread before offering to send again. */
  const checkUnconfirmed = useCallback(async () => {
    const pending = unconfirmed;
    if (!pending || !card.threadId || checking) return;
    const snapCardId = card.id;
    const snapAsk = card.askMessageId ?? null;
    setChecking(true);
    try {
      const res = await api.getThreadMessages(card.threadId, 30);
      if (
        !mounted.current ||
        boundAskRef.current.cardId !== snapCardId ||
        boundAskRef.current.askMessageId !== snapAsk
      ) {
        return;
      }
      const preSendSet = new Set(pending.preSendMessageIds ?? []);
      const minCreatedAt = pending.hasPreSendBaseline ? pending.startedAt - 10_000 : pending.startedAt;
      const landed = res.messages.some(
        (message) =>
          message.role === 'user' &&
          !preSendSet.has(message.id) &&
          Date.parse(message.createdAt) >= minCreatedAt &&
          matchesOutgoingMessage(message.text, pending.outgoing, pending.needle, pending.attachments)
      );
      if (landed) {
        rememberSentForScope(historyScopeKey, pending.note);
        setHistory(getScopedSentHistory(historyScopeKey));
        decision.clear();
        clearFiles();
        setLane(null);
        setUnconfirmed(null);
        toast.success('The reply reached the thread', { description: 'Nothing was sent twice.' });
        try {
          onSnapshot(await api.syncNow());
        } catch {
          void refresh();
        }
        onSent?.();
      } else {
        setUnconfirmed({ ...pending, checked: 'missing' });
      }
    } catch (err) {
      toast.error('Could not read the thread', {
        description: err instanceof Error ? err.message : 'Try again in a moment.',
      });
    } finally {
      if (mounted.current) setChecking(false);
    }
  }, [unconfirmed, card.id, card.threadId, card.askMessageId, checking, decision, onSnapshot, onSent, refresh, clearFiles, setUnconfirmed, historyScopeKey]);

  const retryUnconfirmed = useCallback(async () => {
    const pending = unconfirmed;
    if (!pending) return;
    if ((card.askMessageId ?? null) !== pending.expectedAskMessageId) {
      setUnconfirmed(null);
      toast.error('This card changed', {
        description: 'A newer ask arrived before retrying. Review the card before sending.',
      });
      void refresh();
      return;
    }
    await dispatch(pending);
  }, [unconfirmed, card.askMessageId, dispatch, refresh]);

  const dismissUnconfirmed = useCallback(() => setUnconfirmed(null), []);

  const canSendText =
    open && !sending && unconfirmed === null && (hasNote || files.length > 0 || decision.selections.length > 0);

  return {
    note,
    setNote: decision.setNote,
    hasNote,
    files,
    setFiles,
    addFiles,
    uploads,
    retryUpload,
    uploadingCount,
    failedFiles,
    lane,
    setLane,
    sending,
    open,
    canSendText,
    previewText,
    history,
    submit,
    unconfirmed,
    checking,
    checkUnconfirmed,
    retryUnconfirmed,
    dismissUnconfirmed,
    /** Typed text, files or a staged lane that would be lost by leaving. */
    dirty: hasNote || files.length > 0 || lane !== null,
  };
}

export type CardReplyState = ReturnType<typeof useCardReply>;
