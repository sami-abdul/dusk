import type { RestartStatusResponse } from '@dusk/shared';
import { ApiError, apiFetch } from './api';

/** How long a restart may take before the page also says how to start the program by hand. */
export const RESTART_AWAY_MS = 30_000;
const POLL_MS = 1_000;
const POLL_TIMEOUT_MS = 3_000;
const PRESS_TIMEOUT_MS = 10_000;

export type RestartStep =
  | { phase: 'restarting' }
  /** A new start answered. */
  | { phase: 'back' }
  /** No new start answered in time. The page keeps looking. */
  | { phase: 'away'; status: RestartStatusResponse }
  /** It cannot start itself again, and nothing was closed. */
  | { phase: 'blocked'; status: RestartStatusResponse }
  /** The request did not get through. */
  | { phase: 'failed'; problem: string };

const readStatus = () =>
  apiFetch<RestartStatusResponse>('/api/restart', { signal: AbortSignal.timeout(POLL_TIMEOUT_MS) });

/** Restarts the program this page belongs to and reports each step until a new start answers. */
export async function restartServer(onStep: (step: RestartStep) => void, signal?: AbortSignal): Promise<void> {
  onStep({ phase: 'restarting' });
  let before: RestartStatusResponse;
  try {
    before = await readStatus();
    if (!before.canRestart) return onStep({ phase: 'blocked', status: before });
  } catch (err) {
    return onStep({ phase: 'failed', problem: err instanceof ApiError ? err.message : 'It did not answer.' });
  }
  const pressedAt = Date.now();
  try {
    await apiFetch('/api/restart', { method: 'POST', body: '{}', signal: AbortSignal.timeout(PRESS_TIMEOUT_MS) });
  } catch (err) {
    // Only a refusal says that nothing was closed. A server that is closing already answers 503, a
    // proxy in front of it 502, and an answer can be cut off, so after those it may be restarting.
    if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
      return onStep({ phase: 'failed', problem: err.message });
    }
  }
  let away = false;
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    if (signal?.aborted) return;
    const now = await readStatus().catch(() => null);
    if (signal?.aborted) return;
    if (now && now.bootId !== before.bootId) return onStep({ phase: 'back' });
    if (!away && Date.now() - pressedAt >= RESTART_AWAY_MS) {
      away = true;
      onStep({ phase: 'away', status: before });
    }
  }
}
