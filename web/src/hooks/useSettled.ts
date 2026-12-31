import { useCallback, useEffect, useRef } from 'react';

/** Longer than a second press of a double click, and shorter than it takes to read what a button does. */
const SETTLED_AFTER_MS = 700;

/** When somebody pressed what is handled now. A busy page hears of a press later than it was made. */
const pressedAt = () => Math.min(performance.now(), (typeof window === 'undefined' ? undefined : window.event)?.timeStamp ?? Infinity);

/**
 * Whether something had stood here for a moment when it was pressed. The next card opens in the place of the one that was
 * answered, so a press that comes sooner was meant for that one. It begins anew when `what` changes.
 */
export function useSettled(what?: unknown): () => boolean {
  const since = useRef(Infinity);
  useEffect(() => { since.current = performance.now(); }, [what]);
  return useCallback(() => pressedAt() - since.current >= SETTLED_AFTER_MS, []);
}
