import { describe, expect, it } from 'vitest';
import { asCollectedText, asWholeText, beforeCut, isCut } from '../long-text.js';

const GAP = '\n...[truncated]...\n';
/** So many characters, each different from the ones around it. */
const words = (length: number, of = 'abcdefghij') => of.repeat(Math.ceil(length / of.length)).slice(0, length);

describe('A very long message', () => {
  it('keeps its first 10,000 characters and its last 13,500, however many units a character takes', () => {
    for (const character of ['x', '🌱', 'é']) {
      const same = character.repeat(24_000);
      expect(asCollectedText(same)).toBe(same);
      const long = 'a' + character.repeat(23_999) + 'z';
      expect(asCollectedText(long)).toBe('a' + character.repeat(9_999) + GAP + character.repeat(13_499) + 'z');
    }
    // A pair of units that stands across the place where the text is cut stays a pair.
    for (const lead of ['', 'x', 'xy', 'xyz']) {
      const long = lead + '🌱'.repeat(30_000) + lead;
      const characters = Array.from(long);
      expect(asCollectedText(long)).toBe(characters.slice(0, 10_000).join('') + GAP + characters.slice(-13_500).join(''));
    }
  });

  it('comes whole when a person asks for it, and with its start and its end when it is far too long for that', () => {
    const whole = words(500_000);
    expect(asWholeText(whole)).toBe(whole);
    const longer = asWholeText(`${whole} Which one?`);
    expect([longer.length, longer.startsWith(words(249_000)), longer.includes(GAP), longer.endsWith(' Which one?')])
      .toEqual([500_000 + GAP.length, true, true, true]);
  });

  it('ends before the part that was left out, for whoever may not mix up the two sides of it', () => {
    const start = 'a' + words(9_999);
    expect(beforeCut(asCollectedText(start + words(20_000)))).toBe(start);
    expect(beforeCut('Hi Dana,\n...[truncated]...')).toBe('Hi Dana,');
    // Nothing stood before it.
    expect(beforeCut('...[truncated]...')).toBe('');
    expect(beforeCut('\n...[truncated]...\nthe end')).toBe('');
    for (const whole of ['', 'Hi Dana,', 'They wrote ...[truncated]... in the middle of a line.']) {
      expect([beforeCut(whole), isCut(whole)]).toEqual([null, false]);
    }
  });
});
