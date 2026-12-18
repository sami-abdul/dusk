import type { ExtraProps } from 'react-markdown';

/** The hast element type, taken from react-markdown so no extra package is needed. */
export type HastElement = NonNullable<ExtraProps['node']>;
export type HastChild = HastElement['children'][number];

/** The text a node holds, with `<br>` read as a line break. */
export function hastText(node: HastChild): string {
  if (node.type === 'text') return node.value;
  if (node.type === 'element') {
    if (node.tagName === 'br') return '\n';
    return node.children.map(hastText).join('');
  }
  return '';
}

export const isElement = (node: HastChild): node is HastElement => node.type === 'element';

/** Direct child elements, optionally only those with one tag name. */
export function childElements(node: HastElement, tag?: string): HastElement[] {
  return node.children.filter((c): c is HastElement => c.type === 'element' && (!tag || c.tagName === tag));
}

/** The language of a fenced block, from the `language-x` class remark puts on its `code`. */
export function codeLanguage(code: HastElement | undefined): string | null {
  const classes: unknown = code?.properties?.className;
  const list: string[] = Array.isArray(classes)
    ? classes.map(String)
    : typeof classes === 'string'
      ? classes.split(/\s+/)
      : [];
  const found = list.find((c) => c.startsWith('language-'));
  return found ? found.slice('language-'.length).toLowerCase() : null;
}
