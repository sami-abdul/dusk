import { stateName, type PageAlert } from '@dusk/shared';
import { watchDusk } from './away';
import { rememberUpdate } from './dusk-about';
import { stateFrom } from './known-state';
import type { DashboardSnapshot, TimelineUpdatedEvent, WorkstreamSource, WorkstreamsUpdatedEvent } from './types';

type TimelineListener = (event: TimelineUpdatedEvent) => void;
type SnapshotListener = (snapshot: DashboardSnapshot) => void;
type WorkstreamsListener = (event: WorkstreamsUpdatedEvent) => void;
type PageAlertListener = (alert: PageAlert) => void;

const timelineListeners = new Set<TimelineListener>();
const snapshotListeners = new Set<SnapshotListener>();
const workstreamsListeners = new Set<WorkstreamsListener>();
const foundListeners = new Set<() => void>();
const pageAlertListeners = new Set<PageAlertListener>();

/** Calls the listener when cards newly need the person. The server waits for its answer: see `usePageAlerts`. */
export function subscribePageAlerts(listener: PageAlertListener): () => void {
  pageAlertListeners.add(listener);
  return () => {
    pageAlertListeners.delete(listener);
  };
}

/** Passes on an `alert` event. One that is not whole is dropped, and the server then takes this page for closed. */
export function notifyPageAlert(rawData: string): void {
  let alert: Partial<PageAlert> | null;
  try {
    alert = JSON.parse(rawData) as Partial<PageAlert> | null;
  } catch {
    return;
  }
  const { id, cardIds } = alert ?? {};
  if (typeof id !== 'string' || !Array.isArray(cardIds)) return;
  for (const listener of pageAlertListeners) listener({ id, cardIds: cardIds.filter((card) => typeof card === 'string') });
}

/**
 * Calls the listener when the list of found workstreams changed, or how far the finding is. It also calls
 * each time the stream opens, since a change that came before that reached nobody.
 */
export function subscribeWorkstreamsFound(listener: () => void): () => void {
  foundListeners.add(listener);
  return () => {
    foundListeners.delete(listener);
  };
}

export function notifyWorkstreamsFound(): void {
  for (const listener of foundListeners) {
    try {
      listener();
    } catch {
      // ignore listener errors
    }
  }
}

export function subscribeWorkstreamsUpdated(listener: WorkstreamsListener): () => void {
  workstreamsListeners.add(listener);
  return () => {
    workstreamsListeners.delete(listener);
  };
}

/** Passes on a `workstreams_updated` event. Malformed fields are dropped, never guessed. */
export function notifyWorkstreamsUpdated(raw: unknown): void {
  if (!raw || typeof raw !== 'object') return;
  const { changed, syncedAt, reload, disconnected } = raw as Partial<Record<keyof WorkstreamsUpdatedEvent, unknown>>;
  const event: WorkstreamsUpdatedEvent = {
    changed: (Array.isArray(changed) ? changed : []).filter(
      (row): row is WorkstreamsUpdatedEvent['changed'][number] =>
        Boolean(row) && typeof row.id === 'string' && typeof row.contextId === 'string' &&
        typeof row.contextLabel === 'string'
    ).map(({ id, contextId, contextLabel }) => ({ id, contextId, contextLabel })),
    syncedAt: typeof syncedAt === 'string' ? syncedAt : null,
    ...(reload === true ? { reload: true } : {}),
    ...(Array.isArray(disconnected)
      ? { disconnected: disconnected.filter((t): t is WorkstreamSource => ['linear', 'plane', 'github'].includes(t as string)) }
      : {}),
  };
  for (const listener of workstreamsListeners) {
    try {
      listener(event);
    } catch {
      // ignore listener errors
    }
  }
}

export function subscribeTimelineUpdated(listener: TimelineListener): () => void {
  timelineListeners.add(listener);
  return () => {
    timelineListeners.delete(listener);
  };
}

export function notifyTimelineUpdated(event: TimelineUpdatedEvent): void {
  for (const listener of timelineListeners) {
    try {
      listener(event);
    } catch {
      // ignore listener errors
    }
  }
}

export function subscribeLiveSnapshot(listener: SnapshotListener): () => void {
  snapshotListeners.add(listener);
  return () => {
    snapshotListeners.delete(listener);
  };
}

export function notifyLiveSnapshot(snapshot: DashboardSnapshot): void {
  for (const listener of snapshotListeners) {
    try {
      listener(snapshot);
    } catch {
      // ignore listener errors
    }
  }
}

export const SSE_HEARTBEAT_WATCHDOG_MS = 35_000;
/** The stream opens without the newest state when no answer with it begins within this time. */
const STATE_WAIT_MS = 3_000;
/** The same when an answer has begun, and no more of it comes for this long. */
const STUCK_STATE_MS = 35_000;

