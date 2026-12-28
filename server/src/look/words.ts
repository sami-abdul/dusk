import { safeWords, withoutSecrets } from '../answers/question.js';
import { namesSecret } from '../asks/reading.js';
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

export const HIDDEN = '[redacted]';
/** "Your code is 482 913", "verification code: 482913", "482913 is your login code". "2026-12-30" is a day and no code. */
const CODE = String.raw`(?!20\d\d-\d\d-\d\d(?!\d))(?:[A-Z]{1,3}-)?\d(?:[\s-]?\d){3,7}`;
const CODE_NAME = '(?:(?:einmal|sicherheits|bestätigungs|zugangs|freigabe)-?)?codes?';
const CODE_AFTER = new RegExp(String.raw`(\b(?:${CODE_NAME}|passcode|pin|otp|2fa|tan)\b[^\n\d]{0,40}?)(?<![\d.,])${CODE}(?![\d.,]?\d)`, 'gi');
const CODE_BEFORE = new RegExp(String.raw`(?<![\d.,-])${CODE}(?![\d.,]?\d)(?=[^\n\d]{0,30}\b(?:${CODE_NAME}|passcode|pin|otp|tan)\b)`, 'gi');
const ANY_CODE = new RegExp(String.raw`(?<![\d.,])${CODE}(?![\d.,]?\d)`, 'g');
const ONLY_CODE = new RegExp(String.raw`^[^\p{L}\p{N}]*${CODE}[^\p{L}\p{N}]*$`, 'u');
const FIRST_CODE = new RegExp(String.raw`^([^\p{L}\p{N}]*)${CODE}(?![\d.,]?\d)`, 'u');
const ENDS_WITH_A_COLON = /:[\s*_]*$/;
/** Whether a text is nothing but a number that can be a code. */
export const isOnlyCode = (text: string): boolean => ONLY_CODE.test(text);
const NAMES_A_CODE = new RegExp(String.raw`\b(?:${CODE_NAME}|passcode|pin|otp|2fa|tan)\b`, 'i');
/**
 * A message without the codes that stand on another line than the words that name them. Under a subject that names one, that is each
 * number that can be a code. Else it is a line with nothing but such a number, up to three lines from the name.
 */
