import { useCallback, useEffect, useRef, useState } from 'react';
import { BRAND, type AlertRefusal } from '@dusk/shared';
import type { RenewedAlerts } from '@/hooks/useRenewedAlerts';
import { alertsApi } from '@/lib/alerts-api';
import { failureText } from '@/lib/api';
import { useAgainWhenBack } from '@/lib/away';
import { alertsTurnedOff, giveSignUp, keyBytes, madeWithKey, rememberTurnedOff, signUp } from '@/lib/browser-push';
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
  /** Alerts are off although this browser is signed up: no alert reaches it any more. */
  stopped: boolean;
  /** Why the last alert to this browser did not get through. */
  refusal: AlertRefusal | null;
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

async function readState(publicKey: string | null): Promise<BrowserAlerts> {
  const reason = hindrance();
  if (reason) return { state: reason, stopped: false, refusal: null };
  const sub = Notification.permission === 'granted' ? await signUp() : null;
  if (!sub || !publicKey) return { state: 'off', stopped: false, refusal: null };
  const { known, refusal } = madeWithKey(sub, publicKey)
    ? await alertsApi.status(sub.endpoint)
    : { known: false, refusal: null };
  return { state: known ? 'on' : 'off', stopped: !known && !alertsTurnedOff(), refusal };
}

export type AlertMessage = { tone: 'ok' | 'high'; text: string };

/** A refusal in words, such as "Apple did not take it: 403 BadJwtToken." */
export function refusalText({ service, answer }: AlertRefusal): string {
  return answer === null
    ? `The computer ${BRAND.name} runs on could not reach ${service}, which delivers alerts to this browser. Check its internet connection.`
    : `${service}, which delivers alerts to this browser, did not take it: ${answer}.`;
}

/** Turns alerts on and off in this browser, and knows whether they are on. */
export function useBrowserAlerts(pushStatus: DashboardSnapshot['pushStatus'], renewed?: RenewedAlerts) {
  const { vapidPublicKey, subscriptionCount, refusal } = pushStatus;
  // The page is giving the server this browser's sign-up again. Until then the answer would be old.
  const renewing = renewed?.renewing ?? false;
  const [alerts, setAlerts] = useState<BrowserAlerts>({ state: 'checking', stopped: false, refusal: null });
  const [busy, setBusy] = useState<'on' | 'off' | 'test' | null>(null);
  const [message, setMessage] = useState<AlertMessage | null>(null);
  const reads = useRef(0);
  const working = useRef(false);

  const check = useCallback(async () => {
    if (typeof window === 'undefined' || renewing) return;
    const read = ++reads.current;
    const next = await readState(vapidPublicKey).catch((): BrowserAlerts => ({ state: 'unknown', stopped: false, refusal: null }));
    // Only the newest read counts, and none while a change of ours is on its way.
    if (read === reads.current && !working.current) setAlerts(next);
  }, [vapidPublicKey, renewing]);
  useAgainWhenBack(alerts.state === 'unknown', () => void check());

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
      result = { tone: 'high', text: `${failed} ${failureText(err)}` };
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
      // A sign-up that is still here gets no alerts, so a new one takes its place, also on the server.
      const earlier = await registration.pushManager.getSubscription();
      if (earlier) {
        await alertsApi.unsubscribe(earlier.endpoint).catch(() => null);
        await earlier.unsubscribe().catch(() => false);
      }
      const sub = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: keyBytes(vapidPublicKey),
      });
      rememberTurnedOff(false);
      await giveSignUp(sub);
      renewed?.settled();
      setAlerts({ state: 'on', stopped: false, refusal: null });
      return null;
    }, 'Could not turn alerts on.');

  const turnOff = () =>
    run('off', async () => {
      const sub = await signUp();
      // Nothing may sign this browser up again behind the person's back, also not on the next visit.
      renewed?.settled();
      if (!sub) return null;
      rememberTurnedOff(true);
      try {
        await alertsApi.unsubscribe(sub.endpoint);
      } catch (err) {
        // The answer can get lost after the server heard it, so ask before saying that nothing changed.
        if ((await alertsApi.status(sub.endpoint).catch(() => null))?.known !== false) {
          rememberTurnedOff(false);
          throw err;
        }
      }
      await sub.unsubscribe().catch(() => false);
      setAlerts({ state: 'off', stopped: false, refusal: null });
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
          : 'The test did not reach this browser. Turn alerts on again.',
      };
    }, 'Could not send a test.');

  return { ...alerts, busy, message, check, turnOn, turnOff, sendTest };
}
