import { useEffect, useState } from 'react';
import type { AboutResponse } from '@dusk/shared';
import { apiFetch } from '@/lib/api';
import { useAgainWhenBack } from '@/lib/away';

const READ_TIMEOUT_MS = 10_000;

/** What the server says of itself. `serverStart` names its last start, and an update brings a new one. */
export function useAbout(serverStart?: string) {
  const [about, setAbout] = useState<AboutResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    let isOver = false;
    setFailed(false);
    apiFetch<AboutResponse>('/api/about', { signal: AbortSignal.timeout(READ_TIMEOUT_MS) }).then(
      (answer) => { if (!isOver) setAbout(answer); },
      () => {
        if (isOver) return;
        setAbout(null);
        setFailed(true);
      },
    );
    return () => { isOver = true; };
  }, [serverStart, tries]);
  const tryAgain = () => setTries((count) => count + 1);
  useAgainWhenBack(failed, tryAgain);
  return { about, failed, tryAgain };
}
