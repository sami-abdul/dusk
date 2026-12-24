import { asCollectedText } from '@dusk/shared/long-text';
import { plainWords } from '@dusk/shared/markdown';

/**
 * What somebody else wrote can be hard for a program and say nothing more to a person: several
 * megabytes, thousands of blanks in a row, a word without an end. A rule that looks for a question, a
 * name or a time tries such a run again from each of its places, so its time grows with the square of
 * the run, and the server does nothing else meanwhile. Texts from outside are shortened here before a
 * rule reads them.
 */

/** More blanks than this in a row are shortened. */
const MAX_BLANKS = 200;
/** A word with more characters than this is cut. The longest link that Dusk hands out has as many. */
const MAX_WORD = 8_192;

const BLANK = /\s/;
// Chinese and Japanese put no blanks between words, so their full stops and commas end a word here.
const IN_WORD = /[^\s\u2026\u3001\u3002\uff01\uff0c\uff1a\uff1b\uff1f]/;
/** A run of at least this many. It begins only where the run does, so it goes over each run once. */
const longRun = ({ source }: RegExp, least: number) => new RegExp(`(?<!${source})${source}{${least},}`, 'g');
const LONG_BLANKS = longRun(BLANK, MAX_BLANKS + 1);
const LONG_WORD = longRun(IN_WORD, MAX_WORD);
const LINE_BREAK = /\r\n|[\n\r\u2028\u2029]/;

/** The start of a text, with a mark that something is missing. Never half of a character. */
export const cutText = (text: string, max: number): string =>
  text.length <= max ? text : `${text.slice(0, max - 1).replace(/[\ud800-\udbff]$/, '')}\u2026`;

/** What a text says in one line of at most `max` characters, without its marks. Only the start of a longer one is read. */
export const lineOf = (text: string, max: number): string => cutText(plainWords(cutText(text, 2_000)), max);

/** The title of a thread. It is long enough for the words by which a thread is kept out of the inbox. */
export const shortTitle = (title: string): string => cutText(title, 1_000);

/** Where a line ended, one still does, and the line after it keeps its indent. */
function fewerBlanks(blanks: string): string {
  // Three line ends at most are kept, so no more are looked for: there can be a million.
  const ends = blanks.split(LINE_BREAK, 4).length - 1;
  if (ends === 0) return blanks.slice(0, MAX_BLANKS);
  // JSON may hold U+2028 inside a string, and no line feed.
  const lineBreak = /[\n\r]/.test(blanks) ? '\n' : '\u2028';
  const lastLine = Math.max(...['\n', '\r', '\u2028', '\u2029'].map((end) => blanks.lastIndexOf(end))) + 1;
  return lineBreak.repeat(ends) + blanks.slice(lastLine, lastLine + MAX_BLANKS / 2);
}

/**
 * Whether so many characters of one kind follow each other. A run that long covers one of every `least`
 * places, so an ordinary text is not gone through.
 */
function hasRun(text: string, least: number, kind: RegExp): boolean {
  for (let at = least - 1; at < text.length; at += least) {
    let from = at;
    while (at - from < least && kind.test(text.charAt(from))) from--;
    let to = at;
    while (to > from && to - from <= least && kind.test(text.charAt(to))) to++;
    if (to - from > least) return true;
  }
  return false;
}

/** The text with its longest runs of blanks shortened. */
export const withoutLongBlanks = (text: string): string =>
  hasRun(text, MAX_BLANKS + 1, BLANK) ? text.replace(LONG_BLANKS, fewerBlanks) : text;

/** The text with its longest runs of blanks shortened and its longest words cut. */
export function withoutLongRuns(text: string): string {
  const fewer = withoutLongBlanks(text);
  return hasRun(fewer, MAX_WORD, IN_WORD) ? fewer.replace(LONG_WORD, (word) => cutText(word, MAX_WORD)) : fewer;
}

/** A text from outside as the rules read it. Doing it twice changes nothing more. */
export const readableText = (text: string): string => withoutLongRuns(asCollectedText(text));

/** More than a hundred open questions of one thread have together, each with its whole message. */
const MAX_KEPT_CHARS = 4_000_000;
/** Texts are compared in one go, so soon after it nothing of them is needed. */
const KEPT_MS = 1_000;

/**
 * Remembers for a moment what a rule found in a text. Where each open question is compared with each
 * other one, or with each sentence that came after it, the rule meets the same texts again for each pair.
 */
export function keeping<T>(read: (text: string) => T): (text: string) => T {
  const kept = new Map<string, T>();
  let chars = 0;
  let timer: NodeJS.Timeout | undefined;
  const forget = () => {
    kept.clear();
    chars = 0;
  };
  return (text) => {
    const known = kept.get(text);
    if (known !== undefined) return known;
    const found = read(text);
    // A short text takes some room as well.
    const size = text.length + 100;
    if (chars + size > MAX_KEPT_CHARS) forget();
    kept.set(text, found);
    chars += size;
    timer ??= setTimeout(() => {
      timer = undefined;
      forget();
    }, KEPT_MS).unref();
    return found;
  };
}
