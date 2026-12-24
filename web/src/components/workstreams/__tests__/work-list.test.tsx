import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { find, installBrowser, mount, press, withData, wordsOf } from '@/components/comms/__tests__/harness';
import { NOW, answer, group, need, row } from '@/lib/__tests__/work-builders';
import { NEW_GROUP } from '@/lib/workstreams-changes';
import { listWork, orderOf, shownWork } from '@/lib/workstreams-list';
import { WorkList } from '../WorkList';

const nothing = () => {};
const [onOpenGroup, onNeed] = [vi.fn(), vi.fn()];
const sections = listWork(shownWork(answer([group('north', 'Northwind', { loose: { tasks: 2, pullRequests: 0 } })], [row('shop', 'north')])), { tab: 'all', query: '', nowMs: 0 });
const list = (chosen: string | null, of = sections, unsent: Parameters<typeof WorkList>[0]['unsent'] = undefined) => () => WorkList({
  sections: of, groupName: (id) => id, chosen: chosen === null ? null : { kind: 'group', id: chosen }, held: null, naming: null, open: null, pulls: false, phone: false,
  drags: true, unfolded: new Set(), moving: false, nowMs: 0, hoverRef: { current: null }, onOpen: nothing, onFold: nothing, onPulls: nothing, onNeed, onOpenGroup, onNear: nothing, onUnfold: nothing,
  onMenu: nothing, onNamed: nothing, children: null, unsent,
});
let view: Awaited<ReturnType<typeof mount<ReturnType<typeof WorkList>>>>;

beforeEach(async () => {
  installBrowser();
  onOpenGroup.mockReset();
  onNeed.mockReset();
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

it('says beside what belongs to no workstream when that needs the person, and puts it under its day with the rows', async () => {
  const [north, day] = [group('north', 'Northwind', { loose: { tasks: 2, pullRequests: 0 }, nextNeeded: need('Renew the certificate', { day: '2026-12-29' }) }), { day: '2026-12-29' }];
  const shown = shownWork(answer([north], [row('shop', 'north', { nextNeeded: need('Pick a date', day) })]));
  const beside = () => find(view.now(), (props) => props.need === north.nextNeeded)!;
  const nameBeside = () => find(view.now(), (props) => props.hit !== undefined)!.groupName;
  await view.again(list('north', listWork(shown, { tab: 'all', query: '', nowMs: NOW })));
  await press(beside(), 'onNeed');
  expect([onNeed.mock.calls, nameBeside()]).toEqual([[[{ kind: 'group', id: 'north' }]], null]);
  await view.again(list('north', listWork(shown, { tab: 'needs_you', query: '', nowMs: NOW })));
  const line = withData(view.now(), 'data-work-group-need')!;
  await press(line, 'onPress');
  expect([onNeed.mock.calls.length, line['data-work-chosen'], wordsOf(line.children)]).toEqual([2, '', 'Northwind\u2002Renew the certificate']);
  // There the heading is the day, so a row says which group it is of
  expect([wordsOf(view.now()).includes('Tue 29 Dec'), nameBeside()]).toEqual([true, 'north']);
});

it('has a line for a group that needs the person for a thread alone, and leads there until they dealt with it', async () => {
  const [before, after] = [need('Pick a colour', { now: true }), null].map((nextNeeded) => shownWork(answer([group('north', 'Northwind', { nextNeeded })], [row('shop', 'north')])));
  const order = orderOf(listWork(before, { tab: 'all', query: '', nowMs: NOW }));
  const line = () => withData(view.now(), 'data-work-loose')!;
  await view.again(list(null, listWork(before, { tab: 'all', query: '', nowMs: NOW, order })));
  expect(wordsOf(line().children)).toBe('A thread\u2002without a workstream\u2002·\u2002Pick a colour');
  await press(line(), 'onPress');
  expect([onNeed.mock.calls, onOpenGroup.mock.calls]).toEqual([[[{ kind: 'group', id: 'north' }]], []]);
  await view.again(list(null, listWork(after, { tab: 'all', query: '', nowMs: NOW, order })));
  expect([wordsOf(line().children), find(view.now(), (props) => props.need === null) !== null]).toEqual(['A thread\u2002without a workstream', true]);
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
