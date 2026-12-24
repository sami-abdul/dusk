import type { MouseEvent, PointerEvent } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installBrowser, mount } from '@/components/comms/__tests__/harness';
import { useHold } from '../useHold';

/** An element as far as the hook asks one, on a link or not. */
class El {
  constructor(private readonly onLink = false) {}
  closest() {
    return this.onLink ? this : null;
  }
}
const onHold = vi.fn();
let view: Awaited<ReturnType<typeof mount<ReturnType<typeof useHold>>>>;
const event = (more: object = {}) => ({ pointerType: 'touch', isPrimary: true, clientX: 40, clientY: 60, target: new El(), preventDefault: vi.fn(), stopPropagation: vi.fn(), ...more });
const down = (more: object = {}) => view.now().onPointerDown(event(more) as unknown as PointerEvent);
const move = (more: object) => view.now().onPointerMove(event(more) as unknown as PointerEvent);
const mouse = (on: 'onContextMenu' | 'onClickCapture', more: object = {}) => {
  const sent = event({ pointerType: undefined, ...more });
  view.now()[on](sent as unknown as MouseEvent);
  return sent;
};

beforeEach(async () => {
  installBrowser();
  vi.stubGlobal('Element', El);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  onHold.mockReset();
  view = await mount(() => useHold(onHold));
});
afterEach(async () => {
  await view.unmount();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('takes a finger that stays where it is, and swallows the press that comes when it lifts', () => {
  down();
  vi.advanceTimersByTime(499);
  expect(onHold).not.toHaveBeenCalled();
  move({ clientX: 46 });
  vi.advanceTimersByTime(1);
  expect(onHold.mock.calls).toEqual([[{ x: 40, y: 60 }]]);
  // Some browsers send this one as well
  expect(mouse('onContextMenu').preventDefault).toHaveBeenCalled();
  expect(onHold).toHaveBeenCalledTimes(1);
  expect(mouse('onClickCapture').stopPropagation).toHaveBeenCalled();
  expect(mouse('onClickCapture').stopPropagation).not.toHaveBeenCalled();
});

it('leaves a finger alone that scrolls, taps or stands on a link', () => {
  down();
  move({ clientY: 72 });
  vi.advanceTimersByTime(900);
  down();
  vi.advanceTimersByTime(200);
  view.now().onPointerUp();
  vi.advanceTimersByTime(900);
  down({ target: new El(true) });
  vi.advanceTimersByTime(900);
  expect(onHold).not.toHaveBeenCalled();
  expect(mouse('onClickCapture').stopPropagation).not.toHaveBeenCalled();
});

it('takes the right button of a mouse at once, but not on a link, and never the press after it', () => {
  down({ pointerType: 'mouse' });
  vi.advanceTimersByTime(900);
  expect(onHold).not.toHaveBeenCalled();
  expect(mouse('onContextMenu').preventDefault).toHaveBeenCalled();
  expect(onHold.mock.calls).toEqual([[{ x: 40, y: 60 }]]);
  expect(mouse('onClickCapture').stopPropagation).not.toHaveBeenCalled();
  expect(mouse('onContextMenu', { target: new El(true) }).preventDefault).not.toHaveBeenCalled();
  expect(onHold).toHaveBeenCalledTimes(1);
});
