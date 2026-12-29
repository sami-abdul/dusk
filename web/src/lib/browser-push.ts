import { TEST_ALERT_TAG } from '@dusk/shared';
import { newTryId } from './access-api';
import { chosenAlerts } from './alert-choice';
import { alertsApi } from './alerts-api';
import { ApiError } from './api';
import { isInsideT3 } from './inside-t3';

/** What this browser's push service signed up. The address in it is where its alerts go. */

/** How long the browser may take to say what it is signed up with. */
const ANSWER_LIMIT_MS = 10_000;
/** The same where it says that nobody allowed alerts, since it hardly ever is signed up then. */
const NOT_ALLOWED_LIMIT_MS = 3_000;
/** How long it may take to sign up. The first time with Google took up to half a minute, and with no way there it never ends. */
const SIGN_UP_LIMIT_MS = 60_000;

/** The browser's answer, or a failure when it takes longer than this. */
function inTime<T>(answer: Promise<T>, limitMs: number): Promise<T> {
  let limit: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, fail) => {
    limit = setTimeout(() => fail(new DOMException('Your browser did not answer.', 'TimeoutError')), limitMs);
  });
  return Promise.race([answer, late]).finally(() => clearTimeout(limit));
}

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

/** The marks of a browser that keeps nothing. They last as long as the page. */
const unkept = new Set<string>();

/** Whether a mark is set in this browser, by any of its windows. */
function marked(key: string): boolean {
  try {
    return unkept.has(key) || localStorage.getItem(key) !== null;
  } catch {
    return unkept.has(key);
  }
}

function mark(key: string, on: boolean): void {
  unkept.delete(key);
  try {
    if (on) localStorage.setItem(key, '1');
    else localStorage.removeItem(key);
  } catch {
    if (on) unkept.add(key);
  }
}

/** Kept in this browser while the person has alerts turned off here. */
export const TURNED_OFF_KEY = 'command-inbox-alerts-off';
/** Whether the person turned alerts off here. A sign-up the browser could not drop counts for nothing then. */
export const alertsTurnedOff = () => marked(TURNED_OFF_KEY);
export const rememberTurnedOff = (off: boolean) => mark(TURNED_OFF_KEY, off);

const WANTED_KEY = 'command-inbox-alerts-wanted';
/**
 * Whether the person pressed to turn alerts on, and their browser has not said yes. The yes can come once the
 * page with the button is gone, or after a reload. All windows share the press, so what the person does in one
 * of them ends it for all.
 */
export const alertsWanted = () => marked(WANTED_KEY);
export const rememberWanted = (wanted: boolean) => mark(WANTED_KEY, wanted);

/** Whether the browser lets no worker of this page in, since it does not trust the address or keeps nothing for it. */
export const refusesWorker = (err: unknown): boolean =>
  err instanceof DOMException && ['SecurityError', 'NotSupportedError'].includes(err.name);

/**
 * What this browser is signed up with. It is asked also when it reports that nobody allowed alerts: an
 * iPhone reports that on a page that an alert opened, though alerts are on. No answer means nothing then.
 */
export async function signUp(): Promise<PushSubscription | null> {
  const ask = async () => {
    try {
      const registration = await navigator.serviceWorker?.getRegistration();
      return (await registration?.pushManager?.getSubscription()) ?? null;
    } catch (err) {
      // Without a worker there is no sign-up either.
      if (refusesWorker(err)) return null;
      throw err;
    }
  };
  if (window.Notification?.permission === 'granted') return inTime(ask(), ANSWER_LIMIT_MS);
  return inTime(ask(), NOT_ALLOWED_LIMIT_MS).catch(() => null);
}

const NAME_KEY = 'command-inbox-browser';
/** How long a card may wait until the browser says what it is signed up with. */
const NAME_LIMIT_MS = 500;
let ownName: string | null = null;
let lastSignUp: PushSubscription | null = null;

