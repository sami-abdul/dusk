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
    let midnightTimer: number | null = null;
    const tick = () => setNowMs(Date.now());

    const scheduleMidnight = () => {
      if (midnightTimer !== null) window.clearTimeout(midnightTimer);
      midnightTimer = window.setTimeout(() => {
        tick();
        scheduleMidnight();
      }, msUntilNextMidnight(Date.now()));
    };

    const onWake = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      tick();
      scheduleMidnight();
    };

    const interval = window.setInterval(tick, intervalMs);
    scheduleMidnight();
    document.addEventListener('visibilitychange', onWake);
    window.addEventListener('focus', onWake);
    return () => {
      window.clearInterval(interval);
      if (midnightTimer !== null) window.clearTimeout(midnightTimer);
      document.removeEventListener('visibilitychange', onWake);
      window.removeEventListener('focus', onWake);
    };
  }, [intervalMs]);

  return nowMs;
}
