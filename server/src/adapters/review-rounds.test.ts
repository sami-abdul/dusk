import { describe, expect, it } from 'vitest';
import { readReviewRounds } from './review-rounds.js';

const mark = (round: number) => `<!-- review-loop round=${round} head=4f9165a0c1d2 result=clean -->`;

describe('the rounds that agents write into a pull request', () => {
  it('adds up what they found and repaired', () => {
    expect(readReviewRounds(`## Review fixes

Round 1: 9 found (1 high, 5 medium, 3 low), 8 fixed, 1 not fixed. Reviewed \`8fd77c4\`.
- high: total.ts:11 the last row is left out; fixed in 1a2b3c4
Round 2: 2 found (2 low), 2 fixed. Reviewed \`4f9165a\`.
Round 3: clean. Reviewed \`9f87f7b\`. 1 nitpick left as they are.

${mark(3)}`)).toEqual({ count: 3, found: 11, fixed: 10 });
  });

  it('counts one that is clean at once, and a round that is written down twice once', () => {
    expect(readReviewRounds(`${mark(1)}\r\nRound 1: clean. Reviewed \`4f9165a\`.\r\nRound 1: clean. Reviewed \`4f9165a\`.`)).toEqual({ count: 1, found: 0, fixed: 0 });
    expect(readReviewRounds(`${mark(1)}\nRound 1: 3 found (3 low), 1 fixed.\nRound 1: 3 found (3 low), 3 fixed.`)).toEqual({ count: 1, found: 3, fixed: 3 });
  });

  it('goes by the mark when the lines are gone', () => {
    expect(readReviewRounds(mark(2))).toEqual({ count: 2, found: 0, fixed: 0 });
  });

  it('says nothing of a text without the mark', () => {
    expect(readReviewRounds('Round 1: 9 found (9 low), 9 fixed. That was in a game.')).toBeNull();
    expect(readReviewRounds('')).toBeNull();
    expect(readReviewRounds(mark(0))).toBeNull();
  });
});
