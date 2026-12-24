import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { WorkOrder } from '@/lib/workstreams-list';

/** So long after the last touch nobody is at work in the list any more. */
export const AWAY_MS = 5 * 60_000;
const TOUCHES = ['pointermove', 'pointerdown', 'wheel', 'touchmove', 'keydown'] as const;

/** Goes up each time the person comes back to the page, and once they have left it alone for long. */
export function useReturns(nowMs: number): number {
  const [returns, setReturns] = useState(0);
  const touched = useRef(nowMs);
  const now = useRef(nowMs);
  now.current = nowMs;
  useEffect(() => {
    if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;
    const touch = () => { touched.current = now.current; };
    const seen = () => {
      if (document.visibilityState === 'visible') setReturns((n) => n + 1);
    };
    for (const kind of TOUCHES) document.addEventListener(kind, touch, { capture: true, passive: true });
    document.addEventListener('visibilitychange', seen);
    return () => {
      for (const kind of TOUCHES) document.removeEventListener(kind, touch, { capture: true });
      document.removeEventListener('visibilitychange', seen);
    };
  }, []);
  useEffect(() => {
    if (nowMs - touched.current < AWAY_MS) return;
    touched.current = nowMs;
    setReturns((n) => n + 1);
  }, [nowMs]);
  return returns;
}

/**
 * The time by which every row has its place and its day. It stands still while the mouse, a finger or the focus is on the
 * list, so that midnight, or an hour that passes, moves nothing under the hand.
 */
export function useListClock(nowMs: number, returns: number, list: RefObject<HTMLElement | null>): number {
  const [held, setHeld] = useState({ nowMs, returns });
  if (held.nowMs === nowMs || (held.returns === returns && list.current?.matches(':hover, :focus-within'))) return held.nowMs;
  setHeld({ nowMs, returns });
  return nowMs;
}

const without = (order: WorkOrder, id: string): WorkOrder => ({ ...order, rows: new Map([...order.rows].filter(([one]) => one !== id)) });

/**
 * The places that rows and groups keep while the panel is open. An answer there is often the last thing that its
 * workstream waited for, and that must not run away from the person who gave it. The list is put in order again once
 * the panel closes, when `of` changes, such as with another tab, and with each of `returns`, when the person comes back to
 * the page. `letGo` lets a single row go where it belongs before that.
 */
export function useSteadyOrder(
  order: () => WorkOrder, { of, open, returns }: { of: string; open: boolean; returns: number },
): { order: WorkOrder | null; letGo: (id: string) => void } {
  const mark = `${of} ${returns}`;
  const [kept, setKept] = useState<{ mark: string; order: WorkOrder } | null>(null);
  const letGo = useCallback((id: string) => setKept((now) => now && { ...now, order: without(now.order, id) }), []);
  if (!open) {
    if (kept) setKept(null);
    return { order: null, letGo };
  }
  if (kept?.mark === mark) return { order: kept.order, letGo };
  const next = { mark, order: order() };
  setKept(next);
  return { order: next.order, letGo };
}
