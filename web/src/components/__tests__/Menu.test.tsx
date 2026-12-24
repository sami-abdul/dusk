import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mount, stubWindow, unmountAll } from '@/components/onboarding/__tests__/harness';
import { useTapOnlyCloses } from '../Menu';

let win: ReturnType<typeof stubWindow>;
/** Whether the menu is open. */
let open: boolean;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  win = stubWindow();
  open = true;
});
afterEach(async () => {
  await unmountAll();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** A menu that is open, over a page. */
const openMenu = () => mount(() => { useTapOnlyCloses(open); return null; });
/** Sends it through the window. True when nothing on the page hears it. */
function dropped(type: string, more: Record<string, unknown> = {}): boolean {
  const event = { type, prevented: false, stopped: false, preventDefault() { event.prevented = true; }, stopImmediatePropagation() { event.stopped = true; }, ...more };
  for (const heard of [...(win.listeners.get(type) ?? [])]) if (!event.stopped) heard(event);
  return event.prevented && event.stopped;
}
const page = { closest: (selector: string) => (selector === '[data-slot="popup-shield"]' ? {} : null) };
const ownLine = { closest: () => null };
const touch = (target: unknown = page) => dropped('pointerdown', { pointerType: 'touch', target });
/** What a browser sends once a finger is gone. */
const tapEnds = () => ['mousedown', 'mouseup', 'click'].map((type) => dropped(type));
const listening = () => [...win.listeners].filter(([, all]) => all.size > 0).map(([type]) => type);

it('takes the click of a finger that only closed the menu, and none after it', async () => {
  const menu = await openMenu();
  expect(touch()).toBe(false);
  // It closes as the finger touches the page
  open = false;
  await menu.unmount();
  dropped('pointerup');
  expect(tapEnds()).toEqual([true, true, true]);
  expect(tapEnds()).toEqual([false, false, false]);
  expect(listening()).toEqual([]);
});

it('leaves a mouse alone, and a line of the menu itself', async () => {
  await openMenu();
  dropped('pointerdown', { pointerType: 'mouse', target: page });
  expect(tapEnds()).toEqual([false, false, false]);
  touch(ownLine);
  expect(tapEnds()).toEqual([false, false, false]);
  expect(listening()).toEqual(['pointerdown']);
});

it.each<[string, () => void]>([
  ['the finger scrolls', () => void dropped('pointercancel')],
  ['the finger was held down and no click came', () => { dropped('pointerup'); vi.advanceTimersByTime(400); }],
  ['the next press begins', () => { dropped('pointerup'); touch(ownLine); }],
])('waits for no click any more once %s', async (_, after) => {
  await openMenu();
  touch();
  after();
  expect(tapEnds()).toEqual([false, false, false]);
  expect(listening()).toEqual(['pointerdown']);
});
