import type { CommsAbout } from '@dusk/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '@/lib/api';
import { commsApi } from '@/lib/comms-api';

/** Kept for the page's life, so walking back to someone shows what was known at once. */
const kept = new Map<string, CommsAbout>();
const KEEP = 60;

export function forgetAboutForTest(): void {
  kept.clear();
}

export interface AboutRead {
  /** What the server says about this person. Null until it answered, or when it has nothing. */
  about: CommsAbout | null;
  state: 'loading' | 'ready' | 'failed';
  retry: () => void;
}

/**
 * Reads the panel of one person, and again whenever `stamp` changes. What was read before stays on
 * screen meanwhile. A server without this answer is not an error: the page shows what it knows.
 */
export function useCommsAbout(personId: string | null, stamp: string): AboutRead {
  const [, redraw] = useState(0);
  const [failed, setFailed] = useState<string | null>(null);
  const [missing, setMissing] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const latest = useRef(0);

  useEffect(() => {
    if (!personId) return;
    const turn = (latest.current += 1);
    const controller = new AbortController();
    // Walking fast through the list asks only for the person one stops at
    const timer = setTimeout(() => {
      commsApi.about(personId, controller.signal).then(
        (about) => {
          kept.delete(personId);
          kept.set(personId, about);
          for (const id of [...kept.keys()].slice(0, Math.max(0, kept.size - KEEP))) kept.delete(id);
          if (turn !== latest.current) return;
          setFailed(null);
          setMissing(null);
          redraw((n) => n + 1);
        },
        (error: unknown) => {
          if (turn !== latest.current || controller.signal.aborted) return;
          if (error instanceof ApiError && error.status === 404) {
            kept.delete(personId);
            setMissing(personId);
            setFailed(null);
          } else {
            setFailed(personId);
          }
        }
      );
    }, kept.has(personId) ? 0 : 90);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [personId, stamp, round]);

  const about = personId ? kept.get(personId) ?? null : null;
  return {
    about,
    state: failed === personId ? 'failed' : about || missing === personId ? 'ready' : 'loading',
    retry: useCallback(() => {
      setFailed(null);
      setRound((n) => n + 1);
    }, []),
  };
}