export interface EventSourceLike {
  readonly readyState: number;
  onopen: ((ev: Event) => unknown) | null;
  onmessage: ((ev: MessageEvent) => unknown) | null;
  onerror: ((ev: Event) => unknown) | null;
  addEventListener: (type: string, listener: EventListener) => void;
  close: () => void;
}

export interface ManagedSseStreamOptions {
  url?: string;
  watchdogMs?: number;
  initialRetryDelayMs?: number;
  maxRetryDelayMs?: number;
  createEventSource?: (url: string) => EventSourceLike;
  /** The newest state the page has. The server then sends what changed since, and not all of it again. */
  knownState?: () => DashboardSnapshot | null;
  /** Gets each new state whole. Returns `true` when it was valid and counts as live stream activity. */
  onState: (state: unknown) => boolean;
  onTimelineUpdatedData?: (rawData: string) => void;
  onWorkstreamsUpdatedData?: (rawData: string) => void;
  onCatalogData?: (rawData: string) => void;
  /**
   * Loads the state, before each connection. The stream then sends what changed since. It calls `comes`
   * when the server answers and for each part of the state that comes.
   */
  onFetchSnapshot: (comes: () => void, signal: AbortSignal) => Promise<void> | void;
  onDisconnectedChange: (disconnected: boolean) => void;
  onActivity?: () => void;
  /** The last word of a server that stops for an update. */
  onUpdating?: () => void;
}

export interface ManagedSseStream {
  /**
   * Connects now rather than at the next try. A connection that waits for the state and heard of it
   * after `goneAt`, when Dusk was last found gone, is left alone: that takes its time on a slow phone.
   * So is one that was started after `askedAt`, when the page asked for the sign of life that came now.
   */
  again: (goneAt: number, askedAt: number) => void;
  stop: () => void;
}

/**
 * Manages the `/api/events` SSE `EventSource` with a ~35s heartbeat watchdog so silently
 * stalled streams are detected, surfaced as reconnecting, closed/reopened, and reconciled
 * with a fresh `/api/snapshot` fetch without discarding unsent drafts.
 */
