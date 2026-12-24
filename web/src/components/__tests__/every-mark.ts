const FENCE = '```';

/** A line with every mark that can stand in one, as an agent, a person or a tool writes it. */
export const LINE = 'Approve **the new price list** for *May* and __June__, ~~not April~~, in `prices.csv`, see [the **plan**](https://plan.northwind.example/a_b) '
  + 'or https://plan.northwind.example/c_d and ![the new page](https://pictures.northwind.example/page.png), then *wait*';
/** One that was cut in the middle of a mark. */
export const CUT = 'Approve the new price list, and **read the pla…';

/** A whole message with every kind of mark. It ends in the middle of one. */
export const MESSAGE = [
  '# The **launch**', '', LINE, '',
  '## What is left', '', '- **Shop**: ready', '  - dark', '  - *light*', '- Home', '', '1. Ask Dana', '2. Ship `v2`', '',
  '- [x] Write the text', '- [ ] Check **the links**', '',
  '| Item | Price |', '|---|--:|', '| **Tea** | 4.00 |', '',
  '> Dana said *yes*', '',
  `${FENCE}sh`, ...Array.from({ length: 30 }, (_, i) => `pnpm build --page ${i + 1} # one of 30`), FENCE, '',
  CUT,
].join('\n');

const MARK = /\*\*|__|~~|`|\]\(|!\[|^(?:#{1,6}|[-*+>])\s|\|\s*:?-{2,}|\[[ x]\]\s|(?<![\p{L}\d])\*[\p{L}\d]|[\p{L}\d]\*(?![\p{L}\d])/u;
const ENTITIES: Record<string, string> = { gt: '>', lt: '<', quot: '"', amp: '&', '#x27': "'" };

/** The lines of a piece of a page, and the names it has for a screen reader, that still show a mark. What stands in code or in a field is as it was written. */
export function marksIn(html: string): string[] {
  const names = [...html.matchAll(/\s(?:aria-label|title|alt|placeholder)="([^"]*)"/g)].map(([, name]) => name);
  const words = html
    .replace(/<(pre|code|textarea|style|svg)\b[^>]*>[\s\S]*?<\/\1>/g, ' ')
    .replace(/<\/?(?:p|li|ul|ol|h\d|div|t[dhr]|dt|dd|blockquote|button|br)\b[^>]*>/g, '\n')
    .replace(/<[^>]+>/g, '');
  return [...names, ...words.split('\n')]
    .map((line) => line.replace(/&(gt|lt|quot|amp|#x27);/g, (_, name: string) => ENTITIES[name]).trim())
    .filter((line) => MARK.test(line));
}
