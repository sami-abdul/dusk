import { startTransition, useEffect, useState } from 'react';
import type { FlowReading } from '@dusk/shared';
import { placeList, type PlacedList } from '@dusk/shared/flow';
import { failedWords } from '@/lib/access-api';
import { useAgainWhenBack } from '@/lib/away';
import { flowApi } from '@/lib/flow-api';

export interface ShownList extends Omit<FlowReading, 'list'> { list: PlacedList }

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
    last = { ...reading, list: placeList(list) };
    return last;
  }).finally(() => {
    clearTimeout(timeout);
    if (pending?.controller === controller) pending = undefined;
  });
  pending = { rev, read, controller };
  return read;
}

/** While a new list is on its way, or cannot be read, the page keeps the one before. */
export function useFlowList(rev: string): { shown: ShownList | null; failed: string | null; loading: boolean; again: () => void } {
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
  return { shown, failed, loading, again };
}
