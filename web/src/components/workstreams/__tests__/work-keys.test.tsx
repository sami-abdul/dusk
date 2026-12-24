import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installBrowser, mount } from '@/components/comms/__tests__/harness';
import { claimCardKeys } from '@/lib/key-scope';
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
  claimCardKeys(false);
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

/** What a press goes to, by the words that find it. */
class On {
  constructor(readonly words: string) {}
  closest(selector: string) {
    return selector.split(', ').includes(this.words) ? this : null;
  }
}
const pressOn = (key: string, words = 'body', repeat = false) => {
  const event = Object.assign(new Event('keydown', { cancelable: true }), { key, repeat, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false });
  Object.defineProperty(event, 'target', { value: new On(words) });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

it('goes into what waits with A, and with Enter on the name of a workstream or a group', async () => {
  vi.stubGlobal('Element', On);
  const none = () => false;
  const change = vi.fn(() => true);
  view = await mount(() => useWorkKeys({ step: none, search: none, fold: none, escape: none, change, undo: none }));
  expect([pressOn('a'), pressOn('Enter', '.work-name'), pressOn('Enter', '.work-group-name')]).toEqual([true, true, true]);
  expect(change.mock.calls).toEqual([['answer'], ['answer'], ['answer']]);
  // Nothing waits there: the press reaches the name, which shows it
  change.mockReturnValueOnce(false);
  expect(pressOn('Enter', '.work-name')).toBe(false);
  // Enter on anything else presses that, and a key that is held down answers nothing
  change.mockClear();
  expect([pressOn('Enter', '.work-pill'), pressOn('Enter', '.work-name', true), pressOn('a', 'body', true)]).toEqual([false, false, false]);
  expect(change).not.toHaveBeenCalled();
});

it('leaves every key but Escape to the question while the person is in it, and checks workstream undo on plain Z too', async () => {
  vi.stubGlobal('Element', On);
  const [change, step, fold, search, escape, back] = [vi.fn(() => true), vi.fn(), vi.fn(() => true), vi.fn(), vi.fn(() => true), vi.fn(() => true)];
  view = await mount(() => useWorkKeys({ step, search, fold, escape, change, undo: back }));
  const all = ['a', 'r', 'p', 'd', 'j', 'k', '/', 'ArrowDown', 'ArrowRight'];
  // Outside a card, plain Z does not undo a workstream change
  expect([pressOn('z'), back.mock.calls.length]).toEqual([false, 0]);
  claimCardKeys(true);
  expect(all.filter((key) => pressOn(key))).toEqual([]);
  expect([change, step, fold, search].map(({ mock }) => mock.calls.length)).toEqual([0, 0, 0, 0]);
  expect([pressOn('Escape'), escape.mock.calls.length]).toEqual([true, 1]);
  // Inside a card, plain Z checks workstream undo first so whichever change was newest wins
  expect([pressOn('z'), back.mock.calls.length]).toEqual([true, 1]);
  claimCardKeys(false);
  expect(all.filter((key) => pressOn(key))).toEqual(all);
});
