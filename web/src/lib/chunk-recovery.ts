import { createElement, lazy, useEffect, useState, type ComponentProps, type ComponentType, type LazyExoticComponent } from 'react';
import { untilDuskAnswers } from './away';
import { hasUnsentComposerInput } from './draft-store';

export const CHUNK_RELOAD_STORAGE_KEY = 'ci-chunk-reload-at';
export const CHUNK_RELOAD_CARD_STORAGE_KEY = 'ci-chunk-reload-card';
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

function defaultSessionStorage(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return null;
    return window.sessionStorage;
  } catch {
    return null;
  }
}

let activeChunkRecoveryCardId: string | null = null;

/** Records the Inbox card on the screen so any chunk-recovery reload returns directly to it. */
export function setActiveChunkRecoveryCardId(cardId: string | null): void {
  activeChunkRecoveryCardId = cardId && cardId.trim() ? cardId.trim() : null;
}

/** Current Inbox card tracked for chunk-recovery reload restoration. */
export function getActiveChunkRecoveryCardId(): string | null {
  return activeChunkRecoveryCardId;
}

/**
 * Keeps the ID of the Inbox card on the screen in `sessionStorage`, so that every reload of the
 * page restores that exact card instead of bouncing back to the first card in the queue.
 */
export function persistChunkReloadCardId(
  cardId: string | null | undefined = activeChunkRecoveryCardId,
  storage: Pick<Storage, 'setItem'> & Partial<Pick<Storage, 'removeItem'>> | null = defaultSessionStorage()
): void {
  if (!storage) return;
  const normalized = typeof cardId === 'string' && cardId.trim() ? cardId.trim() : null;
  try {
    if (normalized) {
      storage.setItem(CHUNK_RELOAD_CARD_STORAGE_KEY, normalized);
    } else if (typeof storage.removeItem === 'function') {
      storage.removeItem(CHUNK_RELOAD_CARD_STORAGE_KEY);
    }
  } catch {
    // ignore storage restrictions
  }
}

/** The card that was on the screen before a reload (safe during render). */
export function peekChunkReloadCardId(
  storage: Pick<Storage, 'getItem'> | null = defaultSessionStorage()
): string | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(CHUNK_RELOAD_CARD_STORAGE_KEY);
    return raw && raw.trim() ? raw.trim() : null;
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

/** Keeps the page from loading itself anew while `waits` says that something here would end with it. */
export function useUnsentWork(waits: boolean): void {
  useEffect(() => (waits ? registerUnsentWorkGuard(() => true) : undefined), [waits]);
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

/** True while a reload waits for Dusk to answer. Until then the page keeps what it shows. */
let reloadWaits = false;

function reloadWhenDuskAnswers(): void {
  reloadWaits = true;
  void untilDuskAnswers().then(() => {
    reloadWaits = false;
    if (canAutoReloadOnChunkError()) window.location.reload();
    else notifyBlockedChunkReload();
  });
}

/**
 * Triggers a one-shot browser reload guarded by a timestamp in `sessionStorage`
 * so stale-chunk deploy recovery can never enter a reload loop.
 * Returns `true` if a reload was initiated or waits for Dusk to answer, `false` if suppressed by
 * unsent work, cooldown, or unavailable storage.
 */
export function tryGuardedChunkReload(options: GuardedReloadOptions = {}): boolean {
  const nowMs = options.nowMs ?? Date.now();
  const cooldownMs = options.cooldownMs ?? CHUNK_RELOAD_COOLDOWN_MS;
  const storage = options.storage === undefined ? defaultSessionStorage() : options.storage;
  const reload = options.reload ?? reloadWhenDuskAnswers;

  if (reloadWaits) return true;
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
    if (activeChunkRecoveryCardId) {
      storage.setItem(CHUNK_RELOAD_CARD_STORAGE_KEY, activeChunkRecoveryCardId);
    }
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
    // Nobody opened the parts that are loaded ahead, so nothing is broken yet.
    if (loadingAhead && opening === 0) return;
    const reloaded = tryGuardedChunkReload(reloadOptions);
    // While the reload waits, the part that failed says so in its place.
    if (reloaded && !reloadWaits && typeof event.preventDefault === 'function') {
      event.preventDefault();
    }
  };

  target.addEventListener('vite:preloadError', onPreloadError);
  return () => {
    target.removeEventListener('vite:preloadError', onPreloadError);
  };
}

const parts: { load: () => Promise<unknown>; isWanted?: () => boolean }[] = [];
let loadingAhead = false;
/** `loadAhead` was called while it ran, so it tries what got lost once more. */
let onceMore = false;
/** How many parts are on their way because somebody opened them. */
let opening = 0;

function open<T>(load: () => Promise<T>): Promise<T> {
  opening += 1;
  return load().finally(() => { opening -= 1; });
}

