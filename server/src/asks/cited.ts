import { REPORTED } from '../collectors/plain-ask.js';
import { citedParts, plainWords, touches, wholeText, type Span } from './words.js';

/** Whose words stand where in a message: the writer's own, or those of somebody that the writer tells of. */

/**
 * "Harbor Foods answered:", "The mail says:", "Her answer came in just now:". The words below are not the agent's. Those below
 * "Here's the reply to Nora's mail:" are.
 */
const SAID_BY_OTHERS = new RegExp('^(?!i )[^:]{0,60}(?:\\b(?:answered|answers|said|says|replied|sent (?:me|us|you|back))\\b[^:,]{0,30}'
  + '|(?:(?<!\\b(?:to|for|on|about) )\\b(?:his|her|their)|(?<!\\b(?:here|there|that|it|let|what|today|tomorrow|yesterday)|\\b(?:to|for|on|about) (?:[^\\s:]+ ){0,2}[^\\s:]+)[\'\u2019]s)'
  + ' (?:\\w+ ){0,2}(?:answer|reply|response|e-?mail|comment)\\b[^:]{0,40}): $');

/** Whether the last sentence of these words, which lead up to others, says that somebody else wrote those. */
function isReported(leadsUp: string): boolean {
  // Nothing longer can match below.
  const last = plainWords(leadsUp.slice(-300)).split(/(?<=[.!?])\s+/).at(-1)!.toLowerCase().replace(/[:,]?$/, ': ');
  return REPORTED.test(last) || SAID_BY_OTHERS.test(last);
}

