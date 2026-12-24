import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installBrowser, mount } from '@/components/comms/__tests__/harness';
import * as guard from '@/lib/shortcut-guard';
import { useWorkKeys } from '../useWorkKeys';

const undo = vi.fn(() => true);
let view: Awaited<ReturnType<typeof mount>>;
const pressZ = () => {
  const event = Object.assign(new Event('keydown', { cancelable: true }), { key: 'z', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false });
  window.dispatchEvent(event);
  return event;
};

beforeEach(() => void installBrowser());
afterEach(async () => {
  await view.unmount();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('takes the last change back before the app hears of the press, and leaves the press to the app when there is none', async () => {
  const heard: boolean[] = [];
  const none = () => false;
  const listen = vi.spyOn(window, 'addEventListener');
  view = await mount(() => useWorkKeys({ step: none, search: none, fold: none, escape: none, change: none, undo }));
  // On the way down, so that it is first in a browser also when the app listened before the page was drawn
  expect(listen.mock.calls.map(([type, , capture]) => [type, capture])).toContainEqual(['keydown', true]);
  window.addEventListener('keydown', (event) => heard.push(event.defaultPrevented));
  pressZ();
  expect([undo.mock.calls.length, heard]).toEqual([1, [true]]);
  undo.mockReturnValue(false);
  expect(pressZ().defaultPrevented).toBe(false);
  expect(heard).toEqual([true, false]);
});

it('takes nothing back for somebody whose field went away while they typed', async () => {
  const none = () => false;
  const back = vi.fn(() => true);
  vi.spyOn(guard, 'isShortcutSuppressedAfterInvoluntaryBlur').mockReturnValue(true);
  view = await mount(() => useWorkKeys({ step: none, search: none, fold: none, escape: none, change: none, undo: back }));
  expect([pressZ().defaultPrevented, back.mock.calls.length]).toEqual([false, 0]);
});

it('unfolds with the arrow to the right and folds with the one to the left, and leaves the press alone where nothing folds', async () => {
  vi.stubGlobal('Element', class {});
  const none = () => false;
  const [fold, step] = [vi.fn(() => true), vi.fn()];
  view = await mount(() => useWorkKeys({ step, search: none, fold, escape: none, change: none, undo: none }));
  const key = (name: string) => {
    const event = Object.assign(new Event('keydown', { cancelable: true }), { key: name, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };
  expect([key('ArrowRight'), key('ArrowLeft'), fold.mock.calls]).toEqual([true, true, [[true], [false]]]);
  fold.mockReturnValue(false);
  expect([key('ArrowRight'), step.mock.calls.length]).toEqual([false, 0]);
  expect([key('ArrowDown'), step.mock.calls]).toEqual([true, [[1]]]);
});
