import { stateName } from '@dusk/shared';
import { stateFrom } from './known-state';
import type { DashboardSnapshot, TimelineUpdatedEvent, WorkstreamsUpdatedEvent } from './types';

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
      ? { disconnected: disconnected.filter((t): t is 'linear' | 'plane' => t === 'linear' || t === 'plane') }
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
  /** The newest state the page has. The server then sends what changed since, and not all of it again. */
  knownState?: () => DashboardSnapshot | null;
  /** Gets each new state whole. Returns `true` when it was valid and counts as live stream activity. */
  onState: (state: unknown) => boolean;
  onTimelineUpdatedData?: (rawData: string) => void;
  onWorkstreamsUpdatedData?: (rawData: string) => void;
  onCatalogData?: (rawData: string) => void;
  onFetchSnapshot: () => Promise<void> | void;
  onDisconnectedChange: (disconnected: boolean) => void;
  onActivity?: () => void;
}

/**
 * Manages the `/api/events` SSE `EventSource` with a ~35s heartbeat watchdog so silently
 * stalled streams are detected, surfaced as reconnecting, closed/reopened, and reconciled
 * with a fresh `/api/snapshot` fetch without discarding unsent drafts.
 */
export function startManagedSseStream(opts: ManagedSseStreamOptions): () => void {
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
    clearReconnectTimer();
    es?.close();
    es = null;
    connect();
    void opts.onFetchSnapshot();
  };

  const armWatchdog = () => {
    disarmWatchdog();
    if (!active || watchdogMs <= 0) return;
    watchdogTimer = setTimeout(handleStall, watchdogMs);
  };

  const connect = ({ whole = false } = {}) => {
    if (!active) return;
    clearReconnectTimer();
    disarmWatchdog();
    es?.close();
    const start = whole ? null : opts.knownState?.() ?? null;
    const since = start && stateName(start);
    const source = createEventSource(`${url}?changes=1${since ? `&since=${encodeURIComponent(since)}` : ''}`);
    /** The last state this stream sent. Its changes lead on from there. */
    let latest = start;
    es = source;
    armWatchdog();

    const recordLiveActivity = () => {
      if (!active || es !== source) return;
      retryDelayMs = initialRetryDelayMs;
      opts.onDisconnectedChange(false);
      opts.onActivity?.();
      armWatchdog();
    };

    source.onopen = () => {
      if (!active || es !== source) return;
      armWatchdog();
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
      // A browser that connects again by itself uses the first address, so its changes lead on from `start`.
      const state = stateFrom(message, [latest, start]);
      if (state === null) {
        connect({ whole: true });
        return;
      }
      if (!opts.onState(state)) return;
      latest = state as DashboardSnapshot;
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

    source.addEventListener('catalog', (ev) => {
      if (!active || es !== source) return;
      recordLiveActivity();
      opts.onCatalogData?.((ev as MessageEvent).data);
    });

    source.onerror = () => {
      if (!active || es !== source) return;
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
          if (!active) return;
          void opts.onFetchSnapshot();
          connect();
        }, delay);
      }
    };
  };

  connect();

  return () => {
    active = false;
    disarmWatchdog();
    clearReconnectTimer();
    es?.close();
    es = null;
  };
}

export function clearLiveEventListeners(): void {
  timelineListeners.clear();
  snapshotListeners.clear();
  workstreamsListeners.clear();
}