/** What stands in quotation marks on one line: 'Send Nora: "Hi Nora, ..."' */
const IN_QUOTES = /["\u201c\u201e\u00ab]([^"\u201c-\u201f\u00ab\u00bb\n]+)["\u201c\u201d\u00bb]/g;
/** The quotations right before another one: 'reply "go" or "wait"' */
const QUOTED_BEFORE = /(?:["\u201c\u201e\u00ab][^"\u201c-\u201f\u00ab\u00bb]*["\u201c\u201d\u00bb][\s,/]*(?:(?:or|and)\s+)?)+$/i;
const INSTRUCTS = /\b(?:reply|answer|respond|say|write|type|send|enter|press|choose|pick|use)(?: (?:with|me|back|here|just|only|either))*$/;

/** Whether the words before a quotation on the same line say that it is somebody else's. In 'Nora asked again, so reply "go"' they do not. */
function isTheirQuotation(before: string): boolean {
  const clause = plainWords(before.replace(QUOTED_BEFORE, '')).replace(/[\s:,]+$/, '').split(/[,;] /).at(-1)!.toLowerCase();
  // "Nora, who is away, said"
  return !INSTRUCTS.test(clause) && isReported(/^(?:said|says|wrote|writes|asked|asks|replied|answered)\b/.test(clause) ? `they ${clause}` : clause);
}

/** Where the agent surely speaks again: the lines that end a message, a heading, or a line across. */
const OWN_AGAIN = /^\s*(?:#{1,6}\s|[-*_]{3,}\s*$|[*_\s]*(?:(?:NEEDS YOU|DONE|RUNNING|FAILED)[*_:.\s]*$|(?:needs operator|needs you|default)\s*[*_]*:))/i;

/**
 * What somebody else wrote: the paragraph, the quotation or the block of code below "Lena writes:", and what stands in
 * quotation marks behind it. A mail without marks can go on below its first paragraph. That is `doubtful`, up to where the
 * agent surely speaks again.
 */
export function theirParts(text: string): { reported: Span[]; doubtful: Span[] } {
  const cited = new Set(citedParts(text).map(({ start }) => start));
  const reported: Span[] = [];
  const doubtful: Span[] = [];
  let next = false;
  let inside: 'block' | 'paragraph' | 'doubt' | null = null;
  let start = 0;
  for (const line of text.split('\n')) {
    const at = start;
    start += line.length + 1;
    const isCited = cited.has(at);
    if (!isCited && !line.trim()) {
      if (inside === 'paragraph') inside = 'doubt';
      continue;
    }
    if (next) inside = isCited ? 'block' : 'paragraph';
    next = false;
    if ((inside === 'block' && isCited) || (inside === 'paragraph' && !isCited)) {
      reported.push({ start: at, end: start });
      continue;
    }
    if (inside !== 'doubt' || OWN_AGAIN.test(line)) inside = inside === 'paragraph' ? 'doubt' : null;
    if (inside === 'doubt') doubtful.push({ start: at, end: start });
    if (isCited) continue;
    next = /:[*_]{0,4}$/.test(line.trimEnd()) && isReported(line);
    for (const { index, 0: { length } } of line.matchAll(IN_QUOTES)) {
      if (isTheirQuotation(line.slice(0, index))) reported.push({ start: at + index, end: at + index + length });
    }
  }
  return { reported, doubtful };
}

const GREETS = /^(?:hi|hello|hey|dear|good (?:morning|afternoon|evening)|hallo|liebe[rs]?|guten (?:morgen|tag|abend)|bonjour|salut|hola|ciao|merhaba|salam)(?![\p{L}\p{N}])/iu;

/**
 * The text in these sentences of a message, without the words that hand it over. Null for what somebody else wrote, and where
 * nobody can say which part of a line is the text. `isAsk`: one of them asks the person to send it, so the text is what stands
 * in quotation marks there, or it is not there.
 */
export function passage(text: string, sentences: readonly Span[], isAsk: boolean): string | null {
  const { reported, doubtful } = theirParts(text);
  if (sentences.some((one) => [...reported, ...doubtful].some((part) => touches(part, one)))) return null;
  const cited = citedParts(text);
  // A quotation line by line or a block of code is the text itself, and other sentences beside it speak of it.
  const inside = sentences.filter((one) => cited.some((part) => touches(part, one)));
  if (inside.length) return wholeText(text.slice(inside[0].start, inside.at(-1)!.end));
  const [first, last] = [sentences[0], sentences.at(-1)!];
  const whole = wholeText(text.slice(first.start, last.end));
  const inQuotes = [...whole.matchAll(IN_QUOTES)].map(({ index, 0: all, 1: words }) => ({ before: whole.slice(0, index).trim(), words: words.trim(), after: whole.slice(index + all.length) }));
  const long = inQuotes.filter(({ words }) => words.split(/\s+/).length > 2);
  const [only] = long.length === 1 ? long : inQuotes.length === 1 ? inQuotes : [];
  if (isAsk) return only?.words ?? null;
  if (!only?.before || whole.includes('\n') || GREETS.test(whole)) return whole;
  if (GREETS.test(only.words)) return only.words;
  // Below "Here is the text:" stands the text itself, and "Text for Nora:" only leads up to it.
  const isAnnounced = /:[*_]*\s*$/.test(text.slice(0, first.start));
  if (/:$/.test(only.before) && /^[.)]?$/.test(only.after)) return !isAnnounced || only.before.split(/\s+/).length < 5 ? only.words : null;
  const isSentence = /[.!?\u2026]$/.test(only.words) && only.words.split(/\s+/).length > 3;
  return isAnnounced || inQuotes.length > 1 || !isSentence ? whole : null;
}

const IN_MARKS = /["\u201c\u201e\u00ab`]([^"\u201c-\u201f\u00ab\u00bb`\n]{1,60})["\u201c\u201d\u00bb`]|(?<![\p{L}\p{N}])['\u2018]([^'\u2018\u2019\n]{1,60})['\u2019](?![\p{L}\p{N}])/gu;
const WANTS_TO_HEAR = /\b(?:reply|answer|respond|say|write|tell me|send me|text me)\b[^"\u201c-\u201f\u00ab\u00bb`.!?]{0,20}$/i;
const TO_USE = /\b(?:press|click|tap|open|choose|select|pick|run|enter|call|called|named|use)\b[^"\u201c-\u201f\u00ab\u00bb`.!?]{0,20}$/i;

/** The word in marks that a sentence wants to hear: "ready" in 'Run `sign-in` and reply "ready".' Null where it is not clear which one that is. */
export function wordToHear(sentence: string): string | null {
  const marked = [...sentence.matchAll(IN_MARKS)].map(({ index, 1: double, 2: single }) => ({ word: double ?? single, before: sentence.slice(0, index) }));
  const wanted = marked.filter(({ before }) => WANTS_TO_HEAR.test(before));
  const [one, ...more] = wanted.length ? wanted : marked.filter(({ before }) => !TO_USE.test(before));
  return one && !more.length ? one.word : null;
}
