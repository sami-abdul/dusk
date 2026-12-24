import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { find, installBrowser, mount, press, withData } from '@/components/comms/__tests__/harness';
import { answer, group, row } from '@/lib/__tests__/work-builders';
import { listWork, shownWork } from '@/lib/workstreams-list';
import { WorkList } from '../WorkList';

const nothing = () => {};
const onOpenGroup = vi.fn();
const sections = listWork(shownWork(answer([group('north', 'Northwind', { loose: { tasks: 2, pullRequests: 0 } })], [row('shop', 'north')])), { tab: 'all', query: '' });
const list = (chosen: string | null) => () => WorkList({
  sections, groupName: () => '', chosen: chosen === null ? null : { kind: 'group', id: chosen }, held: null, naming: null, open: null, phone: false,
  unfolded: new Set(), moving: false, nowMs: 0, hoverRef: { current: null }, onOpen: nothing, onOpenGroup, onNear: nothing, onUnfold: nothing, onMenu: nothing, onNamed: nothing, children: null,
});
let view: Awaited<ReturnType<typeof mount<ReturnType<typeof WorkList>>>>;

beforeEach(async () => {
  installBrowser();
  onOpenGroup.mockReset();
  view = await mount(list(null));
});
afterEach(async () => {
  await view.unmount();
  vi.unstubAllGlobals();
});

it('marks the one line of a group that was pressed, because both open the same panel', async () => {
  const name = () => find(view.now(), (props) => props.count !== undefined && props.id === 'north')!;
  const loose = () => withData(view.now(), 'data-work-loose')!;
  const marked = () => [name().chosen, loose()['data-work-chosen'] === ''];
  await press(loose(), 'onPress');
  await view.again(list('north'));
  expect([onOpenGroup.mock.calls, marked()]).toEqual([[['north']], [false, true]]);
  await press(name(), 'onOpen', 'north');
  await view.again(list('north'));
  expect(marked()).toEqual([true, false]);
  await view.again(list(null));
  expect(marked()).toEqual([false, false]);
});
