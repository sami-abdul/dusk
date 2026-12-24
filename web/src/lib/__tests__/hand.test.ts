import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { watchHand, type Hand } from '@/lib/hand';

let page: EventTarget;
let region: EventTarget;
let part: EventTarget & { closest: () => EventTarget | null };
let hand: Hand;
const gone = vi.fn();
const fire = (target: EventTarget, name: string, extra: object = {}) => target.dispatchEvent(Object.assign(new Event(name), extra));
const touch = (row: EventTarget) => {
  // It rises from the row to the region, which a plain target does not do by itself.
  const event = new Event('touchstart');
  Object.defineProperty(event, 'target', { value: row });
  region.dispatchEvent(event);
};

beforeEach(() => {
  vi.useFakeTimers();
  page = new EventTarget();
  region = new EventTarget();
  vi.stubGlobal('window', page);
  part = Object.assign(new EventTarget(), { closest: () => region });
  gone.mockReset();
  hand = watchHand(part as unknown as HTMLElement, gone);
});
afterEach(() => {
  hand.stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a pointer at a part of the page', () => {
  it('counts until a moment after it has left', () => {
    expect(hand.here()).toBe(false);
    fire(part, 'pointermove', { pointerType: 'mouse' });
    expect(hand.here()).toBe(true);
    fire(part, 'pointerleave', { pointerType: 'mouse' });
    vi.advanceTimersByTime(200);
    expect(hand.here()).toBe(true);
    vi.advanceTimersByTime(200);
    expect([hand.here(), gone.mock.calls.length]).toEqual([false, 1]);
  });

  it('does not count while the person types', () => {
    fire(part, 'pointermove', { pointerType: 'mouse' });
    fire(page, 'keydown', { key: 'Shift' });
    expect(hand.here()).toBe(true);
    fire(page, 'keydown', { key: 'a' });
    expect([hand.here(), gone.mock.calls.length]).toEqual([false, 1]);
  });
});

describe('a finger', () => {
  const row = new EventTarget();

  it('counts anywhere in what scrolls, until what it pushed stands still', () => {
    touch(row);
    vi.advanceTimersByTime(5_000);
    expect(hand.here()).toBe(true);
    fire(row, 'touchend', { touches: [] });
    vi.advanceTimersByTime(400);
    fire(region, 'scroll');
    vi.advanceTimersByTime(400);
    expect(hand.here()).toBe(true);
    vi.advanceTimersByTime(200);
    expect([hand.here(), gone.mock.calls.length]).toEqual([false, 1]);
  });

  it('counts until the last of two has lifted', () => {
    touch(row);
    touch(row);
    fire(row, 'touchend', { touches: [{}] });
    vi.advanceTimersByTime(1_000);
    expect(hand.here()).toBe(true);
    fire(row, 'touchend', { touches: [] });
    vi.advanceTimersByTime(1_000);
    expect(hand.here()).toBe(false);
  });

  it('is no pointer that stays', () => {
    fire(part, 'pointermove', { pointerType: 'touch' });
    expect(hand.here()).toBe(false);
  });
});
