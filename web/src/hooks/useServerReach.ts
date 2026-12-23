import { useEffect, useState } from 'react';

const ASK_EVERY_MS = 8_000;
/** A lost connection can leave a question open for minutes. Shorter than the wait for the next one. */
const ANSWER_WITHIN_MS = 5_000;

/** A gateway in front of a stopped server answers in its place, with an error of its own. */
async function serverAnswers(): Promise<boolean> {
  try {
    const asked = { cache: 'no-store', credentials: 'same-origin', signal: AbortSignal.timeout(ANSWER_WITHIN_MS) } as const;
    return (await fetch('/api/health', asked)).status < 500;
  } catch {
    return false;
  }
}

/**
 * Whether the server cannot be reached. Neither the live stream nor the browser can tell: the stream
 * can be down while the server still answers, and a server on this computer needs no network. So the
 * server is asked before anything says "offline", and again until it answers.
 */
export function useOffline(streamLost: boolean): boolean {
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    if (!streamLost) setOffline(false);
  }, [streamLost]);
  const watch = streamLost || offline;
  useEffect(() => {
    let active = true;
    const ask = async () => {
      const answered = await serverAnswers();
      if (active) setOffline(!answered);
    };
    const onNetwork = () => void ask();
    window.addEventListener('offline', onNetwork);
    window.addEventListener('online', onNetwork);
    if (watch) void ask();
    const timer = watch ? setInterval(() => void ask(), ASK_EVERY_MS) : undefined;
    return () => {
      active = false;
      window.removeEventListener('offline', onNetwork);
      window.removeEventListener('online', onNetwork);
      clearInterval(timer);
    };
  }, [watch]);
  return offline;
}
