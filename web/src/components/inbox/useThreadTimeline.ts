import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { useAgainWhenBack } from '@/lib/away';
import { subscribeLiveSnapshot, subscribeTimelineUpdated } from '@/lib/live-events';
import { NoAnswerError } from '@/lib/reach';
import type {
  ActiveRunInfo,
  DashboardSnapshot,
  ThreadMessageItem,
  TimelineUpdatedEvent,
} from '@/lib/types';

export const TIMELINE_PAGE_SIZE = 16;
export const LIVE_TIMELINE_POLL_MS = 2_500;
export const TIMELINE_SLOW_READ_MS = 15_000;

interface CachedTimeline {
  messages: ThreadMessageItem[];
  activeRun: ActiveRunInfo | null;
  exhausted: boolean;
}

/** Last successfully loaded window per thread, so going back to a card paints its conversation at once. */
const cache = new Map<string, CachedTimeline>();

export function clearThreadTimelineCache(): void {
  cache.clear();
}

export type TimelineState = 'idle' | 'loading' | 'ready' | 'error';

function isEarlier(a: ThreadMessageItem, b: ThreadMessageItem): boolean {
  return a.createdAt < b.createdAt || (a.createdAt === b.createdAt && a.id < b.id);
}

/**
 * Reconciles the freshest page returned by `/api/threads/:id/messages` against the currently
 * rendered timeline:
 * - Removes deleted message IDs inside the fetched window (and across the whole list when the
 *   server returns fewer than a full page).
 * - Updates changed message fields (such as `deliveryState: 'queued' -> 'sent'` or streaming text).
 * - Preserves older pages loaded via "Load earlier messages" strictly older than the latest page.
 */
export function reconcileTimelinePage(
  current: ThreadMessageItem[],
  incoming: ThreadMessageItem[],
  pageSize = TIMELINE_PAGE_SIZE
): ThreadMessageItem[] {
  if (incoming.length === 0) return [];
  if (incoming.length < pageSize) {
    return incoming;
  }
  const oldestIncoming = incoming[0];
  const incomingIds = new Set(incoming.map((m) => m.id));
  const keptOlder = current.filter(
    (m) => isEarlier(m, oldestIncoming) && !incomingIds.has(m.id)
  );
  return [...keptOlder, ...incoming];
}

export function shouldRefreshTimelineForEvent(
  threadId: string | null,
  event: TimelineUpdatedEvent
): boolean {
  if (!threadId) return false;
  if (event.threadIds.includes(threadId)) return true;
  return Boolean(event.dbChanged && event.threadIds.length === 0);
}

export function snapshotThreadSignature(snapshot: DashboardSnapshot, threadId: string): string {
  const run = snapshot.activeRunsByThread?.[threadId] ?? null;
  const ws = snapshot.workstreams.find((w) => w.threadId === threadId);
  const openCards = snapshot.cards
    .filter((c) => c.threadId === threadId && (c.status === 'open' || c.status === 'snoozed'))
    .map((c) => `${c.id}:${c.status}:${c.askMessageId ?? ''}:${c.buriedTurns}`)
    .join(',');
  return [
    run ? `${run.runId}:${run.status}` : '',
    ws
      ? `${ws.status}:${ws.itemCount}:${ws.lastActivityAt}:${ws.activeRun?.runId ?? ''}:${ws.activeRun?.status ?? ''}`
      : '',
    openCards,
  ].join('|');
}

export interface TimelineSnapshotState {
  messages: ThreadMessageItem[];
  activeRun: ActiveRunInfo | null;
  hasQueuedMessages: boolean;
  state: TimelineState;
  /** `tooLong`: more was said than the server reads of one conversation, so another try brings nothing. */
  error: 'initial' | 'earlier' | 'tooLong' | 'refresh' | null;
  earlier: 'more' | 'loading' | 'none';
  epoch: number;
}

export interface ThreadTimelineControllerOptions {
  threadId: string | null;
  snapshotActiveRun?: ActiveRunInfo | null;
  awaitingReply?: boolean;
  pollIntervalMs?: number;
  pageSize?: number;
  fetchPage?: (
    threadId: string,
    limit: number,
    before?: string,
    beforeId?: string
  ) => Promise<{ messages: ThreadMessageItem[]; activeRun?: ActiveRunInfo | null; more?: boolean }>;
  onChange?: (next: TimelineSnapshotState) => void;
}

