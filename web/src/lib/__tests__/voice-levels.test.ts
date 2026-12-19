import { describe, expect, it } from 'vitest';
import { emptyLevels, formatElapsed, pushLevel, rmsLevel, VOICE_BARS } from '../voice-levels';

describe('voice meter levels', () => {
  it('reads silence as zero and a loud frame as full', () => {
    expect(rmsLevel(new Uint8Array(256).fill(128))).toBe(0);
    const loud = new Uint8Array(256).map((_, i) => (i % 2 === 0 ? 255 : 0));
    expect(rmsLevel(loud)).toBe(1);
    expect(rmsLevel([])).toBe(0);
  });

  it('lifts quiet speech so it is visible, without reaching full', () => {
    const quiet = new Uint8Array(256).map((_, i) => (i % 2 === 0 ? 148 : 108));
    const level = rmsLevel(quiet);
    expect(level).toBeGreaterThan(0.4);
    expect(level).toBeLessThan(0.7);
  });

  it('keeps a fixed number of bars and scrolls the newest in on the right', () => {
    let levels = emptyLevels();
    expect(levels).toHaveLength(VOICE_BARS);
    levels = pushLevel(levels, 0.5);
    levels = pushLevel(levels, 2);
    levels = pushLevel(levels, Number.NaN);
    expect(levels).toHaveLength(VOICE_BARS);
    expect(levels.slice(-3)).toEqual([0.5, 1, 0]);
    expect(pushLevel([0.2], 0.4, 4)).toEqual([0, 0, 0.2, 0.4]);
  });

  it('formats the recording time', () => {
    expect(formatElapsed(0)).toBe('0:00');
    expect(formatElapsed(7_400)).toBe('0:07');
    expect(formatElapsed(102_000)).toBe('1:42');
    expect(formatElapsed(-5)).toBe('0:00');
  });
});
