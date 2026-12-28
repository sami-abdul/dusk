/**
 * Finds the words that a plan points at in a message, and cuts them out of the message itself.
 *
 * A plan copies nearly right: another kind of quotation mark, a line break that became a blank, a bold mark left out. So
 * the search looks past such things, and what is cut always comes from the message, never from the plan.
 */

/** A place in a message: from the first letter to behind the last one. */
export interface Span { start: number; end: number }

/** Marks that nobody sees and that hide or turn what stands beside them. */
const UNSEEN = /[\u00ad\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/;
const ALL_UNSEEN = new RegExp(UNSEEN.source, 'g');
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;

export const hidesSomething = (text: string): boolean => UNSEEN.test(text);
/** Whether whoever read T3 left out a piece of this and put a mark there. Such words are not the whole ones. */
export const isMasked = (text: string): boolean => text.includes('[masked:');
export const withoutUnseen = (text: string): string => text.replace(ALL_UNSEEN, '').replace(CONTROL, ' ');

/**
 * What stays of an address when the end of the sentence is taken off it. "[one](two)" are two addresses. A mark for something
 * hidden belongs to it, and so does the end of a pair of brackets inside it.
 */
const LINK = (() => {
  const letter = String.raw`(?!\]\()[^\s<>|"\x60\u201c\u201d\u00ab\u00bb]`;
  const last = String.raw`(?![.,;:!?)\]}'*_])${letter}|(?<=\[masked:[a-z-]{1,40})\]|(?<=https?://(?:(?![()])${letter}){1,500}\([^\s()]{0,200})\)`;
  return new RegExp(String.raw`\bhttps?://(?:${letter})*(?:${last})`, 'gi');
})();
const KEY = /\b[\w-]{32,}\b/g;
const CUT_MARK = '\n[...]\n';

/** A key or an address in a message. */
interface Mark extends Span { link: string | null }

function marksOf(text: string): Mark[] {
  const found = [[LINK, true], [KEY, false]] as const;
  const marks = found.flatMap(([kind, isLink]) => [...text.matchAll(kind)].map(({ index, 0: words }): Mark => ({ start: index, end: index + words.length, link: isLink ? words : null })))
    .sort((a, b) => a.start - b.start || Number(a.link === null) - Number(b.link === null));
  let done = 0;
  // A long run of letters inside an address goes with the address.
  return marks.filter(({ start, end }) => {
    if (start < done) return false;
    done = end;
    return true;
  });
}

/**
 * A message as it goes to the plan, with the way back from each of its letters to the message: keys stay here, a link goes
 * as its number, and of a long message its start and its end go.
 */
export class SentText {
  text = '';
  /** The parts of the message that were left out for the limit. */
  readonly gaps: Span[] = [];
  private readonly cuts: number[] = [];
  private readonly from: number[] = [];
  private readonly to: number[] = [];

  constructor(readonly original: string, links: string[], limit: number, view?: number | { focus: number }) {
    // A look keeps both ends and the part starting at middle. A card reading can centre its entire window on one line.
    const middle = typeof view === 'number' ? view : undefined;
    const focus = typeof view === 'object' ? view.focus : undefined;
    const marks = marksOf(original);
    // A cut never goes through a key or an address, because no part of one would be known as such.
    const cutAt = (place: number, side: 'start' | 'end') => {
      const at = marks.find((mark) => mark.start < place && place < mark.end)?.[side] ?? place;
      if (middle !== undefined || !at || at === original.length) return at;
      const [start, end] = this.line(at);
      const edges = [start, ...sentencesOf(original.slice(start, end)).map((s) => start + (side === 'start' ? s.end : s.start)), end];
      const edge = side === 'start' ? edges.findLast((n) => n <= at) : edges.find((n) => n >= at);
      if (edge !== undefined && Math.abs(edge - at) <= 200) return edge;
      this.cuts.push(at);
      return at;
    };
    if (focus !== undefined && original.length > limit) {
      const first = Math.max(0, Math.min(original.length - limit, focus - Math.floor(limit / 2)));
      const start = cutAt(first, 'end'), end = cutAt(first + limit, 'start');
      if (start > 0) this.mark(CUT_MARK, 0, start);
      if (end > start) this.part(start, end, marks.filter((m) => m.start >= start && m.end <= end), links);
      if (end < original.length) this.mark(CUT_MARK, Math.max(start, end), original.length);
      return;
    }
    const [first, last] = middle === undefined ? [limit * 0.6, limit * 0.4] : [limit * 0.25, limit * 0.25];
    const parts = original.length <= limit ? [[0, original.length]] : [
      [0, cutAt(Math.ceil(first), 'start')],
      ...(middle === undefined ? [] : [[cutAt(middle, 'end'), cutAt(Math.min(middle + Math.floor(limit / 2), original.length), 'start')]]),
      [cutAt(original.length - Math.floor(last), 'end'), original.length],
    ];
    // Parts that meet are one.
    const keep = parts.reduce<number[][]>((all, [start, end]) => {
      const before = all.at(-1);
      if (before && start <= before[1]) before[1] = Math.max(before[1], end);
      else all.push([start, end]);
      return all;
    }, []);
    keep.forEach(([start, end], index) => {
      if (index > 0) {
        this.gaps.push({ start: keep[index - 1][1], end: start });
        this.mark(CUT_MARK, keep[index - 1][1], start);
      }
      this.part(start, end, marks.filter((mark) => mark.start >= start && mark.end <= end), links);
    });
  }

  private line(at: number) {
    const end = this.original.indexOf('\n', at);
    return [this.original.lastIndexOf('\n', at - 1) + 1, end < 0 ? this.original.length : end];
  }

  whole(span: Span, binding = false): boolean {
    const [start, end] = this.line(span.start);
    return !(binding && (span.end - span.start > 1500 || this.cuts.some((cut) => start <= cut && cut <= end))) &&
      sentencesOf(this.original.slice(start, end)).some((s) => start + s.start === span.start && start + s.end === span.end);
  }

  private part(start: number, end: number, marks: Mark[], links: string[]) {
    let done = start;
    for (const { link, ...at } of marks) {
      this.letters(done, at.start);
      if (link !== null && !links.includes(link)) links.push(link);
      this.mark(link === null ? '[redacted]' : `[link ${links.indexOf(link) + 1}]`, at.start, at.end);
      done = at.end;
    }
    this.letters(done, end);
  }

  private letters(start: number, end: number) {
    for (let at = start; at < end; at += 1) {
      this.text += this.original[at];
      this.from.push(at);
      this.to.push(at + 1);
    }
  }

  private mark(words: string, start: number, end: number) {
    for (const letter of words) {
      this.text += letter;
      this.from.push(start);
      this.to.push(end);
    }
  }

  /** Keep one visible passage. Only a whole mark at its actual position can restore a link. */
  exactQuote(quote: string): string | null {
    if (!quote) return '';
    const at = this.text.indexOf(quote);
    if (at < 0) return null;
    const [piece] = quote.split(/\[redacted\]|\[\.\.\.\]/).map((part) => part.trim()).sort((a, b) => b.length - a.length);
    if (!piece) return null;
    const start = at + quote.indexOf(piece);
    const end = start + piece.length;
    if (this.from[start] === this.from[start - 1] || this.to[end - 1] === this.to[end]) return null;
    const words = this.original.slice(this.from[start], this.to[end - 1]);
    return hidesSomething(words) ? null : words;
  }

  /** Where each sentence of the message stands. A line of a quotation or of code stays whole. */
  get sentences(): Span[] {
    return this.lines.flat().map(({ start, end }) => ({ start: this.from[start], end: this.to[end - 1] }));
  }

  /** The text with one sentence on each line, behind its number, so that a plan names a sentence instead of copying it. */
  numbered(first: number): string {
    let number = first;
    return this.lines.map((parts) => parts.map(({ start, end }) => `${number++}| ${this.text.slice(start, end)}`).join('\n')).join('\n');
  }

  /** The sentences of each line, by their place in the text that goes out. */
  private get lines(): Span[][] {
    // Each of these parts is one line.
    const cited = new Set(citedParts(this.text).map(({ start }) => start));
    let at = 0;
    return this.text.split('\n').map((line) => {
      const start = at;
      at += line.length + 1;
      if (!line.trim()) return [];
      return cited.has(start) ? [{ start, end: start + line.length }] : sentencesOf(line).map((one) => ({ start: start + one.start, end: start + one.end }));
    });
  }

  /** Every place where these words stand in the message. */
  find(words: string): Span[] {
    const wanted = loose(readMarks(words)).text;
    if (!wanted) return [];
    const { text, at } = (this.searched ??= loose(this.text));
    const found: Span[] = [];
    for (let index = text.indexOf(wanted); index >= 0 && found.length < 20; index = text.indexOf(wanted, index + 1)) {
      found.push({ start: this.from[at[index]], end: this.to[at[index + wanted.length - 1]] });
    }
    return found;
  }

  private searched?: { text: string; at: number[] };
}

/** `$` and `@` go out as `\u0024` and `\u0040`, and a plan sometimes copies them that way, or the number of a line. */
const readMarks = (words: string) => words.replace(/\\u00(24|40)/gi, (_, code: string) => (code === '24' ? '$' : '@')).replace(/(^|\n)\s*\d{1,4}\| ?/g, '$1');

const SAME: Record<string, string> = {
  '\u2018': "'", '\u2019': "'", '\u201a': "'", '\u201b': "'", '\u201c': '"', '\u201d': '"', '\u201e': '"', '\u201f': '"',
  '\u00ab': '"', '\u00bb': '"', '\u2010': '-', '\u2011': '-', '\u2012': '-', '\u2013': '-', '\u2014': '-', '\u2212': '-',
};

/** The words of a text without what a copy often changes, and where each letter of them stood. */
export function loose(text: string): { text: string; at: number[] } {
  let words = '';
  const at: number[] = [];
  const add = (letters: string, index: number) => {
    for (const letter of letters) {
      words += letter;
      at.push(index);
    }
  };
  let startOfLine = true;
  for (let index = 0; index < text.length; index += 1) {
    const letter = text[index];
    if (letter === '\n' || letter === '\r') startOfLine = true;
    if (/\s/.test(letter)) {
      if (words && !words.endsWith(' ')) add(' ', index);
      continue;
    }
    // Marks of a quotation or a heading at the start of a line, and those of bold, slanted and code anywhere.
    if ((startOfLine && (letter === '>' || letter === '#')) || letter === '*' || letter === '_' || letter === '`' || UNSEEN.test(letter)) continue;
    startOfLine = false;
    add(letter === '\u2026' ? '...' : (SAME[letter] ?? letter.toLowerCase()), index);
  }
  if (words.endsWith(' ')) {
    words = words.slice(0, -1);
    at.pop();
  }
  return { text: words, at };
}

/** The parts of a message that are not the agent's own words: what it quotes line by line, and blocks of code. */
export function citedParts(text: string): Span[] {
  const parts: Span[] = [];
  let fence: string | null = null;
  let at = 0;
  for (const line of text.split('\n')) {
    const mark = /^\s*(`{3,}(?!.*`)|~{3,})/.exec(line)?.[1] ?? null;
    if (fence !== null || mark || /^\s*>/.test(line)) parts.push({ start: at, end: at + line.length + 1 });
    if (fence !== null) {
      if (mark?.startsWith(fence) && line.trim() === mark) fence = null;
    } else if (mark) fence = mark;
    at += line.length + 1;
  }
  return parts;
}

