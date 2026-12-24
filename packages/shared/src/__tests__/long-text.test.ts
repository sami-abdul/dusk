import { describe, expect, it } from 'vitest';
import { asCollectedText, isWholeOf } from '../long-text.js';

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
});

describe('The whole of a message that is shown cut', () => {
  const long = `Which one?\n${words(30_000)}\nThe first.`;

  it('has the start and the end that are shown', () => {
    expect(isWholeOf(long, asCollectedText(long))).toBe(true);
    // The spaces around a message are not shown.
    expect(isWholeOf(`\n${long}  `, asCollectedText(long))).toBe(true);
    expect(isWholeOf('Which one?', ' Which one?\n')).toBe(true);
  });

  it('is not another message', () => {
    for (const other of [long.replace('Which', 'What'), long.replace('first', 'second'), `${long} Or the last.`, 'Which one?', '']) {
      expect(isWholeOf(other, asCollectedText(long))).toBe(false);
    }
    expect(isWholeOf('Which one? The first.', 'Which one?')).toBe(false);
  });

  it('is known also when the message itself has the words that stand for a cut', () => {
    const quotes = `${words(5_000)}${GAP}${words(30_000)}${GAP}The end.`;
    expect(isWholeOf(quotes, asCollectedText(quotes))).toBe(true);
    expect(isWholeOf(`${quotes} More.`, asCollectedText(quotes))).toBe(false);
    const short = `One${GAP}two`;
    expect(isWholeOf(short, short)).toBe(true);
  });
});
