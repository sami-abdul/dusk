import { REPORTED } from '../collectors/plain-ask.js';
import { citedParts, loose, plainWords, touches, wholeText, type Span } from './words.js';

/**
 * Whose words stand where in a message: the writer's own, or those of somebody that the writer tells of. Where nobody can say,
 * they are not the writer's: then a card asks the agent for a text, instead of showing one that somebody else wrote.
 */

/** "The reply to Lena's mail:" leads up to the writer's own words. */
const OWN_ABOUT = String.raw`\b(?:reply|answer|response|text|message|draft|comment|note)s? (?:to|for|on|about) `;
/** "Harbor Foods answered:", "The mail says:", "Her answer came in just now:". The words below are not the agent's. */
const SAID_BY_OTHERS = new RegExp(
  String.raw`^(?!i )[^:]{0,60}(?:\b(?:answered|answers|said|says|replied|sent (?:me|us|you|back))\b[^:,]{0,30}`
  + String.raw`|(?:(?<!${OWN_ABOUT})\b(?:his|her|their)|(?<!\b(?:here|there|that|it|let|what)|${OWN_ABOUT}(?:[^\s:,]+ ){0,2}[^\s:,]+)['\u2019]s)`
  + String.raw` (?:\w+ ){0,2}(?:answer|reply|response|e-?mail|comment)\b[^:]{0,40}): $`,
);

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
/** 'Nora asked again today, so reply "go"' */
const INSTRUCTS = /[,;] (?:and )?(?:so|then|therefore),? (?:please |just )?(?:reply|answer|respond|say|write|type|send)\b[^,;:]{0,30}$/;

/** Whether the words before a quotation on the same line say that it is somebody else's. */
function isTheirQuotation(before: string): boolean {
  const words = plainWords(before.replace(QUOTED_BEFORE, '')).toLowerCase().replace(/[\s:,]+$/, '');
  return !INSTRUCTS.test(words) && isReported(words);
}

const STATE = /^[*_\s]*(?:NEEDS YOU|DONE|RUNNING|FAILED)[*_:.\s]*$/;
const NEEDS = /^[*_\s]*needs operator\s*[*_]*:/i;
/** The place of the line "Needs operator:" in the block that ends a message, where the agent surely speaks. */
function closingAt(lines: readonly { at: number; line: string }[]): number {
  const state = lines.findLastIndex(({ line }) => STATE.test(line));
  const needs = ({ line }: { line: string }) => NEEDS.test(line);
  return (state < 0 ? lines.findLast(needs) : lines.slice(state).find(needs))?.at ?? Infinity;
}

/**
 * What somebody else wrote: the paragraph, the quotation or the block of code below "Lena writes:", and what stands in
 * quotation marks behind it. A mail without marks can go on below its first paragraph, so all up to the block that ends the
 * message is `doubtful` then.
 */
export function theirParts(text: string): { reported: Span[]; doubtful: Span[] } {
  const cited = new Set(citedParts(text).map(({ start }) => start));
  const reported: Span[] = [];
  const doubtful: Span[] = [];
  let next = false;
  let inside: 'block' | 'paragraph' | null = null;
  let inDoubt = false;
  let end = 0;
  const lines = text.split('\n').map((line) => {
    const at = end;
    end += line.length + 1;
    return { at, line };
  });
  const closing = closingAt(lines.filter(({ at }) => !cited.has(at)));
  for (const { at, line } of lines) {
    const span = { start: at, end: at + line.length + 1 };
    const isCited = cited.has(at);
    if (at === closing) [inDoubt, inside, next] = [false, null, false];
    if (!isCited && !line.trim()) {
      if (inside === 'paragraph') inside = null;
      continue;
    }
    if (next) inside = isCited ? 'block' : 'paragraph';
    next = false;
    if (inside && isCited === (inside === 'block')) {
      reported.push(span);
      if (inside === 'paragraph') inDoubt = true;
      continue;
    }
    inside = null;
    if (inDoubt) doubtful.push(span);
    if (isCited) continue;
    next = /:[*_]{0,4}$/.test(line.trimEnd()) && isReported(line);
    for (const { index, 0: { length } } of line.matchAll(IN_QUOTES)) {
      if (isTheirQuotation(line.slice(0, index))) reported.push({ start: at + index, end: at + index + length });
    }
  }
  return { reported, doubtful };
}

