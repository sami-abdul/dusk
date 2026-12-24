import { useCallback, useEffect, useRef, useState } from 'react';
import type { PhoneCode, PhoneCodeFate, PhoneCodeResponse } from '@dusk/shared';
import { accessApi, failedWords } from '@/lib/access-api';
import { useAgainWhenBack } from '@/lib/away';
import { subscribeLiveSnapshot } from '@/lib/live-events';

export type ShownCode =
  | { is: 'loading' }
  | { is: 'ready'; code: PhoneCode; until: number }
  | { is: 'used'; usedBy: NonNullable<PhoneCodeFate['usedBy']> }
  | { is: 'over' }
  | { is: 'missing'; missing: NonNullable<PhoneCodeResponse['missing']> }
  | { is: 'failed'; message: string };

/**
 * Calls `onChange` when a phone or browser signed in or out anywhere, which the live state says in
 * its list of recent activity, and when somebody comes back to this page.
 */
export function useSignInChanges(onChange: () => void): void {
  const latest = useRef(onChange);
  latest.current = onChange;
  useEffect(() => {
    let newest: string | null = null;
    const stop = subscribeLiveSnapshot(({ recentAudit }) => {
      const id = recentAudit.find((entry) => entry.targetType === 'sign_in')?.id ?? '';
      if (id === newest) return;
      newest = id;
      latest.current();
    });
    const back = () => {
      if (!document.hidden) latest.current();
    };
    window.addEventListener('focus', back);
    document.addEventListener('visibilitychange', back);
    return () => {
      stop();
      window.removeEventListener('focus', back);
      document.removeEventListener('visibilitychange', back);
    };
  }, []);
}

/** The code for a phone to scan or type, what became of it, or what is missing before one can work. */
export function usePhoneCode(): { shown: ShownCode; make: () => void } {
  const [shown, setShown] = useState<ShownCode>({ is: 'loading' });
  /** The newest question to the server. An answer to an older one says nothing any more. */
  const asked = useRef(0);

  const ask = useCallback(async () => {
    const own = ++asked.current;
    const next = await accessApi.code().then(
      ({ code, missing }): ShownCode =>
        code ? { is: 'ready', code, until: Date.now() + code.secondsLeft * 1000 }
          : missing ? { is: 'missing', missing } : { is: 'failed', message: failedWords(null) },
      (err): ShownCode => ({ is: 'failed', message: failedWords(err) })
    );
    if (own === asked.current) setShown(next);
  }, []);
  const make = useCallback(() => {
    setShown({ is: 'loading' });
    void ask();
  }, [ask]);

  useEffect(() => {
    void ask();
    return () => {
      asked.current += 1;
    };
  }, [ask]);

  // The code stops working at its time, also when nobody asks the server.
  const until = shown.is === 'ready' ? shown.until : null;
  useEffect(() => {
    if (until === null) return;
    const timer = setTimeout(() => setShown({ is: 'over' }), Math.max(0, until - Date.now()));
    return () => clearTimeout(timer);
  }, [until]);

  const look = () => {
    // Somebody who comes back from setting Tailscale up finds the code without pressing anything.
    if (shown.is === 'missing' || shown.is === 'failed') void ask();
    if (shown.is !== 'ready') return;
    const own = ++asked.current;
    accessApi.fate(shown.code.id).then(({ works, usedBy }) => {
      if (own !== asked.current) return;
      if (usedBy) setShown({ is: 'used', usedBy });
      else if (!works) setShown({ is: 'over' });
    }, () => {
      // Asked again with the next change. Until then the code shows its own time.
    });
  };
  useSignInChanges(look);
  // A code does not outlive a restart of the server.
  useAgainWhenBack([shown.is], look);

  return { shown, make };
}

/** The time left as `9:41`, counted down on this device's own clock. */
export function TimeLeft({ until }: { until: number }): string {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.ceil((until - now) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
