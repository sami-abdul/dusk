import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError } from '@/lib/api';
import { useAgainWhenBack } from '@/lib/away';
import { commsApi } from '@/lib/comms-api';
import type { CommsPersonConversation } from '@/lib/comms-people';
import type { CommsItem } from '@/lib/types';

/** One call per conversation, so only a few run at once. */
const AT_ONCE = 4;

interface Fetched {
  /** The conversation's last activity when it was read, to notice a newer one. Undefined asks for it again. */
  stamp?: string | null;
  item: CommsItem | null;
}

export type ReadState = 'ready' | 'loading' | 'failed';

/**
 * The conversations the snapshot carries, and the older ones that were read by ID. The snapshot
 * always wins, because it is newer.
 */
export function useStoredItems(known: ReadonlyMap<string, CommsItem>): {
  items: ReadonlyMap<string, CommsItem>;
  /** Reads what is missing of these. Call it again whenever it changes: it takes a few at a time. */
  read: (conversations: readonly CommsPersonConversation[]) => void;
  stateOf: (itemIds: readonly string[]) => ReadState;
  retry: () => void;
  /** Reads those that were read by ID again, because something changed that no new message tells. */
  readAgain: () => void;
} {
  const [fetched, setFetched] = useState<ReadonlyMap<string, Fetched>>(() => new Map());
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const running = useRef(new Set<string>());
  /** Goes up with each `readAgain`. What was asked for before that can be as it was before the change. */
  const round = useRef(0);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const read = useCallback(
    (conversations: readonly CommsPersonConversation[]) => {
      for (const { itemId, lastActivityAt } of conversations) {
        if (running.current.size >= AT_ONCE) return;
        if (known.has(itemId) || running.current.has(itemId) || failed.has(itemId)) continue;
        if (fetched.get(itemId)?.stamp === lastActivityAt) continue;
        running.current.add(itemId);
        const asked = round.current;
        const settle = (item: CommsItem | null) => {
          running.current.delete(itemId);
          const stamp = asked === round.current ? { stamp: lastActivityAt } : {};
          if (alive.current) setFetched((prev) => new Map(prev).set(itemId, { ...stamp, item }));
        };
        commsApi.item(itemId).then(
          ({ item }) => settle(item),
          (error: unknown) => {
            // The server has it no more: nothing to show, and nothing to try again
            if (error instanceof ApiError && error.status === 404) return settle(null);
            running.current.delete(itemId);
            if (alive.current) setFailed((prev) => new Set(prev).add(itemId));
          }
        );
      }
    },
    [known, fetched, failed]
  );

  const items = useMemo(() => {
    if (fetched.size === 0) return known;
    const all = new Map(known);
    for (const [id, { item }] of fetched) if (item && !all.has(id)) all.set(id, item);
    return all;
  }, [known, fetched]);

  const stateOf = useCallback(
    (itemIds: readonly string[]): ReadState => {
      const open = itemIds.filter((id) => !known.has(id) && !fetched.has(id));
      if (open.some((id) => failed.has(id))) return 'failed';
      return open.length > 0 ? 'loading' : 'ready';
    },
    [known, fetched, failed]
  );
  const retry = useCallback(() => setFailed(new Set()), []);
  useAgainWhenBack([...failed], retry);
  const readAgain = useCallback(() => {
    round.current++;
    setFetched((prev) => new Map([...prev].map(([id, { item }]) => [id, { item }])));
  }, []);

  return { items, read, stateOf, retry, readAgain };
}
