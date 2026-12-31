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
/** The longest wait until the next read while reads fail. */
const LONGEST_WAIT_MS = 30_000;
/** How many new messages one read brings, besides those the page has. */
const ROOM_FOR_NEW = 8;

interface CachedTimeline {
  written: ThreadMessageItem[];
  held: ThreadMessageItem[];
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

function isEarlier(a: Pick<ThreadMessageItem, 'createdAt' | 'id'>, b: Pick<ThreadMessageItem, 'createdAt' | 'id'>): boolean {
  return a.createdAt < b.createdAt || (a.createdAt === b.createdAt && a.id < b.id);
}

/** Where a message stands on screen: when the agent began with it if it waited, otherwise when it was written. */
const shownAt = (m: Pick<ThreadMessageItem, 'createdAt' | 'begunAt'>): string => m.begunAt ?? m.createdAt;

function compareShown(a: ThreadMessageItem, b: ThreadMessageItem): number {
  const aAt = shownAt(a);
  const bAt = shownAt(b);
  return aAt < bAt ? -1 : aAt > bAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Orders displayed messages by when the agent began with them and drops doubles by ID. */
function displayMessages(written: ThreadMessageItem[], held: ThreadMessageItem[]): ThreadMessageItem[] {
  if (held.length === 0 && !written.some((m) => m.begunAt)) return written;
  const byId = new Map<string, ThreadMessageItem>();
  for (const m of held) byId.set(m.id, m);
  for (const m of written) byId.set(m.id, m);
  return [...byId.values()].sort(compareShown);
}

/** Keeps waited messages that belong inside the loaded written window and are not already in `written`. */
function keepHeld(
  written: ThreadMessageItem[],
  candidates: ThreadMessageItem[],
  hasEarlier: boolean
): ThreadMessageItem[] {
  if (!candidates.length || !written.length) return [];
  const writtenIds = new Set(written.map((m) => m.id));
  const floor = written[0];
  const byId = new Map<string, ThreadMessageItem>();
  for (const m of candidates) {
    if (writtenIds.has(m.id) || !m.begunAt) continue;
    if (hasEarlier && isEarlier({ createdAt: m.begunAt, id: m.id }, floor)) continue;
    byId.set(m.id, m);
  }
  return [...byId.values()];
}

/** More was said than the server reads back of one conversation. */
const isTooLong = (err: unknown) => err instanceof ApiError && err.status === 413;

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
    .map((c) => `${c.id}:${c.status}:${(c.request?.ask ?? c).askMessageId ?? ''}:${c.buriedTurns}`)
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
  /** The last read failed. `error` says so once a second try, a moment later, failed too. */
  failing: boolean;
  /** A read that a person asked for after one failed is under way. */
  retrying: boolean;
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
    beforeId?: string,
    retry?: boolean
  ) => Promise<{
    messages: ThreadMessageItem[];
    held?: ThreadMessageItem[];
    activeRun?: ActiveRunInfo | null;
    more?: boolean;
  }>;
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
  let written: ThreadMessageItem[] = cached?.written ?? [];
  let held: ThreadMessageItem[] = cached?.held ?? [];
  let messages: ThreadMessageItem[] = cached?.messages ?? [];
  let state: TimelineState = !threadId ? 'idle' : cached ? 'ready' : 'loading';
  let earlier: TimelineSnapshotState['earlier'] = cached?.exhausted ? 'none' : 'more';
  let error: TimelineSnapshotState['error'] = null;
  let epoch = 0;

