import { useCallback, useEffect, useMemo, useRef, useState, type FocusEvent, type PointerEvent } from 'react';
import { msUntilNextMidnight } from '@dusk/shared/when-needed';

/**
 * Current clock in epoch milliseconds, advancing on a steady interval, right at local
 * midnight (so a page left open overnight moves Tomorrow's asks up to Today on its own),
 * and when the tab returns to visibility or focus after sleep.
 */
export function useDayClock(intervalMs = 30_000): number {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    let midnight: ReturnType<typeof setTimeout> | undefined;
    const tick = () => setNowMs(Date.now());

    const scheduleMidnight = () => {
      clearTimeout(midnight);
      midnight = setTimeout(() => {
        tick();
        scheduleMidnight();
      }, msUntilNextMidnight(Date.now()));
    };

    const onWake = () => {
      if (page?.visibilityState === 'hidden') return;
      tick();
      scheduleMidnight();
    };

    const page = typeof document === 'undefined' ? null : document;
    const interval = setInterval(tick, intervalMs);
    scheduleMidnight();
    page?.addEventListener?.('visibilitychange', onWake);
    globalThis.addEventListener?.('focus', onWake);
    return () => {
      clearInterval(interval);
      clearTimeout(midnight);
      page?.removeEventListener?.('visibilitychange', onWake);
      globalThis.removeEventListener?.('focus', onWake);
    };
  }, [intervalMs]);

  return nowMs;
}

/** A pointer or a focus that nobody moved for this long was left there, such as over night. */
const HAND_RESTS_MS = 2 * 60_000;

/** Hears of each sign that somebody is at work in a list, with its moment, and of null once nobody is. */
export type OnHand = (handAt: number | null) => void;

/**
 * The clock of a list whose rows must not move under a hand. It stands still while somebody is at work in the list, and
 * goes on once they leave it or have not moved for two minutes. The list tells the second part, by way of `useHandSigns`.
 */
export function useSteadyClock(nowMs: number): [number, OnHand] {
  const hand = useRef<number | null>(null);
  const latest = useRef(nowMs);
  const [steadyMs, setSteadyMs] = useState(nowMs);
  useEffect(() => {
    latest.current = nowMs;
    if (hand.current === null || nowMs - hand.current >= HAND_RESTS_MS) setSteadyMs(nowMs);
  }, [nowMs]);
  const onHand = useCallback((handAt: number | null) => {
    hand.current = handAt;
    if (handAt === null) setSteadyMs(latest.current);
  }, []);
  return [steadyMs, onHand];
}

/** What a list takes to notice a mouse, a finger, the focus and the keys of somebody who is at work in it. */
export function useHandSigns(onHand?: OnHand) {
  const hand = useRef({ pointer: false, touch: false, focus: false });
  useEffect(() => () => onHand?.(null), [onHand]);
  return useMemo(() => {
    const handIs = (part: Partial<typeof hand.current>) => {
      const { pointer, touch, focus } = Object.assign(hand.current, part);
      onHand?.(pointer || touch || focus ? Date.now() : null);
    };
    return {
      onPointerMove: ({ pointerType }: PointerEvent) => { if (pointerType !== 'touch') handIs({ pointer: true }); },
      onPointerLeave: () => handIs({ pointer: false }),
      onWheel: () => handIs({ pointer: true }),
      onTouchStart: () => handIs({ touch: true }),
      onTouchEnd: () => handIs({ touch: false }),
      onTouchCancel: () => handIs({ touch: false }),
      onKeyDown: () => handIs({ focus: true }),
      onFocus: () => handIs({ focus: true }),
      onBlur: ({ currentTarget, relatedTarget }: FocusEvent<HTMLElement>) => {
        if (!currentTarget.contains(relatedTarget as Node | null)) handIs({ focus: false });
      },
    };
  }, [onHand]);
}
