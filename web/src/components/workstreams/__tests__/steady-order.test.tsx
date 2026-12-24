import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installBrowser, mount } from '@/components/comms/__tests__/harness';
import { NOW, group, row } from '@/lib/__tests__/work-builders';
import type { FoundWorkstream } from '@/lib/types';
import { listWork, orderOf, shownWork, type WorkOrder } from '@/lib/workstreams-list';
import { AWAY_MS, useListClock, useReturns, useSteadyOrder } from '../useSteadyOrder';

const groups = [group('north', 'Northwind'), group('harbor', 'Harbor Studio')];
const before = [row('shop', 'north', { standing: 'needs_you' }), row('prices', 'north'), row('archive', 'harbor')];
/** The question of the shop was answered, and a later one came up in the archive. */
const after = [row('shop', 'north', { standing: 'quiet' }), row('prices', 'north'), row('archive', 'harbor', { standing: 'needs_you' })];
/** Then that one was answered too, and the prices ask. */
const later = [row('shop', 'north', { standing: 'quiet' }), row('prices', 'north', { standing: 'needs_you' }), row('archive', 'harbor')];
let heard: Map<string, () => void>;
let letGo: (id: string) => void;
let view: Awaited<ReturnType<typeof mount<string>>>;

const list = (rows: FoundWorkstream[], { of = 'all', open = true, nowMs = NOW } = {}) => function List() {
  const shown = shownWork({ groups, workstreams: rows });
  const listed = (order: WorkOrder | null) => listWork(shown, { tab: 'all', query: '', nowMs, order });
  const steady = useSteadyOrder(() => orderOf(listed(null)), { of, open, returns: useReturns(nowMs) });
  letGo = steady.letGo;
  return listed(steady.order).flatMap(({ rows: all, quiet }) => [...all, ...quiet]).map((hit) => hit.row.id).join(' ');
};
const [kept, anew, last] = ['shop prices archive', 'archive prices shop', 'prices shop archive'];

beforeEach(() => {
  installBrowser();
  heard = new Map();
  vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: (type: string, listener: () => void) => void heard.set(type, listener), removeEventListener: () => {} });
});
afterEach(async () => {
  await view.unmount();
  vi.unstubAllGlobals();
});

it('keeps every row where it is while the panel is open, and puts them in order once it closes', async () => {
  view = await mount(list(before));
  expect(view.now()).toBe(kept);
  await view.again(list(after));
  expect(view.now()).toBe(kept);
  await view.again(list(after, { open: false }));
  expect(view.now()).toBe(anew);
  // The next panel opens over the list as it stands now
  await view.again(list(after));
  await view.again(list(later));
  expect(view.now()).toBe(anew);
});

it('lets a single row go where it belongs, and the others keep their places', async () => {
  view = await mount(list(before));
  await view.again(list(after));
  await act(async () => letGo('shop'));
  // Behind the one of its group that is still there. The other group has not moved.
  expect(view.now()).toBe('prices shop archive');
  await act(async () => letGo('nobody'));
  expect(view.now()).toBe('prices shop archive');
});

it('puts them in order with another tab, and when the person comes back to the page', async () => {
  view = await mount(list(before));
  await view.again(list(after, { of: 'moving' }));
  expect(view.now()).toBe(anew);
  await view.again(list(later, { of: 'moving' }));
  expect(view.now()).toBe(anew);
  await act(async () => heard.get('visibilitychange')!());
  expect(view.now()).toBe(last);
});

it('does so by itself once nobody has touched the page for some minutes', async () => {
  view = await mount(list(before));
  await view.again(list(after, { nowMs: NOW + AWAY_MS - 1 }));
  heard.get('pointermove')!();
  await view.again(list(after, { nowMs: NOW + AWAY_MS + 1 }));
  expect(view.now()).toBe(kept);
  await view.again(list(after, { nowMs: NOW + 2 * AWAY_MS }));
  expect(view.now()).toBe(anew);
});

describe('the clock of the list', () => {
  /** What the browser says of the list: whether the mouse, a finger or the focus is on it. */
  let onIt: boolean;
  const clock = (nowMs: number) => function Clock() {
    const element = { matches: () => onIt } as unknown as HTMLElement;
    return String((useListClock(nowMs, useReturns(nowMs), { current: element }) - NOW) / 60_000);
  };

  it('goes on while nobody has a hand on the list, and stands still under one', async () => {
    onIt = false;
    view = await mount(clock(NOW));
    await view.again(clock(NOW + 60_000));
    expect(view.now()).toBe('1');
    onIt = true;
    await view.again(clock(NOW + 120_000));
    expect(view.now()).toBe('1');
    onIt = false;
    await view.again(clock(NOW + 180_000));
    expect(view.now()).toBe('3');
  });

  it('goes on under a hand that was left there, such as over night, and when the person comes back', async () => {
    onIt = true;
    view = await mount(clock(NOW));
    await view.again(clock(NOW + AWAY_MS - 1));
    expect(view.now()).toBe('0');
    await view.again(clock(NOW + AWAY_MS));
    expect(view.now()).toBe('5');
    await view.again(clock(NOW + AWAY_MS + 60_000));
    expect(view.now()).toBe('5');
    await act(async () => heard.get('visibilitychange')!());
    expect(view.now()).toBe('6');
  });
});
