import { useEffect, type RefObject } from 'react';

/** The room left above the part, in pixels. */
const ROOM_ABOVE = 16;
/** Until then what loads above the part may still push it down. */
const SETTLED_MS = 3_000;
const ACTS = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;

/**
 * Brings the part of a page with this mark to the top and gives it the keyboard, so that Tab goes on from there.
 * It is kept there while the page loads, until the person does something. Another `visit` brings the same part back.
 */
export function useBringIntoView(page: RefObject<HTMLElement | null>, mark: string | null, visit: number): void {
  useEffect(() => {
    const scroller = page.current;
    const part = mark && scroller?.querySelector<HTMLElement>(`[${mark}]`);
    if (!scroller || !part) return;
    const show = () => {
      scroller.scrollTop += part.getBoundingClientRect().top - scroller.getBoundingClientRect().top - ROOM_ABOVE;
    };
    show();
    part.tabIndex = -1;
    part.style.outline = 'none';
    part.focus({ preventScroll: true });
    const watch = new ResizeObserver(show);
    for (const child of scroller.children) watch.observe(child);
    const stop = () => {
      watch.disconnect();
      clearTimeout(timer);
      for (const act of ACTS) scroller.removeEventListener(act, stop);
    };
    const timer = setTimeout(stop, SETTLED_MS);
    for (const act of ACTS) scroller.addEventListener(act, stop, { passive: true });
    return stop;
  }, [page, mark, visit]);
}
