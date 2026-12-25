import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installBrowser, mount } from '@/components/comms/__tests__/harness';
import { toast } from '@/components/liquid-glass/glass-toast';
import { answer, group, row } from '@/lib/__tests__/work-builders';
import { useWorkJump } from '../useWorkJump';

vi.mock('@/components/liquid-glass/glass-toast', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn() }) }));

const old = group('old', 'Old projects', { hidden: true });
const lists = {
  before: answer([group('north'), old], [row('shop', 'north'), row('archive', 'old')]),
  now: answer([group('north'), { ...old, hidden: false }], [row('shop', 'old'), row('stores', 'north'), row('archive', 'old')]),
};
const [goTo, again] = [vi.fn(), vi.fn()];
const went = () => goTo.mock.calls.map(([to]) => ('groupId' in to ? `${to.id} in ${to.groupId}` : `the group ${to.id}`));
/** What was picked, as the app keeps it until the page has gone there. */
let jump: { id: string; kind?: 'group' } | null = null;
const onJumped = vi.fn(() => { jump = null; });
const show = (list: keyof typeof lists, reading: boolean, failed = false) => () => useWorkJump({ answer: lists[list], reading, failed, again }, { jump, onJumped }, goTo);
let view: Awaited<ReturnType<typeof mount>>;

beforeEach(() => {
  installBrowser();
  vi.clearAllMocks();
});
afterEach(async () => {
  await view.unmount();
  vi.unstubAllGlobals();
});

it('goes at once to the workstream that was picked, and once more when the newest list has it in another group', async () => {
  jump = { id: 'shop' };
  view = await mount(show('before', true));
  expect([went(), onJumped.mock.calls.length]).toEqual([['shop in north'], 0]);
  await view.again(show('now', false));
  expect([went(), onJumped.mock.calls.length]).toEqual([['shop in north', 'shop in old'], 1]);
  // Whatever is read after that
  await view.again(show('before', true));
  expect(went()).toHaveLength(2);
});

it.each([['is new', 'stores', 'north'], ['was in a hidden group', 'archive', 'old']])('waits for the newest list for one that %s', async (_, id, its) => {
  jump = { id };
  view = await mount(show('before', true));
  expect([went(), onJumped.mock.calls.length]).toEqual([[], 0]);
  await view.again(show('now', false));
  expect([went(), onJumped.mock.calls.length]).toEqual([[`${id} in ${its}`], 1]);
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

it('goes to a group in the same way', async () => {
  jump = { id: 'north', kind: 'group' };
  view = await mount(show('before', false));
  expect([went(), onJumped.mock.calls.length]).toEqual([['the group north'], 1]);
  // Hidden in the list at hand, and shown again by now
  jump = { id: 'old', kind: 'group' };
  await view.again(show('before', true));
  await view.again(show('now', false));
  // A workstream of the same name is not meant
  jump = { id: 'shop', kind: 'group' };
  await view.again(show('now', true));
  await view.again(show('now', false));
  expect([went(), vi.mocked(toast).mock.calls]).toEqual([['the group north', 'the group old'], [['This group is not in your list']]]);
});

it('asks for the list once more before it calls one gone, because this window can have missed it', async () => {
  jump = { id: 'stores' };
  view = await mount(show('before', false));
  expect([went(), again.mock.calls.length, onJumped.mock.calls.length]).toEqual([[], 1, 0]);
  await view.again(show('before', true));
  await view.again(show('now', false));
  expect([went(), again.mock.calls.length, onJumped.mock.calls.length, vi.mocked(toast).mock.calls.length]).toEqual([['stores in north'], 1, 1, 0]);
  // The next one that is gone is asked for anew too, and once is enough
  jump = { id: 'gone' };
  await view.again(show('now', false));
  await view.again(show('now', true));
  await view.again(show('now', false));
  expect([again.mock.calls.length, vi.mocked(toast).mock.calls]).toEqual([2, [['This workstream is not in your list']]]);
});

it('does not call it gone when the list could not be read', async () => {
  jump = { id: 'stores' };
  view = await mount(show('before', true));
  await view.again(show('before', false, true));
  expect([went(), onJumped.mock.calls.length, vi.mocked(toast).mock.calls.length]).toEqual([[], 1, 0]);
  expect(vi.mocked(toast.error).mock.calls).toEqual([['This workstream could not be opened', { description: 'Your list could not be read.' }]]);
});
