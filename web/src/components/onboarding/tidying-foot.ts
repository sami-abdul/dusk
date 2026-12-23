/** Where the tidying step's foot is on the page, so nobody agrees to a sentence that is off screen. */

type Box = { top: number; bottom: number; left: number; right: number; height: number; width: number };
type Measured = { getBoundingClientRect(): Box; parentElement: Measured | null };

/** Scroll offsets round to whole device pixels, so a box scrolled flush with an edge can sit a fraction past it. */
const EDGE_SLACK = 1;

/** Fully inside the window and inside every ancestor that clips what it holds. */
function fullyVisible(el: Measured, win: { innerHeight: number; innerWidth: number; getComputedStyle?: (el: never) => { overflowX: string; overflowY: string } }): boolean {
  const box = el.getBoundingClientRect();
  if (box.height <= 0 || box.width <= 0) return false;
  let top = 0, left = 0, bottom = win.innerHeight, right = win.innerWidth;
  for (let up = el.parentElement; up; up = up.parentElement) {
    const style = win.getComputedStyle?.(up as never);
    if (!style || (style.overflowX === 'visible' && style.overflowY === 'visible')) continue;
    const clip = up.getBoundingClientRect();
    top = Math.max(top, clip.top); left = Math.max(left, clip.left);
    bottom = Math.min(bottom, clip.bottom); right = Math.min(right, clip.right);
  }
  return box.top >= top - EDGE_SLACK && box.bottom <= bottom + EDGE_SLACK &&
    box.left >= left - EDGE_SLACK && box.right <= right + EDGE_SLACK;
}

/**
 * Whether the foot's sentence and its button are both fully on screen, measured now. When they are
 * not, `reveal` scrolls the foot into view, puts focus on the button and says whether both now fit;
 * false means this window can never show them together, and a foot not mounted yet counts as fitting,
 * so the next press measures again. `mounted` is false while the step is still animating in and the
 * sentence is not on the page at all. Null where there is no page to measure.
 */
export function tidyingFootInView(): { mounted: boolean; inView: boolean; reveal: () => boolean } | null {
  if (typeof document === 'undefined' || typeof window === 'undefined') return null;
  const sentence = document.querySelector('[data-onb-tidy-foot]') as unknown as (Measured & { closest?: (s: string) => unknown }) | null;
  const button = document.querySelector('[data-onb-continue]') as unknown as (Measured & { focus?: (o?: object) => void }) | null;
  const measure = () => Boolean(sentence && button && fullyVisible(sentence, window as never) && fullyVisible(button, window as never));
  return {
    mounted: Boolean(sentence && button),
    inView: measure(),
    reveal: () => {
      // Not mounted yet, as while the step animates in, when the button found may be the last step's:
      // touch nothing, and since nothing says it can never fit, the next press measures again.
      if (!sentence || !button) return true;
      const foot = (sentence.closest?.('.onb-float-foot') ?? button) as { scrollIntoView?: (o?: object) => void } | null;
      foot?.scrollIntoView?.({ block: 'end' });
      button.focus?.({ preventScroll: true });
      return measure();
    },
  };
}
