import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const css = readFileSync(new URL('../onboarding.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
/** The selectors of all rules that set something matching, also in the rules for small windows. */
const thatSet = (what: RegExp) =>
  [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, , sets]) => what.test(sets)).flatMap(([, selectors]) => selectors.split(',').map((one) => one.trim()));

it('keeps text for screen readers inside the part of setup that scrolls', () => {
  // Such text is placed absolutely. A part that scrolls and has no position of its own does not hold it, so
  // the text stays where it would stand without scrolling, and what is behind the card scrolls that far.
  const scrolls = thatSet(/overflow(-y)?:\s*(auto|scroll)/);
  const placed = thatSet(/(^|[;\s])position:\s*(relative|absolute|fixed|sticky)/);
  expect(scrolls).toEqual(expect.arrayContaining(['.onb-editorial', '.onb-scenic-content', '.onb-float-body', '.onb-stage-wrap']));
  expect(scrolls.filter((part) => !placed.includes(part))).toEqual([]);
});
