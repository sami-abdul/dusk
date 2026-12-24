import type { MouseEvent } from 'react';
import { expect, it } from 'vitest';
import { whenCut } from '@/lib/cut-text';

it('shows all of a text in a bubble only while some of it is out of sight', () => {
  const line = { title: '', scrollWidth: 300, clientWidth: 200, scrollHeight: 20, clientHeight: 20, removeAttribute() { this.title = ''; } };
  const rest = (text: string) => whenCut(text).onMouseEnter({ currentTarget: line } as unknown as MouseEvent<HTMLElement>);
  rest('Two reviews wait for you.');
  expect(line.title).toBe('Two reviews wait for you.');
  // The panel is narrower now, so the whole line fits
  line.clientWidth = 300;
  rest('Two reviews wait for you.');
  expect(line.title).toBe('');
  // Two lines of three
  Object.assign(line, { scrollHeight: 54, clientHeight: 36 });
  rest('One, two, three');
  expect(line.title).toBe('One, two, three');
  // Letters that reach below their line by a pixel are no line of their own
  Object.assign(line, { scrollHeight: 37, clientHeight: 36 });
  rest('One, two');
  expect(line.title).toBe('');
});
