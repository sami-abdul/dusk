import { describe, expect, it } from 'vitest';
import { follow, grip, swiped } from '../fingers';

const FIT = { scale: 1, x: 0, y: 0 };

describe('fingers on a picture', () => {
  it('two of them zoom around the point between them', () => {
    const from = grip([{ x: 50, y: 0 }, { x: 150, y: 0 }]);
    const to = grip([{ x: 0, y: 0 }, { x: 200, y: 0 }]);
    const view = follow(FIT, from, to, 8);
    expect(view.scale).toBe(2);
    // What stood 100 to the right of the middle is still there.
    expect(100 * view.scale + view.x).toBe(100);
    // Moved on together, the picture goes with them.
    expect(follow(FIT, from, grip([{ x: 0, y: 30 }, { x: 200, y: 30 }]), 8).y).toBe(30);
  });

  it('never makes it smaller than fitted or larger than the limit', () => {
    const near = grip([{ x: -10, y: 0 }, { x: 10, y: 0 }]);
    const far = grip([{ x: -300, y: 0 }, { x: 300, y: 0 }]);
    expect(follow(FIT, far, near, 8).scale).toBe(1);
    expect(follow(FIT, near, far, 8).scale).toBe(8);
  });

  it('one finger moves it and does not zoom', () => {
    expect(follow({ scale: 3, x: 10, y: -5 }, grip([{ x: 0, y: 0 }]), grip([{ x: 40, y: 20 }]), 8)).toEqual({ scale: 3, x: 50, y: 15 });
  });

  it('a swipe goes on, back or closes, and a short one does nothing', () => {
    expect(swiped({ x: -80, y: 0 })).toBe('next');
    expect(swiped({ x: 80, y: 0 })).toBe('previous');
    expect(swiped({ x: 0, y: 120 })).toBe('close');
    for (const short of [{ x: -40, y: 0 }, { x: 0, y: 60 }, { x: 0, y: -200 }]) expect(swiped(short)).toBeNull();
  });
});
