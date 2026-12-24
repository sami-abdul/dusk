import { cutText, readableText } from '../../long-texts.js';
import { wordsOf } from '../found/standing.js';

/** How long what is finished may be, and how to look at it. */
export const WHAT_CHARS = 120;
export const LOOK_CHARS = 200;
/** A shorter line only repeats that it is done, such as "All done!". */
const LEAST = 12;

const BREAK = /[\r\n\v\f\u0085\u2028\u2029]+/u;
const CODE = /^[^\S\n]*(`{3,}|~{3,})[^\n]*\n[^]*?(?:^[^\S\n]*\1|(?![^]))/gmu;
/** A table, a quote, a rule, and the lines by which an agent says how far it is. */
const NO_SENTENCE = /^(?:[|>]|<!--|([-*_])(?:\s*\1){2,}$|(?:\*\*)?(?:NEEDS YOU|DONE|RUNNING|FAILED)(?:\*\*)?$|(?:\*\*)?(?:Needs operator|Default)(?:\*\*)?:)/iu;
const ENTRY = /^(?:[-*+•]|\d{1,2}[.)])\s+(?:\[[ x]\]\s+)?/iu;
/** It stands over something else: a heading, a line that is bold as a whole and no sentence, or one that ends with a colon. */
const TITLE = /^#{1,6}\s|^\*\*[^*]+[^*.!?]\*\*$|:\**$/u;

/** A text in one line of at most so many characters. */
export function lineOf(text: string, most: number): string {
  const line = text.split(BREAK).join(' ').trim();
  // The first sentence says more than the first half of two.
  const first = line.length > most ? /^.+?[.!?](?=\s)/u.exec(line)?.[0] : undefined;
  return cutText(first && first.length >= LEAST && first.length <= most ? first : line, most);
}

/** What a report says in one line: its first sentence, or else the first entry of its first list. Null when it has neither. */
export function headOf(report: string): string | null {
  const lines = readableText(report).replace(CODE, '\n').split(BREAK).map((line) => line.trim()).filter((line) => line && !NO_SENTENCE.test(line));
  const said = (line: string) => lineOf(wordsOf(line), WHAT_CHARS);
  const sentence = lines.find((line) => !ENTRY.test(line) && !TITLE.test(line) && said(line).length >= LEAST);
  const entry = lines.find((line) => ENTRY.test(line))?.replace(ENTRY, '');
  return (sentence && said(sentence)) || (entry && said(entry)) || null;
}
