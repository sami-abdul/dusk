/**
 * How much work a text may be for the reader of Markdown.
 *
 * What people and agents write is read in no time. Some texts, made for it or broken, send the reader
 * back over what it has, again and again, and the page stands still for minutes. So its work is counted,
 * and a text that takes too much of it shows as it was written.
 *
 * The count is in steps and not in seconds: a message looks the same on every device, each time it is
 * drawn. A step is about what one character takes. Whatever goes back is counted by how far it goes.
 */

/** Thrown by the reader where a text takes more than it may. */
export class TooMuchMarkdown extends Error {}

/** A text over this length is a log or a whole file, and is not read at all. */
export const MAX_MARKDOWN_CHARS = 60_000;
/** The steps for a message that is drawn as a page: some to begin with, and some for each character. That is a second for the longest one on a computer. */
export const pageSteps = (length: number): number => 2_000_000 + 150 * length;
/** Lists in lists and quotes in quotes, deeper than this, end the drawing of a page in an error. */
const MOST_DEPTH = 200;

type Spend = (steps: number) => void;

/** The few fields of a tree (mdast) that say what it takes to draw it. */
interface TreeNode {
  type: string;
  value?: string;
  url?: string;
  title?: string | null;
  children?: TreeNode[];
}

/** The few parts of the reader (micromark) that are needed here. */
type Code = number | null;
type State = (code: Code) => State | undefined;
type Attempt = (...tries: unknown[]) => State;
interface Token {
  type: string;
  _open?: boolean;
  _close?: boolean;
  _balanced?: boolean;
}
interface Reader {
  events: [kind: 'enter' | 'exit', token: Token, context: unknown][];
  parser: { lazy: Record<number, boolean> };
  now: () => { line: number };
}
interface Effects {
  consume: (code: Code) => void;
  enter: (type: string, fields?: object) => Token;
  exit: (type: string) => Token;
  attempt: Attempt;
  check: Attempt;
  interrupt: Attempt;
}
/** What one part of the reader does besides going over characters. */
interface Work {
  tries?: (code: Code) => void;
  enters?: (type: string) => void;
  consumes?: (code: Code) => void;
}

const endsLine = (code: Code): boolean => code !== null && code < -2;
const opensLabel = ({ type, _balanced }: Token): boolean => (type === 'labelLink' || type === 'labelImage') && !_balanced;

const CONTAINERS = new Set(['blockQuote', 'listOrdered', 'listUnordered', 'gfmFootnoteDefinition']);

/** Quotes, lists and footnotes. */
function containers(reader: Reader, effects: Effects, spend: Spend): Work {
  const { exit } = effects;
  let tried = 0;
  let ended = false;
  // Where one ends inside of the text, all that came before is moved, once for each such line.
  effects.exit = (type) => {
    if (!ended && CONTAINERS.has(type)) {
      ended = true;
      spend(reader.events.length / 2);
    }
    return exit(type);
  };
  // Each mark on a line goes through those that stand open. A line takes at most three tries for each level.
  for (const how of ['attempt', 'check', 'interrupt'] as const) {
    const real = effects[how];
    effects[how] = (...tries) => {
      const begin = real(...tries);
      return (code) => {
        if (++tried > 3 * MOST_DEPTH) throw new TooMuchMarkdown();
        spend(tried);
        return begin(code);
      };
    };
  }
  return {
    consumes: (code) => {
      if (!endsLine(code)) return;
      // What a line takes, however short it is.
      spend(300);
      tried = 0;
      ended = false;
    },
  };
}

/** Headings, tables, code and paragraphs. */
function blocks(reader: Reader, _effects: Effects, spend: Spend): Work {
  let cells = 0;
  return {
    enters: (type) => {
      // Each cell of a table is looked for among all that came before it.
      if (type === 'tableCellDivider') spend(++cells / 10);
      // The line under a heading moves all that came before.
      if (type === 'setextHeadingLine') spend(reader.events.length / 2);
    },
    // A line that goes on with a quote or a list without its mark sends the reader through all blocks before it.
    consumes: (code) => { if (endsLine(code) && reader.parser.lazy[reader.now().line]) spend(2 * reader.events.length); },
  };
}

