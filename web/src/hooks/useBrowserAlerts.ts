import { useCallback, useEffect, useRef, useState } from 'react';
import { BRAND, type AlertRefusal } from '@dusk/shared';
import type { RenewedAlerts } from '@/hooks/useRenewedAlerts';
import {
  ALERTS_STOPPED, alertStateText, asks, lastRefused, noAnswer, noTest, notTurnedOff, notTurnedOn, SIGNS_UP, TEST_SENT,
  testCame, testLate, testRefused, type AlertMessage, type BrowserAlertState,
} from '@/lib/alert-words';
import { alertsApi } from '@/lib/alerts-api';
import { useAgainWhenBack } from '@/lib/away';
import {
  alertsTurnedOff, alertsWanted, awaitTestAlert, madeWithKey, rememberTurnedOff, rememberWanted, signUp, signUpAnew,
} from '@/lib/browser-push';
import { thisDevice } from '@/lib/this-device';
import type { DashboardSnapshot } from '@/lib/types';

/** How long a test may take from the push service to the browser. Google's first one took up to ten seconds. */
const TEST_WAIT_MS = 20_000;

interface BrowserAlerts {
  state: BrowserAlertState;
  /** Alerts are off although this browser is signed up: no alert reaches it any more. */
  stopped: boolean;
  /** Why the last alert to this browser did not get through. */
  refusal: AlertRefusal | null;
}

/** Why this browser cannot show alerts at all, or null. */
function hindrance(): BrowserAlertState | null {
  if (!window.isSecureContext) return 'insecure';
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    const { device, browser } = thisDevice();
    return (device === 'iphone' || device === 'ipad') && browser !== 'home' ? 'home-screen' : 'unsupported';
  }
  return Notification.permission === 'denied' ? 'blocked' : null;
}

async function readState(publicKey: string | null): Promise<BrowserAlerts> {
  const reason = hindrance();
  if (reason) return { state: reason, stopped: false, refusal: null };
  const sub = await signUp();
  if (!sub || !publicKey) return { state: 'off', stopped: false, refusal: null };
  const { known, refusal } = madeWithKey(sub, publicKey)
    ? await alertsApi.status(sub.endpoint)
    : { known: false, refusal: null };
  return { state: known ? 'on' : 'off', stopped: !known && !alertsTurnedOff(), refusal };
}

/** What a press led to, and what it leads to a while later. */
type Outcome = AlertMessage & { later?: Promise<AlertMessage> };

/** Sends a test to this browser and hears what becomes of it. */
async function testHere(sub: PushSubscription | null): Promise<Outcome> {
  const test = awaitTestAlert();
  try {
    const result = sub && (await alertsApi.test(sub.endpoint));
    if (result?.sent) {
      const limit = setTimeout(test.giveUp, TEST_WAIT_MS);
      const later = test.shown.then((shown) => {
        clearTimeout(limit);
        return shown ? testCame() : testLate();
      });
      return { ...TEST_SENT, later };
    }
    test.giveUp();
    // The server does not know this browser, or not any more, so its sign-up is of no use. Another window may
    // have made a new one since, and a browser can end that one in place of the old.
    if (sub && !result?.refusal && (await signUp().catch(() => null))?.endpoint === sub.endpoint) {
      await sub.unsubscribe().catch(() => false);
    }
    return testRefused(result?.refusal ?? null);
  } catch (err) {
    test.giveUp();
    return noTest(err);
  }
}

