import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { call, mount, stubWindow, unmountAll } from '@/components/onboarding/__tests__/harness';
import { useBringIntoView } from '../useBringIntoView';

/** The parts of the page so far, by the selector of each. The top of the page is 100 px down the window. */
let parts: Record<string, ReturnType<typeof partAt>>;
let scroller: { scrollTop: number; children: object[]; querySelector: (selector: string) => unknown; getBoundingClientRect: () => { top: number } };
let win: ReturnType<typeof stubWindow>;
let keyboard: { activeElement: unknown };
let noteRoom: string;
let watching: Set<() => void>;
/** Something on the page came, went or grew. */
const change = () => [...watching].forEach((run) => run());
/** The person does something, on the page or in a window over it. */
const act = (type: string) => [...(win.listeners.get(type) ?? [])].forEach((run) => run({}));
let go: (to: { place: string | null; visit: number }) => void;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  win = stubWindow();
  keyboard = { activeElement: null };
  vi.stubGlobal('document', keyboard);
  parts = {};
  noteRoom = 'auto';
  watching = new Set();
  scroller = { scrollTop: 0, children: [{}], querySelector: (selector) => parts[selector] ?? null, getBoundingClientRect: () => ({ top: 100 }) };
  vi.stubGlobal('getComputedStyle', () => ({ scrollPaddingTop: noteRoom }));
  class Watcher {
    constructor(private run: () => void) {}
    observe() { watching.add(this.run); }
    disconnect() { watching.delete(this.run); }
  }
  vi.stubGlobal('ResizeObserver', Watcher);
  vi.stubGlobal('MutationObserver', Watcher);
});
afterEach(async () => {
  await unmountAll();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function partAt(top: number, withButton = false) {
  const button = withButton ? { focus: vi.fn(() => { keyboard.activeElement = button; }) } : null;
  const part = {
    button, tabIndex: 0, style: {} as Record<string, string>, focus: vi.fn((_: object) => { keyboard.activeElement = part; }),
    hasAttribute: () => false, querySelector: () => button, contains: (one: unknown) => one === part || (one !== null && one === button),
    getBoundingClientRect: () => ({ top: 100 + top - scroller.scrollTop }),
  };
  return part;
}
const open = (place: string | null) => mount(() => {
  const [to, setTo] = useState({ place, visit: 1 });
  go = setTo;
  useBringIntoView({ current: scroller as unknown as HTMLElement }, to.place, to.visit);
  return null;
});

it('waits for a part that comes later, gives it the keyboard once, and holds it while the page loads', async () => {
  await open('rules');
  change();
  expect(scroller.scrollTop).toBe(0);
  const rules = (parts.rules = partAt(500));
  change();
  expect([scroller.scrollTop, rules.tabIndex, rules.focus.mock.calls]).toEqual([484, -1, [[{ preventScroll: true }]]]);
  rules.getBoundingClientRect = () => ({ top: 100 + 800 - scroller.scrollTop });
  change();
  expect([scroller.scrollTop, rules.focus.mock.calls.length]).toEqual([784, 1]);
});

it.each(['wheel', 'pointerdown', 'keydown'])('leaves the page to the person who does something first, by %s, until it is asked for again', async (type) => {
  await open('rules');
  act(type);
  const rules = (parts.rules = partAt(500));
  change();
  expect([scroller.scrollTop, rules.focus.mock.calls.length, watching.size]).toEqual([0, 0, 0]);
  await call(go, { place: 'rules', visit: 2 });
  expect([scroller.scrollTop, rules.focus.mock.calls.length]).toEqual([484, 1]);
});

it('waits no longer for a place once another one is asked for', async () => {
  parts.jira = partAt(300);
  await open('whatsapp');
  await call(go, { place: 'jira', visit: 2 });
  const whatsapp = (parts.whatsapp = partAt(700));
  change();
  expect([scroller.scrollTop, whatsapp.focus.mock.calls.length, parts.jira.focus.mock.calls.length]).toEqual([284, 0, 1]);
});

it('gives the keyboard to the button of a tool, and to its row while that has none', async () => {
  parts.jira = partAt(300, true);
  await open('jira');
  expect([parts.jira.button!.focus.mock.calls.length, parts.jira.focus.mock.calls.length]).toEqual([1, 0]);
  // After a sign-in that ran out, the way back is a link that comes with the answer of the company.
  parts.slack = partAt(400);
  await call(go, { place: 'slack', visit: 2 });
  expect(parts.slack.focus).toHaveBeenCalledTimes(1);
});

it('goes along with a row that moves to another place in the list, and gives it the keyboard back', async () => {
  parts.whatsapp = partAt(700, true);
  await open('whatsapp');
  // The browser takes the keyboard from what moves.
  keyboard.activeElement = null;
  parts.whatsapp.getBoundingClientRect = () => ({ top: 100 + 300 - scroller.scrollTop });
  change();
  expect([scroller.scrollTop, keyboard.activeElement === parts.whatsapp.button]).toEqual([284, true]);
});

it('stays below a note that keeps its place at the top', async () => {
  noteRoom = '160px';
  parts.rules = partAt(500);
  await open('rules');
  expect(scroller.scrollTop).toBe(340);
});
