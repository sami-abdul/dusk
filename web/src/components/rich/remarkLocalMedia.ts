import { inOneDirection } from '@dusk/shared/t3-sign-ins';
import {
  classifyLocalPath,
  fileNameOf,
  isExplicitLocalMediaPath,
  isLocalMediaPath,
  splitLocalMedia,
  type LocalMediaKind,
} from './text';

/** The few fields of a Markdown tree node this plugin reads and writes. */
export interface MdNode {
  type: string;
  value?: string;
  url?: string;
  alt?: string | null;
  title?: string | null;
  children?: MdNode[];
  data?: { hName?: string; hProperties?: Record<string, unknown> };
}

/** Nodes whose text is never prose: code, addresses, raw markup. */
const OPAQUE = new Set([
  'code',
  'inlineCode',
  'image',
  'imageReference',
  'linkReference',
  'definition',
  'html',
  'yaml',
  'footnoteReference',
]);

const isMedia = (node: MdNode): boolean => node.type === 'image' || node.type === 'localFile';
const isBlank = (node: MdNode): boolean =>
  node.type === 'break' || (node.type === 'text' && !(node.value ?? '').trim());

/** A path as the address Markdown expects, so a `%` or a space in a file name survives. */
function pathToUrl(path: string): string {
  try {
    return encodeURI(path);
  } catch {
    return path;
  }
}

function mediaNode(path: string, kind: LocalMediaKind, label?: string): MdNode {
  // An image node's `url` is always an encoded address; the renderer decodes it back to the path.
  if (kind === 'image') return { type: 'image', url: pathToUrl(path), alt: label || fileNameOf(path) };
  return {
    type: 'localFile',
    data: { hName: 'local-file', hProperties: { dataPath: path, dataKind: kind, dataLabel: label } },
  };
}

/** A `file://` address or a plain path, as a local path when it points at something showable. */
export function localPathFromUrl(url: string): string | null {
  let candidate = url.trim().replace(/^file:\/\/(localhost)?(?=\/)/i, '');
  try {
    candidate = decodeURI(candidate);
  } catch {
    // keep it as written
  }
  return isExplicitLocalMediaPath(candidate) ? candidate : null;
}

function plainText(node: MdNode): string {
  if (typeof node.value === 'string') return node.value;
  return (node.children ?? []).map(plainText).join('');
}

/** Single line breaks are kept, as in a chat: a newline in the message is a newline on screen. */
function splitBreaks(value: string): MdNode[] {
  if (!value.includes('\n')) return [{ type: 'text', value }];
  const out: MdNode[] = [];
  value.split('\n').forEach((part, i) => {
    if (i > 0) out.push({ type: 'break' });
    if (part) out.push({ type: 'text', value: part });
  });
  return out;
}

/** Pass 1: turn bare paths, backticked paths and links to local files into media nodes. */
function convertInline(parent: MdNode): void {
  if (!parent.children) return;
  const next: MdNode[] = [];
  for (const child of parent.children) {
    if (child.type === 'text' && typeof child.value === 'string') {
      for (const segment of splitLocalMedia(child.value)) {
        if (segment.type === 'media') next.push(mediaNode(segment.path, segment.kind));
        else if (segment.value) next.push(...splitBreaks(segment.value));
      }
      continue;
    }
    if (child.type === 'inlineCode' && typeof child.value === 'string' && isLocalMediaPath(child.value)) {
      const path = child.value.trim();
      const kind = classifyLocalPath(path);
      if (kind) {
        next.push(mediaNode(path, kind));
        continue;
      }
    }
    if (child.type === 'link' && typeof child.url === 'string') {
      const path = localPathFromUrl(child.url);
      const kind = path ? classifyLocalPath(path) : null;
      if (path && kind) {
        const label = plainText(child).trim();
        next.push(mediaNode(path, kind, label && label !== path ? label : undefined));
      } else {
        // The words of a link stay words: a path inside link text is not a second file.
        next.push(child);
      }
      continue;
    }
    if (child.type === 'image' && typeof child.url === 'string') {
      const path = localPathFromUrl(child.url);
      if (path) child.url = pathToUrl(path);
      next.push(child);
      continue;
    }
    if (!OPAQUE.has(child.type)) convertInline(child);
    next.push(child);
  }
  parent.children = next;
}

