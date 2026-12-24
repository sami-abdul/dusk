import type { MdNode } from './remarkLocalMedia';

/**
 * What people and agents write is read as Markdown in no time. Some texts, made for it or broken, send
 * the reader back over what it has, again and again, and the page stands still for minutes. So its work
 * is counted, and a text that takes too much of it shows as it was written.
 *
 * The count is in steps and not in seconds: a message looks the same on every device, each time it is
 * drawn. A step is about what one character takes. Whatever goes back is counted by how far it goes.
 */
export class TooMuchMarkdown extends Error {}

/** A text over this length is a log or a whole file, and is not read at all. */
export const MAX_MARKDOWN_CHARS = 60_000;
/** What a text may take: some steps to begin with, and some for each character. That is a second for the longest one on a computer. */
const FIRST_STEPS = 2_000_000;
const STEPS_EACH = 130;
/** Lists in lists and quotes in quotes, deeper than this, end the drawing of a page in an error. */
const MOST_DEPTH = 200;

type Spend = (steps: number) => void;

function budget(length: number): Spend {
  let left = FIRST_STEPS + STEPS_EACH * length;
  return (steps) => {
    left -= steps;
    if (left < 0) throw new TooMuchMarkdown();
  };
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
function weigh(tree: MdNode, spend: Spend): void {
  const open: [node: MdNode, depth: number][] = [[tree, 0]];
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
    if (type === 'text') {
      // A line ends in a break of its own.
      spend(400 * (value.split('\n').length - 1));
      // A mail address is looked for from each character of a word.
      for (const word of value.split(/\s+/)) spend(word.length ** 2 / 100);
    }
    if (type === 'linkReference' || type === 'imageReference') uses++;
    if (type === 'definition') address = Math.max(address, (url?.length ?? 0) + (title?.length ?? 0));
    for (const child of children) open.push([child, depth + 1]);
  }
  spend(uses * address);
}

/** The plugin for one drawing of a text of this length. It has to be the last one, so that it sees each character before the others do. */
export const remarkLimits = (length: number) =>
  function (this: { data: () => object }): void {
    const spend = budget(length);
    const data = this.data() as { micromarkExtensions?: object[]; fromMarkdownExtensions?: object[] };
    (data.micromarkExtensions ??= []).push(countsWork(spend));
    (data.fromMarkdownExtensions ??= []).unshift({ transforms: [(tree: MdNode) => weigh(tree, spend)] });
  };
