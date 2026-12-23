import { retryAfterMs } from '../workstreams/sources.js';
import type { LinkedHttp, LinkedHttpResponse } from './types.js';

/** The longest one request may take. */
const REQUEST_LIMIT_MS = 20_000;
/** The wait after too many requests when the service does not say how long, and the longest one that is kept. */
const USUAL_WAIT_MS = 60_000;
export const LONGEST_WAIT_MS = 60 * 60_000;

/** An answer is only taken for what it proves to be: an object, a text that says something, a list. */
export const rec = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
export const str = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null);
export const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/**
 * How long an answer asks to be left alone, or undefined when it does not. `Retry-After` counts first.
 * Without it, each limit that is spent says when it starts again: as a date, in seconds or
 * milliseconds since 1970, or in seconds from now.
 */
export function askedWaitMs(headers: Headers, nowMs = Date.now()): number | undefined {
  const waits: number[] = [];
  const after = retryAfterMs(headers.get('retry-after'), nowMs);
  if (after !== null) waits.push(after);
  else {
    for (const [name, value] of headers) {
      if (!/^(?:x-)?ratelimit(?:-[a-z]+)*-reset(?:time)?$/.test(name)) continue;
      const left = headers.get(name.replace(/reset(?:time)?$/, 'remaining'));
      if (left !== null && Number(left) > 0) continue;
      const number = Number(value);
      const at = !Number.isFinite(number) ? Date.parse(value) : number > 1e12 ? number : number > 1e9 ? number * 1000 : nowMs + number * 1000;
      if (Number.isFinite(at)) waits.push(at - nowMs);
    }
  }
  return waits.length > 0 ? Math.min(Math.max(1000, ...waits), LONGEST_WAIT_MS) : undefined;
}

/** JSON over `send`, with a time limit for each request and no redirects. A body that is no JSON reads as null. */
export function jsonHttp(send: typeof fetch): LinkedHttp {
  return async (req) => {
    const limit = AbortSignal.timeout(REQUEST_LIMIT_MS);
    const res = await send(req.url, {
      method: req.method,
      headers: req.headers,
      body: req.body,
      redirect: 'error',
      signal: req.signal ? AbortSignal.any([req.signal, limit]) : limit,
    });
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      // Cut off, or no JSON at all.
    }
    if (!res.ok) return { status: res.status, body, retryAfterMs: askedWaitMs(res.headers) };
    const total = res.headers?.get('x-total');
    return { status: res.status, body, ...(total ? { total: Number(total) } : {}) };
  };
}

/** Why a read ends before it has everything, in words that follow the service's name. */
export class ReadStopped extends Error {
  /** The service does not take this sign-in any more. */
  readonly refused: boolean;
  /** The program that asks is not on this device. */
  readonly missing: boolean;
  /** The HTTP status, when that is what ended it. */
  readonly status?: number;
  /** How long the service asked to be left alone. */
  readonly waitMs?: number;

  constructor(why: string, { refused = false, missing = false, status, waitMs }: Partial<Pick<ReadStopped, 'refused' | 'missing' | 'status' | 'waitMs'>> = {}) {
    super(why);
    this.name = 'ReadStopped';
    this.refused = refused;
    this.missing = missing;
    this.status = status;
    this.waitMs = waitMs;
  }
}

/** A success whose body is not what it should be, such as a cut-off answer, is a failed read, never an empty one. */
export const UNREADABLE = 'sent an answer that could not be read';

/** Waits, or rejects with the signal's reason as soon as that fires. */
export function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const stop = () => {
      clearTimeout(timer);
      reject(signal!.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop);
      resolve();
    }, ms);
    signal?.addEventListener('abort', stop, { once: true });
  });
}

/** GitHub answers too many requests with 403 as well, which is not a refused sign-in. */
function tooMany({ status, body, retryAfterMs: asked }: LinkedHttpResponse): boolean {
  return status === 429 || (status === 403 && (asked !== undefined || /rate limit|abuse detection/i.test(str(rec(body).message) ?? '')));
}

/** One answer of a service, or a `ReadStopped` that says why the read ends here. */
export async function ask(send: () => Promise<LinkedHttpResponse | null>): Promise<LinkedHttpResponse> {
  let res: LinkedHttpResponse | null;
  try {
    res = await send();
  } catch (err) {
    if (err instanceof TypeError || err instanceof DOMException) {
      throw new ReadStopped(err.name === 'TimeoutError' ? 'did not answer in time' : 'could not be reached');
    }
    throw err;
  }
  if (!res) throw new ReadStopped('is not on this device', { missing: true });
  const { status } = res;
  if (tooMany(res)) throw new ReadStopped('got too many requests and asked for a pause', { status, waitMs: res.retryAfterMs ?? USUAL_WAIT_MS });
  if (status === 401 || status === 403) throw new ReadStopped(`refused the sign-in with HTTP ${status}`, { refused: true, status });
  if (status < 200 || status >= 300) throw new ReadStopped(`answered with HTTP ${status}`, { status, waitMs: res.retryAfterMs });
  return res;
}
