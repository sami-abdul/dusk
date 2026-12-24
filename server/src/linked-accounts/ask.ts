import type { LinkedHttpResponse } from './types.js';

/** An answer is taken only for what it proves to be: an object, a text that says something, a list. */
export const rec = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
export const str = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null);
export const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** A success whose body is not what it should be, such as a cut-off answer, is a failed read, never an empty one. */
export const UNREADABLE = 'sent an answer that could not be read';

/** Ends a read before it has everything. The message goes on where the service's name ends. */
export class ReadStopped extends Error {
  /** `kind`: the service no longer takes this sign-in, or the program that asks it is not on this device. */
  constructor(why: string, readonly kind: 'refused' | 'missing' | null = null) {
    super(why);
    this.name = 'ReadStopped';
  }
}

/** GitHub answers too many requests with 403 as well, which is not a refused sign-in. */
function tooMany({ status, body, retryAfterMs }: LinkedHttpResponse): boolean {
  return status === 429 ||
    (status === 403 && (retryAfterMs !== undefined || /rate limit|abuse detection/i.test(str(rec(body).message) ?? '')));
}

/** One good answer of a service. Anything else throws a `ReadStopped` that says why the read ends here. */
export async function ask(send: () => Promise<LinkedHttpResponse | null>): Promise<LinkedHttpResponse> {
  let res: LinkedHttpResponse | null;
  try {
    res = await send();
  } catch (err) {
    throw new ReadStopped((err as Error).name === 'TimeoutError' ? 'timed out' : 'could not be read');
  }
  if (!res) throw new ReadStopped('is not on this device', 'missing');
  if (tooMany(res)) throw new ReadStopped('is rate limited for now');
  if (res.status === 401 || res.status === 403) throw new ReadStopped('refused this sign-in', 'refused');
  if (res.status < 200 || res.status >= 300) throw new ReadStopped(`answered with HTTP ${res.status}`);
  return res;
}
