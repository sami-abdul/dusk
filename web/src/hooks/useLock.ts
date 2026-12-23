import { useEffect, useState } from 'react';
import { api } from '@/lib/api';

/** Why the server does not let this page in: it asks for the token, or this device is not the owner's. */
export interface Lock {
  asksForToken: boolean;
  login: string | null;
}

/** Without an answer, the token form is the one thing that can still help. */
const TOKEN_FORM: Lock = { asksForToken: true, login: null };
/** A slow answer holds the form back this long. It still decides what shows once it is here. */
const SLOW_MS = 2_000;

/** What to show once the server refused this page. Null while it is let in, or while nobody knows yet. */
export function useLock(refused: boolean): Lock | null {
  const [lock, setLock] = useState<Lock | null>(null);
  useEffect(() => {
    if (!refused) {
      setLock(null);
      return;
    }
    const controller = new AbortController();
    const slow = setTimeout(() => setLock(TOKEN_FORM), SLOW_MS);
    void api
      .getHealth(controller.signal)
      .then((health) => ({ asksForToken: health.authRequired, login: health.tailscaleLogin ?? null }))
      .catch(() => TOKEN_FORM)
      .then((next) => {
        clearTimeout(slow);
        if (!controller.signal.aborted) setLock(next);
      });
    return () => {
      clearTimeout(slow);
      controller.abort();
    };
  }, [refused]);
  return lock;
}