/** A name for a browser that gets no alerts from a push service. All its windows have the same, unless it keeps nothing. */
function nameOfItsOwn(): string {
  ownName ??= newTryId();
  try {
    ownName = localStorage.getItem(NAME_KEY) ?? ownName;
    localStorage.setItem(NAME_KEY, ownName);
  } catch {
    // It lasts as long as the page then.
  }
  return ownName;
}

/** What the server knows this browser by when a card comes. */
export async function thisBrowser(): Promise<string> {
  // The page in T3's window never signs up. It has two seconds for its answer, and out of sight its clock is slow.
  if (isInsideT3()) return nameOfItsOwn();
  const sub = await inTime(signUp(), NAME_LIMIT_MS).catch(() => lastSignUp);
  lastSignUp = sub;
  return sub && !alertsTurnedOff() ? sub.endpoint : nameOfItsOwn();
}

const drop = (sub: PushSubscription) => sub.unsubscribe().catch(() => false);

/** Tells the server where this browser's alerts go, and whether they ring. A sign-up that it never sends to is of no use, so it goes. */
export async function giveSignUp(sub: PushSubscription, signal?: AbortSignal): Promise<void> {
  const { endpoint, keys } = sub.toJSON();
  if (!endpoint || !keys?.p256dh || !keys?.auth) throw new Error('The browser gave an incomplete sign-up.');
  try {
    await alertsApi.subscribe({ endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth }, sound: chosenAlerts() === 'sound' }, signal);
  } catch (err) {
    // A proxy in front of the server can answer 400 for a reason of its own, which says nothing about the browser.
    if (err instanceof ApiError && err.status === 400 && err.isServerJsonError) await drop(sub);
    throw err;
  }
}

/** The browser's part of a sign-up. */
async function browserSignsUp(publicKey: string): Promise<PushSubscription> {
  const registration = await navigator.serviceWorker.register('/sw.js');
  await navigator.serviceWorker.ready;
  // A sign-up that is still here gets no alerts, so a new one takes its place, also on the server.
  const earlier = await registration.pushManager.getSubscription();
  if (earlier) {
    await alertsApi.unsubscribe(earlier.endpoint).catch(() => null);
    await drop(earlier);
  }
  return registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
}

let tries = 0;

/** Signs this browser up and tells the server, `gives` hears when. When that does not work, the browser keeps nothing of it. */
export async function signUpAnew(publicKey: string, gives?: () => void): Promise<PushSubscription> {
  const own = ++tries;
  const made = browserSignsUp(publicKey);
  const sub = await inTime(made, SIGN_UP_LIMIT_MS).catch((err) => {
    // One that comes after all is of no use, unless a newer try got the same, here or in another window.
    made.then(async (late) => {
      const inUse = (await alertsApi.status(late.endpoint).catch(() => null))?.known;
      if (own === tries && !inUse) await drop(late);
    }, () => null);
    throw err;
  });
  rememberTurnedOff(false);
  try {
    gives?.();
    await giveSignUp(sub);
  } catch (err) {
    // The answer can get lost after the server heard it, so ask before saying that it did not work.
    if (!(await alertsApi.status(sub.endpoint).catch(() => null))?.known) {
      // Alerts are off here, also in a browser that does not let go of the sign-up.
      rememberTurnedOff(true);
      await drop(sub);
      throw err;
    }
  }
  return sub;
}

/** Hears whether the browser shows a test alert: see web/shell/sw.js. `giveUp` ends the wait. */
export function awaitTestAlert(): { shown: Promise<boolean>; giveUp: () => void } {
  const worker = navigator.serviceWorker;
  let end!: (shown: boolean) => void;
  const hear = ({ data }: MessageEvent<{ type?: string; tag?: string } | null>) => {
    if (data?.type === 'ALERT_SHOWN' && data.tag === TEST_ALERT_TAG) end(true);
  };
  const shown = new Promise<boolean>((resolve) => {
    end = (came) => {
      worker.removeEventListener('message', hear);
      resolve(came);
    };
  });
  worker.addEventListener('message', hear);
  return { shown, giveUp: () => end(false) };
}
