import { useCallback, useEffect, useRef, useState } from 'react';
import { useAgainWhenBack } from '@/lib/away';
import { readFoundWorkstreams } from '@/lib/found-workstreams-api';
import { subscribeWorkstreamsFound } from '@/lib/live-events';
import type { WorkstreamsAnswer, WorkstreamsChanged } from '@/lib/types';

/** While Dusk looks, the list is read again this long after the last answer, in case the live stream says nothing. */
export const LOOKING_READ_MS = 3_000;

export interface FoundWorkstreamsList {
  /** The list on screen. Null until one was read. */
  answer: WorkstreamsAnswer | null;
  /** The last read failed. What was read before stays on screen. */
  failed: boolean;
  /** A read is on its way. */
  reading: boolean;
  reload: () => void;
  /**
   * Sends a change and shows the list that it answers with. Changes go one after another. A refused one
   * throws, and the list is read again, since the one on screen may be out of date.
   */
  change: (send: () => Promise<WorkstreamsChanged>) => Promise<WorkstreamsChanged>;
}

/**
 * The found workstreams, up to date as long as the page is open. While `held`, as when a name is typed
 * or a menu is open, a newer list waits and shows once that is over. The answer to a change of the
 * person's own never waits.
 */
export function useFoundWorkstreams(held = false): FoundWorkstreamsList {
  const [answer, setAnswer] = useState<WorkstreamsAnswer | null>(null);
  const [failed, setFailed] = useState(false);
  const [reading, setReading] = useState(false);
  /** Counts what came back, so the next read is timed from there. */
  const [answers, setAnswers] = useState(0);
  const alive = useRef(true);
  /** The newest read. What an older one brings, or one from before a change, no longer counts. */
  const newest = useRef(0);
  const changing = useRef(0);
  /** A read was due while a change was out. */
  const owed = useRef(false);
  const lastChange = useRef<Promise<unknown>>(Promise.resolve());
  const waiting = useRef<WorkstreamsAnswer | null>(null);
  const heldNow = useRef(held);
  heldNow.current = held;

  const show = useCallback((next: WorkstreamsAnswer) => {
    waiting.current = null;
    setAnswer(next);
    setFailed(false);
  }, []);

  const reload = useCallback(() => {
    if (changing.current > 0) {
      owed.current = true;
      return;
    }
    const turn = ++newest.current;
    const counts = () => alive.current && turn === newest.current;
    setReading(true);
    void readFoundWorkstreams().then((next) => {
      if (!counts()) return;
      if (heldNow.current) {
        waiting.current = next;
        setFailed(false);
      } else show(next);
    }, () => {
      if (counts()) setFailed(true);
    }).finally(() => {
      if (counts()) setReading(false);
      if (alive.current) setAnswers((n) => n + 1);
    });
  }, [show]);

  useEffect(() => {
    alive.current = true;
    reload();
    const leave = subscribeWorkstreamsFound(reload);
    return () => {
      alive.current = false;
      leave();
    };
  }, [reload]);
  useAgainWhenBack(failed, reload);

  useEffect(() => {
    if (!held && waiting.current) show(waiting.current);
  }, [held, show]);

  const looking = answer?.finding.state === 'reading' || answer?.finding.state === 'asking';
  useEffect(() => {
    if (!looking) return;
    const timer = setTimeout(reload, LOOKING_READ_MS);
    return () => clearTimeout(timer);
  }, [answers, looking, reload]);

  const change = useCallback((send: () => Promise<WorkstreamsChanged>) => {
    newest.current += 1;
    changing.current += 1;
    const sent = lastChange.current.then(send);
    lastChange.current = sent.catch(() => undefined);
    return sent.then((next) => {
      if (alive.current) show(next);
      return next;
    }, (err) => {
      owed.current = true;
      throw err;
    }).finally(() => {
      changing.current -= 1;
      if (!alive.current || changing.current > 0) return;
      setReading(false);
      setAnswers((n) => n + 1);
      if (!owed.current) return;
      owed.current = false;
      reload();
    });
  }, [reload, show]);

  return { answer, failed, reading, reload, change };
}
