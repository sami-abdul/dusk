/** A mouse that only crossed an edge is back within this time. */
const LEFT_MS = 300;
/** Once a finger has lifted, its press still has to land, and what it pushed still rolls on. */
const LIFTED_MS = 500;
const LIFTS = ['touchend', 'touchcancel'] as const;
const POINTS = ['pointermove', 'pointerdown', 'wheel'] as const;
const passive = { passive: true } as const;

/** Whether a menu of this part of the page is open. It hangs outside of the part, so the pointer and the focus are not in there then. */
export const hasOpenMenu = (part: Element | null | undefined): boolean =>
  part?.querySelector('[aria-haspopup="menu"][aria-expanded="true"]') != null;

export interface Hand {
  /** Whether a finger or the pointer is there right now. */
  here: () => boolean;
  stop: () => void;
}

/**
 * Knows whether a finger or the pointer is at a part of the page, so that nothing there moves or goes away below
 * it. A pointer that only rests there while the person types does not count. A finger counts in all that scrolls
 * with the part. `gone` is told each time the hand has gone.
 */
export function watchHand(part: HTMLElement, gone: () => void): Hand {
  const around = part.closest<HTMLElement>('[role="region"]') ?? part;
  let over = false;
  let fingers = false;
  /** Runs while a hand that has just gone still counts. */
  let timer: ReturnType<typeof setTimeout> | undefined;

  const goes = (ms: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      gone();
    }, ms);
  };
  const onPoint = (event: Event) => {
    if ((event as PointerEvent).pointerType !== 'touch') over = true;
  };
  const onLeave = () => {
    if (over) goes(LEFT_MS);
    over = false;
  };
  const onKey = ({ key }: KeyboardEvent) => {
    if (!over || ['Shift', 'Control', 'Alt', 'Meta'].includes(key)) return;
    over = false;
    gone();
  };
  // A row that goes away below a finger takes the end of the touch with it, so it is heard at the row itself.
  const onLift = ({ target, touches }: Event & { touches?: TouchList }) => {
    if (touches?.length) return;
    for (const name of LIFTS) target?.removeEventListener(name, onLift);
    fingers = false;
    goes(LIFTED_MS);
  };
  const onTouch = ({ target }: Event) => {
    fingers = true;
    for (const name of LIFTS) target?.addEventListener(name, onLift, passive);
  };
  const onScroll = () => {
    if (timer !== undefined) goes(LIFTED_MS);
  };

  for (const name of POINTS) part.addEventListener(name, onPoint, passive);
  part.addEventListener('pointerleave', onLeave);
  around.addEventListener('touchstart', onTouch, passive);
  around.addEventListener('scroll', onScroll, passive);
  window.addEventListener('keydown', onKey, true);
  return {
    here: () => over || fingers || timer !== undefined,
    stop() {
      clearTimeout(timer);
      for (const name of POINTS) part.removeEventListener(name, onPoint);
      part.removeEventListener('pointerleave', onLeave);
      around.removeEventListener('touchstart', onTouch);
      around.removeEventListener('scroll', onScroll);
      window.removeEventListener('keydown', onKey, true);
    },
  };
}
