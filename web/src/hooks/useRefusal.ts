import { useCallback, useEffect, useRef, useState } from 'react';
import { accessApi } from '@/lib/access-api';
import { setUnauthorizedHandler, type Refusal } from '@/lib/api';
import { forget } from '@/lib/forget';

/**
 * What the page does while the server refuses it. A browser that is not let in drops what it holds,
 * and may load itself again for that. After any other refusal, typed text is still there.
 *
 * `shown` says whether the page had anything of the person's.
 */
export function useRefusal(shown: () => boolean): {
  refused: boolean;
  /** The page is loading itself again, so there is nothing to ask the person. */
  leaving: boolean;
  /** The server cannot tell now whose device this is. The page asks again until it can. */
  waits: boolean;
  /** Asks for everything again, once somebody signed in or thinks that it is let in now. */
  carryOn: () => void;
} {
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [leaving, setLeaving] = useState(false);
  const latest = useRef(shown);
  latest.current = shown;

  useEffect(() => {
    // Several requests are refused at once. The page has to go only once.
    let gone = false;
    setUnauthorizedHandler((next) => {
      if (gone) return;
      gone = next.keepNothing && forget(latest.current());
      setLeaving(gone);
      setRefusal(next);
    });
    return () => setUnauthorizedHandler(null);
  }, []);
  const carryOn = useCallback(() => setRefusal(null), []);

  const askAgainMs = refusal?.askAgainMs ?? null;
  useEffect(() => {
    if (askAgainMs === null) return;
    // A question still under way ends too. Its answer would bring the refusal back after somebody signed in.
    const stop = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const wait = () => {
      if (stop.signal.aborted) return;
      timer = setTimeout(() => void accessApi.state(stop.signal).then(() => { if (!stop.signal.aborted) carryOn(); }, wait), askAgainMs);
    };
    wait();
    return () => {
      stop.abort();
      clearTimeout(timer);
    };
  }, [askAgainMs, carryOn]);

  return { refused: refusal !== null, leaving, waits: askAgainMs !== null, carryOn };
}
