import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ContextVisibilityEntry } from '@/lib/types';

/** How long the live state may take to show the group again. After that the person has gone on without it. */
const WAIT_MS = 10_000;
/** What a person does. A screen reader can press a button by the click alone. */
const PRESSES = ['pointerdown', 'keydown', 'click'];
/** What comes this soon after a press belongs to it, such as the second click of two. */
const SAME_PRESS_MS = 500;

/**
 * Hides the group that the filter is on: the filter goes to All, and to the group again once the person takes that back or
 * the server refuses it. The filter cannot be on a group before the live state shows it, and that can take a moment. The
 * first press or key in that time ends it, so the list never changes under somebody's hands.
 */
export function useFilterBack(filter: string, contexts: readonly ContextVisibilityEntry[] = [], setFilter?: (group: string) => void) {
  /** Null once the person went to another group. */
  const hidden = useRef<string | null>(null);
  /** When they hid it or took that back, and whether they have pressed anything since. */
  const since = useRef(0);
  const pressed = useRef(false);
  const [back, setBack] = useState<string | null>(null);
  const shows = filter === 'all' && contexts.some(({ contextId, hidden: away }) => contextId === back && !away);
  useLayoutEffect(() => {
    if (filter !== 'all' && filter !== hidden.current) hidden.current = null;
    // Not over with the first state that shows it, which can be one from before it was hidden
    if (shows && back !== null) setFilter?.(back);
  }, [filter, shows, back, setFilter]);
  // Before the page's own keys, or the one that takes it back would count as the first one after it
  useLayoutEffect(() => {
    const press = (event: Event) => {
      if ((event as KeyboardEvent).repeat || event.timeStamp - since.current < SAME_PRESS_MS) return;
      pressed.current = true;
      setBack(null);
    };
    for (const kind of PRESSES) window.addEventListener(kind, press, true);
    return () => {
      for (const kind of PRESSES) window.removeEventListener(kind, press, true);
    };
  }, []);
  useEffect(() => {
    if (back === null) return;
    const timer = setTimeout(() => setBack(null), WAIT_MS);
    return () => clearTimeout(timer);
  }, [back]);
  const watch = () => {
    [since.current, pressed.current] = [performance.now(), false];
  };
  return {
    hide: (group: string) => {
      hidden.current = group;
      watch();
      setFilter?.('all');
    },
    undoing: watch,
    takeBack: (group: string) => {
      if (hidden.current === group && !pressed.current) setBack(group);
    },
  };
}
