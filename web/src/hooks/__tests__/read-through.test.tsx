import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mount, stubWindow, unmountAll } from '@/components/onboarding/__tests__/harness';
import { useReadThrough } from '../useReadThrough';

const [first, buttons] = [{ scrollIntoView: vi.fn() }, {}] as unknown as [HTMLElement, HTMLElement];
let now: ReturnType<typeof useReadThrough>;
/** Tells the hook what is in sight, as a browser does. */
let tell: (entries: { target: unknown; isIntersecting: boolean }[]) => void;
let watched: unknown[];

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  stubWindow();
  watched = [];
  vi.stubGlobal('IntersectionObserver', class {
    constructor(on: typeof tell) { tell = on; }
    observe(target: unknown) { watched.push(target); }
    disconnect() { watched = []; }
  });
});
afterEach(async () => {
  await unmountAll();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function open() {
  await mount(() => { now = useReadThrough(); return null; });
  await act(async () => { now.startRef(first); now.endRef(buttons); });
}
const see = (target: unknown, isIntersecting: boolean) => act(async () => tell([{ target, isIntersecting }]));
const after = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

it('takes a press once the first word was in sight and the buttons are for a moment', async () => {
  await open();
  expect(watched).toEqual([first, buttons]);
  await after(5000);
  expect(now.isRead).toBe(false);
  await see(first, true);
  await see(first, false);
  await after(5000);
  // The end is still below.
  expect(now).toMatchObject({ isRead: false, toStart: null });
  await see(buttons, true);
  await after(900);
  expect(now.isRead).toBe(false);
  await after(200);
  expect(now.isRead).toBe(true);
  // Out of sight and back, they need their moment again.
  await see(buttons, false);
  expect(now.isRead).toBe(false);
  await see(buttons, true);
  await after(900);
  expect(now.isRead).toBe(false);
  await after(200);
  expect(now.isRead).toBe(true);
});

it('leads to the first word when only the end was in sight', async () => {
  await open();
  await see(buttons, true);
  await after(5000);
  expect(now.isRead).toBe(false);
  now.toStart!();
  expect(first.scrollIntoView).toHaveBeenCalledWith({ block: 'center' });
  await see(first, true);
  await after(1100);
  expect(now).toMatchObject({ isRead: true, toStart: null });
});

it('begins again with other words', async () => {
  await open();
  await act(async () => tell([{ target: first, isIntersecting: true }, { target: buttons, isIntersecting: true }]));
  await after(1100);
  expect(now.isRead).toBe(true);
  const other = {} as HTMLElement;
  await act(async () => now.startRef(other));
  expect(watched).toEqual([other, buttons]);
  await after(5000);
  expect(now.isRead).toBe(false);
});

it('waits for the moment alone in a browser that cannot say what is in sight', async () => {
  vi.stubGlobal('IntersectionObserver', undefined);
  await open();
  await after(900);
  expect(now.isRead).toBe(false);
  await after(200);
  expect(now.isRead).toBe(true);
});
