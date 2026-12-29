import { BRAND, type AccessState, type PhoneCodeFate, type PhoneCodeResponse, type SignInRequest } from '@dusk/shared';
import { ApiError, apiFetch } from './api';
import { isInsideT3 } from './inside-t3';
import { NoAnswerError } from './reach';

/** Longer than a slow network takes, so that a lost answer does not hold anybody up for good. */
const WITHIN_MS = 20_000;
/** Dusk asks Tailscale, runs a command that may take 15 seconds, and asks again. */
const SET_UP_WITHIN_MS = 45_000;

function ask<T>(url: string, { signal, ...init }: RequestInit = {}, withinMs = WITHIN_MS): Promise<T> {
  // `AbortSignal.any`, which would join the two, is missing on phones that are some years old.
  const end = new AbortController();
  const timer = setTimeout(() => end.abort(), withinMs);
  signal?.addEventListener('abort', () => end.abort(), { once: true });
  return apiFetch<T>(url, { ...init, signal: end.signal }).finally(() => clearTimeout(timer));
}

/** Whether this is a code as Settings shows it, or the start of one. An access token is longer. */
export const looksLikeCode = (text: string): boolean => /^[a-z0-9]{0,4}[\s-]?[a-z0-9]{0,4}$/i.test(text);

/** Set in a browser that got in with a code, which another screen of this copy showed. */
const BY_CODE = 'ci.let-in-by-code';
export function letInByCode(): boolean {
  try {
    return localStorage.getItem(BY_CODE) !== null;
  } catch {
    return false;
  }
}
function rememberCode(): void {
  try {
    localStorage.setItem(BY_CODE, '1');
  } catch {
    // Without storage, setup may open here too. It can be closed.
  }
}

const notKept = () => new ApiError(`T3's window did not keep the sign-in. Open ${BRAND.name} in your browser.`, 401);
/** A frame keeps a cookie only from an encrypted address or from this computer. Known before a code is used up. */
const canKeep = (): boolean => window.location.protocol === 'https:' || /^(localhost|127(\.\d+){3}|\[::1\])$/.test(window.location.hostname);

/** A version of T3 may keep nothing for a page in its window, and the person would only see the same question again. */
async function isKept(): Promise<void> {
  try {
    await ask<AccessState>('/api/access');
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) throw notKept();
    // Any other failure says nothing about the sign-in.
  }
}

/** How phones and browsers get in, and which ones are. */
export const accessApi = {
  signIn: async (body: SignInRequest) => {
    const inT3 = isInsideT3();
    if (inT3 && !canKeep()) throw notKept();
    await ask<{ ok: boolean }>('/api/auth/session', { method: 'POST', body: JSON.stringify(inT3 ? { ...body, browser: 't3' } : body) });
    if (inT3) await isKept();
    if (body.link || looksLikeCode(body.typed ?? '')) rememberCode();
  },
  state: (signal?: AbortSignal) => ask<AccessState>('/api/access', { signal }),
  /** A code for a phone, or what is missing before one can work. */
  code: () => ask<PhoneCodeResponse>('/api/access/code', { method: 'POST' }),
  /** The same, after Tailscale was told to lead an address to this copy. */
  setUp: () => ask<PhoneCodeResponse>('/api/access/address', { method: 'POST' }, SET_UP_WITHIN_MS),
  /** What became of a code. */
  fate: (id: string) => ask<PhoneCodeFate>(`/api/access/code/${encodeURIComponent(id)}`),
  signOut: (id: string) => ask<AccessState>(`/api/access/sign-ins/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  /** Ends the alerts of browsers that signed in before the update. */
  endOldAlerts: () => ask<AccessState>('/api/access/old-alerts', { method: 'DELETE' }),
};

/** Whether this page is let in by a sign-in in T3's window, which the person's browser does not share. Fails when nobody can say. */
export const isSignedInT3 = async (): Promise<boolean> =>
  isInsideT3() && (await accessApi.state()).signIns.some(({ current }) => current);

/** A random name, for one try to sign in or one message to an agent. `crypto.randomUUID` is missing on a page without https. */
export const newTryId = (): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');

/** Whether the server gave an answer of its own, rather than the network or a gateway in between. */
export const isAnswer = (err: unknown): err is ApiError => err instanceof ApiError && err.isServerJsonError;

/** A failed request as a sentence: the server's own words, or why none came. */
export function failedWords(err: unknown): string {
  if (isAnswer(err)) return err.message;
  return `${err instanceof NoAnswerError ? err.message : `${BRAND.name} did not answer.`} Try again in a moment.`;
}
