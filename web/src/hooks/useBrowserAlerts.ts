import { useCallback, useEffect, useRef, useState } from 'react';
import { BRAND, type AlertRefusal } from '@dusk/shared';
import type { RenewedAlerts } from '@/hooks/useRenewedAlerts';
import { useSoundHeld } from '@/hooks/useSoundHeld';
import { chooseAlerts, chosenAlerts, useAlertChoice, type AlertChoice } from '@/lib/alert-choice';
import { playSound } from '@/lib/alert-sound';
import {
  alertLimitAction, alertLimitText, alertsInT3Text, alertStateText, asks, lastRefused, noAnswer, noSound, noTest, notChanged, notTurnedOff, notTurnedOn, SIGNS_UP,
  TEST_SENT, testCame, testLate, testRefused, type AlertMessage, type BrowserAlertState,
} from '@/lib/alert-words';
import { alertsApi } from '@/lib/alerts-api';
import { useAgainWhenBack } from '@/lib/away';
import {
  alertsTurnedOff, alertsWanted, awaitTestAlert, giveSignUp, madeWithKey, rememberTurnedOff, rememberWanted, signUp, signUpAnew,
} from '@/lib/browser-push';
import { isInsideT3, useT3Window } from '@/lib/inside-t3';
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

/** Sends a test to this browser and hears what becomes of it. It comes without a sound, so the page `rings` for it, as for a card. */
async function testHere(sub: PushSubscription | null, rings = false): Promise<Outcome> {
  const test = awaitTestAlert();
  try {
    const result = sub && (await alertsApi.test(sub.endpoint));
    if (result?.sent) {
      const limit = setTimeout(test.giveUp, TEST_WAIT_MS);
      const later = test.shown.then((shown) => {
        clearTimeout(limit);
        if (shown && rings) void playSound();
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

type BrowserAlertsHere = ReturnType<typeof useOwnAlerts>;

/** The same for T3's window. It shows the notices itself, so nobody signs up and nobody has to say yes. */
function useAlertsInT3(): BrowserAlertsHere {
  const { there } = useT3Window();
  const choice = useAlertChoice() ?? 'notices';
  const soundHeld = useSoundHeld(choice === 'sound');
  const [message, setMessage] = useState<AlertMessage | null>(null);
  const play = async () => setMessage((await playSound()) ? null : noSound());
  const nothing = async () => {};
  return {
    choice, state: 't3', stopped: false, text: alertsInT3Text(choice, there?.draws.includes('notices') ?? false), limit: null, again: null, busy: null,
    message, soundHeld, check: nothing, turnOn: nothing, sendTest: nothing, play,
    choose: (next) => {
      chooseAlerts(next);
      setMessage(null);
      // The press lets this page play sounds, so the person hears what they chose.
      if (next === 'sound' && choice !== 'sound') void playSound();
    },
  };
}

/** The choice of this browser, what it leads to here, and what keeps it from more. */
export const useBrowserAlerts: typeof useOwnAlerts = (...args) => (isInsideT3() ? useAlertsInT3() : useOwnAlerts(...args));

function useOwnAlerts(pushStatus: DashboardSnapshot['pushStatus'], renewed?: RenewedAlerts) {
  const { vapidPublicKey, subscriptionCount, refusal } = pushStatus;
  // The page is giving the server this browser's sign-up again. Until then the answer would be old.
  const renewing = renewed?.renewing ?? false;
  const chosen = useAlertChoice();
  const soundHeld = useSoundHeld(chosen === 'sound');
  const [alerts, setAlerts] = useState<BrowserAlerts>({ state: 'checking', stopped: false, refusal: null });
  /** While the browser `asks`, everything can be pressed: a question that was clicked away comes again so. */
  const [busy, setBusy] = useState<'asks' | 'on' | 'off' | 'test' | null>(null);
  const [message, setMessage] = useState<AlertMessage | null>(null);
  const reads = useRef(0);
  const presses = useRef(0);
  /** The change or test that is on its way. It never fails. */
  const work = useRef<Promise<unknown> | null>(null);
  /** What stands again when the presses that wait for the server fail: the last choice that it took. */
  const standing = useRef<AlertChoice>('off');
  /** Counts the changes of the choice, so that one that fails late leaves a newer one alone. */
  const changes = useRef(0);
  /** The state that the last read found, which the message on the page is about. */
  const found = useRef<BrowserAlertState>('checking');
  // Where nobody chose, the browser can have alerts from before there was a choice. It takes a moment to say so.
  const choice = chosen ?? (alerts.state === 'on' ? 'notices' : ['checking', 'unknown'].includes(alerts.state) ? null : 'off');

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
    // Chrome lets a person allow notifications beside the address, and an app of its own gets the yes from the Mac.
    // The page keeps the focus all the while. Safari does not tell.
    let left = false;
    let permission: PermissionStatus | undefined;
    void Promise.resolve(navigator.permissions?.query({ name: 'notifications' })).then((now) => {
      if (!left) (permission = now)?.addEventListener('change', again);
    }, () => undefined);
    return () => {
      left = true;
      window.removeEventListener('focus', again);
      permission?.removeEventListener('change', again);
      reads.current += 1;
    };
  }, [check]);

  /** To call with each press on the choice or the test. Once something is on its way, that says what the server takes. */
  const keepStanding = (): AlertChoice => {
    const now = chosenAlerts() ?? choice ?? 'off';
    if (!work.current) standing.current = now;
    return now;
  };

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
      const taken = () => {
        const given = chosenAlerts() ?? 'notices';
        if (given !== 'off') standing.current = given;
      };
      taken();
      // The person can choose between the two again while the browser signs up, and the server hears the choice as it is then.
      const sub = await signUpAnew(vapidPublicKey, taken);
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
    // Another change can have waited for the same, and goes first.
    while (work.current) await work.current;
    return press === presses.current;
  };

  const turnOn = async () => {
    // Nothing to add to a sign-up or a test. But whoever switches back on while alerts go off wants them on.
    if (work.current && (busy !== 'off' || !(await itsTurn('on')))) return;
    // Where the browser refuses, the person may still allow it, as the page says how.
    rememberWanted(true);
    if (hindrance()) {
      setBusy(null);
      return check();
    }
    const press = ++presses.current;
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
    return run('off', async (newest) => {
      let sub: PushSubscription | null = null;
      try {
        sub = await signUp();
        // Nothing may sign this browser up again behind the person's back, also not on the next visit.
        renewed?.settled();
        if (!sub) return null;
        rememberTurnedOff(true);
        await alertsApi.unsubscribe(sub.endpoint);
      } catch (err) {
        // The answer can get lost after the server heard it, so ask before saying that nothing changed.
        if (!sub || (await alertsApi.status(sub.endpoint).catch(() => null))?.known !== false) {
          rememberTurnedOff(false);
          // Where "Off" was pressed again meanwhile, that press has its own turn.
          if (newest() && chosenAlerts() === 'off') chooseAlerts(standing.current);
          throw err;
        }
      }
      await sub.unsubscribe().catch(() => false);
      setAlerts({ state: 'off', stopped: false, refusal: null });
      return null;
    }, notTurnedOff);
  };

  /** Tells the server whether alerts ring in this browser now, once nothing else is on its way to it. */
  const tellSound = async () => {
    const change = changes.current;
    // What the page says while something is on its way is about that.
    if (!busy) setMessage(null);
    while (work.current) await work.current;
    const wanted = chosenAlerts();
    // Turned off meanwhile, which ends everything here.
    if (wanted === 'off') return;
    const told = signUp().then(async (sub) => {
      // The browser can take seconds to say that, and the server hears the choice as it is by then.
      const given = chosenAlerts();
      if (given === 'off') return;
      if (sub && !alertsTurnedOff()) await giveSignUp(sub);
      if (given) standing.current = given;
    });
    work.current = told.catch(() => null);
    const failure = await told.then(() => null, notChanged);
    work.current = null;
    // The open page followed at once. But while it is closed, everything would go on as before. A newer press has its own turn.
    const goesBack = failure && change === changes.current && chosenAlerts() === wanted;
    if (goesBack) chooseAlerts(standing.current);
    await check();
    if (goesBack && change === changes.current) setMessage(failure);
  };

  /** The choice counts from the press on, for the open page. Then the browser is asked for what the rest needs. */
  const choose = (next: AlertChoice): void => {
    const before = keepStanding();
    if (next !== before) changes.current += 1;
    chooseAlerts(next);
    const mayReach = ['on', 'checking', 'unknown'].includes(alerts.state);
    // The press lets this page play sounds, so the person hears what they chose.
    if (next === 'sound' && before !== 'sound') void playSound();
    if (next === 'off') void turnOff();
    else if (before === 'off' || (!mayReach && (!busy || busy === 'asks'))) void turnOn();
    else if (next !== before) void tellSound();
  };

  /** Plays the sound, whatever the choice is. */
  const play = async () => {
    if (!(await playSound())) setMessage(noSound());
  };

  const sendTest = async () => {
    keepStanding();
    if (work.current) {
      if (busy) return;
      // The page does not show that a change of the sound is on its way. The test comes after it, unless something else is pressed.
      const press = ++presses.current;
      const [change, wanted] = [changes.current, chosenAlerts()];
      setBusy('test');
      setMessage(null);
      while (work.current) await work.current;
      if (press !== presses.current) return;
      // That change failed and was taken back, which the page says. A test would say something else in its place.
      if (change === changes.current && chosenAlerts() !== wanted) return setBusy(null);
    }
    return run('test', async () => testHere(await signUp(), chosenAlerts() === 'sound'), noTest);
  };

  // What keeps the browser from more is not settled while it asks or signs up.
  const state = busy === 'asks' || busy === 'on' ? 'checking' : alerts.state;
  return {
    choice,
    state: alerts.state,
    stopped: alerts.stopped,
    text: alertStateText(choice, alerts.state),
    limit: alertLimitText(choice, state, alerts.stopped),
    /** What a button says that asks the browser once more, or null where that is of no use. */
    again: alertLimitAction(choice, state),
    busy,
    // Nothing about the last alert while a change or a test is on its way, and no old good news after a refusal.
    message: busy || !alerts.refusal || message?.tone === 'high' ? message : lastRefused(alerts.refusal),
    soundHeld, check, choose, turnOn, sendTest, play,
  };
}
