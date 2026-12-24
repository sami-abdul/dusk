import type { MdNode } from './remarkLocalMedia';

/** The text is too much for Markdown, and shows as it was written. */
export class TooMuchMarkdown extends Error {}

type Code = number | null;
type State = (code: Code) => State | undefined;
interface Effects { consume: (code: Code) => undefined }
interface Tokenizer { events: unknown[]; now: () => { column: number } }

const limit = (name: string, value: number) => Number((globalThis as { LIMITS?: Record<string, number> }).LIMITS?.[name] ?? value);

function stopsInTime() {
  const maxSteps = limit('steps', 5_000_000);
  const weight = limit('weight', 1 / 16);
  let steps = 0;
  const report = (globalThis as { STEPS?: { steps: number } }).STEPS;
  const take = (more: number) => {
    steps += more;
    if (report) report.steps = steps;
    if (steps > maxSteps) throw new TooMuchMarkdown('steps');
  };
  const counted = new WeakSet<Effects>();
  const watch = (extra?: (this: Tokenizer) => void) => ({
    partial: true,
    tokenize(this: Tokenizer, effects: Effects, _ok: State, nok: State): State {
      if (!counted.has(effects)) {
        counted.add(effects);
        const { consume } = effects;
        effects.consume = (code) => { take(1); return consume(code); };
      }
      take(this.events.length * weight);
      extra?.call(this);
      return nok;
    },
  });
  const at = (codes: readonly (number | 'null')[], construct: object) => Object.fromEntries(codes.map((code) => [code, construct]));
  const container = watch(function () { if (this.now().column > limit('column', 200)) throw new TooMuchMarkdown('column'); });
  return {
    document: at(['null', 42, 43, 45, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 62, 91], container),
    flowInitial: at(['null'], watch()),
    flow: at(['null'], watch()),
    contentInitial: at(['null', 91], watch()),
    text: at(['null', -5, -4, -3, 33, 38, 42, 60, 91, 92, 93, 95, 126], watch()),
  };
}

function checkTree(tree: MdNode): void {
  const maxParts = limit('parts', 20_000), maxDepth = limit('depth', 200), maxWord = limit('word', 5_000);
  let parts = 0;
  const open: [MdNode, number][] = [[tree, 0]];
  for (let at = open.pop(); at; at = open.pop()) {
    const [node, depth] = at;
    parts += node.type === 'code' || node.type === 'table' ? 60 : 1;
    if (node.type === 'table') parts += (node.children?.length ?? 0) * (node.children?.[0]?.children?.length ?? 0);
    if (depth > maxDepth) throw new TooMuchMarkdown('depth');
    if (node.type === 'text' && node.value) {
      for (const line of node.value.split('\n')) {
        parts += 2;
        if (line.length > maxWord && line.split(/\s/).some((word) => word.length > maxWord)) throw new TooMuchMarkdown('word');
      }
    }
    if (node.type === 'definition' && (node.url?.length ?? 0) > limit('address', 4_000)) throw new TooMuchMarkdown('address');
    if (parts > maxParts) throw new TooMuchMarkdown('parts');
    for (const child of node.children ?? []) open.push([child, depth + 1]);
  }
}

interface Extensions { micromarkExtensions?: object[]; fromMarkdownExtensions?: object[] }
/** Last among the plugins. */
export function remarkLimits(this: { data: () => object }) {
  const data = this.data() as Extensions;
  (data.micromarkExtensions ??= []).push(stopsInTime());
  (data.fromMarkdownExtensions ??= []).unshift({ transforms: [checkTree] });
}
