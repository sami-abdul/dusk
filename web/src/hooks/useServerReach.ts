import { useEffect, useState } from 'react';

const ASK_EVERY_MS = 8_000;

/**
 * Whether the server cannot be reached. The live stream alone does not tell: it can be down while
 * the server still answers, and then everything on the page works. So a lost stream asks the server
 * once more before anything says "offline".
 */
export function useOffline(streamLost: boolean): boolean {
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    let active = true;
    const ask = async () => {
      let answered = false;
      if (navigator.onLine !== false) {
        try {
          answered = (await fetch('/api/health', { cache: 'no-store', credentials: 'same-origin' })).ok;
        } catch {
          answered = false;
        }
      }
      if (active) setOffline(!answered);
    };
    const onOffline = () => setOffline(true);
    const onOnline = () => void ask();
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    let timer: number | null = null;
    if (streamLost) {
      void ask();
      timer = window.setInterval(() => void ask(), ASK_EVERY_MS);
    } else {
      setOffline(false);
    }
    return () => {
      active = false;
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
      if (timer !== null) window.clearInterval(timer);
    };
  }, [streamLost]);
  return offline;
}
