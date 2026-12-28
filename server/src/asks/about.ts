import { quotedAsk } from '@dusk/shared/decisions';
import { beginningOf, holdsAllOf, inLine, newWords, saysLittle, tellingWords } from '@dusk/shared/reply-context';
import type { InboxCard } from '@dusk/shared/types';
import { withoutSecrets } from '../answers/question.js';
import { keeping } from '../long-texts.js';
import { isReported, passedOn, theirParts } from './cited.js';
import { citedParts } from './words.js';

/**
 * What the agent itself wrote about a question that says little. It stands above the reply, so an agent could take the words of
 * somebody else there for an order. Where anything speaks against a paragraph, the reply goes without one.
 */

const STATE_LINE = /^\W*(?:NEEDS YOU|DONE|RUNNING|FAILED)\W*$/;
const ASKS_LINE = /^\W*Needs operator\W*:/i;
const LIST_LINE = /^\s*(?:[-*\u2022]|\d{1,2}[.)])\s/;
/** Of a longer message a card holds the start and the end. */
const MOST_CHARS = 24_000;
const isList = (rows: string[]): boolean => LIST_LINE.test(rows[0]) && rows.every((row) => LIST_LINE.test(row) || /^\s/.test(row));
const RULE = /^\s*([-*_])(?:\s*\1){2,}\s*$/;
/** The line below the head of a table, also of one without bars at its edges. */
const isTable = (row: string): boolean => /^[\s|:-]+$/.test(row) && row.includes('|') && row.includes('-');
/** No letter of any script stands behind the colon. */
const ENDS_WITH_COLON = /:[^\p{L}\p{N}_:]*$/u;
/** What stands below a line with a colon is the agent's own only where that line says so. */
const OWN_ABOVE = /\b(?:I|my|we|our|recommend\w*|recommendation|suggest\w*|proposal|plan|result|status|summary|next|options?|why|changes?|in short|problem|reason|background)\b/i;
const OTHERS_ABOVE = /\b(?:wrote|writes?|said|says|asked|asks|replied|answered|sent|(?:e-?mail|mail|message|letter|text|draft|quote|note|post)s?|repl(?:y|ies)|schrieb|schreibt|sagte|fragte|nachricht|brief|entwurf)\b/i;
/** How a letter or a draft begins. */
const LETTER = /^\W*(?:(?:hi|hello|hey|dear|hallo|liebe[rs]?|guten (?:tag|morgen))\b[^.?!\n]{0,40}[,!]?$|(?:from|to|subject|von|an|betreff)\s*:|draft\b)/i;
/** "Dana wrote: Please send it" has the words of Dana on the same line. A line with colons all over is nobody's sentence. */
function tellsOthersWords(text: string): boolean {
  const colons = [...text.matchAll(/:[*_]*\s+(?=\S)/g)];
  return colons.length > 20 || colons.some(({ index }) => {
    const before = text.slice(Math.max(0, index - 300), index).split(/[.!?]\s/).at(-1)!;
    return isReported(`${before}:`) || (OTHERS_ABOVE.test(before) && !OWN_ABOVE.test(before));
  });
}

/** The lines of a message above its closing ones, with a mark in the place of each that the rules know for somebody else's words. */
function linesAbove(message: string): string[] {
  const text = message.replace(/\r\n?/g, '\n');
  const { reported, doubtful } = theirParts(text);
  const theirs = new Uint8Array(text.length + 1);
  for (const { start, end } of [...citedParts(text), ...reported, ...doubtful, ...passedOn(text)]) theirs.fill(1, start, end);
  let at = 0;
  const lines = text.split('\n').map((line) => {
    const start = at;
    at += line.length + 1;
    return theirs.subarray(start, at).includes(1) ? '>' : line;
  });
  const closing = lines.findLastIndex((line) => STATE_LINE.test(line));
  const end = closing < 0 ? lines.findIndex((line) => ASKS_LINE.test(line)) : closing;
  return end < 0 ? lines : lines.slice(0, end);
}

/**
 * The paragraphs that the agent wrote itself above its closing lines. Not a block of code, a table, nor what somebody else wrote or is
 * to get. Where nothing says how far such a text goes, all below it counts as a part of it. Each comes in its parts: every line of a
 * list is one.
 */
