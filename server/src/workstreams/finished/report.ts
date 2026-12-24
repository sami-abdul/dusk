import { cutText, readableText } from '../../long-texts.js';
import { pageOf } from '../../t3-host/types.js';
import { wordsOf } from '../found/standing.js';

/** How long what is finished may be, and how to look at it. */
export const WHAT_CHARS = 120;
export const LOOK_CHARS = 200;
/** A longer address, such as one with a long token in it, opens from the report alone. */
export const URL_CHARS = 2_000;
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

/** What somebody else said. */
const QUOTE = /^[^\S\n]*>.*$/gmu;
const IN_CODE = /`[^`\n]*`/gu;
/** Where a link of Markdown leads, also to a place with blanks or brackets in it, or an address that stands by itself. No quote or dash of the sentence is a part of it. */
const PLACE = /\]\(\s*(?:<([^<>\n]+)>|((?:[^\s()<>]|\([^\s()]*\))+))|\bhttps?:\/\/(?:[^\s<>()[\]{}"'`*|\\\u2013\u2014\u2026\u2018-\u201f\u2039\u203a«»]|\([^\s<>()]*\))+/giu;
/** What ends the sentence and not the address. */
const AFTER = /(?<![.,;:!?_~])[.,;:!?_~]+$/u;
const FILE = /^(?!#|(?!file:)[a-z][a-z\d+.-]+:)[^]*[/\\.]/iu;
/** An agent that only shows where something stands links the page or the file with its line. */
const LINE = /#L\d/u;
const FILE_LINE = /:\d+(?:[-:]\d+)*$/u;
/** It leads somewhere only on the computer that the agent runs on. */
const NEAR = /^https?:\/\/(?:(?:[^/?#]*\.)?localhost|127(?:\.\d+){3}|0\.0\.0\.0|\[::1?\])(?=[:/?#]|$)/iu;

/**
 * Whether a report names something to look at: a page, or a file that it links or shows as a whole. `url` is the page that
 * opens anywhere, when it names just one.
 */
export function namedIn(report: string): { isThere: boolean; url: string | null } {
  const text = readableText(report).replace(CODE, '\n').replace(QUOTE, '').replace(IN_CODE, (code) => code.replaceAll('](', '] ('));
  const places = [...text.matchAll(PLACE)].map(([all, inside, plain]) => inside ?? plain ?? all.replace(AFTER, '')).filter((place) => !LINE.test(place));
  const pages = [...new Set(places.flatMap((place) => pageOf(place) ?? []))];
  const open = pages.filter((page) => !NEAR.test(page));
  return { isThere: pages.length > 0 || places.some((place) => FILE.test(place) && !FILE_LINE.test(place)), url: open.length === 1 ? open[0] : null };
}
