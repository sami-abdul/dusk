import { useEffect, useRef, type MouseEvent, type PointerEvent } from 'react';

const HOLD_MS = 500;
/** A finger that moves further than this scrolls. */
const SLACK = 10;

export interface Point {
  x: number;
  y: number;
}

/**
 * The right button of a mouse, or a finger that stays where it is. The link under it keeps the browser's own menu.
 * A finger that held does not press as well once it lifts.
 */
export function useHold(onHold: (at: Point) => void) {
  const latest = useRef(onHold);
  latest.current = onHold;
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const from = useRef<Point | null>(null);
  const finger = useRef(false);
  /** The menu is open and the finger has yet to lift. */
  const held = useRef(false);
  const stop = () => {
    clearTimeout(timer.current);
    from.current = null;
  };
  useEffect(() => stop, []);
  const hold = (at: Point) => {
    stop();
    held.current = finger.current;
    latest.current(at);
  };
  const onLink = (target: EventTarget) => target instanceof Element && target.closest('a[href], input, textarea') !== null;
  return {
    onPointerDown: (event: PointerEvent) => {
      finger.current = event.pointerType !== 'mouse';
      held.current = false;
      stop();
      if (!finger.current || !event.isPrimary || onLink(event.target)) return;
      const at = { x: event.clientX, y: event.clientY };
      from.current = at;
      timer.current = setTimeout(() => hold(at), HOLD_MS);
    },
    onPointerMove: (event: PointerEvent) => {
      if (from.current && Math.hypot(event.clientX - from.current.x, event.clientY - from.current.y) > SLACK) stop();
    },
    onPointerUp: stop,
    onPointerCancel: stop,
    onContextMenu: (event: MouseEvent) => {
      if (onLink(event.target)) return;
      event.preventDefault();
      // Some browsers send this for a finger too, before or after the timer
      if (!held.current) hold({ x: event.clientX, y: event.clientY });
    },
    onClickCapture: (event: MouseEvent) => {
      if (!held.current) return;
      held.current = false;
      event.preventDefault();
      event.stopPropagation();
    },
  };
}
