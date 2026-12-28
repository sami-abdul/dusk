import type { LinkedAccountsProvider } from '../../linked-accounts/index.js';
import { rec } from '../../linked-accounts/ask.js';
import { PlaceUnread } from '../places.js';

/** A service that says no more than "too often" is left alone so long. */
const WAIT_MS = 60_000;
const NOT_READ = 5_000;
/** What asks for less is no pause of the service but an account that cannot be read. */
const WAITS_FROM_MS = NOT_READ + 1;

export type Account = NonNullable<ReturnType<LinkedAccountsProvider['reading']>>;

/** Asks a connected account for one thing. Anything but a good answer is a `PlaceUnread`, and undefined is one that is not there. */
export type AskAccount = (path: string, signal: AbortSignal, headers?: Record<string, string>) => Promise<unknown>;

export function askAccount(name: string, account: () => Account | null): AskAccount {
  return async (path, signal, headers) => {
    const now = account();
    if (!now) throw new PlaceUnread(`${name} is not connected any more.`, NOT_READ);
    let answer;
    try {
      answer = await now.ask(path, signal, headers);
    } catch {
      signal.throwIfAborted();
      throw new PlaceUnread(`${name} did not answer.`);
    }
    const { status, body, retryAfterMs } = answer;
    if (status === 429 || rec(body).error === 'ratelimited') throw new PlaceUnread(`${name} asks to wait.`, retryAfterMs ?? WAIT_MS);
    if (now.isRefused(answer)) throw new PlaceUnread(`${name} no longer accepts this sign-in.`, NOT_READ);
    if (status === 404) return undefined;
    if (status !== 200) throw new PlaceUnread(`${name} could not be read.`, retryAfterMs);
    return body;
  };
}

/**
 * Reads a service back that cannot be searched, one step after the other. Each call goes on where the last one stopped, for a
 * short while, so nothing waits for all of it.
 */
export class ReadBack {
  private nextAt = 0;
  private running: Promise<{ ms: number } | null> | null = null;

  constructor(private readonly pauseMs: () => number, private readonly budgetMs = 20_000) {}

  /** `next` says what to read now, or null when all is read. Returns when to come back, or null when it is through. */
  go(next: () => ((signal: AbortSignal) => Promise<void>) | null, signal: AbortSignal): Promise<{ ms: number } | null> {
    // Two looks at once read the same things, so the second one takes what the first one brings, and comes back for the rest.
    if (this.running) return this.running.then(() => (next() ? { ms: 1_000 } : null), () => ({ ms: NOT_READ }));
    this.running = this.steps(next, signal).finally(() => { this.running = null; });
    return this.running;
  }

  private async steps(next: Parameters<ReadBack['go']>[0], signal: AbortSignal): Promise<{ ms: number } | null> {
    const until = Date.now() + this.budgetMs;
    for (;;) {
      const step = next();
      if (!step) return null;
      const wait = this.nextAt - Date.now();
      if (Date.now() + Math.max(wait, 0) >= until) return { ms: Math.max(wait, NOT_READ) };
      if (wait > 0) await pause(wait, signal);
      signal.throwIfAborted();
      try {
        this.nextAt = Date.now() + this.pauseMs();
        await step(signal);
        this.nextAt = Math.max(this.nextAt, Date.now() + this.pauseMs());
      } catch (error) {
        if (!(error instanceof PlaceUnread) || error.againMs === undefined || error.againMs < WAITS_FROM_MS) throw error;
        this.nextAt = Date.now() + error.againMs;
        return { ms: error.againMs };
      }
    }
  }
}

/** The same for each of these, a few at a time. */
export async function each<T, R>(all: readonly T[], read: (one: T) => Promise<R>, atOnce = 3): Promise<R[]> {
  const done: R[] = [];
  for (let from = 0; from < all.length; from += atOnce) done.push(...await Promise.all(all.slice(from, from + atOnce).map(read)));
  return done;
}

const pause = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  const stop = () => { clearTimeout(timer); reject(signal.reason); };
  const timer = setTimeout(() => { signal.removeEventListener('abort', stop); resolve(); }, ms);
  signal.addEventListener('abort', stop, { once: true });
});

/** What was read of an account, for as long as looks need it and the account stays the same. Then nothing of it is kept. */
export function keptFor<T>(make: () => T, keptMs = 60 * 60_000): (generation: number) => T {
  let kept: { generation: number; value: T } | null = null;
  let timer: NodeJS.Timeout | undefined;
  return (generation) => {
    if (kept?.generation !== generation) kept = { generation, value: make() };
    clearTimeout(timer);
    timer = setTimeout(() => { kept = null; }, keptMs);
    timer.unref();
    return kept.value;
  };
}
