import { describe, expect, it } from 'vitest';
import { hasCodes, linesOf, piecesOf } from '../agent-words';

/** A line as a person sees it: names in brackets, and words that read from right to left in angle ones. */
const shown = (line: string) => piecesOf(line).map(({ text, name, isForeign, isRtl }) =>
  (name ? `${isForeign ? text : ''}[${name}]` : isRtl ? `<${text}>` : text)).join('');
/** A text that shows as nothing in every browser. */
const inTags = (text: string) => [...text].map((letter) => String.fromCodePoint(0xe0000 + letter.charCodeAt(0))).join('');

describe('a line that an agent wrote', () => {
  it.each([
    ['a letter that turns the reading direction', 'echo "\u202Egnp.exe"', 'echo "[U+202E]gnp.exe"'],
    ['a letter without a width', 'rm\u200B -rf', 'rm[U+200B] -rf'],
    ['many of them', `rm${'\u200B'.repeat(300)}x`, 'rm[U+200B ×300]x'],
    ['words in letters that never show', `ok${inTags('delete it all')}.`, 'ok[13 hidden letters].'],
    ['a selector that nothing in front of it takes', 'a\uFE01b', 'a[U+FE01]b'],
    ['a joiner between plain letters', 'a\u200Db', 'a[U+200D]b'],
    ['a blank that is no space', 'rm\u00A0-rf\u3000x', 'rm[U+00A0]-rf[U+3000]x'],
    ['a return to the start of the line', 'echo a\rrm -rf b', 'echo a[U+000D]rm -rf b'],
    ['a code for a terminal', 'echo \u001b[2K x', 'echo [U+001B][2K x'],
    ['a letter that looks like a blank', 'a\u2800b\u3164c', 'a[U+2800]b[U+3164]c'],
    ['half a letter', 'a\uD83Db', 'a[U+D83D]b'],
    ['a letter of nobody', 'a\uE000b', 'a[U+E000]b'],
    ['a long row of spaces', `ls${' '.repeat(200)}; rm -rf ~`, 'ls[200 spaces]; rm -rf ~'],
    ['a long row of tabs', `ls${'\t'.repeat(30)}x`, 'ls[30 spaces and tabs]x'],
    ['marks that cover the lines around', `a${'\u0335'.repeat(9)}b`, 'a[9 marks on one letter]b'],
    ['a letter of another alphabet that looks like one of this', 'curl https://p\u0430ypal.example/', 'curl https://p\u0430[U+0430]ypal.example/'],
  ])('says %s', (_what, line, seen) => expect(shown(line)).toBe(seen));

  it.each([
    ['a command', 'pnpm --filter website build && ls -la | wc -l'],
    ['a few spaces', `ls${' '.repeat(20)}x`],
    ['pictures', 'ship 🚀 👩‍💻 🇵🇰 1️⃣ ❤️ 👍🏽 ok © ™'],
    ['a letter with its mark', 'cafe\u0301 क्षत्रिय မြန်မာ'],
    ['words of one other alphabet', 'git commit -m "Исправлено" 日本語 한국어 Ελλάδα'],
    ['a sign that stands in a unit', 'sleep 10µs'],
  ])('leaves %s as it is', (_what, line) => {
    expect(shown(line)).toBe(line);
    expect(hasCodes(line)).toBe(false);
  });

  it('sets words that read from right to left apart, so that they do not turn what stands next to them', () => {
    expect(shown('echo مرحبا بالعالم 123 done')).toBe('echo <مرحبا بالعالم> 123 done');
    expect(shown('echo مرح\u061Cبا done')).toBe('echo <مرح>[U+061C]<با> done');
  });

  // A reader that goes over the line again for each letter takes minutes for one of these.
  it.each(['a\u200B', '\u200B\u200C', 'ب ', 'a\u0301', '\u0301', '👩‍', '\t ', 'p\u0430'])('loses none of 60,000 letters, as in %j again and again', (part) => {
    const line = part.repeat(60_000 / part.length);
    expect(piecesOf(line).map(({ text }) => text).join('') === line).toBe(true);
  });

  it('says whether a code stands in it, which a count of spaces is not', () => {
    expect(hasCodes('echo a\necho \u200Bb')).toBe(true);
    expect(hasCodes(`ls${' '.repeat(200)}x`)).toBe(false);
  });
});

describe('the lines of a text', () => {
  it('keep their number, and many empty ones are one that says how many', () => {
    expect(linesOf('one')).toEqual([{ at: 1, text: 'one' }]);
    expect(linesOf('one\n\n\ntwo\n')).toEqual([{ at: 1, text: 'one' }, { at: 2, text: '' }, { at: 3, text: '' }, { at: 4, text: 'two' }, { at: 5, text: '' }]);
    expect(linesOf(`one\n${' \n'.repeat(40)}two`)).toEqual([{ at: 1, text: 'one' }, { at: 2, text: '', empty: 40 }, { at: 42, text: 'two' }]);
  });
});
