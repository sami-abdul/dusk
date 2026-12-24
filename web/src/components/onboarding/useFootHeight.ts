import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';

/**
 * Tells the styles how high a card's foot is, so that what is brought into view stops above it, however many
 * lines the foot takes. `float` goes on the card, `foot` on its foot.
 */
export function useFootHeight() {
  const float = useRef<HTMLDivElement>(null);
  const foot = useRef<HTMLDivElement>(null);
  const tell = useCallback(() => {
    float.current?.style.setProperty('--foot-height', `${foot.current?.offsetHeight ?? 0}px`);
  }, []);
  // What is said in the foot can change with a press, and what was pressed scrolls in an effect that comes after this one.
  useLayoutEffect(tell);
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined' || !foot.current) return;
    const observer = new ResizeObserver(tell);
    observer.observe(foot.current);
    return () => observer.disconnect();
  }, [tell]);
  return { float, foot };
}
