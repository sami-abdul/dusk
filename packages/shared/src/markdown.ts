/**
 * What a text in Markdown says where it stands in one line: a row of a list, a title, a notice, an alert on
 * a locked phone. `RichContent` of the web app draws a whole text as a page. Both read it with one parser,
 * and `settleMarks` closes for both what the writer, or the end of the text, left open.
 */
import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import { gfm } from 'micromark-extension-gfm';

/** The few fields of a parsed text that are read here. */
export interface MarkNode {
  type: string;
  value?: string;
  url?: string;
  alt?: string | null;
  children?: MarkNode[];
  /** Where it stands in the text it was read from. */
  position?: { start: { offset?: number }; end: { offset?: number } };
}

/** Some words of a line that are marked alike. */
export interface Phrase {
  text: string;
  bold?: boolean;
  italic?: boolean;
  struck?: boolean;
  code?: boolean;
  /** The address of the link that they are. */
  href?: string;
}

/** The longest text drawn as Markdown. A longer one is a log or a whole file. */
export const MAX_MARKDOWN_CHARS = 60_000;
/** A line whose quotes, lists and footnotes stand a hundred deep in each other, or one of a list that has as many steps of indent. */
const DEEP_LINE = /^(?:[ \t]{200,}(?:>|[-+*][ \t]|\d{1,9}[.)][ \t])|(?:[ \t]*(?:>|(?:[-+*]|\d{1,9}[.)])(?=[ \t])|\[\^[^\]\s]+\]:)){100})/;
/** A line of nothing but `- - -` or `* * *`, which is a rule and no list. */
const RULE = /^[ \t]*([-*])[ \t]*(?:\1[ \t]*)+$/;
/** Each closing bracket with no opening one before it makes the reader of Markdown look through the whole text. */
const MAX_LOOSE_BRACKETS = 1_000;
/** Each block of code gets a frame with buttons of its own. */
const FENCES = /^[ \t]{0,20}(?:```|~~~)/gm;
const MAX_FENCES = 600;

/** The lines of a text, and whether each stands in a fenced block, also one in a list or a quote. The marks of the block count as in it. */
export function linesOf(body: string): { line: string; fenced: boolean }[] {
  let fence: string | null = null;
  return body.split('\n').map((line) => {
    const trimmed = line.trim();
    const marks = trimmed.match(/^(?:(?:[-+*>]|\d{1,9}[.)])[ \t]*)*(`{3,}(?!.*`)|~{3,})/)?.[1];
    if (!marks) return { line, fenced: fence !== null };
    if (fence === null) fence = marks;
    else if (marks.startsWith(fence) && trimmed.endsWith(marks)) fence = null;
    return { line, fenced: true };
  });
}

/**
 * Messages from chat apps often list with a typed bullet (`•`), which Markdown reads as plain
 * text. Rewrite those to `-` so they render as a list. Lines inside a fenced block are left
 * exactly as written.
 */
export function normalizeTypedBullets(body: string): string {
  if (!body.includes('•')) return body;
  return linesOf(body).map(({ line, fenced }) => (fenced ? line : line.replace(/^(\s*)•\s+/, '$1- '))).join('\n');
}

/**
 * Whether a text is shown as it was written, without its marks turned into a page. Lists in lists
 * and quotes in quotes, thousands deep, end the drawing of a page in an error, and a text without an
 * end keeps the browser busy for as long as it takes.
 */
export function isTooMuchMarkdown(text: string): boolean {
  if (text.length > MAX_MARKDOWN_CHARS) return true;
  if ((text.match(FENCES)?.length ?? 0) > MAX_FENCES) return true;
  let open = 0;
  let loose = 0;
  for (const { line, fenced } of linesOf(text)) {
    if (fenced) continue;
    if (DEEP_LINE.test(line) && !RULE.test(line)) return true;
    for (const mark of line) {
      if (mark === '[') open++;
      else if (mark === ']') {
        if (open > 0) open--;
        else if (++loose > MAX_LOOSE_BRACKETS) return true;
      }
    }
  }
  return false;
}

/** The nodes that hold a line of words. */
const LINES = new Set(['paragraph', 'heading', 'tableCell']);
/** Nobody leaves more marks open in one line. */
const MAX_OPEN_MARKS = 50;
const KIND: Record<string, string> = { '**': 'strong', '~~': 'delete', '*': 'emphasis' };

const text = (value: string): MarkNode => ({ type: 'text', value });
const wordsIn = (nodes: readonly MarkNode[]): string =>
  nodes.map(({ value, alt, children }) => value ?? alt ?? wordsIn(children ?? [])).join('');
/** The nodes without empty words, and with words that stand side by side as one. */
function filled(nodes: readonly MarkNode[]): MarkNode[] {
  const out: MarkNode[] = [];
  for (const node of nodes) {
    const last = out.at(-1);
    if (node.type !== 'text') out.push(node);
    else if (last?.type === 'text') out[out.length - 1] = text(last.value! + node.value!);
    else if (node.value) out.push(node);
  }
  return out;
}

/** What stands where the rest of a text was cut off. */
const CUT = /^\*?(?:…|\.\.\.)?\s*$/u;
/** Where the first such sign in some words ends, or 0 without one. A title that is made of two cut texts has one in the middle. */
function endOfCut(words: string): number {
  const [sign, dots] = [words.indexOf('…'), words.indexOf('...')];
  if (sign < 0 && dots < 0) return 0;
  return dots < 0 || (sign >= 0 && sign < dots) ? sign + 1 : dots + 3;
}
/** What follows a mark that begins something. `**kwargs` is Python. */
const BEGINS = /^\*?["'“‘(]?(?!(?:kw)?args\b)[\p{L}\p{N}`]/u;
/** A star, or the bracket of a link, that was cut from its other half. */
const HALF_AT_CUT = /(?<=^|[\s("'“‘])(?:\*{1,3}(?!(?:kw)?args\b)(?=[\p{L}\p{N}])([^*…]*…)|!?\[(?=[\p{L}\p{N}])([^[\]…]*…))/gu;

/** The line a text ends in, or null when it ends in a block of code or a rule. */
function lastLine(node: MarkNode): MarkNode | null {
  if (LINES.has(node.type)) return node;
  const last = node.children?.at(-1);
  return last ? lastLine(last) : null;
}

/** Whether marks around these words can only be meant as marks. In `**kwargs and **args` and `2 ** 3 ** 4` they are none. */
const canMark = (words: string) =>
  words.trim() !== '' && !(/^\s/u.test(words) && /\s$/u.test(words)) && !/[^\p{P}\s]\s+$/u.test(words);

/** The nodes up to where the text was cut and those after it, or null when it was not. */
function atCut(nodes: readonly MarkNode[]): [MarkNode[], MarkNode[]] | null {
  const at = nodes.findIndex((node) => endOfCut(wordsIn([node])) > 0);
  if (at < 0) return null;
  const { type, value = '' } = nodes[at];
  if (type !== 'text') return [nodes.slice(0, at + 1), nodes.slice(at + 1)];
  const end = endOfCut(value);
  return [[...nodes.slice(0, at), text(value.slice(0, end))], filled([text(value.slice(end)), ...nodes.slice(at + 1)])];
}

/**
 * The mark of a node when it was meant as the signs it is made of: in a path or a name of a file, as in
 * `src/__tests__/a.ts`, `__init__.py`, `src/**\/*.ts` and `*.env*`, and between numbers, as in `2*30 and 4*15`.
 */
function signsOf({ type, position }: MarkNode, source: string): string | null {
  const from = position?.start.offset;
  const to = position?.end.offset;
  if (from === undefined || to === undefined || (type !== 'strong' && type !== 'emphasis')) return null;
  const mark = source.slice(from, from + (type === 'strong' ? 2 : 1));
  const inside = source.slice(from + mark.length, to - mark.length);
  const [before, after] = [source.charAt(from - 1), source.slice(to, to + 2)];
  const isSigns = mark.startsWith('_') ? before === '/' || /^(?:\/|\.\w)/.test(after)
    : (inside.startsWith('/') && /[/\w.]/.test(before)) || (inside.endsWith('/') && /^[/\w.]/.test(after))
      || (type === 'emphasis' && /^\.\w/.test(inside))
      || (/[\p{L}\p{N}]/u.test(before) && /^[\p{L}\p{N}]/u.test(after) && /\s/u.test(inside));
  return isSigns ? mark : null;
}

/**
 * The marks that the parser leaves as they are: a pair that it does not take for one, as in `**Note:**yes`,
 * and one that nothing closes. That one goes on to where the text was cut. When it was not, it marks the rest
 * of its line if it begins the line, or if the text ends there. One that nothing opens goes: the text was cut
 * out after its beginning.
 */
function settleLine(nodes: readonly MarkNode[], ends: boolean, source: string, room = { marks: MAX_OPEN_MARKS }): MarkNode[] {
  const out: MarkNode[] = [];
  const rest = [...nodes];
  while (rest.length > 0) {
    const node = rest.shift()!;
    const signs = signsOf(node, source);
    if (signs) {
      out.push(text(signs), ...node.children!, text(signs));
      continue;
    }
    const value = node.type === 'text' ? node.value ?? '' : '';
    const at = value.search(/\*\*|~~/u);
    if (at < 0 || room.marks-- <= 0) {
      out.push(node);
      continue;
    }
    const mark = value.slice(at, at + 2);
    const before = value.slice(0, at);
    const after = filled([text(value.slice(at + 2)), ...rest]);
    const soFar = wordsIn(out) + before;
    const next = wordsIn(after);
    const begins = BEGINS.test(next) && !/[\p{L}\p{N}]$/u.test(soFar);
    const cut = begins ? atCut(after) : null;
    const closer = after.findIndex((one) => one.type === 'text' && one.value!.includes(mark));
    if (closer >= 0) {
      const words = after[closer].value!;
      const inside = filled([...after.slice(0, closer), text(words.slice(0, words.indexOf(mark)))]);
      if (canMark(wordsIn(inside))) {
        out.push(text(before), { type: KIND[mark], children: inside });
        rest.splice(0, rest.length, text(words.slice(words.indexOf(mark) + 2)), ...after.slice(closer + 1));
        continue;
      }
    }
    if (cut || (begins && (ends || !soFar.trim()))) {
      const [marked, others] = cut ?? [after, []];
      out.push(text(before), { type: KIND[mark], children: settleLine(marked, ends, source, room) });
      rest.splice(0, rest.length, ...others);
      continue;
    }
    const alone = (/[\p{L}\p{N}.,:;!?)\]"'”’%…]$/u.test(soFar) ? /^(?:$|[\s.,:;!?)…])/u : ends ? CUT : /$^/u).test(next);
    out.push(text(before + (alone ? '' : mark)));
    rest.splice(0, rest.length, ...after);
  }
  return filled(out.flatMap(settleHalves));
}

/** The words with what a cut left open in them, a star or the label of a link. */
function settleHalves(node: MarkNode): MarkNode[] {
  const out: MarkNode[] = [];
  let at = 0;
  for (const half of node.type === 'text' ? node.value!.matchAll(HALF_AT_CUT) : []) {
    const [whole, marked, label] = half;
    out.push(text(node.value!.slice(at, half.index)), marked ? { type: KIND['*'], children: [text(marked)] } : text(label));
    at = half.index + whole.length;
  }
  return at === 0 ? [node] : [...out, text(node.value!.slice(at))];
}

/** What the end of the text cut through: code, a link, a picture, and a single star where the text says that it was cut. */
function settleEnd(nodes: MarkNode[]): MarkNode[] {
  const cut = /(?:…|\.\.\.)\s*$/u.test(wordsIn(nodes));
  for (let i = nodes.length - 1; i >= 0; i--) {
    const { type, value = '' } = nodes[i];
    if (type !== 'text' || !/[`[*]/u.test(value)) continue;
    const later = nodes.slice(i + 1);
    /** The line up to the mark, and in the place of all after it what the mark was the beginning of. */
    const instead = (match: RegExpExecArray, ...made: MarkNode[]) => filled([...nodes.slice(0, i), text(value.slice(0, match.index)), ...made]);
    const code = /(?<=^|[\s("'“‘[])`{1,3}([^\s`][^`]*)$/u.exec(value);
    if (code) return instead(code, { type: 'inlineCode', value: code[1] + wordsIn(later) });
    // An address that was cut is a link of its own by now, or part of the words.
    const link = (later.length === 0 || (later.length === 1 && later[0].type === 'link')) && /!?\[([^[\]]+)\]\([^\s)]*$/u.exec(value);
    if (link) return instead(link, text(link[1]));
    const label = later.length === 0 && /(?<=^|[\s("'“‘])!?\[([\p{L}\p{N}][^[\]]*)$/u.exec(value);
    if (label) return instead(label, text(label[1]));
    const star = cut && /(?<=^|[\s("'“‘[])\*{1,3}(?=[\p{L}\p{N}…]|\.\.\.)([^*]*)$/u.exec(value);
    if (star) return instead(star, { type: KIND['*'], children: filled([text(star[1]), ...later]) });
    // Half of the marks that close: the parser has taken as many for a pair, and left the others in front of it.
    const half = later[0] && /^(?:strong|emphasis)$/u.test(later[0].type) && CUT.test(wordsIn(later.slice(1))) && /(?<=^|[\s("'“‘[])\*{1,2}$/u.exec(value);
    if (half) return instead(half, { ...later[0], type: 'strong' }, ...later.slice(1));
  }
  const last = nodes.at(-1);
  return last?.children ? [...nodes.slice(0, -1), { ...last, children: settleEnd(last.children) }] : nodes;
}

/** Turns the marks that stand open into what they are meant as, and `<br>` into a new line. It changes the tree it gets, which was read from `source`. */
export function settleMarks<T extends MarkNode>(root: T, source: string): T {
  const end = lastLine(root);
  const visit = (node: MarkNode) => {
    if (!node.children) return;
    if (!LINES.has(node.type)) return node.children.forEach(visit);
    const nodes = settleLine(node.children.map((one) => (one.type === 'html' && /^<br\s*\/?>$/iu.test(one.value ?? '') ? { type: 'break' } : one)), node === end, source);
    node.children = node === end ? settleEnd(nodes) : nodes;
  };
  visit(root);
  return root;
}

const PARSER = { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] };
/** As much of a text is read for one line. What follows it stands there as it was written. */
const MAX_LINE_CHARS = 8_000;
/** Without one of these a text has no mark and no link, so nothing has to be read. */
const MARKED = /[*_~`[\]\\|<]|:\/\/|www\.|&#?\w+;|^[ \t]*(?:>|#{1,6}(?:[ \t]|$)|(?:[-+•]|\d{1,9}[.)])(?:[ \t]|$)|(?:={2,}|-{2,})[ \t]*$)/mu;
const flat = (words: string) => words.replace(/\s+/gu, ' ');
const fileOf = (url: string) => /([^/?#]+)\/?(?:[?#].*)?$/u.exec(url)?.[1] ?? '';
/** After these a sign more would be one too many. */
const HAS_SIGN = /[.,:;!?…–—][)"'”’]*$/u;

type Marks = Omit<Phrase, 'text'>;

/** The words of a text in one line, without a mark, each with how it was marked. What stood in lines of its own is set apart by signs. */
export function phrasesOf(markdown: string): Phrase[] {
  const start = markdown.slice(0, MAX_LINE_CHARS);
  // Up to a space, so that no word is cut.
  const read = start === markdown ? start : start.replace(/\s\S*$/u, '');
  if (!MARKED.test(read) || isTooMuchMarkdown(read)) {
    const words = flat(markdown).trim();
    return words ? [{ text: words }] : [];
  }
  const out: Phrase[] = [];
  /** What stands between the words so far and the next ones. */
  let gap: string | null = null;
  const put = (words: string, how: Marks) => {
    const last = out.at(-1);
    const alike = last && !how.code && !last.code && last.href === how.href && last.bold === how.bold && last.italic === how.italic && last.struck === how.struck;
    if (alike) last.text += words;
    else out.push({ text: words, ...how });
  };
  const say = (raw: string, how: Marks) => {
    let words = flat(raw);
    const last = out.at(-1);
    if (!last || gap !== null || /\s$/u.test(last.text)) words = words.trimStart();
    if (!words) return;
    if (last && gap !== null) {
      last.text = last.text.trimEnd();
      put(HAS_SIGN.test(last.text) ? ' ' : gap, {});
    }
    gap = null;
    put(words, how);
  };
  const apart = (sign: string) => { if (gap === null || gap === ' ') gap = sign; };
  const each = (nodes: readonly MarkNode[] = [], how: Marks = {}) => { for (const node of nodes) walk(node, how); };
  const walk = (node: MarkNode & { ordered?: boolean | null; start?: number | null }, how: Marks) => {
    switch (node.type) {
      case 'text': case 'html': return say(node.value ?? '', how);
      case 'break': return say(' ', how);
      case 'inlineCode': return say(node.value ?? '', { ...how, code: true });
      case 'image': return say(node.alt || fileOf(node.url ?? '') || 'Picture', how);
      case 'strong': return each(node.children, { ...how, bold: true });
      case 'emphasis': return each(node.children, { ...how, italic: true });
      case 'delete': return each(node.children, { ...how, struck: true });
      case 'link': return each(node.children, node.url ? { ...how, href: node.url } : how);
      case 'definition': case 'footnoteDefinition': case 'footnoteReference': case 'thematicBreak': return;
      case 'code':
        apart(' ');
        say((node.value ?? '').trim(), { code: true });
        return apart(' ');
      case 'heading':
        apart(' ');
        each(node.children);
        return apart(': ');
      case 'list':
        apart(': ');
        node.children?.forEach((item, index) => {
          if (index > 0) apart(node.ordered ? ' ' : ', ');
          if (node.ordered) say(`${(node.start ?? 1) + index}. `, {});
          each(item.children);
        });
        return apart('. ');
      case 'table':
        apart(': ');
        node.children?.forEach((row, index) => {
          if (index > 0) apart('; ');
          row.children?.forEach((cell, column) => { if (column > 0) apart(', '); each(cell.children); });
        });
        return apart('. ');
      case 'root': case 'blockquote':
        return each(node.children);
      default:
        apart(' ');
        each(node.children, how);
        return apart(' ');
    }
  };
  const source = normalizeTypedBullets(read.replace(/\r\n?/gu, '\n'));
  walk(settleMarks(fromMarkdown(source, PARSER) as MarkNode, source), {});
  say(markdown.slice(read.length), {});
  const last = out.at(-1);
  // Nothing but marks, such as `---`
  if (!last) return flat(markdown).trim() ? [{ text: flat(markdown).trim() }] : [];
  last.text = last.text.trimEnd();
  return out.filter((phrase) => phrase.text);
}

/** The words of a text in one line, without a mark. */
export const plainWords = (markdown: string): string => phrasesOf(markdown).map((phrase) => phrase.text).join('');