/**
 * `React.lazy` for a part of the page that `loadAhead` loads too. One that is there already opens at once. Without this
 * React shows the placeholder first, and keeps it for a third of a second. `isWanted` keeps one that this Dusk does not use from
 * being loaded ahead.
 */
export function lazyPart<T extends ComponentType<any>>(load: () => Promise<{ default: T }>, isWanted?: () => boolean): ComponentType<ComponentProps<T>> {
  let there: ComponentType<any> | null = null;
  const bring = async () => {
    const part = await load();
    there = part.default;
    return part;
  };
  parts.push({ load: bring, isWanted });
  const Later = lazy(() => open(bring));
  return function Part(props) {
    const [Now] = useState<ComponentType<any>>(() => there ?? Later);
    return createElement(Now, props);
  };
}

/**
 * Loads every part nobody opened yet, so that each still opens when Dusk stops later. What does not
 * come is loaded with the next call.
 */
export async function loadAhead(): Promise<void> {
  onceMore = true;
  if (loadingAhead) return;
  loadingAhead = true;
  while (onceMore) {
    onceMore = false;
    const lost: typeof parts = [];
    // A part can bring parts of its own.
    while (parts.length) {
      await Promise.all(parts.splice(0).map((part) => (part.isWanted?.() === false ? lost.push(part) : part.load().catch(() => void lost.push(part)))));
    }
    parts.push(...lost);
  }
  loadingAhead = false;
}

export interface ResolveRetryModuleUrlOptions {
  attempt: number;
  lastError?: unknown;
  chunkName?: string;
  loader?: () => Promise<unknown>;
  importMetaUrl?: string;
  origin?: string;
  locationHref?: string;
  preloadHrefs?: readonly string[];
  now?: () => number;
}

