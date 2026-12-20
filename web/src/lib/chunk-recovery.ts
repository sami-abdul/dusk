import { hasUnsentComposerInput } from './draft-store';

export const CHUNK_RELOAD_STORAGE_KEY = 'ci-chunk-reload-at';
export const CHUNK_RELOAD_COOLDOWN_MS = 15_000;

const CHUNK_ERROR_PATTERNS: RegExp[] = [
  /failed to fetch dynamically imported module/i,
  /importing a module script failed/i,
  /error loading dynamically imported module/i,
  /failed to load module script/i,
  /loading (?:css )?chunk\b/i,
  /chunkloaderror/i,
  /unable to preload css/i,
];

function extractErrorDetails(error: unknown): { name: string; message: string } {
  if (typeof error === 'string') return { name: '', message: error };
  if (error instanceof Error) {
    return { name: error.name || '', message: error.message || '' };
  }
  if (error && typeof error === 'object') {
    const rec = error as { name?: unknown; message?: unknown };
    return {
      name: typeof rec.name === 'string' ? rec.name : '',
      message: typeof rec.message === 'string' ? rec.message : '',
    };
  }
  return { name: '', message: '' };
}

/**
 * Detects stale Vite / dynamic-import chunk load failures caused by a deploy swap
 * or interrupted asset fetch.
 */
export function isChunkLoadError(error: unknown): boolean {
  const { name, message } = extractErrorDetails(error);
  if (/chunkloaderror/i.test(name)) return true;
  if (!message) return false;
  return CHUNK_ERROR_PATTERNS.some((pattern) => pattern.test(message));
}

/**
 * Produces calm, human-facing copy for `ChunkErrorBoundary` and guarantees raw JS
 * asset URLs, hashes, or stack frames are never shown to the operator.
 */
export function formatChunkBoundaryMessage(error: unknown, label: string): string {
  return isChunkLoadError(error)
    ? `An app update or a connection problem may have interrupted loading ${label}. Reload to try again.`
    : `Could not load ${label}. Reload to try again.`;
}

export interface GuardedReloadOptions {
  nowMs?: number;
  cooldownMs?: number;
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  reload?: () => void;
}

function defaultSessionStorage(): Pick<Storage, 'getItem' | 'setItem'> | null {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return null;
    return window.sessionStorage;
  } catch {
    return null;
  }
}

const unsentWorkGuards = new Set<() => boolean>();
const blockedReloadListeners = new Set<() => void>();

/**
 * Registers a live guard callback (e.g. from an open modal with unsent text or an uncertain
 * submission) so chunk preload errors never silently auto-reload and discard unsent work.
 */
export function registerUnsentWorkGuard(guard: () => boolean): () => void {
  unsentWorkGuards.add(guard);
  return () => {
    unsentWorkGuards.delete(guard);
  };
}

/** Subscribes to notifications when a chunk preload auto-reload was suppressed to protect unsent work. */
export function subscribeBlockedChunkReload(listener: () => void): () => void {
  blockedReloadListeners.add(listener);
  return () => {
    blockedReloadListeners.delete(listener);
  };
}

/** True when any composer draft, staged attachment, outbox item, or registered modal has unsent work. */
export function hasUnsentWork(): boolean {
  if (hasUnsentComposerInput()) return true;
  for (const guard of unsentWorkGuards) {
    try {
      if (guard()) return true;
    } catch {
      return true;
    }
  }
  return false;
}

/** True only when an automatic reload on a chunk load error will not discard unsent user work. */
export function canAutoReloadOnChunkError(): boolean {
  return !hasUnsentWork();
}

function notifyBlockedChunkReload(): void {
  for (const listener of blockedReloadListeners) {
    try {
      listener();
    } catch {
      // ignore listener errors
    }
  }
}

/**
 * Triggers a one-shot browser reload guarded by a timestamp in `sessionStorage`
 * so stale-chunk deploy recovery can never enter a reload loop.
 * Returns `true` if a reload was initiated, `false` if suppressed by unsent work, cooldown, or unavailable storage.
 */
export function tryGuardedChunkReload(options: GuardedReloadOptions = {}): boolean {
  const nowMs = options.nowMs ?? Date.now();
  const cooldownMs = options.cooldownMs ?? CHUNK_RELOAD_COOLDOWN_MS;
  const storage = options.storage === undefined ? defaultSessionStorage() : options.storage;
  const reload =
    options.reload ??
    (() => {
      if (typeof window !== 'undefined' && typeof window.location?.reload === 'function') {
        window.location.reload();
      }
    });

  if (!canAutoReloadOnChunkError()) {
    notifyBlockedChunkReload();
    return false;
  }
  if (!storage) return false;

  try {
    const raw = storage.getItem(CHUNK_RELOAD_STORAGE_KEY);
    if (raw !== null) {
      const lastAt = Number(raw);
      if (Number.isFinite(lastAt) && nowMs - lastAt >= 0 && nowMs - lastAt < cooldownMs) {
        return false;
      }
    }
    storage.setItem(CHUNK_RELOAD_STORAGE_KEY, String(nowMs));
  } catch {
    return false;
  }

  reload();
  return true;
}

export interface PreloadRecoveryTarget {
  addEventListener: (type: string, listener: EventListener) => void;
  removeEventListener: (type: string, listener: EventListener) => void;
}

/**
 * Subscribes to Vite's `vite:preloadError` event so an open tab hitting a replaced
 * hashed chunk after a live deploy automatically reloads once cleanly.
 */
export function installChunkPreloadRecovery(
  target: PreloadRecoveryTarget | null = typeof window !== 'undefined' ? window : null,
  reloadOptions?: GuardedReloadOptions
): () => void {
  if (!target) return () => undefined;

  const onPreloadError: EventListener = (event) => {
    const reloaded = tryGuardedChunkReload(reloadOptions);
    if (reloaded && typeof event.preventDefault === 'function') {
      event.preventDefault();
    }
  };

  target.addEventListener('vite:preloadError', onPreloadError);
  return () => {
    target.removeEventListener('vite:preloadError', onPreloadError);
  };
}