  let loaded = Boolean(cached);
  /** When the first read failed since one succeeded. Reads go on until one does. */
  let failingSince: number | null = null;
  /** The last read got no answer at all. The page says so on its own line. */
  let unanswered = false;
  /** The server refused the last read. It would refuse the next one too, so only news or a person asks again. */
  let refused = false;
  let retrying = false;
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
    failing: failingSince !== null,
    retrying,
    earlier,
    epoch,
  });

  /** What the page shows, so a read that brought nothing new draws nothing again. */
  let shown = '';
  const emit = ({ always = true } = {}) => {
    const next = JSON.stringify(getState());
    if (disposed || (!always && next === shown)) return;
    shown = next;
    opts.onChange?.(getState());
  };

  /** `afterRead` counts the wait from now, so a read that news brought takes the place of the next poll. */
  const syncPolling = (afterRead = false) => {
    const shouldPoll = Boolean(
      !disposed &&
        threadId &&
        (effectiveActiveRun() !== null || hasQueuedMessages() || awaitingReply || (failingSince !== null && !refused))
    );
    if (pollTimer !== null && (afterRead || !shouldPoll)) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (shouldPoll && pollTimer === null) {
      // The longer the server could not read the thread, the longer until it is asked again.
      const failingMs = failingSince === null || unanswered ? 0 : performance.now() - failingSince;
      pollTimer = setInterval(() => {
        void refresh();
      }, Math.max(pollIntervalMs, Math.min(failingMs, LONGEST_WAIT_MS)));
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
        // Older messages that a person asked for meanwhile come after it.
        if (earlier === 'loading') {
          earlier = 'more';
          pendingEarlier = true;
        }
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
      const oldest = written[0];
      const limit = Math.min(40, Math.max(pageSize, oldest ? written.length + ROOM_FOR_NEW : 0));
      const res = opts?.force ? await fetchPage(threadId, limit, undefined, undefined, true) : await fetchPage(threadId, limit);
      if (disposed || gen !== readGeneration) return;
      // The newest messages came without the ones before them. What was read from further back stays.
      if (res.more && oldest && isEarlier(oldest, res.messages[0])) throw new Error('Messages are missing in between');
      const pages = [res.messages];
      const heldPages = res.held?.length ? [res.held] : [];
      let page = res.messages;
      let tooFar = false;
      while (page.length === limit && oldest && isEarlier(oldest, page[0])) {
        const cursor = page[0];
        let nextRes: Awaited<ReturnType<typeof fetchPage>> | undefined;
        try {
          nextRes = await fetchPage(threadId, limit, cursor.createdAt, cursor.id);
          page = nextRes.messages;
        } catch (err) {
          // The server does not read back that far any more, so the page goes on without the rows from there.
          tooFar = isTooLong(err);
          if (!tooFar) throw err;
        }
        if (disposed || gen !== readGeneration) return;
        if (tooFar) break;
        if (page.length && !isEarlier(page[page.length - 1], cursor)) {
          throw new Error('Thread history cursor did not advance');
        }
        pages.push(page);
        if (nextRes?.held?.length) heldPages.push(nextRes.held);
      }
      // Do not load an extra page of history on every live arrival. Keep only
      // the rows back to the previous start, plus at least one full page.
      const incoming = pages.reverse().flat();
      const start = oldest && earlier !== 'none' ? incoming.findIndex((m) => !isEarlier(m, oldest)) : 0;
      const trim = Math.max(0, Math.min(start, incoming.length - pageSize));
      rawActiveRun = res.activeRun ?? null;
      const dropped = trim ? incoming.slice(0, trim) : [];
      written = trim ? incoming.slice(trim) : incoming;
      earlier = tooFar || ((trim || page.length === limit || res.more) && earlier !== 'none') ? 'more' : 'none';
      held = keepHeld(written, [...heldPages.reverse().flat(), ...dropped], earlier !== 'none');
      messages = displayMessages(written, held);
      cache.set(threadId, { written, held, messages, activeRun: rawActiveRun, exhausted: earlier === 'none' });
      state = 'ready';
      failingSince = null;
      unanswered = refused = retrying = false;
      if ((error !== 'earlier' && error !== 'tooLong') || earlier === 'none') error = null;
      if (!loaded) {
        loaded = true;
        epoch += 1;
      }
      syncPolling(true);
      emit({ always: false });
    } catch (err) {
      if (disposed || gen !== readGeneration) return;
      // Most reads that fail go through a moment later, as when the computer slept meanwhile. What failed in the
      // same moment as the first one is no second try.
      const again = failingSince !== null && performance.now() - failingSince > pollIntervalMs / 2;
      refused = err instanceof ApiError && err.status < 500;
      const tell = again || refused;
      failingSince ??= performance.now();
      unanswered = err instanceof NoAnswerError;
      retrying = false;
      if (tell && !loaded) {
        error = 'initial';
        state = 'error';
      } else if (tell && !unanswered) error = 'refresh';
      syncPolling(true);
      emit();
    } finally {
      finishRead(gen);
    }
  };

  const loadEarlier = async (): Promise<void> => {
    if (disposed || !threadId || earlier !== 'more' || written.length === 0) return;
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
      const cursor = written[0];
      const res = await fetchPage(threadId, pageSize, cursor.createdAt, cursor.id);
      if (disposed || gen !== readGeneration) return;
      written = reconcileTimelinePage(res.messages, written, written.length);
      earlier = res.messages.length < pageSize ? 'none' : 'more';
      held = keepHeld(written, [...held, ...(res.held ?? [])], earlier !== 'none');
      messages = displayMessages(written, held);
      cache.set(threadId, { written, held, messages, activeRun: rawActiveRun, exhausted: earlier === 'none' });
      if (res.messages.length || res.held?.length) epoch += 1;
      emit();
    } catch (err) {
      if (disposed || gen !== readGeneration) return;
      earlier = 'more';
      error = isTooLong(err) ? 'tooLong' : 'earlier';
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
    retry: () => {
      retrying = true;
      emit({ always: false });
      return refresh({ force: true });
    },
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
      failing: false,
      retrying: false,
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
  useAgainWhenBack(snapshot.failing, () => void retry());

  const loadEarlier = useCallback(async () => {
    await controllerRef.current?.loadEarlier();
  }, []);

  /** A message the list returned cut short, with its whole text. */
  const loadMessage = useCallback(
    async (messageId: string): Promise<ThreadMessageItem> => {
      if (!threadId) throw new Error('This card has no thread');
      return (await api.getThreadMessage(threadId, messageId)).message;
    },
    [threadId]
  );
  const loadFull = useCallback(async (messageId: string) => (await loadMessage(messageId)).text, [loadMessage]);

  return {
    messages: snapshot.messages,
    activeRun: snapshot.activeRun,
    hasQueuedMessages: snapshot.hasQueuedMessages,
    state: snapshot.state,
    slowLoading,
    error: snapshot.error,
    retrying: snapshot.retrying,
    earlier: snapshot.earlier,
    epoch: snapshot.epoch,
    refresh,
    retry,
    loadEarlier,
    loadMessage,
    loadFull,
  };
}

export type ThreadTimeline = ReturnType<typeof useThreadTimeline>;
