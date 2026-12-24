import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

/** Setup's own styles, and those of the panels that stand in its cards. */
const css = ['../onboarding.css', '../../whatsapp/whatsapp.css', '../../connectors/tool-rows.css', '../../tidying/plan-cards.css']
  .map((file) => readFileSync(new URL(file, import.meta.url), 'utf8'))
  .join('\n')
  .replace(/\/\*[\s\S]*?\*\//g, '');
/** The same without the rules that hold only in some windows. */
const always = css.replace(/@(media|container|supports)[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '');
/** The selectors of all rules that set something matching. */
const thatSet = (what: RegExp, rules: string) =>
  [...rules.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, , sets]) => what.test(sets)).flatMap(([, selectors]) => selectors.split(',').map((one) => one.trim()));

it('keeps text for screen readers inside the part of setup that scrolls', () => {
  // Such text is placed absolutely. A part that scrolls and has no position of its own does not hold it, so
  // the text stays where it would stand without scrolling, and what is behind the card scrolls that far.
  const scrolls = thatSet(/overflow(-y)?:\s*(auto|scroll)/, css);
  // A position that only small windows get does not count: the part scrolls without it in the others.
  const placed = thatSet(/(^|[;\s])position:\s*(relative|absolute|fixed|sticky)/, always);
  expect(scrolls).toEqual(expect.arrayContaining(['.onb-editorial', '.onb-scenic-content', '.onb-float-body', '.onb-stage-wrap']));
  expect(scrolls.filter((part) => !placed.includes(part))).toEqual([]);
});
