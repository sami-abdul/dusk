import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installBrowser, mount } from '@/components/comms/__tests__/harness';
import { answer, detailOf, group, row } from '@/lib/__tests__/work-builders';
import { ApiError } from '@/lib/api';
import { watchDusk } from '@/lib/away';
import * as api from '@/lib/found-workstreams-api';
import { notifyWorkstreamsFound } from '@/lib/live-events';
import { forgetWorkForTest, useFoundWork, type Commit } from '../useFoundWork';
import { forgetWorkDetailsForTest, useWorkDetails } from '../useWorkDetails';

vi.mock('@/lib/found-workstreams-api');
const list = vi.mocked(api.readFoundWorkstreams);
const one = vi.mocked(api.readFoundWorkstream);

const shop = row('shop', 'north');
const work = (...ids: string[]) => answer([group('north')], ids.map((id) => row(id, 'north')));
const works = (ids: string[]) => ids.map((id) => ({ kind: 'work' as const, id }));
const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 0))));
let page: EventTarget & { hidden: boolean };

beforeEach(() => {
  installBrowser();
  page = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal('document', page);
  forgetWorkForTest();
  forgetWorkDetailsForTest();
  list.mockReset();
  one.mockReset();
});
/** The hooks of one test. Left open, they would take the answers of the next one. */
const open: { unmount: () => Promise<void> }[] = [];
async function use<T>(hook: () => T) {
  const view = await mount(hook);
  open.push(view);
  return view;
}
afterEach(async () => {
  for (const view of open.splice(0)) await view.unmount();
  vi.unstubAllGlobals();
});

const names = (view: { now: () => ReturnType<typeof useFoundWork> }) => view.now().answer?.workstreams.map(({ id }) => id) ?? null;
const commit = { current: null as Commit | null };

it('reads the list again when the server says so, once more for what came meanwhile, and shows it at once the next time', async () => {
  list.mockResolvedValue(work('shop'));
  const view = await use(() => useFoundWork(commit));
  await settle();
  expect(names(view)).toEqual(['shop']);

  let answered = (_: ReturnType<typeof work>) => {};
  list.mockReturnValueOnce(new Promise((done) => { answered = done; }));
  list.mockResolvedValue(work('shop', 'prices', 'stores'));
  await act(async () => notifyWorkstreamsFound());
  await act(async () => { notifyWorkstreamsFound(); notifyWorkstreamsFound(); });
  expect(list).toHaveBeenCalledTimes(2);
  await act(async () => answered(work('shop', 'prices')));
  await settle();
  expect(list).toHaveBeenCalledTimes(3);
  expect(names(view)).toEqual(['shop', 'prices', 'stores']);

  await view.unmount();
  list.mockReturnValue(new Promise(() => {}));
  const back = await use(() => useFoundWork(commit));
  expect(names(back)).toEqual(['shop', 'prices', 'stores']);
});

it('reads nothing while the window is hidden, and what it owes when it shows', async () => {
  list.mockResolvedValue(work('shop'));
  await use(() => useFoundWork(commit));
  await settle();
  page.hidden = true;
  await act(async () => { notifyWorkstreamsFound(); notifyWorkstreamsFound(); });
  expect(list).toHaveBeenCalledTimes(1);
  page.hidden = false;
  await act(async () => page.dispatchEvent(new Event('visibilitychange')));
  await settle();
  expect(list).toHaveBeenCalledTimes(2);
});

it('keeps the list when a read fails, says so, and draws a new one through the page', async () => {
  list.mockResolvedValue(work('shop'));
  const drawn = vi.fn((change: () => void) => change());
  const through = { current: null as Commit | null };
  const view = await use(() => useFoundWork(through));
  await settle();
  list.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  await act(async () => notifyWorkstreamsFound());
  await settle();
  expect([names(view), view.now().failed]).toEqual([['shop'], true]);
  through.current = drawn;
  await act(async () => view.now().again());
  await settle();
  expect([drawn.mock.calls.length, view.now().failed]).toEqual([1, false]);
});

it('reads what a workstream holds once for each answer, and keeps the older one until the new one is there', async () => {
  one.mockImplementation(async (id) => detailOf({ ...shop, id }, { waits: [] }));
  const view = await use(() => useWorkDetails(1, commit));
  await act(async () => { view.now().ask({ kind: 'work', id: 'shop' }); view.now().ask({ kind: 'work', id: 'shop' }); });
  await settle();
  expect(view.now().work('shop')?.id).toBe('shop');
  await act(async () => view.now().ask({ kind: 'work', id: 'shop' }));
  expect(one).toHaveBeenCalledTimes(1);

  one.mockReturnValue(new Promise(() => {}));
  await view.again(() => useWorkDetails(2, commit));
  await act(async () => view.now().ask({ kind: 'work', id: 'shop' }));
  expect(one).toHaveBeenCalledTimes(2);
  expect(view.now().work('shop')?.id).toBe('shop');
});

