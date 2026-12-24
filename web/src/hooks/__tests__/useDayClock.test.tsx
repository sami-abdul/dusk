import type { FocusEvent, PointerEvent } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { installBrowser, mount } from '@/components/comms/__tests__/harness';
import { useHandSigns } from '../useDayClock';

afterEach(() => vi.unstubAllGlobals());

it('tells of a mouse, a finger, the focus and a key on the list, and that nobody is there once the last of them is gone', async () => {
  installBrowser();
  const heard: boolean[] = [];
  const onHand = (at: number | null) => void heard.push(at !== null);
  const view = await mount(() => useHandSigns(onHand));
  const { onPointerMove, onPointerLeave, onFocus, onBlur, onKeyDown, onTouchStart, onTouchEnd, onWheel } = view.now();
  const said = (...signs: (() => void)[]) => {
    heard.length = 0;
    for (const sign of signs) sign();
    return [...heard];
  };
  const moves = (pointerType: string) => () => onPointerMove({ pointerType } as PointerEvent);
  const leaves = (within: boolean) => () => onBlur({ currentTarget: { contains: () => within }, relatedTarget: null } as unknown as FocusEvent<HTMLElement>);
  // The mouse is gone, but the row that it pressed still has the focus
  expect(said(moves('mouse'), onFocus, onPointerLeave, leaves(true), onKeyDown, leaves(false))).toEqual([true, true, true, true, false]);
  expect(said(moves('touch'), onTouchStart, onTouchEnd, onWheel)).toEqual([true, false, true]);
  heard.length = 0;
  await view.unmount();
  expect(heard).toEqual([false]);
});