const ownParagraphs = keeping((message: string): string[][] => {
  const own: string[][] = [];
  /**
   * What of a text of somebody else is still to come: the next block, the next block unless it is a list, all up to the next rule, or
   * all up to a heading.
   */
  let others: 'block' | 'no list' | 'fenced' | 'rest' | null = null;
  /** Below a heading that names a text for or by somebody, this is how deep it stands. All up to the next one of that depth is that text. */
  let theirs = 0;
  for (const block of linesAbove(message).join('\n').split(/\n\s*\n/)) {
    const rows = block.split('\n').filter((row) => row.trim());
    if (!rows.length) continue;
    const depth = /^\s*(#{1,6})\s/.exec(rows[0])?.[1].length;
    // A short line alone can be a heading without marks for one.
    const isHeadline = rows.length === 1 && !LIST_LINE.test(rows[0]) && rows[0].length <= 80 && !/[.!?:|>]\W*$/.test(rows[0]);
    if (depth && (!theirs || depth <= theirs)) {
      [others, theirs] = [null, OTHERS_ABOVE.test(rows.shift()!) ? depth : 0];
      if (!rows.length) continue;
    }
    if (!theirs && isHeadline && !depth && OTHERS_ABOVE.test(rows[0])) theirs = 6;
    if (theirs) continue;
    if (rows.length === 1 && RULE.test(rows[0])) {
      others = others === 'block' || others === 'no list' ? 'fenced' : null;
      continue;
    }
    if (others === 'fenced') continue;
    const isBlock = rows.every((row) => /^\s*[>|]|^(?: {4}|\t)/.test(row)) || rows.some(isTable);
    if (others === 'no list' && isList(rows)) others = null;
    if (others === 'block' || others === 'no list') others = isBlock || isList(rows) ? null : 'rest';
    else if (isBlock || others) continue;
    else if (rows.some((row) => LETTER.test(row)) || (!isList(rows) && tellsOthersWords(rows.join(' ')))) others = 'rest';
    else {
      const colon = rows.findIndex((row) => ENDS_WITH_COLON.test(row) && (OTHERS_ABOVE.test(row) || !OWN_ABOVE.test(row)));
      const below = colon < 0 ? undefined : rows[colon + 1];
      const isOthers = colon >= 0 && OTHERS_ABOVE.test(rows[colon]);
      const said = (below === undefined || (LIST_LINE.test(below) && !isOthers) ? rows : rows.slice(0, colon + 1)).filter((row) => !/^\s*[>|]/.test(row));
      if (colon >= 0 && below === undefined) others = isOthers ? 'block' : 'no list';
      else if (below !== undefined && !LIST_LINE.test(below) && !/^\s*[>|]/.test(below)) others = 'rest';
      const parts: string[] = [];
      for (const row of said) {
        const words = row.replace(LIST_LINE, '').trim();
        if (!parts.length || LIST_LINE.test(row)) parts.push(words);
        else parts.push(`${parts.pop()} ${words}`);
      }
      if (parts.length && !/^["\u201c\u201e\u00ab][^]*["\u201d\u201c\u00bb]$/.test(parts.join(' '))) own.push(parts.filter((part) => !tellsOthersWords(part)));
    }
  }
  return own;
});

/**
 * The last paragraph, or line of a list, that speaks of all that the question names. A message reports on several things, so one that
 * has only a part of it is mostly about another. A question that names nothing gets the last paragraph, or the one before where that is
 * the question itself, but only when its card asks nothing else. One that holds a password or a key is none, and no older one takes its place.
 */
function paragraphFor(question: string, message: string, isOnlyOne: boolean): string | undefined {
  const own = ownParagraphs(message);
  const isNamed = tellingWords(question).length > 0;
  const found = isNamed
    ? own.flat().findLast((text) => newWords(question, inLine(text)) > 1 && holdsAllOf(question, beginningOf(inLine(text))))
    : (isOnlyOne ? own.slice(-2) : []).map((parts) => parts.join(' ')).findLast((text) => newWords(question, inLine(text)) > 0);
  // One new word is no more than a headline, such as "What the price covers:".
  if (!found || newWords(question, inLine(found)) < 2 || found.includes('[masked:') || withoutSecrets(found, false) !== found) return undefined;
  return beginningOf(inLine(found));
}

/** For so many questions it is kept, the ones wanted last: every look at the inbox wants the same ones. */
const MOST_KEPT = 300;
const kept = new Map<string, string | undefined>();

type Told = Pick<InboxCard, 'title' | 'summary' | 'body' | 'items'>;
/** The card with what its agent wrote about each short question, where no plan has read it. */
export function withParagraphs<Card extends Told>(card: Card): Card {
  const isOnlyOne = card.items.length < 2;
  const about = (words: string) => {
    const question = inLine(words);
    if (card.body.length > MOST_CHARS || !saysLittle(question)) return {};
    const key = `${isOnlyOne}\n${question}\n${card.body}`;
    const paragraph = kept.has(key) ? kept.get(key) : paragraphFor(question, card.body, isOnlyOne);
    kept.delete(key);
    if (kept.set(key, paragraph).size > MOST_KEPT) kept.delete(kept.keys().next().value!);
    return paragraph && { paragraph };
  };
  const items = card.items.map((item) => ({ ...item, ...about(quotedAsk(item)) }));
  return { ...card, ...about(card.summary.trim() || card.title), items: items.some((item) => item.paragraph) ? items : card.items };
}
