import { useEffect, useState } from 'react';
import type { ContextVisibilityEntry } from '@/lib/types';

/**
 * Sets the filter back to a group that was hidden and shows again. The rest of the app hears of that a moment later than
 * this page, and until then a filter on it falls back to "All".
 */
export function useFilterAgain(
  filter: string, contexts: readonly ContextVisibilityEntry[] | undefined, setFilter?: (group: string) => void,
): (group: string) => void {
  const [waiting, setWaiting] = useState<string | null>(null);
  useEffect(() => {
    if (waiting === null) return;
    const shows = contexts?.some(({ contextId, hidden }) => contextId === waiting && !hidden);
    // Once the person has picked another one, that one stays
    if (filter === 'all' && !shows) return;
    setWaiting(null);
    if (filter === 'all') setFilter?.(waiting);
  }, [waiting, filter, contexts, setFilter]);
  return setWaiting;
}
