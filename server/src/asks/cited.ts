import { REPORTED } from '../collectors/plain-ask.js';
import { citedParts, plainWords, touches, wholeText, type Span } from './words.js';

/** Whose words stand where in a message: the writer's own, or those of somebody that the writer tells of. */

/** "Harbor Foods answered:", "The mail says:", "Her answer came in just now:". The words below are not the agent's. */
const SAID_BY_OTHERS = /^(?!i )[^:]{0,60}(?:\b(?:answered|answers|said|says|replied|sent (?:me|us|you|back))\b[^:,]{0,30}|(?:\b(?:his|her|their)|['\u2019]s) (?:\w+ ){0,2}(?:answer|reply|response|e-?mail|comment)\b[^:]{0,40}): $/;

/** Whether the last sentence of these words, which lead up to others, says that somebody else wrote those. */
export function isReported(leadsUp: string): boolean {
  // Nothing longer can match below.
  const last = plainWords(leadsUp.slice(-300)).split(/(?<=[.!?])\s+/).at(-1)!.toLowerCase().replace(/[:,]?$/, ': ');
  return REPORTED.test(last) || SAID_BY_OTHERS.test(last);
}

/** What stands in quotation marks on one line: 'Send Nora: "Hi Nora, ..."' */
const IN_QUOTES = /["\u201c\u201e\u00ab]([^"\u201c-\u201f\u00ab\u00bb\n]+)["\u201c\u201d\u00bb]/g;

/** What somebody else wrote: the paragraph, the quotation or the block of code below "Lena writes:", and what stands in quotation marks behind it. */
export function reportedParts(text: string): Span[] {
  const cited = new Set(citedParts(text).map(({ start }) => start));
  const parts: Span[] = [];
  let next = false;
  let inside: 'block' | 'paragraph' | null = null;
  let start = 0;
  for (const line of text.split('\n')) {
    const at = start;
    start += line.length + 1;
    const isCited = cited.has(at);
    if (!isCited && !line.trim()) {
      if (inside === 'paragraph') inside = null;
      continue;
    }
    if (next) inside = isCited ? 'block' : 'paragraph';
    next = false;
    if (inside && isCited === (inside === 'block')) {
      parts.push({ start: at, end: start });
      continue;
    }
    inside = null;
    if (isCited) continue;
    next = /:[*_]{0,4}$/.test(line.trimEnd()) && isReported(line);
    for (const { index, 0: { length } } of line.matchAll(IN_QUOTES)) {
      if (isReported(line.slice(0, index))) parts.push({ start: at + index, end: at + index + length });
    }
  }
  return parts;
}

/**
 * The text in these sentences of a message, without the words that hand it over. Null for what somebody else wrote. `isAsk`:
 * one of them asks the person to send it, so the text is what stands in quotation marks there, or it is not there.
 */
export function passage(text: string, sentences: readonly Span[], isAsk: boolean): string | null {
  const reported = reportedParts(text);
  if (sentences.some((one) => reported.some((part) => touches(part, one)))) return null;
  const cited = citedParts(text);
  // A quotation or a block of code among other sentences is the text, and the others speak of it.
  const inside = sentences.filter((one) => cited.some((part) => touches(part, one)));
  const [first, last] = inside.length && inside.length < sentences.length ? [inside[0], inside.at(-1)!] : [sentences[0], sentences.at(-1)!];
  const whole = wholeText(text.slice(first.start, last.end));
  const inQuotes = [...whole.matchAll(IN_QUOTES)].map(({ index, 0: all, 1: words }) => ({ before: whole.slice(0, index), words: words.trim(), after: whole.slice(index + all.length) }));
  const long = inQuotes.filter(({ words }) => words.split(/\s+/).length > 2);
  const [only] = long.length === 1 ? long : inQuotes.length === 1 ? inQuotes : [];
  if (isAsk) return only?.words ?? null;
  const isSentence = only && /[.!?\u2026]$/.test(only.words) && only.words.split(/\s+/).length > 3;
  const isHandedOver = only && only.before.trim() && !whole.includes('\n') &&
    ((/:\s*$/.test(only.before) && /^[.)]?$/.test(only.after)) || (inQuotes.length === 1 && isSentence));
  return isHandedOver ? only.words : whole;
}

/** The first words in marks of a sentence: 'Reply "filed" here.' */
const IN_MARKS = /["\u201c\u201e\u00ab`]([^"\u201c-\u201f\u00ab\u00bb`\n]{1,60})["\u201c\u201d\u00bb`]|(?<![\p{L}\p{N}])['\u2018]([^'\u2018\u2019\n]{1,60})['\u2019](?![\p{L}\p{N}])/u;
export const wordInMarks = (sentence: string): string => {
  const [, double, single] = IN_MARKS.exec(sentence) ?? [];
  return double ?? single ?? '';
};
