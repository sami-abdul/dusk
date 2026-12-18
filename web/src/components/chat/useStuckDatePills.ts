import { useEffect, type RefObject } from 'react';

/** How long a riding day pill stays up after the last scroll. */
const IDLE_MS = 900;
/** How long after a wheel, touch or key press a scroll still counts as the reader's own. */
const INPUT_MS = 250;
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);

/**
 * A day pill that has left its place to ride the top of the view sits on the message under it.
 * It is a place marker while the reader scrolls, so it shows then and fades once the view rests.
 * A scroll the app makes, as when a card opens at its ask, is not the reader scrolling and
 * leaves the pill down. Marks the thread with `data-scrolling` while the reader scrolls and
 * `data-scrolled` once they have, and each riding pill row with `data-stuck`; the stylesheet
 * does the fading.
 */
export function useStuckDatePills(rootRef: RefObject<HTMLElement | null>, revision: unknown) {
  useEffect(() => {
    const root = rootRef.current;
    const viewport = root?.closest<HTMLElement>('[role="region"]');
    if (!root || !viewport) return;

    let frame = 0;
    let idle: ReturnType<typeof setTimeout> | null = null;

    const measure = () => {
      frame = 0;
      for (const day of root.querySelectorAll<HTMLElement>('[data-chat-day]')) {
        const row = day.querySelector<HTMLElement>('[data-date-pill-row]');
        if (!row) continue;
        const pill = row.querySelector<HTMLElement>('[data-date-pill]') ?? row;
        const first = day.querySelector<HTMLElement>('[data-chat-row]');
        // In its own place the pill ends above the day's first message. Once it reaches past
        // that message's top it is riding, whether the view or the end of the day moved it.
        const riding = first ? pill.getBoundingClientRect().bottom > first.getBoundingClientRect().top + 1 : false;
        row.toggleAttribute('data-stuck', riding);
      }
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    let inputAt = Number.NEGATIVE_INFINITY;
    const onInput = () => {
      inputAt = performance.now();
    };
    const onKey = (event: KeyboardEvent) => {
      if (SCROLL_KEYS.has(event.key)) onInput();
    };
    const onScroll = () => {
      schedule();
      // The reader's own scroll starts with a wheel, a touch or a key, and it stays theirs
      // while the view keeps moving, which covers the glide after a flick
      const own = performance.now() - inputAt < INPUT_MS || root.hasAttribute('data-scrolling');
      if (!own) return;
      root.setAttribute('data-scrolled', '');
      root.setAttribute('data-scrolling', '');
      if (idle) clearTimeout(idle);
      idle = setTimeout(() => root.removeAttribute('data-scrolling'), IDLE_MS);
    };

    measure();
    viewport.addEventListener('scroll', onScroll, { passive: true });
    viewport.addEventListener('wheel', onInput, { passive: true });
    viewport.addEventListener('touchmove', onInput, { passive: true });
    viewport.addEventListener('pointerdown', onInput, { passive: true });
    viewport.addEventListener('keydown', onKey);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    observer?.observe(root);
    observer?.observe(viewport);

    return () => {
      viewport.removeEventListener('scroll', onScroll);
      viewport.removeEventListener('wheel', onInput);
      viewport.removeEventListener('touchmove', onInput);
      viewport.removeEventListener('pointerdown', onInput);
      viewport.removeEventListener('keydown', onKey);
      observer?.disconnect();
      if (idle) clearTimeout(idle);
      if (frame) cancelAnimationFrame(frame);
      root.removeAttribute('data-scrolling');
      root.removeAttribute('data-scrolled');
    };
  }, [rootRef, revision]);
}
