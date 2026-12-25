/**
 * What a text in Markdown says where it stands in one line: a row of a list, a title, a notice, an alert on
 * a locked phone. `RichContent` of the web app draws a whole text as a page. Both read it with one parser,
 * and `settleMarks` closes for both what the writer, or the end of the text, left open.
 */
import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import { gfm } from 'micromark-extension-gfm';
import { markdownLimits, TooMuchMarkdown } from './markdown-limits.js';

/** The few fields of a parsed text that are read here. */
export interface MarkNode {
  type: string;
  value?: string;
  url?: string;
  alt?: string | null;
  ordered?: boolean | null;
  start?: number | null;
  data?: { hProperties?: Record<string, unknown>; [key: string]: unknown };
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

/** `> 1 week`, `>500` and `>= 5`, but not the quote of a numbered list. */
const MORE_THAN = '>(?=[ \\t]*(?:=|[~$€£¥]?\\d(?!\\d*[.)][ \\t])))';
const IN_ITEM = new RegExp(`^([ \\t]*(?:(?:[-*+]|\\d{1,9}[.)])[ \\t]+)+)(${MORE_THAN})`, 'u');
/** `> 1 week`, `+ 10%`, `- 10%`, `# of seats: 5` */
const IN_ONE_LINE = new RegExp(`^( {0,3})(${MORE_THAN}|\\+(?=[ \\t]+[^-+*>\\s])|-(?=[ \\t]+(?:[$€£¥]|\\d[\\d.,]*[ \\t]*(?:[%$€£¥]|$)))|#(?=[ \\t]+of\\b))`, 'u');

/** The text as it is read: typed bullets are a list, and a sign that begins a line and belongs to its words is no mark. */
export function sourceOf(body: string): string {
  const source = normalizeTypedBullets(body);
  if (!source.trim().includes('\n')) return source.replace(IN_ONE_LINE, '$1\\$2').replace(IN_ITEM, '$1\\$2');
  if (!/^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t].*>/mu.test(source)) return source;
  return linesOf(source).map(({ line, fenced }) => (fenced ? line : line.replace(IN_ITEM, '$1\\$2'))).join('\n');
}

/** The nodes that hold a line of words. */
const LINES = new Set(['paragraph', 'heading', 'tableCell']);
/** Nobody leaves more marks open in one line. */
const MAX_OPEN_MARKS = 50;
const KIND: Record<string, string> = { '**': 'strong', '~~': 'delete', '*': 'emphasis' };
/** The node of a mark. Three stars are two marks, one in the other. */
const marked = (mark: string, children: MarkNode[]): MarkNode =>
  (mark === '***' ? { type: 'strong', children: [{ type: 'emphasis', children }] } : { type: KIND[mark], children });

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

