import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { toast } from '@/components/liquid-glass/glass-toast';
import { useAgainWhenBack } from '@/lib/away';
import { errorWords } from '@/lib/comms-words';
import { findWorkstreams, readFoundWorkstreams } from '@/lib/found-workstreams-api';
import { subscribeWorkstreamsFound } from '@/lib/live-events';
import type { WorkstreamsAnswer } from '@/lib/types';
import { fetchWorkstreams } from '@/lib/workstreams-api';

/** Draws a change of the list. The page keeps the row under the mouse where it is while it does. */
export type Commit = (change: () => void) => void;

/** The last answer, and how many there were. Kept for the page's life, so that somebody who comes back sees their work at once. */
let kept: { answer: WorkstreamsAnswer | null; round: number } = { answer: null, round: 0 };

export function forgetWorkForTest(): void {
  kept = { answer: null, round: 0 };
}

export interface FoundWork {
  /** Null until the first answer. */
  answer: WorkstreamsAnswer | null;
  /** Counts the answers, so that what was read for an older one is read again. */
  round: number;
  /** The last read did not work. What stands on the page is from before. */
  failed: boolean;
  reading: boolean;
  again: () => void;
  /** Reads GitHub, Linear and Plane now. */
  checkNow: () => void;
  checking: boolean;
  /** Has the work sorted again. */
  sort: () => void;
  asking: boolean;
}

/** The person's work as the server found it, read again whenever the server says that it changed. */
export function useFoundWork(commit: RefObject<Commit | null>): FoundWork {
  const [{ answer, round }, setShown] = useState(kept);
  const [failed, setFailed] = useState(false);
  const [reading, setReading] = useState(kept.answer === null);
  const [checking, setChecking] = useState(false);
  const [asking, setAsking] = useState(false);
  const mounted = useRef(false);
  const read = useRef(() => {});

  const put = useCallback((next: WorkstreamsAnswer) => {
    kept = { answer: next, round: kept.round + 1 };
    const draw = () => {
      setShown(kept);
      setFailed(false);
    };
    if (commit.current) commit.current(draw);
    else draw();
  }, [commit]);

  useEffect(() => {
    mounted.current = true;
    const controller = new AbortController();
    let running = false;
    /** Something changed while a read was on its way, or while nobody saw the page. */
    let owed = false;
    const run = async () => {
      if (running || document.hidden) {
        owed = true;
        return;
      }
      running = true;
      setReading(true);
      do {
        owed = false;
        try {
          const next = await readFoundWorkstreams(controller.signal);
          if (!controller.signal.aborted) put(next);
        } catch {
          if (!controller.signal.aborted) setFailed(true);
        }
      } while (owed && !document.hidden && !controller.signal.aborted);
      running = false;
      if (!controller.signal.aborted) setReading(false);
    };
    const shown = () => {
      if (owed && !document.hidden) void run();
    };
    read.current = () => void run();
    void run();
    const stop = subscribeWorkstreamsFound(() => void run());
    document.addEventListener('visibilitychange', shown);
    return () => {
      mounted.current = false;
      read.current = () => {};
      stop();
      document.removeEventListener('visibilitychange', shown);
      controller.abort();
    };
  }, [put]);

  const again = useCallback(() => read.current(), []);
  useAgainWhenBack(failed, again);

  const checkNow = useCallback(async () => {
    setChecking(true);
    try {
      await fetchWorkstreams(true);
      read.current();
    } catch (error) {
      if (mounted.current) toast.error('Your tools could not be read', { description: errorWords(error) });
    }
    setChecking(false);
  }, []);
  const sort = useCallback(async () => {
    setAsking(true);
    try {
      const next = await findWorkstreams();
      if (mounted.current) put(next);
    } catch (error) {
      if (mounted.current) toast.error('Your work could not be sorted', { description: errorWords(error) });
    }
    setAsking(false);
  }, [put]);

  return { answer, round, failed, reading, again, checkNow: () => void checkNow(), checking, sort: () => void sort(), asking };
}
