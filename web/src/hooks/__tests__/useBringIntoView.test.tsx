import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { call, mount, stubWindow, unmountAll } from '@/components/onboarding/__tests__/harness';
import { useBringIntoView } from '../useBringIntoView';

/** A page whose part can come later, as the settings of tidying do. */
let part: { tabIndex: number; style: Record<string, string>; focus: ReturnType<typeof vi.fn>; getBoundingClientRect: () => { top: number } } | null;
let scroller: EventTarget & { scrollTop: number };
let grow: () => void;
let again: (visit: number) => void;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  stubWindow();
  part = null;
  // Its top is 100 px down the window.
  scroller = Object.assign(new EventTarget(), {
    scrollTop: 0, children: [{}], querySelector: (selector: string) => (selector === '[data-rules]' ? part : null), getBoundingClientRect: () => ({ top: 100 }),
  });
  vi.stubGlobal('ResizeObserver', class {
    on = false;
    constructor(run: () => void) { grow = () => { if (this.on) run(); }; }
    observe() { this.on = true; }
    disconnect() { this.on = false; }
  });
});
afterEach(async () => {
  await unmountAll();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const partAt = (top: number) => ({ tabIndex: 0, style: {}, focus: vi.fn(), getBoundingClientRect: () => ({ top: 100 + top - scroller.scrollTop }) });
const open = () => mount(() => {
  const [visit, setVisit] = useState(1);
  again = setVisit;
  useBringIntoView({ current: scroller as unknown as HTMLElement }, 'data-rules', visit);
  return null;
});

it('waits for a part that comes later, gives it the keyboard once, and holds it while the page loads', async () => {
  await open();
  grow();
  expect(scroller.scrollTop).toBe(0);
  part = partAt(500);
  grow();
  expect([scroller.scrollTop, part.tabIndex, part.focus.mock.calls]).toEqual([484, -1, [[{ preventScroll: true }]]]);
  const { focus } = part;
  part = { ...partAt(800), focus };
  grow();
  expect([scroller.scrollTop, focus.mock.calls.length]).toEqual([784, 1]);
});

it('leaves the page to the person who does something first, until it is asked for again', async () => {
  await open();
  scroller.dispatchEvent(new Event('wheel'));
  part = partAt(500);
  grow();
  expect([scroller.scrollTop, part.focus.mock.calls.length]).toEqual([0, 0]);
  await call(again, 2);
  expect([scroller.scrollTop, part.focus.mock.calls.length]).toEqual([484, 1]);
});
