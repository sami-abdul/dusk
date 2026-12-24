/**
 * What an agent wrote, for a person who says yes or no to it. A page leaves out letters without a shape and turns some
 * words around, so a line could read as another one than the agent runs. Here such letters stand by their names.
 */

/** A part of a line. All parts together are the line, letter by letter. */
export interface Piece {
  text: string;
  /** What a page shows in place of the text. */
  name?: string;
  /** The text shows too, and its name says that it is from another alphabet than the word around it. */
  isForeign?: true;
  /** It reads from right to left. */
  isRtl?: true;
}

export interface AgentLine {
  /** Which line it is, from 1. */
  at: number;
  text: string;
  /** How many empty lines this one stands for, when they are more than a few. */
  empty?: number;
}

/** An emoji can be several letters, some of them without a shape of their own. */
const PICTURE = String.raw`(?!\p{C})\p{ExtPict}(?:\uFE0F|\p{EMod})?`;
const EMOJI = String.raw`\p{RI}{2}|[0-9#*]\uFE0F\u20E3|${PICTURE}(?:\u200D${PICTURE})*`;
/** A letter that shows as nothing or as a blank, or that changes how the ones around it show. */
const HIDDEN = String.raw`(?![\t\n ])[\p{C}\p{Z}\p{DI}\u2800]`;
/** So many marks on one letter cover the lines around it. */
const MARKS = String.raw`(?!\p{DI})\p{M}`;
/** A letter that reads from right to left. */
const RTL = String.raw`(?![\p{C}\p{DI}]|\p{M}{5})[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]`;
const PART = new RegExp(`(?:${EMOJI})|(?<hidden>(?:${HIDDEN})+)|(?<blank>[ \\t]{21,})|(?<marks>(?:${MARKS}){5,})|(?<rtl>${RTL}(?: ?${RTL})*)`, 'gu');

const WORD = /[\p{L}\p{M}\p{N}]+/gu;
/** A letter that has capitals too, as Latin letters do, and is none of them. The sign for "micro" stands in many units. */
const FOREIGN = /(?![\p{Script=Latin}µ])[\p{Lu}\p{Ll}\p{Lt}]/gu;

const codeOf = (letter: string) => `U+${letter.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`;

/** The codes of hidden letters in a row. Of a long row a person needs to know only that it is there. */
function namesOf(row: string): Piece[] {
  const groups = row.match(/(.)\1*/gsu)!;
  if (groups.length > 6) return [{ text: row, name: `${[...row].length} hidden letters` }];
  return groups.map((text) => {
    const [letter, { length }] = [codeOf(text), [...text]];
    return { text, name: length > 1 ? `${letter} ×${length}` : letter };
  });
}

/** Plain text, with the letters of another alphabet inside of a Latin word marked. */
function plain(text: string): Piece[] {
  const pieces: Piece[] = [];
  let from = 0;
  const upTo = (at: number) => { if (at > from) pieces.push({ text: text.slice(from, at) }); };
  for (const { 0: word, index } of text.matchAll(WORD)) {
    if (!/\p{Script=Latin}/u.test(word)) continue;
    for (const { 0: letter, index: at } of word.matchAll(FOREIGN)) {
      upTo(index + at);
      pieces.push({ text: letter, name: codeOf(letter), isForeign: true });
      from = index + at + letter.length;
    }
  }
  upTo(text.length);
  return pieces;
}

/** The parts of a line. */
export function piecesOf(line: string): Piece[] {
  const pieces: Piece[] = [];
  let from = 0;
  for (const { 0: text, index, groups } of line.matchAll(PART)) {
    const { hidden, blank, marks, rtl } = groups!;
    // An emoji stays in the text around it.
    if (!hidden && !blank && !marks && !rtl) continue;
    pieces.push(...plain(line.slice(from, index)));
    if (hidden) pieces.push(...namesOf(hidden));
    else if (rtl) pieces.push({ text, isRtl: true });
    else pieces.push({ text, name: `${[...text].length} ${marks ? 'marks on one letter' : text.includes('\t') ? 'spaces and tabs' : 'spaces'}` });
    from = index + text.length;
  }
  return [...pieces, ...plain(line.slice(from))];
}

/** The lines of a text, with more than three empty ones in a row as one. */
export function linesOf(text: string): AgentLine[] {
  const lines = text.split('\n');
  const shown: AgentLine[] = [];
  for (let at = 0; at < lines.length; at += 1) {
    let next = at;
    while (next < lines.length && /^[ \t]*$/.test(lines[next])) next += 1;
    const empty = next - at;
    if (empty > 3) {
      shown.push({ at: at + 1, text: '', empty });
      at = next - 1;
    } else shown.push({ at: at + 1, text: lines[at] });
  }
  return shown;
}

/** Whether a letter of a text shows by its code. */
export const hasCodes = (text: string): boolean => text.split('\n').some((line) => piecesOf(line).some(({ name }) => name?.startsWith('U+')));
