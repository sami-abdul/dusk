import type { LinkedAccountsProvider } from '../../linked-accounts/index.js';
import { rec } from '../../linked-accounts/ask.js';
import { NoLongerAgreed, PlaceUnread } from '../places.js';

/** A service that says no more than "too often" is left alone so long. */
const WAIT_MS = 60_000;
const NOT_READ = 5_000;

/** The service works and wants to be left alone for a while. */
class AsksToWait extends PlaceUnread {}

export type Account = NonNullable<ReturnType<LinkedAccountsProvider['reading']>>;

/** The list that a service answers with. Without one the answer is cut off or another one than it should be, and never "nothing there". */
export function listIn(name: string, body: unknown, field: string): Record<string, unknown>[] {
  const all = rec(body)[field];
  if (!Array.isArray(all) || !all.every((one) => one !== null && typeof one === 'object')) throw new PlaceUnread(`${name} could not be read.`);
  return all.map(rec);
}

/** Asks a connected account for one thing. Anything but a good answer is a `PlaceUnread`, and undefined is one that is not there. */
export type AskAccount = (path: string, signal: AbortSignal, headers?: Record<string, string>) => Promise<unknown>;

function askAccount(name: string, account: () => Account | null): AskAccount {
  return async (path, signal, headers) => {
    signal.throwIfAborted();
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
    if (status === 429 || rec(body).error === 'ratelimited') throw new AsksToWait(`${name} asks to wait.`, retryAfterMs ?? WAIT_MS);
    if (now.isRefused(answer)) throw new PlaceUnread(`${name} no longer accepts this sign-in.`, NOT_READ);
    if (status === 404) return undefined;
    if (status !== 200) throw retryAfterMs === undefined ? new PlaceUnread(`${name} could not be read.`) : new AsksToWait(`${name} asks to wait.`, retryAfterMs);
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

  /** `pauseMs`: how long to wait after the step that was taken last. */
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
        this.nextAt = Date.now() + this.pauseMs();
      } catch (error) {
        if (!(error instanceof AsksToWait) || error.againMs === undefined) throw error;
        this.nextAt = Date.now() + error.againMs;
        return { ms: error.againMs };
      }
    }
  }
}

/** Lets only so many of these run at the same time, whoever asks for them. */
export function atMost(count: number): <T>(run: () => Promise<T>) => Promise<T> {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async (run) => {
    if (running < count) running += 1;
    else await new Promise<void>((resolve) => { waiting.push(resolve); });
    try {
      return await run();
    } finally {
      // Its turn goes to the next one that waits.
      const next = waiting.shift();
      if (next) next();
      else running -= 1;
    }
  };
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

/** An account together with what was read of it. That is kept for as long as looks need it, the person agrees and the account stays the same. */
export function keptFor<T>(name: string, account: () => Account | null, make: () => T, keptMs = 60 * 60_000) {
  let kept: { generation: number; value: T; usedAt: number } | null = null;
  let timer: NodeJS.Timeout | undefined;
  let isAgreed = () => true;
  const now = (): Account | null => {
    const one = account();
    if (!one) kept = null;
    return one;
  };
  const forget = () => {
    if (now() && isAgreed() && Date.now() - (kept?.usedAt ?? 0) < keptMs) return;
    kept = null;
    clearInterval(timer);
    timer = undefined;
  };
  return {
    now,
    /** Each question to the service goes out only while the person agrees, and once they do not, what was read is forgotten. */
    ask: askAccount(name, () => {
      if (isAgreed()) return now();
      kept = null;
      throw new NoLongerAgreed('The connected tools are not searched any more.');
    }),
    askOnlyWhile(agreed: () => boolean) { isAgreed = agreed; },
    of(): { now: Account; kept: T } {
      const one = now();
      if (!one) throw new PlaceUnread(`${name} is not connected any more.`, NOT_READ);
      if (kept?.generation !== one.generation) kept = { generation: one.generation, value: make(), usedAt: 0 };
      kept.usedAt = Date.now();
      // Also while no look runs.
      timer ??= setInterval(forget, 60_000).unref();
      return { now: one, kept: kept.value };
    },
  };
}
