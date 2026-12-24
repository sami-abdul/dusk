import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useFootHeight } from '../useFootHeight';
import { mount, stubWindow, unmountAll } from './harness';

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  stubWindow();
});

afterEach(async () => {
  await unmountAll();
  vi.unstubAllGlobals();
});

it('tells the styles how high the foot is, at first and whenever its lines change', async () => {
  let resized = () => {};
  const observer = { observe: vi.fn(), disconnect: vi.fn() };
  vi.stubGlobal('ResizeObserver', vi.fn((tell: () => void) => { resized = tell; return observer; }));
  const told: string[] = [];
  const card = { style: { setProperty: (name: string, value: string) => told.push(`${name}: ${value}`) } } as unknown as HTMLDivElement;
  const line = { offsetHeight: 131 } as HTMLDivElement;

  const step = await mount(() => {
    const { float, foot } = useFootHeight();
    float.current = card;
    foot.current = line;
    return null;
  });
  expect(told.at(-1)).toBe('--foot-height: 131px');
  expect(observer.observe).toHaveBeenCalledWith(line);

  // The window gets narrower and the sentence takes two lines more, without a render.
  Object.assign(line, { offsetHeight: 163 });
  await act(async () => resized());
  expect(told.at(-1)).toBe('--foot-height: 163px');

  await step.unmount();
  expect(observer.disconnect).toHaveBeenCalledTimes(1);
});
