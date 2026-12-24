import { useSyncExternalStore } from 'react';
import { BRAND } from '@dusk/shared/brand';
import { awayNow, doubtDusk, subscribeAway, whyAway } from './away';
import { onDuskComputer } from './dusk-computer';

/** After this long without an answer the page asks whether Dusk is still there. */
const LONG_MS = 5_000;

/** Whether a request can get out. On its own computer Dusk answers without a network. */
export const canReach = (): boolean =>
  awayNow() === null && (onDuskComputer() || typeof navigator === 'undefined' || navigator.onLine !== false);

export function subscribeReach(reader: () => void): () => void {
  const leave = subscribeAway(reader);
  window.addEventListener('online', reader);
  window.addEventListener('offline', reader);
  return () => {
    leave();
    window.removeEventListener('online', reader);
    window.removeEventListener('offline', reader);
  };
}

export const useCanReach = (): boolean => useSyncExternalStore(subscribeReach, canReach, canReach);

/** Why no request gets through, in one sentence. It is the reason the line on top gives, or will give. */
export function unreachable(): string {
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  switch (awayNow() ?? whyAway(onDuskComputer() ? 'stopped' : offline ? 'offline' : 'silent')) {
    case 'updating':
      return `${BRAND.name} is being updated.`;
    case 'stopped':
      return `${BRAND.name} is not running.`;
    case 'silent':
      return `${BRAND.name} does not answer.`;
    case 'offline':
      return 'This device is offline.';
  }
}

/** A request that got no answer. What it asked for may have happened all the same. */
export class NoAnswerError extends TypeError {
  constructor(cause: unknown) {
    super(unreachable(), { cause });
    this.name = 'NoAnswerError';
  }
}

/**
 * Whether a proxy, such as Tailscale Serve, answered in place of a program that is stopped. The
 * errors of the server itself are JSON.
 */
const fromProxy = ({ status, headers }: Response): boolean =>
  status >= 502 && status <= 504 && !headers.get('content-type')?.includes('json');

/** How many requests that change something have no answer yet. */
let changes = 0;
export const isChanging = (): boolean => changes > 0;

/** `fetch` for Dusk's own server. When no answer comes, its error says so in plain words. */
export async function reach(url: string, init?: RequestInit): Promise<Response> {
  const long = setTimeout(doubtDusk, LONG_MS);
  const change = (init?.method ?? 'GET') === 'GET' ? 0 : 1;
  changes += change;
  try {
    const answer = await fetch(url, init);
    if (fromProxy(answer)) throw new TypeError(`HTTP ${answer.status}`);
    return answer;
  } catch (err) {
    // A request that was called off or ran out of time keeps its own error.
    throw err instanceof TypeError ? new NoAnswerError(err) : err;
  } finally {
    clearTimeout(long);
    changes -= change;
  }
}