export function startManagedSseStream(opts: ManagedSseStreamOptions): ManagedSseStream {
  const url = opts.url ?? '/api/events';
  const watchdogMs = opts.watchdogMs ?? SSE_HEARTBEAT_WATCHDOG_MS;
  const initialRetryDelayMs = opts.initialRetryDelayMs ?? 2_000;
  const maxRetryDelayMs = opts.maxRetryDelayMs ?? 15_000;
  const createEventSource =
    opts.createEventSource ?? ((targetUrl: string) => new EventSource(targetUrl));

  let active = true;
  let startedAt = 0;
  /** The last sign of the state while it is on its way, with an answer or as the first event. */
  let fillingSince: number | null = null;
  let load: AbortController | null = null;
  let es: EventSourceLike | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let watchdogTimer: ReturnType<typeof setTimeout> | null = null;
  let retryDelayMs = initialRetryDelayMs;

  const disarmWatchdog = () => {
    if (watchdogTimer !== null) {
      clearTimeout(watchdogTimer);
      watchdogTimer = null;
    }
  };

  const clearReconnectTimer = () => {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  };

  const handleStall = () => {
    watchdogTimer = null;
    if (!active) return;
    opts.onDisconnectedChange(true);
    start();
  };

  const armWatchdog = () => {
    disarmWatchdog();
    if (!active || watchdogMs <= 0) return;
    watchdogTimer = setTimeout(handleStall, watchdogMs);
  };

  /**
   * Loads the state and opens the stream, which leads on from there. An answer is compressed for a page
   * on another device and the stream is not, so what a page missed comes with the answer. The stream
   * waits as long as more of it comes, however slow the network. When nothing comes, the stream opens
   * without it and brings the state itself.
   */
  const start = () => {
    if (!active) return;
    clearReconnectTimer();
    disarmWatchdog();
    es?.close();
    es = null;
    load?.abort();
    load = new AbortController();
    fillingSince = null;
    startedAt = Date.now();
    let waiting = (reconnectTimer = setTimeout(connect, STATE_WAIT_MS));
    const comes = () => {
      if (reconnectTimer !== waiting) return;
      clearTimeout(waiting);
      fillingSince = Date.now();
      waiting = reconnectTimer = setTimeout(connect, STUCK_STATE_MS);
    };
    void Promise.resolve(opts.onFetchSnapshot(comes, load.signal)).finally(() => {
      if (reconnectTimer === waiting) connect();
    });
  };

  const connect = ({ whole = false } = {}) => {
    if (!active) return;
    clearReconnectTimer();
    disarmWatchdog();
    es?.close();
    fillingSince = null;
    startedAt = Date.now();
    /** The last state this stream sent, and at first the one the page has. Its changes lead on from there. */
    let latest = whole ? null : opts.knownState?.() ?? null;
    const since = latest && stateName(latest);
    const source = createEventSource(`${url}?changes=1${since ? `&since=${encodeURIComponent(since)}` : ''}`);
    es = source;
    armWatchdog();
    let first = true;

    const recordLiveActivity = () => {
      if (!active || es !== source) return;
      if (first) {
        // Before this stream nobody told the page which conversations changed. It may have one of them open.
        first = false;
        notifyTimelineUpdated({ threadIds: [], dbChanged: true, updatedAt: new Date().toISOString() });
      }
      retryDelayMs = initialRetryDelayMs;
      fillingSince = null;
      opts.onDisconnectedChange(false);
      opts.onActivity?.();
      armWatchdog();
    };

    source.onopen = () => {
      if (!active || es !== source) return;
      fillingSince = Date.now();
      armWatchdog();
      notifyWorkstreamsFound();
    };

    source.addEventListener('heartbeat', () => {
      recordLiveActivity();
    });

    source.onmessage = () => {
      recordLiveActivity();
    };

    const takeState = (ev: Event) => {
      if (!active || es !== source) return;
      let message: unknown;
      try {
        message = JSON.parse((ev as MessageEvent).data);
      } catch {
        opts.onDisconnectedChange(true);
        return;
      }
      const state = stateFrom(message, latest);
      if (state === null) {
        connect({ whole: true });
        return;
      }
      // Also one that the page does not take: what the server sends next leads on from there.
      latest = state as DashboardSnapshot;
      if (!opts.onState(state)) return;
      // An answer that began too late to wait for would bring the same once more.
      load?.abort();
      recordLiveActivity();
    };
    source.addEventListener('snapshot', takeState);
    source.addEventListener('changes', takeState);

    source.addEventListener('timeline_updated', (ev) => {
      if (!active || es !== source) return;
      recordLiveActivity();
      opts.onTimelineUpdatedData?.((ev as MessageEvent).data);
    });

    source.addEventListener('workstreams_updated', (ev) => {
      if (!active || es !== source) return;
      recordLiveActivity();
      opts.onWorkstreamsUpdatedData?.((ev as MessageEvent).data);
    });

    source.addEventListener('workstreams_found', () => {
      if (!active || es !== source) return;
      recordLiveActivity();
      notifyWorkstreamsFound();
    });

    source.addEventListener('alert', (ev) => {
      if (!active || es !== source) return;
      recordLiveActivity();
      notifyPageAlert((ev as MessageEvent).data);
    });

    source.addEventListener('catalog', (ev) => {
      if (!active || es !== source) return;
      recordLiveActivity();
      opts.onCatalogData?.((ev as MessageEvent).data);
    });

    source.addEventListener('updating', () => {
      if (active && es === source) opts.onUpdating?.();
    });

    source.onerror = () => {
      if (!active || es !== source) return;
      fillingSince = null;
      opts.onDisconnectedChange(true);
      // The browser gives up after some errors. After others it connects again with the same address,
      // which names the state the page had back then, so the page does it itself.
      disarmWatchdog();
      source.close();
      es = null;
      clearReconnectTimer();
      reconnectTimer = setTimeout(start, retryDelayMs);
      retryDelayMs = Math.min(maxRetryDelayMs, Math.round(retryDelayMs * 1.6));
    };
  };

  start();

  return {
    again: (goneAt, askedAt) => {
      if (startedAt < askedAt && (fillingSince === null || fillingSince <= goneAt)) start();
    },
    stop: () => {
      active = false;
      load?.abort();
      disarmWatchdog();
      clearReconnectTimer();
      es?.close();
      es = null;
    },
  };
}

/** The live connection of an open page, with the watch that brings it back when Dusk was away. */
export function followDusk(opts: ManagedSseStreamOptions): () => void {
  const watch = watchDusk((goneAt, askedAt) => stream.again(goneAt, askedAt));
  const stream = startManagedSseStream({
    ...opts,
    onDisconnectedChange: (disconnected) => {
      opts.onDisconnectedChange(disconnected);
      if (disconnected) watch.broken();
    },
    onActivity: () => {
      opts.onActivity?.();
      watch.alive();
    },
    onUpdating: () => {
      watch.updating();
      rememberUpdate();
    },
  });
  return () => {
    watch.stop();
    stream.stop();
  };
}

export function clearLiveEventListeners(): void {
  timelineListeners.clear();
  snapshotListeners.clear();
  workstreamsListeners.clear();
  pageAlertListeners.clear();
}
