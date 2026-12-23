import { useCallback, useEffect, useState } from 'react';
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

function giveSubscription(subscription: PushSubscription) {
  const { endpoint, keys } = subscription.toJSON();
  if (!endpoint || !keys?.p256dh || !keys?.auth) {
    throw new Error('Browser push subscription returned incomplete keys');
  }
  return api.subscribePush({ endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } });
}

/** Whether the server with this key can send to the subscription. A push service takes nothing for one made for another key. */
function madeFor(subscription: PushSubscription, vapidPublicKey: string): boolean {
  const key = subscription.options?.applicationServerKey;
  if (!key) return true;
  const servers = urlBase64ToUint8Array(vapidPublicKey);
  return key.byteLength === servers.length && new Uint8Array(key).every((byte, i) => byte === servers[i]);
}

/**
 * Gives the server the subscription this browser already has, if any. Alerts go only to browsers that
 * would still be let in, so each one gives it again whenever it is.
 */
async function renewPushSubscription(vapidPublicKey: string): Promise<void> {
  if (!('serviceWorker' in navigator)) return;
  const registration = await navigator.serviceWorker.getRegistration();
  const subscription = await registration?.pushManager?.getSubscription();
  if (subscription && madeFor(subscription, vapidPublicKey)) await giveSubscription(subscription);
}

/** Keeps this browser's alerts coming. `vapidPublicKey` is null while the page is not let in or not connected. */
export function useRenewedAlerts(vapidPublicKey: string | null): void {
  useEffect(() => {
    // When it fails, the next connection tries again.
    if (vapidPublicKey) void renewPushSubscription(vapidPublicKey).catch(() => {});
  }, [vapidPublicKey]);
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
