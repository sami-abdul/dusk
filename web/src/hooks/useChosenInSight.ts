import { useEffect, useRef, useState, type RefCallback } from 'react';

/**
 * Brings the chosen one of `GlassTabs` to the middle of a row that scrolls sideways, or nothing on a phone would say which
 * one that is. At once as the row opens, and again when another one is chosen, its name changes or the phone is turned.
 * The row stays where a finger left it when others come and go. `chosen` is undefined while the row does not have it.
 */
export function useChosenInSight(chosen: string | undefined): RefCallback<HTMLElement> {
  const [row, setRow] = useState<HTMLElement | null>(null);
  const opened = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const mark = row?.querySelector('[data-glass-highlight]');
    if (!row || !mark || chosen === undefined) return;
    const sizes = new ResizeObserver(() => {
      const [box, one] = [row.getBoundingClientRect(), mark.getBoundingClientRect()];
      row.scrollBy({ left: one.left + one.width / 2 - box.left - box.width / 2, behavior: opened.current === row ? 'auto' : 'instant' });
      opened.current = row;
    });
    sizes.observe(row);
    sizes.observe(mark);
    return () => sizes.disconnect();
  }, [row, chosen]);
  return setRow;
}
