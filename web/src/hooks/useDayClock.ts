import { useEffect, useState } from 'react';
import { msUntilNextMidnight } from '@dusk/shared/when-needed';

/**
 * Current clock in epoch milliseconds, advancing on a steady interval, right at local
 * midnight (so a page left open overnight moves Tomorrow's asks up to Today on its own),
 * and when the tab returns to visibility or focus after sleep.
 */
export function useDayClock(intervalMs = 30_000): number {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    let midnight: ReturnType<typeof setTimeout> | undefined;
    const tick = () => setNowMs(Date.now());

    const scheduleMidnight = () => {
      clearTimeout(midnight);
      midnight = setTimeout(() => {
        tick();
        scheduleMidnight();
      }, msUntilNextMidnight(Date.now()));
    };

    const onWake = () => {
      if (page?.visibilityState === 'hidden') return;
      tick();
      scheduleMidnight();
    };

    const page = typeof document === 'undefined' ? null : document;
    const interval = setInterval(tick, intervalMs);
    scheduleMidnight();
    page?.addEventListener?.('visibilitychange', onWake);
    globalThis.addEventListener?.('focus', onWake);
    return () => {
      clearInterval(interval);
      clearTimeout(midnight);
      page?.removeEventListener?.('visibilitychange', onWake);
      globalThis.removeEventListener?.('focus', onWake);
    };
  }, [intervalMs]);

  return nowMs;
}