/** What stands in a paragraph, a heading or a cell. */
function words(reader: Reader, _effects: Effects, spend: Spend): Work {
  /** No label is open before this event. */
  let clean = 0;
  /** Where the last label that is still open begins, or -1. */
  const openLabel = () => {
    const { events } = reader;
    let at = events.length;
    while (at-- > clean && !opensLabel(events[at][1]));
    if (at < clean) clean = events.length;
    return at < clean ? -1 : at;
  };
  /** Each mark that may end something looks for the one that began it, and what is between them is moved. */
  const pairUp = (from: number) => {
    let opened = 0;
    for (let at = from; at < reader.events.length; at++) {
      const [kind, { _open, _close }] = reader.events[at];
      if (kind === 'exit') continue;
      if (_close) spend(3 * opened + (at - from) / 8);
      if (_open) opened++;
    }
  };
  return {
    tries: (code) => {
      if (code !== 93) return;
      const from = openLabel();
      if (from < 0) return spend(reader.events.length / 2);
      // What stands in a label is read once more when the label ends.
      spend(8 * (reader.events.length - from));
      pairUp(from);
    },
    enters: (type) => {
      clean = Math.min(clean, reader.events.length);
      if (type !== 'data') return;
      // In a label that is still open, each word looks back for its beginning.
      const from = openLabel();
      if (from >= 0) spend(reader.events.length - from);
    },
    consumes: (code) => {
      if (code !== null) return;
      // At the end the pieces are put together, and each time all that follow move up.
      spend(reader.events.length ** 2 / 128);
      pairUp(0);
    },
  };
}

/** Where each part may begin something. Named here by its code, the count comes before every other rule for that character. */
const PARTS = [
  ['document', [null, ...codesOf('*+-0123456789>[')], containers],
  ['flowInitial', [null, -2, -1, ...codesOf(' ')], blocks],
  ['flow', [null, ...codesOf('#*-<=_`~')], blocks],
  ['contentInitial', [null, ...codesOf('[')], () => ({})],
  ['text', [-5, -4, -3, ...codesOf('!&*<[\\]_`~')], words],
] as const;

function codesOf(marks: string): number[] {
  return [...marks].map((mark) => mark.charCodeAt(0));
}

function countsWork(spend: Spend) {
  const seen = new WeakMap<Effects, Work>();
  const count = (reader: Reader, effects: Effects, work: Work) => {
    const { consume, enter } = effects;
    effects.consume = (code) => {
      spend(1);
      work.consumes?.(code);
      consume(code);
    };
    effects.enter = (type, fields) => {
      spend(16);
      work.enters?.(type);
      return enter(type, fields);
    };
    seen.set(effects, work);
    return work;
  };
  return Object.fromEntries(
    PARTS.map(([part, codes, workOf]) => {
      const watch = {
        partial: true,
        tokenize(this: Reader, effects: Effects, _ok: State, nok: State): State {
          const work = seen.get(effects) ?? count(this, effects, workOf(this, effects, spend));
          return (code) => {
            work.tries?.(code);
            return nok(code);
          };
        },
      };
      return [part, Object.fromEntries(codes.map((code) => [String(code), watch]))];
    })
  );
}

/** What it takes to draw the tree. No function here calls itself: a deep tree is one of the things it looks for. */
function weigh(tree: TreeNode, spend: Spend): void {
  const open: [node: TreeNode, depth: number][] = [[tree, 0]];
  let uses = 0;
  let address = 0;
  for (let next = open.pop(); next; next = open.pop()) {
    const [{ type, value = '', url, title, children = [] }, depth] = next;
    if (depth > MOST_DEPTH) throw new TooMuchMarkdown();
    spend(type === 'code' ? 12_000 : 200);
    // Short rows are filled up to the width of the first one.
    if (type === 'table') spend(200 * children.length * (children[0]?.children?.length ?? 0));
    // Each item of a list asks all the others whether there is a blank line between them.
    if (type === 'list') spend(children.length ** 2 / 2);
    // A mail address is looked for from each character of a word.
    if (type === 'text') for (const word of value.split(/\s+/)) spend(word.length ** 2 / 100);
    if (type === 'linkReference' || type === 'imageReference') uses++;
    if (type === 'definition') address = Math.max(address, (url?.length ?? 0) + (title?.length ?? 0));
    for (const child of children) open.push([child, depth + 1]);
  }
  spend(uses * address);
}

/**
 * Counts one reading, and ends it after `most` steps. `text` goes to the reader after every other extension,
 * because the last one sees each character first, and `tree` to the maker of the tree before every other.
 */
export function markdownLimits(most: number): { text: object; tree: { transforms: ((tree: TreeNode) => void)[] } } {
  let left = most;
  const spend: Spend = (steps) => {
    left -= steps;
    if (left < 0) throw new TooMuchMarkdown();
  };
  return { text: countsWork(spend), tree: { transforms: [(tree) => weigh(tree, spend)] } };
}
