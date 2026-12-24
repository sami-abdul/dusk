import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installBrowser, mount } from '@/components/comms/__tests__/harness';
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
  vi.unstubAllGlobals();
});

it('takes the last change back before the app hears of the press, and leaves the press to the app when there is none', async () => {
  const heard: boolean[] = [];
  const none = () => false;
  const listen = vi.spyOn(window, 'addEventListener');
  view = await mount(() => useWorkKeys({ step: none, search: none, escape: none, change: none, undo }));
  // On the way down, so that it is first in a browser also when the app listened before the page was drawn
  expect(listen.mock.calls.map(([type, , capture]) => [type, capture])).toContainEqual(['keydown', true]);
  window.addEventListener('keydown', (event) => heard.push(event.defaultPrevented));
  pressZ();
  expect([undo.mock.calls.length, heard]).toEqual([1, [true]]);
  undo.mockReturnValue(false);
  expect(pressZ().defaultPrevented).toBe(false);
  expect(heard).toEqual([true, false]);
});
