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
  /** `ended`: the command gave the page in `allowAt` and waits no more, so it takes another press after that. */
  | { is: 'missing'; missing: NonNullable<PhoneCodeResponse['missing']>; ended?: boolean }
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

/** Whether what Tailscale said to a press still holds: the same is missing, and the same command would help. */
const stillRefused = (now: ShownCode, next: ShownCode): boolean =>
  now.is === 'missing' && next.is === 'missing' && now.missing.refused !== undefined
  && next.missing.problem === 'forward' && !next.missing.allowAt
  && (now.missing.command ?? '').endsWith(next.missing.command ?? ' ');

/** What to show after a question nobody pressed for. It takes nothing away that somebody still needs. */
function afterLook(now: ShownCode, next: ShownCode): ShownCode {
  if (stillRefused(now, next)) return now;
  const was = now.is === 'missing' ? now.missing : null;
  const allowAt = was?.allowAt;
  // One lost answer changes nothing for somebody who is on that page or in a terminal.
  if (next.is === 'failed' && (allowAt || was?.refused !== undefined)) return now;
  if (!allowAt || next.is !== 'missing' || next.missing.allowAt) return next;
  const { problem } = next.missing;
  // Tailscale can be slow to answer once. The page is kept with that, so that the screen goes on looking.
  if (problem !== 'forward' && problem !== 'connection') return next;
  return { is: 'missing', missing: { ...next.missing, allowAt }, ended: problem === 'forward' };
}

/** How often to look whether somebody has allowed https at Tailscale's page by now. */
const ALLOWED_YET_MS = 3_000;

/** The code for a phone to scan or type, what became of it, or what is missing before one can work. */
export function usePhoneCode(): {
  shown: ShownCode;
  make: () => void;
  /** Has Tailscale lead an address to this copy, when that is all that is missing. */
  setUp: () => void;
  settingUp: boolean;
} {
  const [shown, setShown] = useState<ShownCode>({ is: 'loading' });
  const [settingUp, setSettingUp] = useState(false);
  /** The newest question to the server. An answer to an older one says nothing any more. */
  const asked = useRef(0);

  const ask = useCallback(async (how: () => Promise<PhoneCodeResponse> = accessApi.code, unasked = false) => {
    const own = ++asked.current;
    const next = await how().then(
      ({ code, missing }): ShownCode =>
        code ? { is: 'ready', code, until: Date.now() + code.secondsLeft * 1000 }
          : missing ? { is: 'missing', missing } : { is: 'failed', message: failedWords(null) },
      (err): ShownCode => ({ is: 'failed', message: failedWords(err) })
    );
    if (own !== asked.current) return;
    // Somebody who comes back from a terminal still needs the words and the command they went there with.
    setShown((now) => (unasked ? afterLook(now, next) : next));
  }, []);
  const make = useCallback(() => {
    setShown({ is: 'loading' });
    void ask();
  }, [ask]);

  const setUp = useCallback(async () => {
    setSettingUp(true);
    await ask(accessApi.setUp);
    setSettingUp(false);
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
    // The answer to a press says what comes next.
    if (settingUp) return;
    // Somebody who comes back from setting Tailscale up finds the code without pressing anything.
    if (shown.is === 'missing' || shown.is === 'failed') void ask(accessApi.code, true);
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

  // Tailscale goes on by itself as soon as https is allowed.
  const allowing = shown.is === 'missing' && shown.missing.allowAt !== undefined;
  useEffect(() => {
    if (!allowing || settingUp) return;
    // One at a time: a newer question would drop the answer to one that takes longer than this.
    let waiting = false;
    const timer = setInterval(() => {
      if (document.hidden || waiting) return;
      waiting = true;
      void ask(accessApi.code, true).finally(() => { waiting = false; });
    }, ALLOWED_YET_MS);
    return () => clearInterval(timer);
  }, [allowing, settingUp, ask]);

  return { shown, make, setUp: () => void setUp(), settingUp };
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
