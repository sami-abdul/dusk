import { expect, it } from 'vitest';
import { showLine } from '../show-line';

/** A list of lines of 30 pixels that shows 106 of them, from 100 on the page. Returns how far it stands after line `at` was asked for. */
const shows = (at: number, scrollTop = 0, beside?: number) => {
  let stands = scrollTop;
  const list = {
    get scrollTop() { return stands; },
    // A browser goes no higher than the top
    set scrollTop(to) { stands = Math.max(0, to); },
    getBoundingClientRect: () => ({ top: 100, bottom: 206, height: 106 }),
  };
  const top = 100 + at * 30 - scrollTop;
  showLine(list as Element, { getBoundingClientRect: () => ({ top, bottom: top + 30, height: 30 }) } as Element, beside);
  return list.scrollTop;
};

it('scrolls a list as far as one of its lines needs, with the one before or after it, and leaves it alone where that is in sight', () => {
  expect([shows(0), shows(1)]).toEqual([0, 0]);
  // The eighth of them: its lower edge is at 240, and the next one has room under it
  expect(shows(7)).toBe(240 + 30 - 106);
  expect(shows(2, 200)).toBe(60 - 30);
  expect(shows(7, 0, 12)).toBe(240 + 12 - 106);
});
