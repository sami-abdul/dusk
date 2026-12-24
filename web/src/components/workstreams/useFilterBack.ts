import { useLayoutEffect, useRef, useState } from 'react';
import type { ContextVisibilityEntry } from '@/lib/types';

/** How long the live state may take to show the group again. After that the person has gone on without it. */
const WAIT_MS = 10_000;
/** What a person does. A screen reader and a key press on a button may send the click alone. */
const DONE = ['pointerdown', 'keydown', 'click'];

/**
 * Hides the group that the filter is on: the filter goes to All, and once the person takes that back it goes to the group
 * again. The filter cannot be on a group before the live state shows it, and that can take a moment. The first press or
 * key after that ends it, so the list never changes under somebody's hands.
 */
export function useFilterBack(filter: string, contexts: readonly ContextVisibilityEntry[] = [], setFilter?: (group: string) => void) {
  /** Null once the person went to another group. */
  const hidden = useRef<string | null>(null);
  const [back, setBack] = useState<string | null>(null);
  const shows = filter === 'all' && contexts.some(({ contextId, hidden: away }) => contextId === back && !away);
  useLayoutEffect(() => {
    if (filter !== 'all' && filter !== hidden.current) hidden.current = null;
    // Not over with the first state that shows it, which can be one from before it was hidden
    if (shows && back !== null) setFilter?.(back);
  }, [filter, shows, back, setFilter]);
  useLayoutEffect(() => {
    if (back === null) return;
    const end = () => setBack(null);
    const timer = setTimeout(end, WAIT_MS);
    for (const press of DONE) window.addEventListener(press, end, true);
    return () => {
      clearTimeout(timer);
      for (const press of DONE) window.removeEventListener(press, end, true);
    };
  }, [back]);
  return {
    hide: (group: string) => {
      hidden.current = group;
      setFilter?.('all');
    },
    takeBack: (group: string) => {
      if (hidden.current === group) setBack(group);
    },
  };
}
