import { useCallback, useEffect, useRef, useState } from 'react';
import { alertsTurnedOff, giveSignUp, madeWithKey, signUp } from '@/lib/browser-push';

/** The waits before each further try to give a sign-up again. */
const TRY_AGAIN_MS = [2_000, 10_000, 60_000];
/** Without an answer for this long a try has failed, so that it cannot hold up the others. */
const TRY_LIMIT_MS = 15_000;

/**
 * Gives the server the sign-up this browser already has, if any. Alerts go only to browsers that
 * would still be let in, so each one gives it again whenever it is. When that fails, it is tried again
 * a few times, and after that whenever the page is seen again or the network is back. `tried` hears
 * when a try is over. Returns how to stop.
 */
function renewSignUp(vapidPublicKey: string, tried: () => void): () => void {
  let stopped = false;
  let request: AbortController | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let waits: number[] = [];

  const attempt = async () => {
    clearTimeout(timer);
    if (stopped || request) return;
    const own = (request = new AbortController());
    const limit = setTimeout(() => own.abort(), TRY_LIMIT_MS);
    let done = false;
    try {
      const sub = await signUp();
      // One made for another key gets no alert, however often it is given. Turning alerts on makes a new one.
      if (sub && !alertsTurnedOff() && madeWithKey(sub, vapidPublicKey)) await giveSignUp(sub, own.signal);
      done = true;
    } catch {
      // Tried again below.
    }
    clearTimeout(limit);
    request = null;
    if (stopped) return;
    tried();
    if (done) stop();
    else if (waits.length > 0) timer = setTimeout(attempt, waits.shift());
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
  /** The first try is still on its way, so nobody can say yet whether alerts reach this browser. */
  renewing: boolean;
  /** To call once the person turned alerts on or off here, so that nothing is left to try. */
  settled: () => void;
}

/** Keeps this browser's alerts coming. `vapidPublicKey` is null while the page is not let in or not connected. */
export function useRenewedAlerts(vapidPublicKey: string | null): RenewedAlerts {
  const [renewing, setRenewing] = useState(true);
  const stop = useRef(() => {});
  useEffect(() => {
    if (!vapidPublicKey) return;
    stop.current = renewSignUp(vapidPublicKey, () => setRenewing(false));
    return () => stop.current();
  }, [vapidPublicKey]);
  const settled = useCallback(() => {
    stop.current();
    setRenewing(false);
  }, []);
  return { renewing: renewing && vapidPublicKey !== null, settled };
}
