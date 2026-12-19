import { useLayoutEffect, type RefObject } from 'react';

/**
 * Grows a textarea to fit its text, up to `max` pixels.
 *
 * It fits again when the field's width changes, not only when the text does. Text wraps again
 * when the column changes width, and a field laid out while its panel is hidden, as a card's
 * detail is behind the queue on a phone, measures as empty and would otherwise stay shut.
 */
export function useAutoHeight(ref: RefObject<HTMLTextAreaElement | null>, value: string, max: number) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => {
      el.style.height = 'auto';
      const wanted = el.scrollHeight;
      // Nothing to measure while hidden: leave the height to the rows attribute
      el.style.height = wanted > 0 ? `${Math.min(wanted, max)}px` : '';
    };
    fit();
    if (typeof ResizeObserver === 'undefined') return;
    let width = el.clientWidth;
    const observer = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      fit();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, value, max]);
}