const HELLO = String.raw`(?:hi|hello|hey|dear|good (?:morning|afternoon|evening)|hallo|liebe[rs]?|guten (?:morgen|tag|abend)|bonjour|salut|hola|ciao|merhaba|salam)`;
const GREETING = new RegExp(String.raw`^${HELLO}[\s,]+`);
/** Whether these words greet the one who gets them. "Hi, here is the text for Nora" greets the person. */
function greets(words: string, name: string): boolean {
  const { text } = loose(words);
  const [greeting] = GREETING.exec(text) ?? [];
  const [first] = loose(name).text.split(' ');
  return Boolean(greeting && first) && new RegExp(String.raw`^[^\p{L}\p{N}]*(\p{L}[\p{L}\p{N}\p{M}'-]*)`, 'u').exec(text.slice(greeting!.length))?.[1] === first;
}

const GREETS = new RegExp(String.raw`(?:^[^\p{L}\n]*|[:"'\u201c\u201e\u00ab\u2018][ \t]*)${HELLO}([ \t,*_]+)(\p{L}[\p{L}\p{M}'\u2019-]*)(?=[ \t]*(.?))`, 'gimu');
const NOBODY = /^(?:all|alle|both|team|everyone|everybody|there|again|folks|guys|zusammen|grüße|grüsse)$/i;
/** The first names that a text greets, and where. "Hi, here is the text for Nora" greets nobody by name, and "Hi all" neither. In small letters only "hi nora," does. */
export function greeted(text: string): { name: string; at: number }[] {
  return [...text.matchAll(GREETS)].flatMap(({ index, 1: gap, 2: name, 3: next }) =>
    ((/^\p{Lu}/u.test(name) || (!gap.includes(',') && /^,?$/.test(next))) && !NOBODY.test(name) ? [{ name: name.toLowerCase(), at: index }] : []));
}

/** The head of a mail in two of its lines. One of them says from whom or when it came: "To" and "Subject" alone also stand above a draft. */
const [MARKS, CAME, HEAD] = ['[>*_ \\t]*', '(?:from|von|date|datum|sent|gesendet)[*_]*:', '(?:from|von|date|datum|sent|gesendet|to|an|cc|subject|betreff)[*_]*:'];
const PASSED_ON = new RegExp(String.raw`^${MARKS}(?:-*[ \t]*(?:forwarded message|weitergeleitete nachricht)\b|${CAME}.*\n${MARKS}${HEAD}|${HEAD}.*\n${MARKS}${CAME})`, 'im');
const BY_ANOTHER_AGENT = /^\[T3 Code: [^\]\n]*\bnot the user\.?\]/im;
/** The words of somebody else below the head of a mail that was passed on, down to the closing lines, and those below T3's line about another agent. */
export function passedOn(text: string): Span[] {
  const cited = new Set(citedParts(text).map(({ start }) => start));
  const mail = PASSED_ON.exec(text)?.index;
  const agent = BY_ANOTHER_AGENT.exec(text)?.index;
  const lines = [...text.matchAll(/^.*$/gm)].map(({ index: at, 0: line }) => ({ at, line })).filter(({ at }) => at > (mail ?? 0) && !cited.has(at));
  return [...(mail === undefined ? [] : [{ start: mail, end: Math.min(closingAt(lines), text.length) }]), ...(agent === undefined ? [] : [{ start: agent, end: text.length }])];
}

/** "Here is the text for Nora:", with the text behind it or below. */
const LEADS_UP = /^[^\n:]{0,120}\b(?:text|message|mail|e-?mail|reply|answer|draft|version|note)\b[^\n:]{0,80}:[*_]*\s+/i;