export const touches = (one: Span, other: Span): boolean => one.start < other.end && other.start < one.end;

/** Where these words, which can have been cut at their end, stand in a text as whole ones. */
export function* wholePlacesIn(text: string, { text: all, at }: ReturnType<typeof loose>, words: string): Generator<Span> {
  const wanted = loose(words.replace(/\.{3}$/, '')).text;
  for (let index = wanted ? all.indexOf(wanted) : -1; index >= 0; index = all.indexOf(wanted, index + 1)) {
    const span = { start: at[index], end: at[index + wanted.length - 1] + 1 };
    if (isWhole(text, span)) yield span;
  }
}
/** The first place of them. */
export const placeOf = (text: string, words: string): Span | null => wholePlacesIn(text, loose(text), words).next().value ?? null;
export const placesOf = (text: string, words: string): Span[] => [...wholePlacesIn(text, loose(text), words)];

/** What is left of a text without each of these parts of it. */
export const without = (text: string, parts: readonly string[]): string => [...parts].sort((a, b) => b.length - a.length).reduce((left, part) => {
  const place = placeOf(left, part);
  return place ? `${left.slice(0, place.start)} ${left.slice(place.end)}` : left;
}, text);

/** Behind the mark that ends a sentence and what closes with it. The languages that write no blank there have marks of their own. */
const SENTENCE_END = /(?<=[.!?\u2026\u061f\u0964]["'\u201d\u2019\u00bb)\]*_`]{0,12})\s+(?=\P{Ll})|(?<=[\u3002\uff01\uff1f][\u300d\u300f\uff09]?)(?=[^\s\u300d\u300f\uff09])/gu;
/** The number of a point in a list ends no sentence. */
const ONLY_NUMBER = /^[\s>*_#-]*\(?\d{1,3}[.)][*_]*$/;

export function sentencesOf(line: string): Span[] {
  const found: Span[] = [];
  let start = 0;
  for (const { index, 0: gap } of line.matchAll(SENTENCE_END)) {
    if (ONLY_NUMBER.test(line.slice(start, index))) continue;
    found.push({ start, end: index });
    start = index + gap.length;
  }
  return [...found, { start, end: line.length }].filter((one) => line.slice(one.start, one.end).trim());
}

const letterAt = (text: string, index: number) => /[\p{L}\p{N}]/u.test(text[index] ?? '');
/** Whether these words begin and end with whole words. */
export const isWhole = (text: string, { start, end }: Span): boolean =>
  !(letterAt(text, start - 1) && letterAt(text, start)) && !(letterAt(text, end - 1) && letterAt(text, end));

/** Words of a message on one line, without the marks of its format and the quotation marks around them. */
export function plainWords(text: string): string {
  let words = withoutUnseen(text).replace(/(^|\n)[ \t]*(?:>[ \t]?)+/g, '$1').replace(/(^|\n)[ \t]*#{1,6}[ \t]+/g, '$1')
    .replace(/[*`]+|(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])/gu, '').replace(/\s+/g, ' ').trim();
  const around = /^(["'\u2018-\u201f\u00ab])(.+)(["'\u2018-\u201f\u00bb])[.,;:]?$/.exec(words);
  if (around && !/["\u201c-\u201f\u00ab\u00bb]/.test(around[2])) words = around[2].trim();
  return words;
}

/** Whether nearly all words of the second text stand in the first one: "Send Nora the text" in "Send Nora the text above". */
export function holdsMost(text: string, words: string): boolean {
  const [all, wanted] = [text, plainWords(words)].map((one): string[] => loose(one).text.match(/[\p{L}\p{N}]+/gu) ?? []);
  return wanted.length > 2 && wanted.filter((word) => all.includes(word)).length >= wanted.length * 0.8;
}

/** A longer text as it stands, for somebody to copy: without the marks of a quotation or a block of code around all of it. */
export function wholeText(text: string): string {
  let lines = withoutTurns(text).replace(/\r\n?/g, '\n').split('\n').filter((line) => !/^\s*(?:`{3,}|~{3,})\w*\s*$/.test(line));
  // The first line can start behind its mark.
  const quoted = lines.slice(1).filter((line) => line.trim());
  if (quoted.length ? quoted.every((line) => /^\s*>/.test(line)) : /^\s*>/.test(lines[0] ?? '')) lines = lines.map((line) => line.replace(/^\s*>[ \t]?/, ''));
  return lines.map((line) => line.trimEnd()).join('\n').trim();
}
const withoutTurns = (text: string) => text.replace(/[\u00ad\u200b\u202a-\u202e\u2060-\u2069\ufeff]/g, '');

/** Cuts at the end of a word. */
export function short(text: string, most: number): string {
  if (text.length <= most) return text;
  return `${text.slice(0, most - 3).replace(/\s+\S*$/, '')}...`;
}