export function withoutCodes(text: string, subject: string | null = null): string {
  if (subject && NAMES_A_CODE.test(subject)) return text.replace(ANY_CODE, HIDDEN);
  const lines = text.split('\n');
  // "Your code for the shop:" says that the next line begins with it, whatever stands behind it.
  let isNamed = false;
  lines.forEach((line, at) => {
    if (!line.trim()) return;
    if (isNamed) lines[at] = line.replace(FIRST_CODE, `$1${HIDDEN}`);
    isNamed = ENDS_WITH_A_COLON.test(line) && NAMES_A_CODE.test(line);
  });
  const filled = lines.flatMap((line, at) => (line.trim() ? [at] : []));
  let place = -1;
  return lines.map((line) => {
    if (line.trim()) place += 1;
    if (!ONLY_CODE.test(line)) return line;
    return filled.slice(Math.max(0, place - 3), place + 4).some((near) => NAMES_A_CODE.test(lines[near])) ? HIDDEN : line;
  }).join('\n');
}
/** Whether a line speaks of a password, so that one can stand in it or below it. */
export const NAMES_A_SECRET = /passwor[dt]|passphrase|passcode|kennwort|\b(?:pin|otp|token|secret)\b/i;
/** What stands behind such a name in an address opens something for whoever has it. */
const KEY_IN_LINK = /([?&#](?:[\w-]{0,40}(?:token|key|secret|password|signature)|code|ticket|otp|pin|auth|sig)=)[^&#)\]>"']+/gi;

/** A PIN or a code, also in two parts. */
const DIGITS = /(?<!\d)\d(?:[\s-]?\d){3,7}(?!\d)/g;
/** Words without all that looks like an access, and without each number of four to eight digits. */
export const strictly = (text: string): string => withoutSecrets(text, true).replace(DIGITS, HIDDEN);

/** The person's words with each line that names a secret, and the next one with words, masked strictly. */
function byPerson(text: string): string {
  let isBelow = false;
  return text.split('\n').map((line) => {
    const hasWords = /[\p{L}\p{N}]/u.test(line) && !/^[>\s]*(?:```|~~~)\s*[\w-]*\s*$/.test(line);
    const names = hasWords && namesSecret(line);
    const isStrict = names || isBelow;
    if (hasWords) isBelow = names;
    return isStrict ? strictly(line) : line;
  }).join('\n');
}

/**
 * An entry as a plan may get it. The person's own words go as an earlier reply does in a reading: without each password, key and code
 * that is known as one, stricter near a word for one, and a single word not at all. The thread is stricter where nobody can say what the agent had asked. A
 * one-time code stays here whoever wrote it, and so does a password, also one in a link, in what the agent did not write.
 */
export function cleanOf(text: string, by: Writer): string {
  if (by === 'person' && !/\s/.test(text.trim())) return HIDDEN;
  const codeless = text.replace(CODE_AFTER, `$1${HIDDEN}`).replace(CODE_BEFORE, HIDDEN);
  if (by === 'agent') return codeless;
  const safe = codeless.replace(/https?:\/\/\S+/gi, (link) => link.replace(KEY_IN_LINK, `$1${HIDDEN}`));
  return by === 'person' ? withoutSecrets(byPerson(safe), false, true) : safe.split('\n').map((line) => (NAMES_A_SECRET.test(line) ? withoutSecrets(line, false) : line)).join('\n');
}

/**
 * Where a part of `size` letters begins that holds the most of these words, without the parts in `seen`. Undefined as long as the start
 * and the end were not seen and hold as many. Once they were seen and no other part holds one of the words, the first part that was not seen.
 */
export function partWith(text: string, words: readonly string[], size: number, seen: readonly (number | undefined)[] = []): number | undefined {
  const held = (from: number, until: number) => words.filter((word) => holdsWord(text.slice(from, until), word)).length;
  const startOf = (from: number) => {
    const line = text.lastIndexOf('\n', from) + 1;
    return from - line < size / 4 ? line : from;
  };
  let best: { from: number; count: number } | undefined;
  const least = seen.includes(undefined) ? 0 : Math.max(held(0, size), held(text.length - Math.floor(size / 2), text.length));
  for (let from = Math.floor(size / 2); from < text.length - size / 2; from += Math.floor(size / 2)) {
    const start = startOf(from);
    const count = seen.includes(start) ? 0 : held(start, start + size);
    if (count > (best?.count ?? least)) best = { from: start, count };
  }
  if (best || !seen.includes(undefined)) return best?.from;
  // Of the start six fifths of one `size` were shown, and of the end four fifths. This is the first place that nobody has seen.
  let next = Math.floor(size * 1.2);
  for (const start of seen.flatMap((one) => one ?? []).sort((a, b) => a - b)) if (start <= next) next = Math.max(next, start + size);
  return next < text.length - size * 0.8 ? startOf(next) : undefined;
}

/** Some words before and behind the first of `words` that an entry holds, on one line. Secrets go before the cut, since no part of one is known as such. */
export function wordsAround(text: string, words: readonly string[], by: Writer): string {
  const whole = safeWords(cleanOf(text, by)).replaceAll('[code]', HIDDEN);
  const at = Math.max(0, words.map((word) => placeOfWord(whole, word)).find((place) => place >= 0) ?? 0);
  const [from, until] = [Math.max(0, at - 90), at + 150];
  return `${from ? '...' : ''}${whole.slice(from, until)}${until < whole.length ? '...' : ''}`.replace(/\s+/g, ' ').trim();
}
