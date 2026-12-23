import { ServiceError } from './http.js';
import type { SignInServiceId } from './services.js';

/** Dusk syncs more often than this with a window open. In between, the last answer is used again. */
const KEEP_MS = 55_000;
/** What a read that took longer than that leaves is still used by the next sync. */
const KEEP_AFTER_MS = 35_000;
/** After a failed read, the next one waits this long, or as long as the service asks for. */
const WAIT_MS = 60_000;

interface Kept {
  generation: number;
  running: Promise<unknown> | null;
  value: { data: unknown } | null;
  error: unknown;
  until: number;
}

/**
 * Reads each signed-in service at most once a minute, for everything in Dusk that shows it. A read
 * runs to its end even when who asked has stopped waiting, and the next sync then has its answer.
 */
export class SignedInReads {
  private readonly kept = new Map<SignInServiceId, Kept>();

  constructor(private readonly now: () => number) {}

  read<T>(id: SignInServiceId, generation: number, load: () => Promise<T>): Promise<T> {
    const known = this.kept.get(id);
    if (known?.generation === generation) {
      if (known.running) return known.running as Promise<T>;
      if (this.now() < known.until) return known.value ? Promise.resolve(known.value.data as T) : Promise.reject(known.error);
    }
    const startedAt = this.now();
    const entry: Kept = { generation, running: null, value: null, error: null, until: 0 };
    this.kept.set(id, entry);
    const running = load().then(
      (data) => {
        Object.assign(entry, { running: null, value: { data }, until: Math.max(startedAt + KEEP_MS, this.now() + KEEP_AFTER_MS) });
        return data;
      },
      (error: unknown) => {
        const wait = error instanceof ServiceError ? error.retryAfterMs ?? 0 : 0;
        Object.assign(entry, { running: null, error, until: this.now() + Math.max(WAIT_MS, wait) });
        throw error;
      }
    );
    entry.running = running;
    return running;
  }

  /** Keeps what was read while the person signed in, so their items are there at once. */
  keep(id: SignInServiceId, generation: number, data: unknown): void {
    this.kept.set(id, { generation, running: null, value: { data }, error: null, until: this.now() + KEEP_MS });
  }
}

/** Waits for a read this long at most, or until `signal` ends the wait. The read itself goes on. */
export async function answerWithin<T>(read: Promise<T>, ms: number, signal?: AbortSignal): Promise<T> {
  let stop!: () => void;
  const stopped = new Promise<never>((_, reject) => {
    stop = () => reject(new ServiceError('unreachable'));
  });
  const timer = setTimeout(stop, ms);
  signal?.addEventListener('abort', stop, { once: true });
  if (signal?.aborted) stop();
  try {
    return await Promise.race([read, stopped]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
}
