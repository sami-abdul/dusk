import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefCallback } from 'react';

/**
 * Keeps the chosen one of `GlassTabs` in the middle of a row that scrolls sideways, or nothing on a phone would say which
 * one that is. It goes there when the row opens or another one is chosen, and again when something in the row changes or
 * the phone is turned, unless a finger has moved the row since. `chosen` is undefined while the row does not have it.
 */
export function useChosenInSight(chosen: string | undefined, options: readonly unknown[]): RefCallback<HTMLElement> {
  const [row, setRow] = useState<HTMLElement | null>(null);
  /** Where this has put the row, and for which one. */
  const put = useRef<{ row: HTMLElement; chosen: string; left: number } | null>(null);
  const bring = useCallback(() => {
    const mark = row?.querySelector('[data-glass-highlight]');
    if (!row || !mark || chosen === undefined) return;
    const [box, one] = [row.getBoundingClientRect(), mark.getBoundingClientRect()];
    // Out of the page for now, so it opens anew after that
    if (!box.width) return void (put.current = null);
    const before = put.current?.row === row ? put.current : null;
    const end = row.scrollWidth - row.clientWidth;
    if (before?.chosen === chosen && Math.abs(row.scrollLeft - Math.min(before.left, end)) > 1) return;
    // A name that is wider than the phone is read from its start
    const by = one.left - box.left - Math.max(0, (box.width - one.width) / 2);
    const left = Math.min(Math.max(0, row.scrollLeft + by), end);
    row.scrollTo({ left, behavior: before && before.chosen !== chosen ? 'auto' : 'instant' });
    put.current = { row, chosen, left };
  }, [row, chosen]);
  useLayoutEffect(bring, [bring, options]);
  useEffect(() => {
    if (!row) return;
    const sizes = new ResizeObserver(bring);
    for (const part of [row, ...row.children]) sizes.observe(part);
    // While the row was still on its way, a change in it looked like a finger
    row.addEventListener('scrollend', bring);
    return () => {
      sizes.disconnect();
      row.removeEventListener('scrollend', bring);
    };
  }, [row, bring]);
  return setRow;
}
