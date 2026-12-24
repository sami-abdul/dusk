import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installBrowser, mount, press, withData } from '@/components/comms/__tests__/harness';
import { PanelEdge, usePanelWidth } from '../PanelEdge';

const KEY = 'command-inbox-work-panel';
let storage: Storage;
let view: Awaited<ReturnType<typeof mount<ReturnType<typeof usePanelWidth>>>>;
/** The panel as it is drawn: as wide as the person made it, and 440 pixels before. */
const edge = () => ({ parentElement: { getBoundingClientRect: () => ({ width: view.now().width ?? 440 }) }, setPointerCapture: () => {} });
let props: ReturnType<typeof withData>;
const panel = () => {
  const width = usePanelWidth();
  props = withData(PanelEdge(width), 'tabIndex');
  return width;
};
const on = (handler: string, event: object = {}) =>
  press(props, handler, { currentTarget: edge(), button: 0, pointerId: 1, preventDefault() {}, stopPropagation() {}, ...event });

beforeEach(async () => {
  storage = installBrowser().localStorage as unknown as Storage;
  vi.stubGlobal('localStorage', storage);
  view = await mount(panel);
});
afterEach(async () => {
  await view.unmount();
  vi.unstubAllGlobals();
});

it('is as wide as the mouse pulls it, within what both sides need, and is kept when it is let go', async () => {
  await on('onPointerMove', { clientX: 100 });
  expect(view.now().width).toBeNull();
  await on('onPointerDown', { clientX: 1000 });
  await on('onPointerMove', { clientX: 900 });
  expect([view.now().width, storage.getItem(KEY)]).toEqual([540, null]);
  await on('onPointerMove', { clientX: 100 });
  expect(view.now().width).toBe(720);
  await on('onPointerUp');
  expect(storage.getItem(KEY)).toBe('720');
  await on('onPointerMove', { clientX: 1500 });
  expect(view.now().width).toBe(720);
});

it('keeps the width of a quick pull, whose release comes before the page is drawn again', async () => {
  const { onPointerDown, onPointerMove, onPointerUp } = props as Record<string, (event: object) => void>;
  const at = (clientX: number) => ({ currentTarget: edge(), button: 0, pointerId: 1, clientX });
  await act(async () => {
    onPointerDown(at(1000));
    onPointerMove(at(840));
    onPointerUp(at(840));
  });
  expect([view.now().width, storage.getItem(KEY)]).toEqual([600, '600']);
  // A press without a pull changes nothing
  storage.removeItem(KEY);
  await on('onPointerDown', { clientX: 1000 });
  await on('onPointerUp');
  expect(storage.getItem(KEY)).toBeNull();
});

it('goes by the arrow keys too, and two presses bring the usual width back', async () => {
  await on('onKeyDown', { key: 'ArrowLeft' });
  expect([view.now().width, storage.getItem(KEY)]).toEqual([464, '464']);
  for (let at = 0; at < 6; at += 1) await on('onKeyDown', { key: 'ArrowRight' });
  expect(view.now().width).toBe(380);
  await on('onKeyDown', { key: 'Enter' });
  expect(view.now().width).toBe(380);
  await on('onDoubleClick');
  expect([view.now().width, storage.getItem(KEY)]).toEqual([null, null]);
});

it.each([['600', 600], ['9000', 720], ['wide', null], ['', null]])('begins with what was kept, as far as that is a width: %s', async (kept, width) => {
  storage.setItem(KEY, kept);
  await view.again(panel, 'after a reload');
  expect(view.now().width).toBe(width);
});