/**
 * The text for `to` in these sentences of a message, without the words that hand it over. Null for what somebody else wrote,
 * and where nobody can say which part of a line is the text. `isAsk`: one of them asks the person to send it, so the text is
 * what stands in quotation marks there, or it is not there.
 */
export function passage(text: string, sentences: readonly Span[], isAsk: boolean, to = ''): string | null {
  const { reported, doubtful } = theirParts(text);
  if (sentences.some((one) => [...reported, ...doubtful].some((part) => touches(part, one)))) return null;
  const cited = citedParts(text);
  // A quotation line by line or a block of code is the text itself, and other sentences beside it speak of it.
  const isInside = sentences.map((one) => cited.some((part) => touches(part, one)));
  const [first, last] = [isInside.indexOf(true), isInside.lastIndexOf(true)];
  // Two of them are two texts.
  if (first >= 0) return isInside.slice(first, last).every(Boolean) ? wholeText(text.slice(sentences[first].start, sentences[last].end)) : null;
  const start = sentences[0].start;
  const all = wholeText(text.slice(start, sentences.at(-1)!.end));
  if (!isAsk && greets(all, to)) return all;
  const lead = isAsk ? '' : LEADS_UP.exec(all)?.[0] ?? '';
  // "Hi Nora, here is the answer: ..." can be the text itself.
  if (lead && !to.trim() && GREETING.test(loose(all).text)) return null;
  const whole = all.slice(lead.length);
  const inQuotes = [...whole.matchAll(IN_QUOTES)].map(({ index, 0: { length }, 1: words }) => ({ before: whole.slice(0, index).trim(), words: words.trim(), after: whole.slice(index + length).trim() }));
  const long = inQuotes.filter(({ words }) => words.split(/\s+/).length > 2);
  const only = long.length === 1 ? long[0] : inQuotes.length === 1 ? inQuotes[0] : null;
  if (isAsk) return only?.words ?? null;
  if (whole.includes('\n') || !inQuotes.length) return whole;
  const isLast = only && /^[.)]?$/.test(only.after);
  if (only && (greets(only.words, to) || (isLast && !only.before))) return only.words;
  // Below "Here is the text:" stands the text itself, and "For Nora:" only leads up to it.
  const isAnnounced = lead !== '' || /:[*_]*\s*$/.test(text.slice(0, start));
  if (isLast && /:$/.test(only.before)) return !isAnnounced || only.before.split(/\s+/).length < 5 ? only.words : null;
  return isAnnounced || !long.length ? whole : null;
}

const IN_MARKS = /["\u201c\u201e\u00ab`]([^"\u201c-\u201f\u00ab\u00bb`\n]{1,60})["\u201c\u201d\u00bb`]|(?<![\p{L}\p{N}])['\u2018]([^'\u2018\u2019\n]{1,60})['\u2019](?![\p{L}\p{N}])/gu;
const WANTS_TO_HEAR = /\b(?:reply|answer|respond|say|write|tell me|send me|text me|antworte|schreibe?|sage?)\b[^"\u201c-\u201f\u00ab\u00bb`.!?]{0,20}$/i;
const OR = /\b(?:or|oder)\b[^"\u201c-\u201f\u00ab\u00bb`.!?]{0,20}$/i;

/** The word in marks that a sentence wants to hear: "ready" in 'Run `sign-in` and reply "ready".' Null where it names none, or a choice. */
export function wordToHear(sentence: string): string | null {
  const marked = [...sentence.matchAll(IN_MARKS)].map(({ index, 1: double, 2: single }) => ({ word: double ?? single, before: sentence.slice(0, index) }));
  const wanted = marked.findIndex(({ before }) => WANTS_TO_HEAR.test(before));
  const isChoice = marked.slice(wanted + 1).some(({ before }) => OR.test(before) || WANTS_TO_HEAR.test(before));
  return wanted < 0 || isChoice ? null : marked[wanted].word;
}
