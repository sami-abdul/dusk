import { watchDusk } from './away';
import type { DashboardSnapshot, TimelineUpdatedEvent, WorkstreamSource, WorkstreamsUpdatedEvent } from './types';

type TimelineListener = (event: TimelineUpdatedEvent) => void;
type SnapshotListener = (snapshot: DashboardSnapshot) => void;
type WorkstreamsListener = (event: WorkstreamsUpdatedEvent) => void;

const timelineListeners = new Set<TimelineListener>();
const snapshotListeners = new Set<SnapshotListener>();
const workstreamsListeners = new Set<WorkstreamsListener>();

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
  closedReadyState?: number;
  createEventSource?: (url: string) => EventSourceLike;
  /** Returns `true` when the snapshot event was valid and counts as live stream activity. */
  onSnapshotData: (rawData: string) => boolean;
  onTimelineUpdatedData?: (rawData: string) => void;
  onWorkstreamsUpdatedData?: (rawData: string) => void;
  onCatalogData?: (rawData: string) => void;
  onFetchSnapshot: () => Promise<void> | void;
  onDisconnectedChange: (disconnected: boolean) => void;
  onActivity?: () => void;
}

export interface ManagedSseStream {
  /**
   * Connects now rather than at the next try. A connection that opened after `goneAt`, when Dusk was
   * last found gone, and waits for its first event is left alone: that event holds everything, and
   * takes its time on a slow phone. So is one that was started after `askedAt`, when the page asked
   * for the sign of life that came now.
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
  const closedReadyState =
    opts.closedReadyState ??
    (typeof EventSource !== 'undefined' ? EventSource.CLOSED : 2);
  const createEventSource =
    opts.createEventSource ?? ((targetUrl: string) => new EventSource(targetUrl));

  let active = true;
  let startedAt = 0;
  /** When the connection opened, while its first event is still on its way. */
  let fillingSince: number | null = null;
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
    reconnect();
  };

  const armWatchdog = () => {
    disarmWatchdog();
    if (!active || watchdogMs <= 0) return;
    watchdogTimer = setTimeout(handleStall, watchdogMs);
  };

  const connect = () => {
    if (!active) return;
    clearReconnectTimer();
    disarmWatchdog();
    es?.close();
    fillingSince = null;
    startedAt = Date.now();
    const source = createEventSource(url);
    es = source;
    armWatchdog();

    const recordLiveActivity = () => {
      if (!active || es !== source) return;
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
    };

    source.addEventListener('heartbeat', () => {
      recordLiveActivity();
    });

    source.onmessage = () => {
      recordLiveActivity();
    };

    source.addEventListener('snapshot', (ev) => {
      if (!active || es !== source) return;
      const valid = opts.onSnapshotData((ev as MessageEvent).data);
      if (valid) {
        recordLiveActivity();
      }
    });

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

    source.addEventListener('catalog', (ev) => {
      if (!active || es !== source) return;
      recordLiveActivity();
      opts.onCatalogData?.((ev as MessageEvent).data);
    });

    source.onerror = () => {
      if (!active || es !== source) return;
      fillingSince = null;
      opts.onDisconnectedChange(true);
      // Browsers permanently close EventSource on non-200 responses (e.g. HTTP 503); explicitly reconnect with backoff.
      if (source.readyState === closedReadyState) {
        disarmWatchdog();
        source.close();
        es = null;
        clearReconnectTimer();
        const delay = retryDelayMs;
        retryDelayMs = Math.min(maxRetryDelayMs, Math.round(retryDelayMs * 1.6));
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null;
          reconnect();
        }, delay);
      }
    };
  };

  const reconnect = () => {
    if (!active) return;
    void opts.onFetchSnapshot();
    connect();
  };

  connect();

  return {
    again: (goneAt, askedAt) => {
      if (startedAt < askedAt && (fillingSince === null || fillingSince <= goneAt)) reconnect();
    },
    stop: () => {
      active = false;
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
}
