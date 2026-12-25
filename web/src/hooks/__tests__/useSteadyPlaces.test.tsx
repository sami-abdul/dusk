import { afterEach, expect, it, vi } from 'vitest';
import { installBrowser, mount } from '@/components/comms/__tests__/harness';
import { useHandIn } from '../useSteadyPlaces';

afterEach(() => vi.unstubAllGlobals());

it('tells of a mouse, a finger, the focus and a key on the list, and that nobody is there once the last of them is gone', async () => {
  installBrowser();
  const heard: boolean[] = [];
  const onHand = (at: number | null) => void heard.push(at !== null);
  const view = await mount(() => useHandIn(onHand) as Record<string, (event?: object) => void>);
  const { onPointerMove, onPointerLeave, onFocus, onBlur, onKeyDown, onTouchStart, onTouchEnd, onWheel } = view.now();
  const said = (...signs: (() => void)[]) => {
    heard.length = 0;
    for (const sign of signs) sign();
    return [...heard];
  };
  const moves = (pointerType: string) => () => onPointerMove({ pointerType });
  const leaves = (within: boolean) => () => onBlur({ currentTarget: { contains: () => within }, relatedTarget: null });
  // The mouse is gone, but the row that it pressed still has the focus
  expect(said(moves('mouse'), onFocus, onPointerLeave, leaves(true), onKeyDown, leaves(false))).toEqual([true, true, true, true, false]);
  expect(said(moves('touch'), onTouchStart, onTouchEnd, onWheel)).toEqual([true, false, true]);
  heard.length = 0;
  await view.unmount();
  expect(heard).toEqual([false]);
});
