import type { RestartStatusResponse } from '@dusk/shared';
import { ApiError, apiFetch } from './api';
import { foundDusk } from './away';

/** How long a restart may take before the page also says how to start the program by hand. */
export const RESTART_AWAY_MS = 30_000;
const POLL_MS = 1_000;
const POLL_TIMEOUT_MS = 3_000;
const PRESS_TIMEOUT_MS = 10_000;

export type RestartStep =
  | { phase: 'restarting' }
  /** A new start answered. `status` is that one's. */
  | { phase: 'back'; status: RestartStatusResponse }
  /** No new start answered in time. The page keeps looking. */
  | { phase: 'away'; status: RestartStatusResponse }
  /** It cannot start itself again, and nothing was closed. */
  | { phase: 'blocked'; status: RestartStatusResponse }
  /** The request did not get through, or was refused. Nothing was closed. */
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
      // 409 says that it can no longer start itself again, and the status then has what to run.
      const now = err.status === 409 ? await readStatus().catch(() => null) : null;
      if (now && !now.canRestart) return onStep({ phase: 'blocked', status: now });
      return onStep({ phase: 'failed', problem: err.message });
    }
  }
  let away = false;
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    if (signal?.aborted) return;
    const now = await readStatus().catch(() => null);
    if (signal?.aborted) return;
    if (now && now.bootId !== before.bootId) {
      // The line on top must not say that it is stopped once this message is over.
      foundDusk();
      return onStep({ phase: 'back', status: now });
    }
    if (Date.now() - pressedAt < RESTART_AWAY_MS) continue;
    // A restart closes the old start within seconds, so when that one still answers, the press got lost.
    if (now) return onStep({ phase: 'failed', problem: 'It is still running, and nothing was closed.' });
    if (!away) {
      away = true;
      onStep({ phase: 'away', status: before });
    }
  }
}
