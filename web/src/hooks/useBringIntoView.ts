import { useEffect, type RefObject } from 'react';

/** The room left above the part, in pixels. */
const ROOM_ABOVE = 16;
/** Until then what loads above the part may still push it down. A read can take this long. */
const SETTLED_MS = 15_000;
const ACTS = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;

/**
 * Brings the part of a page with this mark to the top and gives it the keyboard, so that Tab goes on from there.
 * It waits for a part that comes later, and holds it there while the page loads. As soon as the person does something on
 * the page it leaves everything as it is. Another `visit` brings the part back.
 */
export function useBringIntoView(page: RefObject<HTMLElement | null>, mark: string | null, visit: number): void {
  useEffect(() => {
    const scroller = page.current;
    if (!scroller || !mark) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const show = () => {
      const part = scroller.querySelector<HTMLElement>(`[${mark}]`);
      if (!part) return;
      scroller.scrollTop += part.getBoundingClientRect().top - scroller.getBoundingClientRect().top - ROOM_ABOVE;
      if (timer) return;
      timer = setTimeout(stop, SETTLED_MS);
      part.tabIndex = -1;
      part.style.outline = 'none';
      part.focus({ preventScroll: true });
    };
    const watch = new ResizeObserver(show);
    for (const child of scroller.children) watch.observe(child);
    const stop = () => {
      watch.disconnect();
      clearTimeout(timer);
      for (const act of ACTS) scroller.removeEventListener(act, stop);
    };
    for (const act of ACTS) scroller.addEventListener(act, stop, { passive: true });
    show();
    return stop;
  }, [page, mark, visit]);
}
