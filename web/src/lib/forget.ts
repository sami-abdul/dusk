import { ALERT_CHOICE_KEY } from './alert-choice';
import { TURNED_OFF_KEY } from './browser-push';
import { takeAllBack } from './t3-notices';
import { THEME_KEY } from './theme';

/**
 * What a phone does with everything it holds once it is not let in any more: it drops it. Cards,
 * conversations and typed text stand in the page's memory, in the browser's storage and in its caches,
 * and alerts stand on the device.
 */

/** Set while the page loads itself again, because the old page can still write something as it goes. */
const MARK = 'ci.forgot';

function eachStorage(use: (storage: Storage) => void): void {
  if (typeof window === 'undefined') return;
  for (const name of ['sessionStorage', 'localStorage'] as const) {
    try {
      use(window[name]);
    } catch {
      // A browser that blocks its storage keeps nothing in it.
    }
  }
}

/** Choices for the device itself, which say nothing of the person's: light or dark, and how it alerts. */
const STAYS: readonly (string | null)[] = [THEME_KEY, ALERT_CHOICE_KEY, TURNED_OFF_KEY];
/** The names of all else that is stored. */
const stored = (storage: Storage) =>
  Array.from({ length: storage.length }, (_, i) => storage.key(i)).filter((key): key is string => key !== null && !STAYS.includes(key));

function empty(): void {
  takeAllBack();
  eachStorage((storage) => stored(storage).forEach((key) => storage.removeItem(key)));
  if (typeof window === 'undefined') return;
  void window.caches?.keys().then((names) => names.forEach((name) => void window.caches.delete(name)), () => {});
  void navigator.serviceWorker?.getRegistration().then(async (worker) => {
    for (const alert of await worker?.getNotifications() ?? []) alert.close();
  }).catch(() => {});
}

/** Finishes what the page before this one began. Returns whether this one started with nothing. */
function start(): boolean {
  let marked = false;
  let held = false;
  eachStorage((storage) => {
    marked ||= storage.getItem(MARK) !== null;
    held ||= stored(storage).length > 0;
  });
  if (marked) empty();
  return marked || !held;
}

const startedWithNothing = start();

/**
 * Drops all of it. When some may be in the page's memory, because the page was `shown` or found
 * something in the storage as it started, the page loads itself again, which is the one sure way to
 * empty that. Returns whether it does.
 */
export function forget(shown: boolean): boolean {
  empty();
  if (startedWithNothing && !shown) return false;
  eachStorage((storage) => {
    if (storage === window.sessionStorage) storage.setItem(MARK, '1');
  });
  window.location.reload();
  return true;
}