/**
 * The most files of one message that become a card. A card of a table or a page asks for its file at
 * once, and hundreds of them are a listing: the files after these stay in their line of text.
 */
const MAX_CARDS = 100;

/** Leftovers around a lifted file that are only punctuation: "(", ".", ":" and the like. */
const PUNCTUATION_ONLY = /^[\s.,;:!?()[\]"'`-]*$/;

function splitParagraph(paragraph: MdNode, cards: { left: number }): MdNode[] {
  const out: MdNode[] = [];
  let run: MdNode[] = [];
  let media: MdNode[] = [];

  const flushRun = () => {
    while (run.length > 0 && isBlank(run[0])) run.shift();
    while (run.length > 0 && isBlank(run[run.length - 1])) run.pop();
    const onlyText = run.every((n) => n.type === 'text');
    if (run.length > 0 && !(onlyText && PUNCTUATION_ONLY.test(run.map((n) => n.value ?? '').join('')))) {
      const first = run[0];
      const last = run[run.length - 1];
      if (first.type === 'text') first.value = (first.value ?? '').trimStart();
      if (last.type === 'text') last.value = (last.value ?? '').trimEnd();
      out.push({ type: 'paragraph', children: run });
    }
    run = [];
  };
  const flushMedia = () => {
    if (media.length > 0) out.push({ type: 'mediaGroup', data: { hName: 'media-group' }, children: media });
    media = [];
  };

  for (const child of paragraph.children ?? []) {
    if (isMedia(child) && cards.left-- > 0) {
      // Words before a file close as their own paragraph. Blank space between two files is a
      // separator, so the files stay one group.
      if (run.some((n) => !isBlank(n))) flushRun();
      else run = [];
      media.push(child);
    } else {
      if (!isBlank(child) && media.length > 0) {
        flushMedia();
        run = [];
      }
      run.push(child);
    }
  }
  // At most one of the two is still open here. A trailing run that is only punctuation
  // ("see /a/b.png.") has nothing left to end, and flushRun drops it.
  flushMedia();
  flushRun();
  return out;
}

/** Pass 2: lift media out of paragraphs, so a card never sits inside a line of text. */
function liftMedia(parent: MdNode, cards = { left: MAX_CARDS }): void {
  if (!parent.children) return;
  const next: MdNode[] = [];
  for (const child of parent.children) {
    if (child.type === 'paragraph') {
      if (child.children?.some(isMedia)) next.push(...splitParagraph(child, cards));
      else next.push(child);
      continue;
    }
    liftMedia(child, cards);
    next.push(child);
  }
  parent.children = next;
}

/**
 * A remark plugin for agent messages. It keeps single line breaks, and it finds the local files
 * a message points at (a bare absolute path, a path in backticks, a link or image to a path)
 * and turns them into block-level media: images become `img` nodes grouped in a `media-group`,
 * tables and pages become `local-file` nodes. Paths inside code blocks and inside web addresses
 * are left alone.
 */
export function remarkLocalMedia() {
  return (tree: MdNode): void => {
    convertInline(tree);
    liftMedia(tree);
  };
}

/** A remark plugin that takes the signs that turn the reading direction out of all words. */
export function remarkInOneDirection() {
  const clean = (node: MdNode): void => {
    if (node.value) node.value = inOneDirection(node.value);
    if (node.alt) node.alt = inOneDirection(node.alt);
    if (node.title) node.title = inOneDirection(node.title);
    // The address of a file shows as its path.
    const path = node.url ? localPathFromUrl(node.url) : null;
    if (path) node.url = pathToUrl(inOneDirection(path));
    node.children?.forEach(clean);
  };
  return clean;
}

/** Run the plugin's transform on a tree. Exported for tests. */
export function transformLocalMedia(tree: MdNode): MdNode {
  remarkLocalMedia()(tree);
  return tree;
}
