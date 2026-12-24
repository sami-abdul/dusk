import { expect, it } from 'vitest';
import { atOnce, each, inTurns } from './slices.js';

it('gives the server time between two turns', async () => {
  const seen: string[] = [];
  const work = function* () {
    for (const step of ['first', 'second', 'third']) {
      seen.push(step);
      yield;
    }
    return 'done';
  };
  const done = inTurns(work(), 0);
  setImmediate(() => seen.push('somebody else'));
  expect(await done).toBe('done');
  expect(seen.indexOf('somebody else')).toBeLessThan(seen.indexOf('third'));
  expect(atOnce(work())).toBe('done');
});

it('goes over a list a few at a time', () => {
  const taken: number[] = [];
  const steps = [...each([1, 2, 3, 4, 5], (one) => taken.push(one), 2)];
  expect(taken).toEqual([1, 2, 3, 4, 5]);
  expect(steps).toHaveLength(2);
});
