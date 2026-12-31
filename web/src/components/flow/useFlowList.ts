import { startTransition, useCallback, useEffect, useRef, useState } from 'react';
import type { FlowReading } from '@dusk/shared';
import { placeList, type PlacedList } from '@dusk/shared/flow';
import { failedWords } from '@/lib/access-api';
import { useAgainWhenBack } from '@/lib/away';
import { flowApi } from '@/lib/flow-api';

export interface ShownList extends Omit<FlowReading, 'list'> { list: PlacedList }

/** The last list, so that the page is there at once when somebody comes back to it. */
let last: ShownList | null = null;

/** The list of this reading. While another one is on its way, or cannot be read, the page keeps the one before. */
export function useFlowList(rev: string): { shown: ShownList | null; failed: string | null; loading: boolean; again: () => void } {
  const [shown, setShown] = useState(last);
  const [failed, setFailed] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  /** The reading that was asked for, so that an answer to an earlier question changes nothing. */
  const asked = useRef<AbortController | null>(null);
  const read = useCallback(() => {
    asked.current?.abort();
    const own = (asked.current = new AbortController());
    setLoading(true);
    flowApi.read(own.signal).then(({ list, ...reading }) => {
      if (own.signal.aborted) return;
      last = { ...reading, list: placeList(list) };
      setFailed(null);
      setLoading(false);
      startTransition(() => setShown(last));
    }, (error) => {
      if (own.signal.aborted) return;
      setLoading(false);
      setFailed(failedWords(error));
    });
  }, []);
  useEffect(() => {
    if (last?.rev !== rev) read();
    else {
      // The list here is the newest again, so a reading that failed or was given up in between says nothing any more
      setLoading(false);
      setFailed(null);
    }
    return () => asked.current?.abort();
  }, [rev, read]);
  useAgainWhenBack(failed !== null, read);
  return { shown, failed, loading, again: read };
}
