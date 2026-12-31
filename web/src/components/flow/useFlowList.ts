import { startTransition, useEffect, useState } from 'react';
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

/** The page and search share both the finished list and a read that is still on its way. */
let last: ShownList | null = null;
let pending: { rev: string; read: Promise<ShownList>; controller: AbortController } | undefined;

export function readFlowList(rev: string): Promise<ShownList> {
  if (pending?.rev === rev) return pending.read;
  pending?.controller.abort();
  pending = undefined;
  if (last?.rev === rev) return Promise.resolve(last);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(new DOMException('Flow took too long.', 'TimeoutError')), 20_000);
  const read = flowApi.read(controller.signal).then(({ list, ...reading }) => {
    controller.signal.throwIfAborted();
    last = { ...reading, list: placeList(list), of: rev };
    return last;
  }).finally(() => {
    clearTimeout(timeout);
    if (pending?.controller === controller) pending = undefined;
  });
  pending = { rev, read, controller };
  return read;
}

/** While a new list is on its way, or cannot be read, the page keeps the one before. */
export function useFlowList(rev: string): Newest & { shown: ShownList | null } {
  const [shown, setShown] = useState(last);
  const [failed, setFailed] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [attempt, retry] = useState(0);
  const again = () => retry((n) => n + 1);
  useEffect(() => {
    let left = false;
    setLoading(last?.rev !== rev);
    readFlowList(rev).then((reading) => {
      if (left) return;
      setFailed(null);
      setLoading(false);
      startTransition(() => setShown(reading));
    }, (error) => {
      if (left) return;
      setLoading(false);
      setFailed(failedWords(error));
    });
    return () => { left = true; };
  }, [rev, attempt]);
  useAgainWhenBack(failed !== null, again);
  return { shown, late: shown !== null && shown.rev !== rev && shown.of !== rev, failed, loading, again };
}