/** Signs that are no mark stand as these until every mark is read, so that nothing takes them for one. */
const SIGNS = '*_~`[';
const hide = (words: string) => words.replace(/[*_~`[]/gu, (sign) => String.fromCharCode(0xfdd0 + SIGNS.indexOf(sign)));
const show = (words: string) => words.replace(/[\ufdd0-\ufdd4]/gu, (sign) => SIGNS.charAt(sign.charCodeAt(0) - 0xfdd0));
const shown = (node: MarkNode): MarkNode => ({
  ...node, ...(node.value !== undefined && { value: show(node.value) }), ...(node.children && { children: node.children.map(shown) }),
});

/** A number, or a letter of a script that sets its words apart. */
const [WORD_ENDS, WORD_BEGINS] = [/[\p{sc=Latin}\p{sc=Greek}\p{sc=Cyrillic}\p{N}]$/u, /^[\p{sc=Latin}\p{sc=Greek}\p{sc=Cyrillic}\p{N}]/u];
/** So stand the signs of a sum and of a name: `2*30`, `a*b*c`, `HEAD~1`. */
const isBetween = (before: string, after: string) => WORD_ENDS.test(before) && WORD_BEGINS.test(after);
/** `"*"`, `'**'`, `<*>` */
const isQuoted = (before: string, after: string) => /(?:"\n"|'\n'|“\n”|‘\n’|<\n>)/u.test(`${before.slice(-1)}\n${after.charAt(0)}`);
/** Names that code writes between underscores: `__init__`, `__post_init__`. Any other word there is a bold one, as in `__not__` and `__new__`. */
const NAME = new RegExp(`^(?:\\w*[a-zA-Z\\d]_\\w*|${[
  'init|main|name|file|doc|dict|module|version|author|annotations|future|slots|class|hash|len|bool|str|repr|bytes|eq|ne|lt|le|gt|ge|call|del|enter|exit|iter',
  '(?:get|set|del)(?:attr|item|state)|getattribute|await|deepcopy|bases|mro|qualname|wrapped',
  'proto|dirname|filename|typename|tests|mocks|snapshots|fixtures|pycache|DEV|PROD|PURE|FILE|LINE|DIR',
].join('|')})$`);

/**
 * The mark of a node that is none, though the parser took its signs for a pair. They belong to a path or a pattern for
 * files (`src/__tests__/a.ts`, `src/**\/*.ts`, `"dist/*" and "build/*"`, `*.ts,*.js`), to a name (`__init__`), to a sum
 * (`2*30 and 4*15`, `HEAD~3..HEAD~1`), to a query (`count(*), sum(*)`) or in the place of a secret (`a=***&b=***`). A path
 * that lost them would be another one.
 */
function signsOf({ type, position }: MarkNode, source: string): string | null {
  const from = position?.start.offset;
  const to = position?.end.offset;
  if (from === undefined || to === undefined || !/^(?:strong|emphasis|delete)$/.test(type)) return null;
  const sign = source.charAt(from);
  const mark = type !== 'emphasis' && source.charAt(from + 1) === sign ? sign + sign : sign;
  // `***` is two marks, one in the other. Both have the same neighbours.
  const past = (at: number, step: 1 | -1) => { for (let i = 0; i < 3 && source.charAt(step > 0 ? at : at - 1) === sign; i++) at += step; return at; };
  const [start, end, first, last] = [past(from, -1), past(to, 1), past(from, 1), past(to, -1)];
  const [before, after] = [source.slice(Math.max(0, start - 1), start), source.slice(end, end + 2)];
  const begins = source.slice(first, first + 2);
  const words = last - first < 50 ? source.slice(first, last) : null;
  const goesOn = /^(?:\/|\.\w)/.test(after);
  const ends = source.charAt(last - 1);
  const count = first - start;
  const isPath = (/[-/.]/.test(before) && /^[-/.:]/.test(begins)) || (count === 1 && /^\.[\w{*]/.test(begins))
    || (ends === '/' && (before === '/' || begins.startsWith('/') || goesOn)) || (goesOn && begins.startsWith('/')) || (sign === '_' && words !== null && !/\s/.test(words) && (/[/\\]/.test(before) || goesOn || after.startsWith('\\')));
  const isName = mark === '__' && (before === '.' || /^[(=[]/.test(after) || (words !== null && NAME.test(words)));
  const isBare = words !== null && /^[!-/:-@[-`{-~\s]*$/.test(words);
  const isAlone = isBare ? mark.length === 1 || /[\w./-]/.test(before + after.charAt(0)) : /^[,;)\]}|]/.test(begins) || isQuoted(before, begins);
  const isSecret = (count === 3 && /[=:]/.test(before) && ends === before && !WORD_BEGINS.test(begins)) || (begins.startsWith('@') && after.startsWith('@'));
  const isTerm = WORD_ENDS.test(before) || /[)\]]/.test(before);
  const isSum = isBetween(before, after) || (count === 1 && sign === '*' && isTerm && (/^[([$€£¥]/.test(after) || WORD_BEGINS.test(after)))
    || (count === 2 && sign === '*' && WORD_BEGINS.test(after) && isPower(source.slice(Math.max(0, start - AROUND), start), source.slice(first, first + AROUND)));
  return isSum || isPath || isName || isAlone || isSecret ? mark : null;
}

/** So much of a line is read on each side of a sign. */
const AROUND = 100;

/** Stars in the place of a secret or of a part of a number: `app:***@db.example`, `Password: ***`, `sk-***1234`, `Visa **4242`. */
function isMask(run: string, before: string, after: string): boolean {
  if (after.startsWith('@')) return /[\w:=/.-]$/.test(before);
  if (/^\d{4}(?!\d)/.test(after) && /(?:visa|mastercard|amex|card|account|iban|ending|ending (?:in|with)|\ufdd0)\s+$/iu.test(before)) return true;
  if (run.length === 2) return false;
  const begins = !/[\p{sc=Latin}\p{N}:=/@#&._-]$/u.test(before) && /^[^\s\p{Pe}\p{Pf}.,:;!?…=|/@-]/u.test(after);
  // The end of `all of it***`, and not of `ghp_ab12***` or `d***`
  const ends = /[\p{L}\p{N}.!?…)\]]["'”’]?$/u.test(before) && /^(?:$|[\s.,:;!?)\]}…"'”’])/u.test(after) && !/(?:[\d_-]\S*|(?:^|[\s(])\S)$/u.test(before);
  return run.length === 3 && !begins && !ends && !/^(?:…|\.\.\.)/u.test(after);
}

/** `(a+b)**2`, `x[i]**n`, `(1+r)**years`. In `[Urgent]**Approve the list` no sum stands in the brackets. */
const isPower = (before: string, after: string) => /(?:[\w)\]][([]|[([\])][^()[\]]*[-+*\ufdd0/^%])[^()[\]]*[)\]]$/.test(before)
  && /^[-+]?(?:[\d(]|[a-z](?!\w)|[a-z]\w*\s*(?:$|[-+*/%=<>),.;\]]))/i.test(after);

/** What stands before a pointer in C, and before an object that Python takes apart, also when it is the second one: `pass **a and **b`. */
const [POINTER, UNPACKED] = ['char|int|void|const|struct|unsigned|FILE', 'double|float|(?:[Pp]ass|[Uu]npack|[Ss]pread|[Ee]xpand)(?:e?s|ed|ing)?']
  .map((words) => new RegExp(`(?:^|[\\s(])(?:${words})\\s+(?:\\ufdd0+\\w+(?:,| and| or)\\s+)*$`));

/** Whether signs that the parser left alone are no mark: they belong to a path, a sum, a secret or code. */
function isNoMark(run: string, before: string, after: string, isOpen: boolean): boolean {
  if (run.length > 3 || isQuoted(before, after) || (/(?:^|[\s({[])$/.test(before) && /^[,;)\]}|]/.test(after))) return true;
  // `src/**`, `dist/*`, `feature-*`, `**/*.ts`, `*.log`
  if ((/[-/]$/.test(before) && !/^[\p{L}\p{N}]/u.test(after)) || after.startsWith('/') || (run === '*' && /^\.\w/.test(after))) return true;
  if (!run.startsWith('*')) return false;
  if (!isOpen && (isMask(run, before, after) || isPower(before, after))) return true;
  // Python takes values apart so: `**kwargs`, `f(*items, **options)`, `{**a, **b}`.
  if (!/(?:^|[\s({[,])$/.test(before)) return false;
  if (/^(?:kw)?args\b/.test(after) || (POINTER.test(before) && /^[a-z_]/i.test(after))) return true;
  if (UNPACKED.test(before) && /^(?!(?:the|an?|this|that|all|your|our)\b)[a-z_]\w*(?:$|[\s,;)]|\.(?:$|\s))/i.test(after) && endOfCut(after) === 0 && !/[^\s*]\*\*|[.:!?]\s+\*\*/.test(after)) return true;
  const next = /^[\w.]+(?:\[[^\]]*\]|\([^)]*\))?\s*([)\]},])/.exec(after)?.[1];
  const inBrackets = /[({[][^({[\])}]*$/.exec(before)?.[0];
  // In `(**Default: **yes)` the second one closes a mark.
  if (!next || inBrackets?.includes('**')) return false;
  return /[({[,]\s*$/.test(before) ? next !== ',' || inBrackets !== undefined : next !== ',' && inBrackets !== undefined;
}

/** A path of Windows or a pattern: `C:\Users\dana\.cache`, `\d+\.\d+`. Its backslashes stand for themselves, the one in `snake\_case` does not. */
const BACKSLASHES = /^(?:(?:[a-z]:|\.{1,2})\\[^\\]|(?:[^\\]|\\[^\p{L}\p{N}])*\\[\p{L}\p{N}])/iu;
const ESCAPED = /\\[!-/:-@[-`{-~]/g;

/** The words of a text with the signs hidden that the writer escaped, as in `\*\*`, and with the backslashes that the parser took out of a path. */
function withoutEscaped(node: MarkNode, source: string): MarkNode {
  const [from, to] = [node.position?.start.offset ?? 0, node.position?.end.offset ?? 0];
  const written = source.slice(from, to);
  if (!written.includes('\\')) return node;
  const read = node.value!;
  const out: string[] = [];
  let end = 0;
  const others = written.split(/(\s+)/u).map((word, i, { length }) => {
    if (!word.includes('\\')) return word;
    // A path can go on in the nodes beside this one, as `src\__tests__\a.ts` does.
    const whole = (i > 0 ? '' : /\S*$/u.exec(source.slice(Math.max(0, from - AROUND), from))![0]) + word + (i < length - 1 ? '' : /^\S*/u.exec(source.slice(to, to + AROUND))![0]);
    const words = word.replace(ESCAPED, (sign) => sign.slice(1));
    const at = BACKSLASHES.test(whole.replace(/^[*_~`["'(]+/, '')) ? read.indexOf(words, end) : -1;
    if (at < 0) return word;
    out.push(read.slice(end, at), word.replace(ESCAPED, hide));
    end = at + words.length;
    return word.replace(ESCAPED, '');
  }).join('');
  const signs = (others.match(/\\?[*_~`[]|\\\\/g) ?? []).filter((one) => one !== '\\\\');
  let at = 0;
  return text((out.join('') + read.slice(end)).replace(/[*_~`[]/g, (sign) => (signs[at++]?.length === 2 ? hide(sign) : sign)));
}

/** A line with every sign hidden that is no mark. */
function withoutSigns(nodes: readonly MarkNode[], source: string): MarkNode[] {
  const apart = (node: MarkNode): MarkNode[] => {
    if (node.type === 'text') return [withoutEscaped(node, source)];
    if (!node.children) return [node];
    const signs = signsOf(node, source);
    return signs ? [text(signs), ...node.children.flatMap(apart), text(signs)] : [{ ...node, children: withoutSigns(node.children, source) }];
  };
  const line = filled(nodes.flatMap(apart));
  let isOpen = false;
  return line.map((node, i) => {
    const value = node.type === 'text' ? node.value! : '';
    if (!/\*|~~/.test(value)) return node;
    let before = wordsIn(line.slice(Math.max(0, i - 1), i));
    const after = wordsIn(line.slice(i + 1, i + 2)).slice(0, AROUND);
    const out: string[] = [];
    let at = 0;
    for (const { 0: run, index } of value.matchAll(/\*+|~{2,}/g)) {
      const end = index + run.length;
      before = (before + value.slice(Math.max(at, index - AROUND), index)).slice(-AROUND);
      const isSign = isBetween(value.slice(Math.max(0, index - 1), index), value.charAt(end)) || isNoMark(run, before, value.slice(end, end + AROUND) + (value.length < end + AROUND ? after : ''), isOpen);
      const signs = isSign ? hide(run) : run;
      if (signs === run && run.length > 1 && run.startsWith('*')) isOpen = !isOpen;
      out.push(value.slice(at, index), signs);
      before += signs;
      at = end;
    }
    return text(out.join('') + value.slice(at));
  });
}

/** What stands where the rest of a text was cut off. */
const CUT = /^(?:…|\.\.\.)?\s*$/u;
/** Where the first such sign in some words ends, or 0 without one. A title that is made of two cut texts has one in the middle. */
function endOfCut(words: string): number {
  const [sign, dots] = [words.indexOf('…'), words.indexOf('...')];
  if (sign < 0 && dots < 0) return 0;
  return dots < 0 || (sign >= 0 && sign < dots) ? sign + 1 : dots + 3;
}
/** What can follow a mark that begins something. */
const BEGINS = /^(?:\.\p{L}|~\d|:[\w+-]+:|[^\s\p{Pe}\p{Pf}.,:;!?…*~=|])/u;
/** A star, or the bracket of a link, that was cut from its other half. */
const HALF_AT_CUT = /(?<=^|[\s("'“‘])(?:\*{1,3}(?=[\p{L}\p{N}\p{Extended_Pictographic}])([^*…]*…)|!?\[(?=[\p{L}\p{N}])([^[\]…]*…)(?![^[\]]*\]))/gu;
/** Whether the words after a bracket are the label of a link, and not numbers, as in `[0, 1)` and `[1, 2, 3…`. */
const isLabel = (words: string) => !/^[\d.]+\s*,/.test(words) && !/^[^()]*\)/.test(words);

/** The line a text ends in, or null when it ends in a block of code or a rule. */
function lastLine(node: MarkNode): MarkNode | null {
  if (LINES.has(node.type)) return node;
  const last = node.children?.at(-1);
  return last ? lastLine(last) : null;
}

/** Whether marks around these words can be meant as marks. In `pass **a and **b` both are beginnings, and in `2 ** 3 ** 4` they stand for themselves. */
const canMark = (words: string, after: string) => words.trim() !== ''
  && !(/^\s/u.test(words) && /\s$/u.test(words)) && !(/[^\p{P}\s]\s+$/u.test(words) && /^\S/u.test(after));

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
 * The marks that the parser leaves as they are: a pair that it does not take for one, as in `**Note:**yes`, and one
 * that nothing closes. That one goes on to where the text was cut, or else to the end of its line. One that nothing
 * opens goes: the text was cut out after its beginning.
 */
function settleLine(nodes: readonly MarkNode[], room: { marks: number }): MarkNode[] {
  const out: MarkNode[] = [];
  const rest = [...nodes];
  while (rest.length > 0) {
    const node = rest.shift()!;
    const value = node.type === 'text' ? node.value! : '';
    const { 0: mark, index: at } = /\*{2,3}|~~/u.exec(value) ?? { 0: '', index: 0 };
    if (!mark || room.marks-- <= 0) {
      out.push(node);
      continue;
    }
    const before = value.slice(0, at);
    const after = filled([text(value.slice(at + mark.length)), ...rest]);
    const soFar = wordsIn(out) + before;
    const next = wordsIn(after);
    // Code and links are apart from the words beside them, also without a blank.
    const begins = BEGINS.test(next) && !WORD_ENDS.test(before || (out.at(-1)?.type === 'text' ? soFar : ''));
    const closer = begins || /^\s/u.test(next) && !/\S$/u.test(soFar) ? after.findIndex((one) => one.type === 'text' && one.value!.includes(mark)) : -1;
    if (closer >= 0) {
      const words = after[closer].value!;
      const inside = filled([...after.slice(0, closer), text(words.slice(0, words.indexOf(mark)))]);
      const others = filled([text(words.slice(words.indexOf(mark) + mark.length)), ...after.slice(closer + 1)]);
      if (canMark(wordsIn(inside), wordsIn(others))) {
        out.push(text(before), marked(mark, settleLine(inside, room)));
        rest.splice(0, rest.length, ...others);
        continue;
      }
    }
    if (begins) {
      const [words, others] = atCut(after) ?? [after, []];
      out.push(text(before), marked(mark, settleLine(words, room)));
      rest.splice(0, rest.length, ...others);
      continue;
    }
    const isAlone = (/\S$/u.test(soFar) ? /^(?:$|[\s.,:;!?)\]}…"'”’])/u : CUT).test(next);
    out.push(text(before + (isAlone ? '' : mark)));
    rest.splice(0, rest.length, ...after);
  }
  return filled(out.flatMap(settleHalves));
}

/** A line with what its words, its bold words and the labels of its links leave open. */
const settled = (nodes: readonly MarkNode[], room: { marks: number }): MarkNode[] =>
  settleLine(nodes.map((node) => (node.children ? { ...node, children: settled(node.children, room) } : node)), room);

/** The words with what a cut left open in them, a star or the label of a link. */
function settleHalves(node: MarkNode): MarkNode[] {
  const out: MarkNode[] = [];
  let at = 0;
  for (const half of node.type === 'text' ? node.value!.matchAll(HALF_AT_CUT) : []) {
    const [whole, words, label] = half;
    if (label && !isLabel(label)) continue;
    out.push(text(node.value!.slice(at, half.index)), words ? marked('*', [text(words)]) : text(label));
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
    const label = /(?<=^|[\s("'“‘])!?\[([\p{L}\p{N}][^[\]]*|$)$/u.exec(value);
    const words = label ? label[1] + wordsIn(later) : '';
    if (label && (label[1] || /^(?:strong|emphasis)$/.test(later[0]?.type)) && !words.includes(']') && isLabel(words)) return instead(label, text(label[1]), ...later);
    const star = cut && /(?<=^|[\s("'“‘[])\*{1,3}(?=[\p{L}\p{N}…]|\.\.\.)([^*]*)$/u.exec(value);
    if (star) return instead(star, marked('*', filled([text(star[1]), ...later])));
    // Half of the marks that close: the parser has taken as many for a pair, and left the others in front of it.
    const half = later[0] && /^(?:strong|emphasis)$/u.test(later[0].type) && CUT.test(wordsIn(later.slice(1))) && /(?<=^|[\s("'“‘[])\*{1,2}$/u.exec(value);
    if (half) return instead(half, { ...later[0], type: 'strong' }, ...later.slice(1));
  }
  const last = nodes.at(-1);
  return last?.children ? [...nodes.slice(0, -1), { ...last, children: settleEnd(last.children) }] : nodes;
}

/**
 * Keeps each item's own number from the source when an ordered list repeats, skips or restarts
 * numbers. A list whose items all carry the same number (such as `1.` on every line) is still
 * counted as usual.
 */
function keepListNumbers(list: MarkNode, source: string): void {
  const items = list.children ?? [];
  const numbers: number[] = [];
  for (const item of items) {
    const from = item.position?.start.offset;
    if (from === undefined) return;
    const match = /^[ \t]*(\d{1,9})[.)]/u.exec(source.slice(from, from + 16));
    if (!match) return;
    numbers.push(Number(match[1]));
  }
  if (numbers.length > 1 && numbers.every((n) => n === 1)) return;
  const start = list.start ?? 1;
  if (numbers.every((n, i) => n === start + i)) return;
  items.forEach((item, i) => {
    item.data = { ...item.data, hProperties: { ...item.data?.hProperties, value: numbers[i] } };
  });
}

/**
 * Turns the marks that stand open into what they are meant as, those that are none back into signs, and `<br>` into a new
 * line. Also keeps the source numbers of ordered lists. It changes the tree it gets, which was read from `source`.
 */
export function settleMarks<T extends MarkNode>(root: T, source: string): T {
  const end = lastLine(root);
  const visit = (node: MarkNode) => {
    if (!node.children) return;
    if (node.type === 'list' && node.ordered) keepListNumbers(node, source);
    if (!LINES.has(node.type)) return node.children.forEach(visit);
    const line = node.children.map((one) => (one.type === 'html' && /^<br\s*\/?>$/iu.test(one.value ?? '') ? { type: 'break' } : one));
    const nodes = settled(withoutSigns(line, source), { marks: MAX_OPEN_MARKS });
    node.children = (node === end ? settleEnd(nodes) : nodes).map(shown);
  };
  visit(root);
  return root;
}

/** The tree of a text that is read for one line, or null when that takes too long. A list has many of them, so each may take less than a page. */
function treeOf(source: string): MarkNode | null {
  const limits = markdownLimits(100_000 + 150 * source.length);
  try {
    return settleMarks(fromMarkdown(source, { extensions: [gfm(), limits.text], mdastExtensions: [limits.tree, gfmFromMarkdown()] }) as MarkNode, source);
  } catch (error) {
    if (error instanceof TooMuchMarkdown) return null;
    throw error;
  }
}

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
  const tree = MARKED.test(read) ? treeOf(sourceOf(read.replace(/\r\n?/gu, '\n'))) : null;
  if (!tree) {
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
  const walk = (node: MarkNode, how: Marks) => {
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
          if (node.ordered) {
            const value = item.data?.hProperties?.value;
            say(`${typeof value === 'number' ? value : (node.start ?? 1) + index}. `, {});
          }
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
  walk(tree, {});
  say(markdown.slice(read.length), {});
  const last = out.at(-1);
  // Nothing but marks, such as `---`
  if (!last) return flat(markdown).trim() ? [{ text: flat(markdown).trim() }] : [];
  last.text = last.text.trimEnd();
  return out.filter((phrase) => phrase.text);
}

/** The words of a text in one line, without a mark. */
export const plainWords = (markdown: string): string => phrasesOf(markdown).map((phrase) => phrase.text).join('');