/**
 * Pure lifecycle controller backing `useThreadTimeline`.
 * Owns coalesced latest-page fetches, SSE `timeline_updated` & `snapshot` subscriptions,
 * deleted-message reconciliation, active-run/queued polling, and complete cleanup on dispose.
 */
export function createThreadTimelineController(opts: ThreadTimelineControllerOptions) {
  const threadId = opts.threadId;
  const pageSize = Math.max(1, Math.min(40, opts.pageSize ?? TIMELINE_PAGE_SIZE));
  const pollIntervalMs = opts.pollIntervalMs ?? LIVE_TIMELINE_POLL_MS;
  const fetchPage = opts.fetchPage ?? api.getThreadMessages;

  const cached = threadId ? cache.get(threadId) : undefined;
  let snapshotActiveRun: ActiveRunInfo | null = opts.snapshotActiveRun ?? null;
  let awaitingReply = Boolean(opts.awaitingReply);
  let rawActiveRun: ActiveRunInfo | null = cached?.activeRun ?? snapshotActiveRun;
  let messages: ThreadMessageItem[] = cached?.messages ?? [];
  let state: TimelineState = !threadId ? 'idle' : cached ? 'ready' : 'loading';
  let earlier: TimelineSnapshotState['earlier'] = cached?.exhausted ? 'none' : 'more';
  let error: TimelineSnapshotState['error'] = null;
  let epoch = 0;

  let loaded = Boolean(cached);
  /** The last read worked. */
  let worked = false;
  /**
   * The last read got no answer, which the page says on its own line, or it was the first to fail after one that
   * worked, as when a connection comes right back. Reads go on until one succeeds.
   */
  let again = false;
  let disposed = false;
  let pendingEarlier = false;
  let inFlight = false;
  let readGeneration = 0;
  let pendingRefresh = false;
  let lastSnapshotSig: string | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let unsubTimeline: (() => void) | null = null;
  let unsubSnapshot: (() => void) | null = null;

  const hasQueuedMessages = () =>
    messages.some((m) => m.role === 'user' && m.deliveryState === 'queued');

  const effectiveActiveRun = () =>
    rawActiveRun ?? (state === 'ready' ? null : snapshotActiveRun);

  const getState = (): TimelineSnapshotState => ({
    messages,
    activeRun: effectiveActiveRun(),
    hasQueuedMessages: hasQueuedMessages(),
    state,
    error,
    earlier,
    epoch,
  });

  const emit = () => {
    if (!disposed) {
      opts.onChange?.(getState());
    }
  };

  const syncPolling = () => {
    const shouldPoll = Boolean(
      !disposed &&
        threadId &&
        (effectiveActiveRun() !== null || hasQueuedMessages() || awaitingReply || again)
    );
    if (shouldPoll) {
      if (pollTimer === null) {
        pollTimer = setInterval(() => {
          void refresh();
        }, pollIntervalMs);
      }
    } else if (pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  };

  // Serialize reads so a late older page cannot resurrect a deletion or be
  // overwritten by a refresh that started with a shorter window.
  const finishRead = (gen: number) => {
    if (gen !== readGeneration) return;
    inFlight = false;
    if (disposed) return;
    if (pendingEarlier) {
      pendingEarlier = false;
      if (earlier === 'more') {
        void loadEarlier();
        return;
      }
    }
    if (pendingRefresh) {
      pendingRefresh = false;
      void refresh();
    }
  };

  const refresh = async (opts?: { force?: boolean }): Promise<void> => {
    if (disposed || !threadId) return;
    if (inFlight) {
      if (opts?.force) {
        // Explicit user Retry on a hung read-only GET: supersede the stalled attempt cleanly.
        readGeneration += 1;
        inFlight = false;
        pendingRefresh = false;
      } else {
        pendingRefresh = true;
        return;
      }
    }
    const gen = ++readGeneration;
    inFlight = true;
    try {
      // The endpoint caps reads at 40. Read back to the old cursor, even if a
      // burst of new rows pushed it past our old count. Publish only on success.
      const oldest = messages[0];
      const limit = Math.min(40, Math.max(pageSize, messages.length));
      const res = await fetchPage(threadId, limit);
      if (disposed || gen !== readGeneration) return;
      // The newest messages came without the ones before them. What was read from further back stays.
      if (res.more && oldest && isEarlier(oldest, res.messages[0])) throw new Error('Messages are missing in between');
      const pages = [res.messages];
      let page = res.messages;
      while (page.length === limit && oldest && isEarlier(oldest, page[0])) {
        const cursor = page[0];
        page = (await fetchPage(threadId, limit, cursor.createdAt, cursor.id)).messages;
        if (disposed || gen !== readGeneration) return;
        if (page.length && !isEarlier(page[page.length - 1], cursor)) {
          throw new Error('Thread history cursor did not advance');
        }
        pages.push(page);
      }
      // Do not load an extra page of history on every live arrival. Keep only
      // the rows back to the previous start, plus at least one full page.
      const incoming = pages.reverse().flat();
      const start = oldest && earlier !== 'none' ? incoming.findIndex((m) => !isEarlier(m, oldest)) : 0;
      const trim = Math.max(0, Math.min(start, incoming.length - pageSize));
      rawActiveRun = res.activeRun ?? null;
      messages = trim ? incoming.slice(trim) : incoming;
      earlier = (trim || page.length === limit || res.more) && earlier !== 'none' ? 'more' : 'none';
      cache.set(threadId, { messages, activeRun: rawActiveRun, exhausted: earlier === 'none' });
      state = 'ready';
      worked = true;
      again = false;
      if ((error !== 'earlier' && error !== 'tooLong') || earlier === 'none') error = null;
      if (!loaded) {
        loaded = true;
        epoch += 1;
      }
      syncPolling();
      emit();
    } catch (err) {
      if (disposed || gen !== readGeneration) return;
      again = err instanceof NoAnswerError || worked;
      worked = false;
      if (!loaded) {
        error = 'initial';
        state = 'error';
      } else if (!again) error = 'refresh';
      syncPolling();
      emit();
    } finally {
      finishRead(gen);
    }
  };

  const loadEarlier = async (): Promise<void> => {
    if (disposed || !threadId || earlier !== 'more' || messages.length === 0) return;
    if (inFlight) {
      pendingEarlier = true;
      return;
    }
    const gen = ++readGeneration;
    inFlight = true;
    earlier = 'loading';
    if (error === 'earlier' || error === 'tooLong') error = null;
    emit();
    try {
      const cursor = messages[0];
      const res = await fetchPage(threadId, pageSize, cursor.createdAt, cursor.id);
      if (disposed || gen !== readGeneration) return;
      messages = reconcileTimelinePage(res.messages, messages, messages.length);
      earlier = res.messages.length < pageSize ? 'none' : 'more';
      cache.set(threadId, { messages, activeRun: rawActiveRun, exhausted: earlier === 'none' });
      if (res.messages.length) epoch += 1;
      emit();
    } catch (err) {
      if (disposed || gen !== readGeneration) return;
      earlier = 'more';
      error = err instanceof ApiError && err.status === 413 ? 'tooLong' : 'earlier';
      emit();
    } finally {
      finishRead(gen);
    }
  };

  const setOptions = (next: {
    snapshotActiveRun?: ActiveRunInfo | null;
    awaitingReply?: boolean;
  }) => {
    if (disposed) return;
    let changed = false;
    if (next.snapshotActiveRun !== undefined) {
      snapshotActiveRun = next.snapshotActiveRun;
      if (state !== 'ready' && rawActiveRun === null && snapshotActiveRun !== null) {
        changed = true;
      }
    }
    if (next.awaitingReply !== undefined && awaitingReply !== next.awaitingReply) {
      awaitingReply = next.awaitingReply;
    }
    syncPolling();
    if (changed) emit();
  };

  const start = () => {
    if (disposed || !threadId) return;
    unsubTimeline = subscribeTimelineUpdated((event) => {
      if (shouldRefreshTimelineForEvent(threadId, event)) {
        void refresh();
      }
    });
    unsubSnapshot = subscribeLiveSnapshot((snapshot) => {
      const nextSig = snapshotThreadSignature(snapshot, threadId);
      if (lastSnapshotSig === null) {
        lastSnapshotSig = nextSig;
        const snapRun = snapshot.activeRunsByThread?.[threadId] ?? null;
        if (snapRun && rawActiveRun === null) {
          rawActiveRun = snapRun;
          syncPolling();
          emit();
          void refresh();
        }
        return;
      }
      if (nextSig !== lastSnapshotSig) {
        lastSnapshotSig = nextSig;
        void refresh();
      }
    });
    syncPolling();
    void refresh();
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    pendingEarlier = false;
    pendingRefresh = false;
    if (pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    unsubTimeline?.();
    unsubTimeline = null;
    unsubSnapshot?.();
    unsubSnapshot = null;
  };

  return {
    start,
    refresh,
    retry: () => refresh({ force: true }),
    loadEarlier,
    setOptions,
    getState,
    isPolling: () => pollTimer !== null,
    dispose,
  };
}

export interface UseThreadTimelineOptions {
  /** Active run from latest dashboard snapshot for this thread, if known. */
  snapshotActiveRun?: ActiveRunInfo | null;
  /** True right after the operator dispatched a reply while awaiting the T3 run/response. */
  awaitingReply?: boolean;
  /** Override lightweight refresh interval (defaults to 2500ms). */
  pollIntervalMs?: number;
}

/**
 * The recent messages and live run state of a card's T3 thread, read through the server
 * (T3 stays read-only).
 */
export function useThreadTimeline(
  threadId: string | null,
  askMessageId: string | null,
  opts?: UseThreadTimelineOptions
) {
  const snapshotActiveRun = opts?.snapshotActiveRun ?? null;
  const awaitingReply = Boolean(opts?.awaitingReply);
  const pollIntervalMs = opts?.pollIntervalMs ?? LIVE_TIMELINE_POLL_MS;

  const [snapshot, setSnapshot] = useState<TimelineSnapshotState>(() => {
    const cached = threadId ? cache.get(threadId) : undefined;
    const msgs = cached?.messages ?? [];
    return {
      messages: msgs,
      activeRun: threadId ? (cached?.activeRun ?? snapshotActiveRun) : null,
      hasQueuedMessages: msgs.some((m) => m.role === 'user' && m.deliveryState === 'queued'),
      state: !threadId ? 'idle' : cached ? 'ready' : 'loading',
      earlier: cached?.exhausted ? 'none' : 'more',
      error: null,
      epoch: 0,
    };
  });

  const [slowLoading, setSlowLoading] = useState(false);
  const [slowRetryNonce, setSlowRetryNonce] = useState(0);
  const controllerRef = useRef<ReturnType<typeof createThreadTimelineController> | null>(null);
  const lastAskIdRef = useRef<string | null>(askMessageId);

  useEffect(() => {
    if (snapshot.state !== 'loading') {
      setSlowLoading(false);
      return;
    }
    setSlowLoading(false);
    const timer = setTimeout(() => {
      setSlowLoading(true);
    }, TIMELINE_SLOW_READ_MS);
    return () => clearTimeout(timer);
  }, [snapshot.state, threadId, slowRetryNonce]);

  useEffect(() => {
    const ctrl = createThreadTimelineController({
      threadId,
      snapshotActiveRun,
      awaitingReply,
      pollIntervalMs,
      onChange: setSnapshot,
    });
    controllerRef.current = ctrl;
    setSnapshot(ctrl.getState());
    ctrl.start();
    return () => {
      ctrl.dispose();
      if (controllerRef.current === ctrl) {
        controllerRef.current = null;
      }
    };
    // Re-create cleanly only when threadId or pollIntervalMs changes; live option changes use setOptions.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadId, pollIntervalMs]);

  useEffect(() => {
    controllerRef.current?.setOptions({ snapshotActiveRun, awaitingReply });
  }, [snapshotActiveRun, awaitingReply]);

  useEffect(() => {
    if (lastAskIdRef.current !== askMessageId) {
      lastAskIdRef.current = askMessageId;
      void controllerRef.current?.refresh();
    }
  }, [askMessageId]);

  const refresh = useCallback(async () => {
    await controllerRef.current?.refresh();
  }, []);

  const retry = useCallback(async () => {
    setSlowLoading(false);
    setSlowRetryNonce((n) => n + 1);
    await controllerRef.current?.retry();
  }, []);
  // Without any answer the reads go on by themselves. A server that is closing answers with an error.
  useAgainWhenBack(snapshot.error === 'initial' || snapshot.error === 'refresh', () => void retry());

  const loadEarlier = useCallback(async () => {
    await controllerRef.current?.loadEarlier();
  }, []);

  /** The whole text of a message the list returned cut short. */
  const loadFull = useCallback(
    async (messageId: string): Promise<string> => {
      if (!threadId) throw new Error('This card has no thread');
      const res = await api.getThreadMessage(threadId, messageId);
      return res.message.text;
    },
    [threadId]
  );

  return {
    messages: snapshot.messages,
    activeRun: snapshot.activeRun,
    hasQueuedMessages: snapshot.hasQueuedMessages,
    state: snapshot.state,
    slowLoading,
    error: snapshot.error,
    earlier: snapshot.earlier,
    epoch: snapshot.epoch,
    refresh,
    retry,
    loadEarlier,
    loadFull,
  };
}

export type ThreadTimeline = ReturnType<typeof useThreadTimeline>;
