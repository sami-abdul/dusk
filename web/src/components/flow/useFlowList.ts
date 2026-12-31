import { startTransition, useCallback, useEffect, useRef, useState } from 'react';
import type { FlowReading } from '@dusk/shared';
import { placeList, type PlacedList } from '@dusk/shared/flow';
import { failedWords } from '@/lib/access-api';
import { useAgainWhenBack } from '@/lib/away';
import { flowApi } from '@/lib/flow-api';

export interface ShownList extends Omit<FlowReading, 'list'> {
  list: PlacedList;
  /** The reading that the server spoke of when this one was asked for. It is that one, or one that is newer still. */
  of?: string;
}

/** Whether the list that is shown is the newest one. */
export interface Newest {
  /** A newer one is on its way. */
  late: boolean;
  /** Why it could not be read. */
  failed: string | null;
  loading: boolean;
  again: () => void;
}

/** The last list, so that the page is there at once when somebody comes back to it. */
let last: ShownList | null = null;

/** The list of this reading. While another one is on its way, or cannot be read, the page keeps the one before. */
export function useFlowList(rev: string): Newest & { shown: ShownList | null } {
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
      last = { ...reading, list: placeList(list), of: rev };
      setFailed(null);
      setLoading(false);
      startTransition(() => setShown(last));
    }, (error) => {
      if (own.signal.aborted) return;
      setLoading(false);
      setFailed(failedWords(error));
    });
  }, [rev]);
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
  return { shown, late: shown !== null && shown.rev !== rev && shown.of !== rev, failed, loading, again: read };
}
