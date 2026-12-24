import { useEffect, useRef, useState, type RefCallback } from 'react';

/**
 * For a row that scrolls sideways. Brings the chosen one to its middle when another one is chosen, and at once when the
 * row opens, or nothing on a phone would say which one that is. `key` names the chosen one and all that stand in the row.
 */
export function useChosenInSight(key: string): RefCallback<HTMLElement> {
  const [row, setRow] = useState<HTMLElement | null>(null);
  const opened = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const chosen = row?.querySelector('[aria-checked="true"]');
    if (!row || !chosen) return;
    const [box, one] = [row.getBoundingClientRect(), chosen.getBoundingClientRect()];
    row.scrollBy({ left: one.left + one.width / 2 - box.left - box.width / 2, behavior: opened.current === row ? 'auto' : 'instant' });
    opened.current = row;
  }, [row, key]);
  return setRow;
}
