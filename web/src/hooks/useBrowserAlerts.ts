import { useCallback, useEffect, useRef, useState } from 'react';
import { BRAND, type AlertRefusal } from '@dusk/shared';
import { alertsApi } from '@/lib/alerts-api';
import type { DashboardSnapshot } from '@/lib/types';

/** Whether this browser gets alerts, or why it cannot. */
export type BrowserAlertState =
  | 'checking'
  | 'on'
  | 'off'
  /** The browser refuses notifications from this address, by the person's choice or its own. */
  | 'blocked'
  /** Browsers allow alerts on an https address and on the computer itself, nowhere else. */
  | 'insecure'
  /** Safari on an iPhone or iPad allows them only for an app opened from the Home Screen. */
  | 'home-screen'
  | 'unsupported'
  /** The server did not say. */
  | 'unknown';

export interface BrowserAlerts {
  state: BrowserAlertState;
  /** Why the last alert to this browser did not get through. */
  refusal: AlertRefusal | null;
}

function keyBytes(base64Url: string): Uint8Array<ArrayBuffer> {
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

function onAppleTouchDevice(): boolean {
  // An iPad calls itself a Mac, but a Mac has no touch screen.
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (/Mac/.test(navigator.platform) && navigator.maxTouchPoints > 1);
}

/** Why this browser cannot show alerts at all, or null. */
function hindrance(): BrowserAlertState | null {
  if (!window.isSecureContext) return 'insecure';
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    return onAppleTouchDevice() ? 'home-screen' : 'unsupported';
  }
  return Notification.permission === 'denied' ? 'blocked' : null;
}

async function signUp(): Promise<PushSubscription | null> {
  const registration = await navigator.serviceWorker.getRegistration();
  return (await registration?.pushManager.getSubscription()) ?? null;
}

async function readState(publicKey: string | null): Promise<BrowserAlerts> {
  const reason = hindrance();
  if (reason) return { state: reason, refusal: null };
  const sub = Notification.permission === 'granted' ? await signUp() : null;
  if (!sub || !publicKey || !madeWithKey(sub, publicKey)) return { state: 'off', refusal: null };
  const { known, refusal } = await alertsApi.status(sub.endpoint);
  return { state: known ? 'on' : 'off', refusal };
}

export type AlertMessage = { tone: 'ok' | 'high'; text: string };

/** A refusal in words, such as "Apple did not take it: 403 BadJwtToken." */
export function refusalText({ service, answer }: AlertRefusal): string {
  return answer === null
    ? `The computer ${BRAND.name} runs on could not reach ${service}, which delivers alerts to this browser. Check its internet connection.`
    : `${service}, which delivers alerts to this browser, did not take it: ${answer}.`;
}

/** Turns alerts on and off in this browser, and knows whether they are on. */
export function useBrowserAlerts(
  pushStatus: DashboardSnapshot['pushStatus'],
  onSnapshot: (snap: DashboardSnapshot) => void
) {
  const { vapidPublicKey, subscriptionCount, refusal } = pushStatus;
  const [alerts, setAlerts] = useState<BrowserAlerts>({ state: 'checking', refusal: null });
  const [busy, setBusy] = useState<'on' | 'off' | 'test' | null>(null);
  const [message, setMessage] = useState<AlertMessage | null>(null);
  const reads = useRef(0);
  const working = useRef(false);

  const check = useCallback(async () => {
    if (typeof window === 'undefined') return;
    const read = ++reads.current;
    const next = await readState(vapidPublicKey).catch((): BrowserAlerts => ({ state: 'unknown', refusal: null }));
    // Only the newest read counts, and none while a change of ours is on its way.
    if (read === reads.current && !working.current) setAlerts(next);
  }, [vapidPublicKey]);

  // The person can change the permission in the browser's own settings, and another window can turn
  // alerts off, so the state is read again when either may have happened.
  const refusedAt = refusal?.at;
  useEffect(() => {
    void check();
  }, [check, subscriptionCount, refusedAt]);
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const again = () => void check();
    window.addEventListener('focus', again);
    return () => {
      window.removeEventListener('focus', again);
      reads.current += 1;
    };
  }, [check]);

  const run = async (what: 'on' | 'off' | 'test', work: () => Promise<AlertMessage | null>, failed: string) => {
    if (working.current) return;
    working.current = true;
    setBusy(what);
    setMessage(null);
    let result: AlertMessage | null;
    try {
      result = await work();
    } catch (err) {
      const detail = err instanceof Error && err.message ? ` ${err.message}` : '';
      result = { tone: 'high', text: `${failed}${detail}` };
    }
    working.current = false;
    await check();
    setMessage(result);
    setBusy(null);
  };

  const turnOn = () =>
    run('on', async () => {
      if (!vapidPublicKey) throw new Error(`${BRAND.name} has no key to sign alerts with. Restart it and try again.`);
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        return permission === 'denied' ? null : { tone: 'high', text: 'Your browser asked for permission and got no answer. Turn alerts on again and choose Allow.' };
      }
      const registration = await navigator.serviceWorker.register('/sw.js');
      await navigator.serviceWorker.ready;
      let sub = await registration.pushManager.getSubscription();
      if (sub && !madeWithKey(sub, vapidPublicKey)) {
        await sub.unsubscribe();
        sub = null;
      }
      sub ??= await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: keyBytes(vapidPublicKey),
      });
      const { endpoint, keys } = sub.toJSON();
      if (!endpoint || !keys?.p256dh || !keys?.auth) throw new Error('The browser gave an incomplete sign-up.');
      onSnapshot((await alertsApi.subscribe({ endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } })).snapshot);
      return null;
    }, 'Could not turn alerts on.');

  const turnOff = () =>
    run('off', async () => {
      const sub = await signUp();
      if (sub) {
        // The server first: once it has forgotten this browser, no alert comes even if the rest fails.
        onSnapshot((await alertsApi.unsubscribe(sub.endpoint)).snapshot);
        await sub.unsubscribe().catch(() => false);
      }
      return null;
    }, 'Could not turn alerts off.');

  const sendTest = () =>
    run('test', async () => {
      const sub = await signUp();
      const result = sub ? await alertsApi.test(sub.endpoint) : null;
      if (result?.sent) {
        return { tone: 'ok', text: 'Test sent. If none shows up, allow notifications from this browser in the settings of your computer or phone.' };
      }
      return {
        tone: 'high',
        text: result?.refusal
          ? `The test did not get through. ${refusalText(result.refusal)}`
          : 'This browser is no longer signed up. Turn alerts on again.',
      };
    }, 'Could not send a test.');

  return { ...alerts, busy, message, check, turnOn, turnOff, sendTest };
}
