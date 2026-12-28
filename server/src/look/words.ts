import { safeWords, withoutSecrets } from '../answers/question.js';
import type { Writer } from './places.js';

/** Words that say nothing about what is looked for. A search goes by them only when it has no others. */
const SMALL = new Set(('a an and are as at be by can do does for from has have her him his how i in is it its me my need needs not of on or our please she so that the their them ' +
  'then there they this to today tomorrow up us was we were what when which who whom will with you your about all ask asks asked both send sent give text texts message messages ' +
  'question questions answer answers tell copy write link file ticket tickets').split(' '));

/** The words to search for, each once. Those that say nothing are left out as long as there are others. */
export function searchWords(find: string): string[] {
  const all = [...new Set((find.toLowerCase().normalize('NFC').match(/#?[\p{L}\p{N}][\p{L}\p{N}\p{M}._/-]*/gu) ?? []).map((word) => word.replace(/['._/-]+$/, '')))].filter((word) => word.length > 1);
  const real = all.filter((word) => !SMALL.has(word));
  return (real.length ? real : all).slice(0, 12);
}

const isPart = (letter: string | undefined) => letter !== undefined && /[\p{L}\p{N}]/u.test(letter);
/**
 * Where a word stands in a text, or -1. "WEB-63" is not in "WEB-630", and neither is "kim" in "skimmed". A longer word also
 * counts at the start of another one, such as "contract" in "contracts".
 */
export function placeOfWord(text: string, word: string): number {
  const low = text.toLowerCase();
  // Some letters have another length in lower case. Then nobody can say which place it is.
  const all = low.length === text.length ? low : text;
  const isExact = /\d/.test(word) || word.length < 5;
  for (let at = all.indexOf(word); at >= 0; at = all.indexOf(word, at + 1)) {
    if (!isPart(all[at - 1]) && !(isExact && isPart(all[at + word.length]))) return at;
  }
  return -1;
}
export const holdsWord = (text: string, word: string): boolean => placeOfWord(text, word) >= 0;

/** SQLite makes only A to Z small, so a word with another letter is looked for in each form that a sentence can have. */
export const formsOf = (word: string): string[] => {
  const ascii = (words: string) => words.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
  return [...new Set([word, ascii(word[0].toUpperCase() + word.slice(1)), ascii(word.toUpperCase())])];
};

/** "Your code is 482 913", "verification code: 482913", "482913 is your login code". "2026-12-30" is a day and no code. */
const CODE = String.raw`(?!20\d\d-\d\d-\d\d(?!\d))(?:[A-Z]{1,3}-)?\d(?:[\s-]?\d){3,7}`;
const CODE_AFTER = new RegExp(String.raw`(\b(?:codes?|passcode|pin|otp|2fa|tan)\b[^\n\d]{0,40}?)(?<![\d.,])${CODE}(?![\d.,]?\d)`, 'gi');
const CODE_BEFORE = new RegExp(String.raw`(?<![\d.,-])${CODE}(?![\d.,]?\d)(?=[^\n\d]{0,30}\b(?:code|passcode|pin|otp|tan)\b)`, 'gi');
/** Whether a line speaks of a password, so that one can stand in it or below it. */
export const NAMES_A_SECRET = /passwor[dt]|passphrase|passcode|kennwort|\b(?:pin|otp|token|secret)\b/i;
const HIDDEN = '[redacted]';

/**
 * An entry as a plan may get it. Of the person's own words each password, key and code stays here, as in every reading. A
 * one-time code stays here whoever wrote it, and so does a password in what somebody else wrote.
 */
export function cleanOf(text: string, by: Writer): string {
  if (by === 'person') return withoutSecrets(text, true);
  const safe = text.replace(CODE_AFTER, `$1${HIDDEN}`).replace(CODE_BEFORE, HIDDEN);
  return by === 'agent' ? safe : safe.split('\n').map((line) => (NAMES_A_SECRET.test(line) ? withoutSecrets(line, false) : line)).join('\n');
}

/**
 * Where a part of `size` letters begins that holds the most of these words, without the parts in `seen`. Undefined as long as the start
 * and the end were not seen and hold as many.
 */
export function partWith(text: string, words: readonly string[], size: number, seen: readonly (number | undefined)[] = []): number | undefined {
  const held = (from: number, until: number) => words.filter((word) => holdsWord(text.slice(from, until), word)).length;
  let best: { from: number; count: number } | undefined;
  const least = seen.includes(undefined) ? 0 : Math.max(held(0, size), held(text.length - Math.floor(size / 2), text.length));
  for (let from = Math.floor(size / 2); from < text.length - size / 2; from += Math.floor(size / 2)) {
    const line = text.lastIndexOf('\n', from) + 1;
    const start = from - line < size / 4 ? line : from;
    const count = seen.includes(start) ? 0 : held(start, start + size);
    if (count > (best?.count ?? least)) best = { from: start, count };
  }
  return best?.from;
}

/** Some words before and behind the first of `words` that an entry holds, on one line. Secrets go before the cut, since no part of one is known as such. */
export function wordsAround(text: string, words: readonly string[], by: Writer): string {
  const whole = safeWords(cleanOf(text, by)).replaceAll('[code]', HIDDEN);
  const at = Math.max(0, words.map((word) => placeOfWord(whole, word)).find((place) => place >= 0) ?? 0);
  const [from, until] = [Math.max(0, at - 90), at + 150];
  return `${from ? '...' : ''}${whole.slice(from, until)}${until < whole.length ? '...' : ''}`.replace(/\s+/g, ' ').trim();
}