it('reads four at a time for a search, and says which one is gone', async () => {
  const waiting: (() => void)[] = [];
  one.mockImplementation((id) => new Promise((done, fail) => {
    waiting.push(() => (id === 'gone' ? fail(new ApiError('Gone', 404)) : done(detailOf({ ...shop, id }))));
  }));
  const ids = ['a', 'b', 'gone', 'c', 'd', 'e'];
  const view = await use(() => useWorkDetails(1, commit));
  await act(async () => { view.now().askAll(works(ids)); view.now().askAll(works(ids)); });
  expect([one.mock.calls.length, view.now().missing(works(ids))]).toEqual([4, 6]);
  while (waiting.length > 0) await act(async () => waiting.shift()!());
  await settle();
  while (waiting.length > 0) await act(async () => waiting.shift()!());
  await settle();
  expect([one.mock.calls.length, view.now().missing(works(ids))]).toEqual([6, 0]);
  expect(view.now().failed({ kind: 'work', id: 'gone' })).toBe(true);
});

it('reads again what failed while the server was away, also for a search', async () => {
  const dusk = watchDusk(() => {});
  try {
    one.mockRejectedValue(new TypeError('Failed to fetch'));
    const view = await use(() => useWorkDetails(1, commit));
    await act(async () => view.now().askAll(works(['a', 'b'])));
    await settle();
    expect([view.now().failed({ kind: 'work', id: 'a' }), view.now().missing(works(['a', 'b']))]).toEqual([true, 0]);

    one.mockImplementation(async (id) => detailOf({ ...shop, id }));
    page.hidden = true;
    await act(async () => { dusk.broken(); dusk.alive(); });
    await settle();
    expect([view.now().work('a')?.id, view.now().work('b')?.id, view.now().missing(works(['a', 'b']))]).toEqual(['a', 'b', 0]);

    // One that fails for good after that says so, and is not read without an end
    one.mockClear();
    one.mockRejectedValue(new ApiError('Broken', 500));
    await act(async () => view.now().ask({ kind: 'work', id: 'c' }));
    await settle();
    expect(view.now().failed({ kind: 'work', id: 'c' })).toBe(true);
    expect(one.mock.calls.length).toBeLessThanOrEqual(2);
  } finally {
    dusk.stop();
  }
});

it('says that it reads again as soon as somebody tries again', async () => {
  one.mockRejectedValueOnce(new ApiError('Broken', 500));
  const view = await use(() => useWorkDetails(1, commit));
  await act(async () => view.now().ask({ kind: 'work', id: 'shop' }));
  await settle();
  expect(view.now().failed({ kind: 'work', id: 'shop' })).toBe(true);
  one.mockReturnValue(new Promise(() => {}));
  const before = view.now();
  await act(async () => before.ask({ kind: 'work', id: 'shop' }));
  // A new value is what makes the page draw it
  expect(view.now()).not.toBe(before);
  expect(view.now().failed({ kind: 'work', id: 'shop' })).toBe(false);
});

it('says that it reads again also while others are read first, and for a search', async () => {
  one.mockRejectedValueOnce(new ApiError('Broken', 500));
  const view = await use(() => useWorkDetails(1, commit));
  await act(async () => view.now().ask({ kind: 'work', id: 'shop' }));
  await settle();
  one.mockReturnValue(new Promise(() => {}));
  await act(async () => view.now().askAll(works(['a', 'b', 'c', 'd'])));
  expect([view.now().failed({ kind: 'work', id: 'shop' }), view.now().missing(works(['shop']))]).toEqual([true, 0]);
  await act(async () => view.now().askAll(works(['shop'])));
  expect([view.now().failed({ kind: 'work', id: 'shop' }), view.now().missing(works(['shop']))]).toEqual([false, 1]);
  expect(one).toHaveBeenCalledTimes(5);
});

it('keeps all that a search over many workstreams reads', async () => {
  one.mockImplementation(async (id) => detailOf({ ...shop, id }));
  const ids = Array.from({ length: 230 }, (_, at) => `w${at}`);
  const view = await use(() => useWorkDetails(1, commit));
  await act(async () => view.now().askAll(works(ids)));
  await vi.waitFor(() => expect(one).toHaveBeenCalledTimes(230));
  await settle();
  expect(view.now().missing(works(ids))).toBe(0);
});
