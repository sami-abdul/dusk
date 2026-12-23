import { alertsApi } from './alerts-api';

/** What this browser's push service signed up. The address in it is where its alerts go. */

/** The bytes of a key as the server names it. */
export function keyBytes(base64Url: string): Uint8Array<ArrayBuffer> {
  const base64 = (base64Url + '='.repeat((4 - (base64Url.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  const raw = window.atob(base64);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/** Whether the sign-up was made with this server's key. One made with another key never gets an alert. */
export function madeWithKey(sub: Pick<PushSubscription, 'options'>, publicKey: string): boolean {
  const used = sub.options?.applicationServerKey;
  // A browser that does not name the key is taken at its word.
  if (!used) return true;
  const mine = keyBytes(publicKey);
  const theirs = new Uint8Array(used);
  return mine.length === theirs.length && mine.every((byte, i) => byte === theirs[i]);
}

export async function signUp(): Promise<PushSubscription | null> {
  const registration = await navigator.serviceWorker?.getRegistration();
  return (await registration?.pushManager?.getSubscription()) ?? null;
}

/** Tells the server where this browser's alerts go. */
export function giveSignUp(sub: PushSubscription, signal?: AbortSignal) {
  const { endpoint, keys } = sub.toJSON();
  if (!endpoint || !keys?.p256dh || !keys?.auth) throw new Error('The browser gave an incomplete sign-up.');
  return alertsApi.subscribe({ endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } }, signal);
}
