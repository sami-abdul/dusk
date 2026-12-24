/**
 * Requests to a service's sign-in and reading addresses. Every answer has a limit on its size and
 * its time, no redirect is followed, and no error repeats an address or what a service wrote.
 */

/**
 * What went wrong, for deciding what to do next.
 * `unreachable`: no usable answer, and the next try may work. `busy`: the service asks to wait.
 * `signed_out`: the service no longer takes this session. `forbidden`: it knows the person and says no.
 * `unknown_app`: it no longer knows this install. `refused`: it turned the request down.
 * `return_address`: it does not accept the return address. `unexpected`: an answer Dusk does not
 * know. `no_such_tool`: the tool is not there. `tool_failed`: the tool could not do it.
 * `too_many`: more items than Dusk reads. `no_site`: the person let Dusk into no Jira site. `gone`: the
 * person disconnected, or connected again, meanwhile.
 */
export type ServiceProblem =
  | 'unreachable' | 'busy' | 'signed_out' | 'forbidden' | 'unknown_app' | 'refused'
  | 'return_address' | 'unexpected' | 'no_such_tool' | 'tool_failed' | 'too_many' | 'no_site' | 'gone';

export class ServiceError extends Error {
  /** `answered`: the service did answer, with a fault of its own. */
  constructor(readonly problem: ServiceProblem, readonly retryAfterMs: number | null = null, readonly answered = false) {
    super(`The service call ended with: ${problem}`);
    this.name = 'ServiceError';
  }

  /** Nothing was decided: the same call may work later. */
  get passing(): boolean {
    return this.problem === 'unreachable' || this.problem === 'busy';
  }
}

export interface CallLimits {
  maxBytes: number;
  timeoutMs: number;
}

/** Metadata, registration and token answers are small. */
export const SMALL_ANSWER: CallLimits = { maxBytes: 64 * 1024, timeoutMs: 8_000 };
/** A list of items. */
export const LIST_ANSWER: CallLimits = { maxBytes: 4 * 1024 * 1024, timeoutMs: 10_000 };

export interface CallAnswer {
  status: number;
  headers: Headers;
  body: string;
}

export interface CallOptions {
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  body?: string;
  limits: CallLimits;
  signal?: AbortSignal;
  /** Sees the text as it arrives, and returns true once the rest is not needed. */
  enough?: (piece: string, headers: Headers) => boolean;
}

export async function callService(fetchImpl: typeof fetch, url: string, options: CallOptions): Promise<CallAnswer> {
  const { limits, signal } = options;
  const controller = new AbortController();
  const stop = () => controller.abort();
  // Runs until the whole answer is read, so one that trickles in ends here too.
  const timer = setTimeout(stop, limits.timeoutMs);
  signal?.addEventListener('abort', stop, { once: true });
  if (signal?.aborted) stop();
  try {
    const response = await fetchImpl(url, {
      method: options.method,
      headers: options.headers,
      body: options.body,
      redirect: 'manual',
      signal: controller.signal,
    });
    let body = '';
    let size = 0;
    if (response.body) {
      const decoder = new TextDecoder();
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        size += chunk.byteLength;
        if (size > limits.maxBytes) throw new ServiceError('unexpected');
        const piece = decoder.decode(chunk, { stream: true });
        body += piece;
        if (options.enough?.(piece, response.headers)) break;
      }
    }
    return { status: response.status, headers: response.headers, body };
  } catch (error) {
    if (error instanceof ServiceError) throw error;
    throw new ServiceError('unreachable');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
}

const MAX_WAIT_MS = 60 * 60_000;

/** How long the service asks to wait, from `Retry-After` in seconds or as a date. */
export function retryAfterMs(headers: Headers, nowMs: number): number | null {
  const raw = headers.get('retry-after')?.trim();
  if (!raw) return null;
  const ms = /^\d+$/.test(raw) ? Number(raw) * 1_000 : Date.parse(raw) - nowMs;
  return Number.isFinite(ms) && ms > 0 ? Math.min(ms, MAX_WAIT_MS) : null;
}

/** The problem a status names by itself, or null when the body has to say. */
export function statusProblem(answer: CallAnswer, nowMs: number): ServiceError | null {
  const { status } = answer;
  if (status === 429) return new ServiceError('busy', retryAfterMs(answer.headers, nowMs));
  if (status === 408 || status === 425 || status >= 500) return new ServiceError('unreachable', retryAfterMs(answer.headers, nowMs), true);
  if (status >= 300 && status < 400) return new ServiceError('unexpected');
  return null;
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** A JSON object, or null for anything else. */
export function parseRecord(body: string): Record<string, unknown> | null {
  try {
    return asRecord(JSON.parse(body));
  } catch {
    return null;
  }
}
