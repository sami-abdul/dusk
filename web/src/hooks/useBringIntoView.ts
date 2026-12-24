import { useEffect, type RefObject } from 'react';

/** The room left above the place, in pixels. */
const ROOM_ABOVE = 16;
/** Until then what loads above the place may still push it down. A read can take this long. */
const SETTLED_MS = 15_000;
const ACTS = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
/** On the window, so that an act in Search or a dialog counts too, and before the page can stop the event. */
const ANYWHERE = { capture: true, passive: true } as const;

/**
 * Brings a place on a page to the top and gives it the keyboard, or the button that connects the tool there. `place` is
 * a CSS selector. It waits for a place that comes later, and holds it there while the page loads. As soon as the person
 * does something, everything stays as it is. Another `visit` goes there again.
 */
export function useBringIntoView(page: RefObject<HTMLElement | null>, place: string | null, visit: number): void {
  useEffect(() => {
    const scroller = page.current;
    if (!scroller || !place) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const show = () => {
      const part = scroller.querySelector<HTMLElement>(place);
      if (!part) return;
      // A page with a note that stays at its top says how much room that takes.
      const room = Math.max(ROOM_ABOVE, parseFloat(getComputedStyle(scroller).scrollPaddingTop) || 0);
      scroller.scrollTop += part.getBoundingClientRect().top - scroller.getBoundingClientRect().top - room;
      timer ??= setTimeout(stop, SETTLED_MS);
      // A row that moves to another place in its list loses the keyboard, so it gets it again.
      if (part.contains(document.activeElement)) return;
      const button = part.querySelector<HTMLElement>('[data-onb-connect]');
      if (!button && !part.hasAttribute('tabindex')) {
        part.tabIndex = -1;
        part.style.outline = 'none';
      }
      (button ?? part).focus({ preventScroll: true });
    };
    // What loads can change the height of the page, or put one row in the place of another.
    const sizes = new ResizeObserver(show);
    for (const child of scroller.children) sizes.observe(child);
    const rows = new MutationObserver(show);
    rows.observe(scroller, { childList: true, subtree: true });
    const stop = () => {
      sizes.disconnect();
      rows.disconnect();
      clearTimeout(timer);
      for (const act of ACTS) window.removeEventListener(act, stop, ANYWHERE);
    };
    for (const act of ACTS) window.addEventListener(act, stop, ANYWHERE);
    show();
    return stop;
  }, [page, place, visit]);
}
