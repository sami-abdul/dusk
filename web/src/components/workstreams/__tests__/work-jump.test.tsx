import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installBrowser, mount } from '@/components/comms/__tests__/harness';
import { toast } from '@/components/liquid-glass/glass-toast';
import { answer, group, row } from '@/lib/__tests__/work-builders';
import { useWorkJump } from '../useWorkJump';

vi.mock('@/components/liquid-glass/glass-toast', () => ({ toast: vi.fn() }));

const lists = { before: answer([group('north')], [row('shop', 'north')]), now: answer([group('north')], [row('shop', 'north'), row('stores', 'north')]) };
const goTo = vi.fn();
const went = () => goTo.mock.calls.map(([{ id }]) => id);
/** What was picked, as the app keeps it until the page has gone there. */
let jump: { id: string } | null = null;
const onJumped = vi.fn(() => { jump = null; });
const show = (list: keyof typeof lists, reading: boolean) => () => useWorkJump({ answer: lists[list], reading }, { jump, onJumped }, goTo);
let view: Awaited<ReturnType<typeof mount>>;

beforeEach(() => {
  installBrowser();
  vi.clearAllMocks();
});
afterEach(async () => {
  await view.unmount();
  vi.unstubAllGlobals();
});

it('goes once to the workstream that was picked, whatever is read after that', async () => {
  jump = { id: 'shop' };
  view = await mount(show('before', true));
  await view.again(show('now', false));
  expect([went(), onJumped.mock.calls.length]).toEqual([['shop'], 1]);
});

it('waits for the newest list when the one that stands there does not have it yet', async () => {
  jump = { id: 'stores' };
  view = await mount(show('before', true));
  expect([went(), onJumped.mock.calls.length]).toEqual([[], 0]);
  await view.again(show('now', true));
  expect([went(), onJumped.mock.calls.length]).toEqual([['stores'], 1]);
  expect(toast).not.toHaveBeenCalled();
});

it('says so when it is gone by then', async () => {
  jump = { id: 'gone' };
  view = await mount(show('before', true));
  await view.again(show('now', true));
  expect(toast).not.toHaveBeenCalled();
  await view.again(show('now', false));
  expect([went(), vi.mocked(toast).mock.calls]).toEqual([[], [['This workstream is not in your list']]]);
});
