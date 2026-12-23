import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function giveSubscription(subscription: PushSubscription, signal?: AbortSignal) {
  const { endpoint, keys } = subscription.toJSON();
  if (!endpoint || !keys?.p256dh || !keys?.auth) {
    throw new Error('Browser push subscription returned incomplete keys');
  }
  return api.subscribePush({ endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } }, signal);
}

/** Whether the server with this key can send to the subscription. A push service takes nothing for one made for another key. */
function madeFor(subscription: PushSubscription, vapidPublicKey: string): boolean {
  const key = subscription.options?.applicationServerKey;
  if (!key) return true;
  const servers = urlBase64ToUint8Array(vapidPublicKey);
  return key.byteLength === servers.length && new Uint8Array(key).every((byte, i) => byte === servers[i]);
}

/** The waits before each further try to give a subscription again. */
const TRY_AGAIN_MS = [2_000, 10_000, 60_000];
/** Without an answer for this long a try has failed, so that it cannot hold up the others. */
const TRY_LIMIT_MS = 15_000;

/**
 * Gives the server the subscription this browser already has, if any. Alerts go only to browsers that
 * would still be let in, so each one gives it again whenever it is. When that fails, it is tried again
 * a few times, and after that whenever the page is seen again or the network is back. `say` hears
 * whether alerts may not come, once there is nothing left to try. Returns how to stop.
 */
function renewSubscription(vapidPublicKey: string, say: (lost: boolean) => void): () => void {
  let stopped = false;
  let request: AbortController | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let waits: number[] = [];

  const attempt = async () => {
    clearTimeout(timer);
    if (stopped || request) return;
    const own = (request = new AbortController());
    const limit = setTimeout(() => own.abort(), TRY_LIMIT_MS);
    let has = false;
    let done = false;
    try {
      const registration = await navigator.serviceWorker?.getRegistration();
      const subscription = await registration?.pushManager?.getSubscription();
      has = Boolean(subscription);
      if (subscription && !madeFor(subscription, vapidPublicKey)) {
        // No alert reaches it, however often it is given. Turning alerts on makes a new one.
        waits = [];
      } else {
        if (subscription) await giveSubscription(subscription, own.signal);
        done = true;
      }
    } catch {
      // Tried again below.
    }
    clearTimeout(limit);
    request = null;
    if (stopped) return;
    if (done) {
      stop();
      say(false);
    } else if (waits.length > 0) {
      timer = setTimeout(attempt, waits.shift());
    } else if (has) {
      say(true);
    }
  };
  const start = () => {
    waits = [...TRY_AGAIN_MS];
    void attempt();
  };
  const seen = () => {
    if (!document.hidden) start();
  };
  const stop = () => {
    stopped = true;
    clearTimeout(timer);
    request?.abort();
    document.removeEventListener('visibilitychange', seen);
    window.removeEventListener('online', start);
  };

  document.addEventListener('visibilitychange', seen);
  window.addEventListener('online', start);
  start();
  return stop;
}

export interface RenewedAlerts {
  /** Whether this browser has alerts on that may not reach it. */
  lost: boolean;
  /** To call once the person turned alerts on here, so that nothing is left to try. */
  settled: () => void;
}

/** Keeps this browser's alerts coming. `vapidPublicKey` is null while the page is not let in or not connected. */
export function useRenewedAlerts(vapidPublicKey: string | null): RenewedAlerts {
  const [lost, setLost] = useState(false);
  const stop = useRef(() => {});
  useEffect(() => {
    if (!vapidPublicKey) return;
    stop.current = renewSubscription(vapidPublicKey, setLost);
    return () => stop.current();
  }, [vapidPublicKey]);
  const settled = useCallback(() => {
    stop.current();
    setLost(false);
  }, []);
  return { lost, settled };
}

export function usePushNotifications(vapidPublicKey: string | null) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  const enable = useCallback(async () => {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
      setStatus('Browser does not support Web Push on this origin.');
      return false;
    }
    if (!vapidPublicKey) {
      setStatus('Server VAPID key is unavailable.');
      return false;
    }
    setBusy(true);
    setStatus(null);
    try {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') {
        setStatus('Notification permission was declined.');
        return false;
      }
      const reg = await navigator.serviceWorker.register('/sw.js');
      await navigator.serviceWorker.ready;
      // While a browser holds a subscription for another key, it makes no new one.
      const old = await reg.pushManager.getSubscription();
      if (old && !madeFor(old, vapidPublicKey)) await old.unsubscribe();
      const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
      });
      await giveSubscription(sub);
      setStatus('Tier-1 push notifications enabled on this browser.');
      return true;
    } catch (err) {
      setStatus((err as Error).message || 'Failed to subscribe to push notifications');
      return false;
    } finally {
      setBusy(false);
    }
  }, [vapidPublicKey]);

  const sendTest = useCallback(async () => {
    setBusy(true);
    try {
      const res = await api.testPush();
      setStatus(`Test push sent to ${res.sent} device(s)${res.failed ? `, ${res.failed} failed` : ''}.`);
    } catch (err) {
      setStatus((err as Error).message);
    } finally {
      setBusy(false);
    }
  }, []);

  return { busy, status, enable, sendTest };
}