function matchesChunkFileName(pathname: string, chunkName?: string): boolean {
  if (!chunkName) return true;
  const escaped = chunkName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|/)${escaped}(?:-[A-Za-z0-9_-]+)?\\.(?:m?js|tsx?|jsx?)$`, 'i').test(
    pathname
  );
}

/**
 * Resolves a same-origin HTTP(S) Vite chunk URL for a failed dynamic `import()` and appends
 * a fresh `?retry=<attempt>&t=<ts>` cache-buster so browsers bypass the cached rejected ESM
 * module map entry and issue a real network request on Retry. Returns `null` in non-browser /
 * Vitest environments so callers fall back cleanly to re-invoking the loader.
 */
export function resolveRetryModuleUrl(options: ResolveRetryModuleUrlOptions): string | null {
  const loc = typeof window !== 'undefined' ? window.location : undefined;
  const origin =
    options.origin ??
    (loc && typeof loc.origin === 'string' && loc.origin !== 'null' ? loc.origin : '');
  const locationHref =
    options.locationHref ??
    (loc && typeof loc.href === 'string' ? loc.href : origin ? `${origin}/` : '');
  if (!origin || !/^https?:\/\//i.test(origin)) return null;

  const normalizeSameOriginModuleUrl = (raw: string, base: string): URL | null => {
    const trimmed = raw.trim().replace(/[),.;:'"\]}>]+$/, '');
    if (!trimmed) return null;
    try {
      const parsed = new URL(trimmed, base);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
      if (parsed.origin !== origin) return null;
      if (!/\.(?:m?js|tsx?|jsx?)$/i.test(parsed.pathname)) return null;
      return parsed;
    } catch {
      return null;
    }
  };

  let resolved: URL | null = null;
  let errorFallbackUrl: URL | null = null;

  // 1. Prefer the exact failed chunk URL surfaced in Chrome/Firefox error messages.
  const { message } = extractErrorDetails(options.lastError);
  if (message) {
    const urlMatches = message.match(/https?:\/\/[^\s"'<>]+|\/assets\/[^\s"'<>]+\.m?js(?:\?[^\s"'<>]*)?/gi) ?? [];
    for (const raw of urlMatches) {
      const parsed = normalizeSameOriginModuleUrl(raw, locationHref || origin);
      if (!parsed) continue;
      if (matchesChunkFileName(parsed.pathname, options.chunkName)) {
        resolved = parsed;
        break;
      }
      if (!errorFallbackUrl) errorFallbackUrl = parsed;
    }
  }

  // 2. Fall back to Vite's injected <link rel="modulepreload"> tags (covers Safari, whose error omits URLs).
  if (!resolved && options.chunkName) {
    const hrefs: string[] = [];
    if (options.preloadHrefs) {
      hrefs.push(...options.preloadHrefs);
    } else if (typeof document !== 'undefined' && typeof document.querySelectorAll === 'function') {
      const links = document.querySelectorAll('link[rel="modulepreload"][href]');
      for (const link of Array.from(links)) {
        const href = link.getAttribute('href');
        if (href) hrefs.push(href);
      }
    }
    for (const href of hrefs) {
      const parsed = normalizeSameOriginModuleUrl(href, locationHref || origin);
      if (parsed && matchesChunkFileName(parsed.pathname, options.chunkName)) {
        resolved = parsed;
        break;
      }
    }
  }

  // 3. Fall back to parsing the compiled `import("./Chunk-HASH.js")` specifier against `import.meta.url`.
  if (!resolved && options.loader) {
    const source = Function.prototype.toString.call(options.loader);
    const importRe = /import\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
    let match: RegExpExecArray | null;
    while ((match = importRe.exec(source)) !== null) {
      const parsed = normalizeSameOriginModuleUrl(
        match[1],
        options.importMetaUrl || locationHref || origin
      );
      if (!parsed) continue;
      if (matchesChunkFileName(parsed.pathname, options.chunkName)) {
        resolved = parsed;
        break;
      }
      if (!options.chunkName && !resolved) {
        resolved = parsed;
        break;
      }
    }
  }

  if (!resolved) resolved = errorFallbackUrl;
  if (!resolved) return null;

  resolved.searchParams.delete('retry');
  resolved.searchParams.delete('t');
  resolved.searchParams.set('retry', String(options.attempt));
  resolved.searchParams.set('t', String((options.now ?? Date.now)()));
  return resolved.toString();
}

export interface RetryableLazyModule<T extends ComponentType<any>> {
  default: T;
}

export interface CreateRetryableLazyOptions<T extends ComponentType<any>> {
  chunkName?: string;
  importMetaUrl?: string;
  /** Optional hook for tests to intercept cache-busted module URL imports. */
  importUrl?: (url: string) => Promise<RetryableLazyModule<T>>;
  now?: () => number;
}

export interface RetryableLazyHandle<T extends ComponentType<any>> {
  /** Current React.lazy component for the active attempt (stable across normal re-renders). */
  getComponent: () => LazyExoticComponent<T>;
  /** Current retry generation (0 on initial load, incremented on each failed retry). */
  getAttempt: () => number;
  /**
   * Advances to a fresh `React.lazy` instance after a failed load so clicking Retry re-fetches
   * the chunk over the network (with `?retry=<attempt>` in browsers) instead of re-throwing the
   * permanently rejected initial lazy Promise.
   */
  retry: (error?: unknown) => number;
  /** Resets module cache and attempt counter (for tests). */
  reset: () => void;
}

/**
 * Wraps a Vite dynamic `import()` in a retryable `React.lazy` handle.
 * Attempt 0 uses the original static-analyzable `loader` so Vite code-splits and preloads normally;
 * subsequent retries create a new `React.lazy` that imports the resolved chunk URL with a fresh
 * `?retry=<attempt>` query parameter (bypassing the browser ESM rejected-module cache) or re-invokes
 * `loader()` cleanly in non-browser/Vitest environments. `loadAhead` loads it too.
 */
export function createRetryableLazy<T extends ComponentType<any>>(
  loader: () => Promise<RetryableLazyModule<T>>,
  options: CreateRetryableLazyOptions<T> = {}
): RetryableLazyHandle<T> {
  const importUrl =
    options.importUrl ??
    ((url: string) => import(/* @vite-ignore */ url) as Promise<RetryableLazyModule<T>>);

  let attempt = 0;
  let status: 'idle' | 'loading' | 'loaded' | 'failed' = 'idle';
  let resolvedModule: RetryableLazyModule<T> | null = null;
  let lastError: unknown = null;

  const buildLazy = (gen: number): LazyExoticComponent<T> =>
    lazy(() => {
      if (resolvedModule) return Promise.resolve(resolvedModule);
      status = 'loading';
      const retryUrl =
        gen > 0
          ? resolveRetryModuleUrl({
              attempt: gen,
              lastError,
              chunkName: options.chunkName,
              loader,
              importMetaUrl: options.importMetaUrl,
              now: options.now,
            })
          : null;
      const run = retryUrl
        ? Promise.resolve().then(() => importUrl(retryUrl))
        : Promise.resolve().then(() => open(loader));
      return run.then(
        (mod) => {
          resolvedModule = mod;
          status = 'loaded';
          lastError = null;
          return mod;
        },
        (err) => {
          status = 'failed';
          lastError = err;
          throw err;
        }
      );
    });

  let currentLazy: LazyExoticComponent<T> = buildLazy(0);
  parts.push({ load: loader });

  return {
    getComponent: () => currentLazy,
    getAttempt: () => attempt,
    retry: (error?: unknown) => {
      if (resolvedModule) return attempt;
      if (error !== undefined && error !== null) {
        lastError = error;
      }
      if (status === 'loading' && attempt > 0) {
        return attempt;
      }
      attempt += 1;
      status = 'idle';
      currentLazy = buildLazy(attempt);
      return attempt;
    },
    reset: () => {
      attempt = 0;
      status = 'idle';
      resolvedModule = null;
      lastError = null;
      currentLazy = buildLazy(0);
    },
  };
}
