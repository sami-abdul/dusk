import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { find, installBrowser, mount, press, withData, wordsOf } from '@/components/comms/__tests__/harness';
import { answer, group, row } from '@/lib/__tests__/work-builders';
import { NEW_GROUP } from '@/lib/workstreams-changes';
import { listWork, shownWork } from '@/lib/workstreams-list';
import { WorkList } from '../WorkList';

const nothing = () => {};
const onOpenGroup = vi.fn();
const sections = listWork(shownWork(answer([group('north', 'Northwind', { loose: { tasks: 2, pullRequests: 0 } })], [row('shop', 'north')])), { tab: 'all', query: '', nowMs: 0 });
const list = (chosen: string | null, of = sections, unsent: Parameters<typeof WorkList>[0]['unsent'] = undefined) => () => WorkList({
  sections: of, groupName: () => '', chosen: chosen === null ? null : { kind: 'group', id: chosen }, held: null, naming: null, open: null, pulls: false, phone: false,
  drags: true, unfolded: new Set(), moving: false, nowMs: 0, hoverRef: { current: null }, onOpen: nothing, onFold: nothing, onPulls: nothing, onNeed: nothing, onOpenGroup, onNear: nothing, onUnfold: nothing,
  onMenu: nothing, onNamed: nothing, children: null, unsent,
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
  // It leads to what stands in no workstream, and as nobody searched no words go along
  expect([onOpenGroup.mock.calls, marked()]).toEqual([[['north', { words: undefined }]], [false, true]]);
  await press(name(), 'onOpen', 'north');
  await view.again(list('north'));
  expect(marked()).toEqual([true, false]);
  await view.again(list(null));
  expect(marked()).toEqual([false, false]);
});

it('lets nobody change a new group before the server has given it an ID', async () => {
  const lines = () => find(view.now(), (props) => props.count !== undefined && props.onNamed !== undefined);
  expect(lines()).toBeTruthy();
  await view.again(list(null, listWork(shownWork(answer([group(NEW_GROUP, 'Harbor Studio')], [row('shop', NEW_GROUP)])), { tab: 'all', query: '', nowMs: 0 })));
  expect([wordsOf(view.now()).includes('Harbor Studio'), lines()]).toEqual([true, null]);
});

it('says on every row what became of the words that the person wrote there', async () => {
  const three = listWork(shownWork(answer([group('north', 'Northwind')], ['shop', 'site', 'app'].map((id) => row(id, 'north')))), { tab: 'all', query: '', nowMs: 0 });
  await view.again(list(null, three, [{ of: 'shop', sent: 'no' }, { of: 'site', sent: 'refused' }, { of: 'site', sent: 'maybe' }]));
  const told = (id: string) => find(view.now(), (props) => (props.hit as { row: { id: string } } | undefined)?.row.id === id)?.told;
  expect(['shop', 'site', 'app'].map(told)).toEqual(['failed', 'unconfirmed', null]);
});
