import { useSyncExternalStore } from 'react';

/**
 * The code of a scanned link, `#code=…`. It is taken out of the address before anything else of the
 * page runs, so that it stays in no history, screenshot or shared link. A browser sends what follows
 * the # to no server.
 */

let code: string | null = null;
const listeners = new Set<() => void>();

function set(next: string | null): void {
  code = next;
  for (const listener of [...listeners]) listener();
}

function take(): void {
  const found = /^#code=([\w-]+)$/.exec(window.location.hash ?? '')?.[1];
  if (!found) return;
  window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
  set(found);
}

if (typeof window !== 'undefined') {
  take();
  // A link opened in a tab that already shows this page changes only what follows the #.
  window.addEventListener('hashchange', take);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The code this page was opened with, until `dropLinkCode`. */
export const useLinkCode = (): string | null => useSyncExternalStore(subscribe, () => code, () => null);
export const dropLinkCode = (): void => set(null);
