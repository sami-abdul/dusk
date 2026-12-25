import { useCallback, useEffect, useRef } from 'react';

/** Longer than a second press of a double click, and shorter than it takes to read what a button does. */
const SETTLED_AFTER_MS = 700;

/**
 * Whether something has stood here for a moment. The next card opens in the place of the one that was answered, so a
 * press that comes sooner was meant for that one.
 */
export function useSettled(): () => boolean {
  const since = useRef(Infinity);
  useEffect(() => { since.current = performance.now(); }, []);
  return useCallback(() => performance.now() - since.current >= SETTLED_AFTER_MS, []);
}