/** Turns alerts on and off in this browser, and knows whether they are on. */
export function useBrowserAlerts(pushStatus: DashboardSnapshot['pushStatus'], renewed?: RenewedAlerts) {
  const { vapidPublicKey, subscriptionCount, refusal } = pushStatus;
  // The page is giving the server this browser's sign-up again. Until then the answer would be old.
  const renewing = renewed?.renewing ?? false;
  const [alerts, setAlerts] = useState<BrowserAlerts>({ state: 'checking', stopped: false, refusal: null });
  /** While the browser `asks`, everything can be pressed: a question that was clicked away comes again so. */
  const [busy, setBusy] = useState<'asks' | 'on' | 'off' | 'test' | null>(null);
  const [message, setMessage] = useState<AlertMessage | null>(null);
  const reads = useRef(0);
  const presses = useRef(0);
  /** The change or test that is on its way. It never fails. */
  const work = useRef<Promise<unknown> | null>(null);
  /** The state that the last read found, which the message on the page is about. */
  const found = useRef<BrowserAlertState>('checking');

  const check = useCallback(async () => {
    if (typeof window === 'undefined' || renewing) return;
    const read = ++reads.current;
    const next = await readState(vapidPublicKey).catch((): BrowserAlerts => ({ state: 'unknown', stopped: false, refusal: null }));
    // Only the newest read counts, and none while a change of ours is on its way.
    if (read !== reads.current || work.current) return;
    // No press waits for a yes any more, or alerts would turn on again once the person turns them off.
    if (next.state === 'on') rememberWanted(false);
    if (next.state !== 'unknown') {
      // Another window or the browser's own settings changed it, so what the page said is over.
      if (next.state !== found.current) setMessage(null);
      found.current = next.state;
    }
    setAlerts(next);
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
    const again = () => {
      if (!goOn.current()) void check();
    };
    window.addEventListener('focus', again);
    return () => {
      window.removeEventListener('focus', again);
      reads.current += 1;
    };
  }, [check]);

  /** `act` hears whether its press is still the newest one. */
  const run = async (
    what: 'on' | 'off' | 'test',
    act: (newest: () => boolean) => Promise<Outcome | null>,
    failed: (err: unknown) => AlertMessage
  ) => {
    if (work.current) return;
    rememberWanted(false);
    const press = ++presses.current;
    setBusy(what);
    setMessage(null);
    const own = act(() => press === presses.current).catch((err): Outcome => failed(err));
    work.current = own;
    const outcome = await own;
    work.current = null;
    await check();
    // The person may have pressed something else since. What the page says is about that then.
    if (press !== presses.current) return;
    setMessage(outcome);
    setBusy(null);
    const later = await outcome?.later;
    // The person may have pressed something else since.
    if (later && press === presses.current) setMessage(later);
  };

  const signUpHere = () =>
    run('on', async (newest) => {
      if (!vapidPublicKey) throw new Error(`${BRAND.name} has no key to sign alerts with. Restart it and try again.`);
      setMessage(SIGNS_UP);
      const sub = await signUpAnew(vapidPublicKey);
      renewed?.settled();
      // Switched off again meanwhile, so no test.
      if (!newest()) return null;
      setAlerts({ state: 'on', stopped: false, refusal: null });
      setBusy('test');
      setMessage(TEST_SENT);
      return testHere(sub);
    }, notTurnedOn);

  /**
   * Signs up once the browser says yes to a press, and says whether it did. Edge can ask with a bell beside
   * the address alone. It tells the page after some seconds that nobody answered, and the person can still
   * allow it there.
   */
  const goOn = useRef((_answer?: NotificationPermission): boolean => false);
  goOn.current = (answer) => {
    if (!alertsWanted() || ![answer, Notification.permission].includes('granted')) return false;
    void signUpHere();
    return true;
  };

  /** Has a press wait for the change or test on its way, and says whether it is still the newest one after that. */
  const itsTurn = async (what: 'on' | 'off') => {
    const press = ++presses.current;
    setBusy(what);
    setMessage(null);
    await work.current;
    return press === presses.current;
  };

  const turnOn = async () => {
    // Nothing to add to a sign-up or a test. But whoever switches back on while alerts go off wants them on.
    if (work.current && (busy !== 'off' || !(await itsTurn('on')))) return;
    const press = ++presses.current;
    rememberWanted(true);
    setBusy('asks');
    setMessage(Notification.permission === 'default' ? asks() : null);
    const answer = await Notification.requestPermission();
    // The person may have pressed something else since.
    if (press !== presses.current || goOn.current(answer)) return;
    await check();
    // That can take seconds, and the person may have pressed again or said yes by then.
    if (press !== presses.current) return;
    // The state says what to do about a no.
    setMessage(answer === 'default' ? noAnswer() : null);
    setBusy(null);
  };

  const turnOff = async () => {
    // A sign-up or a test can take half a minute or longer. The press counts, and its turn comes after that.
    if (work.current && !(await itsTurn('off'))) return;
    return run('off', async () => {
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
    }, notTurnedOff);
  };

  const sendTest = () => run('test', async () => testHere(await signUp()), noTest);

  return {
    state: alerts.state,
    stopped: alerts.stopped,
    text: alerts.stopped ? ALERTS_STOPPED : alertStateText(alerts.state),
    busy,
    // Nothing about the last alert while a change or a test is on its way, and no old good news after a refusal.
    message: busy || !alerts.refusal || message?.tone === 'high' ? message : lastRefused(alerts.refusal),
    check, turnOn, turnOff, sendTest,
  };
}
