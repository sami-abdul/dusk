import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { find, installBrowser, mount, press, wordsOf } from '@/components/comms/__tests__/harness';
import { group, place, row } from '@/lib/__tests__/work-builders';
import { SHARED_PLACE } from '@/lib/workstreams-words';
import { MenuPages, WorkMenu, type MenuPage, type OpenMenu, type WorkAct } from '../WorkMenu';

const groups = [group('north', 'Northwind', { context: 'The roasters' }), group('lumen', 'Lumen'), group('past', 'Old projects', { hidden: true })];
const web = place('web', 'northwind/shop-web', { shared: true });
const rows = [
  row('shop', 'north', { name: 'Online shop', places: [web, place('board', 'Shop board', { kind: 'linear', url: null })] }), row('security', 'north', { name: 'Security', pinned: true, context: 'Sign-in' }),
  row('billing', 'lumen', { name: 'Billing' }), row('other', 'lumen', { name: 'Security' }), row('gone', 'past', { name: 'Old shop' }),
];
const onAct = vi.fn<(act: WorkAct) => void>();
const menuFor = (id: string, page: MenuPage = 'all', kind: OpenMenu['kind'] = 'work'): OpenMenu => ({ kind, id, page, at: { left: 0, top: 0, width: 0, height: 0 }, end: false, from: 'row' });
const placeMenu = (id: string, at?: string): OpenMenu => ({ ...menuFor(id, at ? 'place' : 'add'), place: at, from: 'panel' });
const pages = (menu: OpenMenu, without: ('context' | 'pin')[] = [], open = true) => () => MenuPages({ open, menu, groups, rows, without, onAct });
let view: Awaited<ReturnType<typeof mount<ReturnType<typeof MenuPages>>>>;
type Pages = Parameters<typeof MenuPages>[0];

type Item = { label: string; hint?: string; 'data-work-pick'?: string; onSelect: () => void };
const items = () => {
  const found: Item[] = [];
  find(view.now(), (props) => {
    if (typeof props.label === 'string') found.push(props as unknown as Item);
    return false;
  });
  return found;
};
const labels = () => items().map(({ label, hint }) => (hint ? `${label}, ${hint}` : label));
const pick = (label: string) => press(items().find((item) => item.label === label) as never, 'onSelect');
const field = () => find(view.now(), (props) => props.onValueChange !== undefined)!;
const type = (query: string) => press(field(), 'onValueChange', query);
const enter = () => press(field(), 'onKeyDown', { key: 'Enter', nativeEvent: {}, preventDefault() {} });

beforeEach(() => {
  installBrowser();
  vi.stubGlobal('requestAnimationFrame', () => 0);
  vi.stubGlobal('cancelAnimationFrame', () => {});
  onAct.mockReset();
});
afterEach(async () => {
  await view.unmount();
  vi.unstubAllGlobals();
});

it('offers what can be done with a workstream and with a group, and less where a place has no room for it', async () => {
  view = await mount(pages(menuFor('shop')));
  expect(labels()).toEqual(['Rename', 'Add context', 'Pin to the top', 'Move to a group', 'Merge into another', 'Tell the maintenance agent', 'Dismiss']);
  await view.again(pages(menuFor('security')));
  expect(labels().slice(1, 3)).toEqual(['Edit context', 'Take the pin off']);
  await view.again(pages(menuFor('shop'), ['pin', 'context']));
  expect(labels()).toEqual(['Rename', 'Move to a group', 'Merge into another', 'Tell the maintenance agent', 'Dismiss']);
  await view.again(pages(menuFor('north', 'all', 'group')));
  expect(labels()).toEqual(['Rename the group', 'Edit context', 'Tell the maintenance agent', 'Hide the group']);
  await view.again(pages(menuFor('elsewhere')));
  expect([labels(), wordsOf((view.now() as { props: { children: unknown } }).props.children)]).toEqual([[], 'This one is no longer in the list.']);
});

it('asks for the reason before it dismisses, and for a duplicate which one it belongs to', async () => {
  view = await mount(pages(menuFor('shop')));
  await pick('Dismiss');
  expect(labels()).toEqual(['Dismiss “Online shop”', 'Out of date', 'Duplicate', 'Wrong']);
  await pick('Wrong');
  expect(onAct.mock.calls).toEqual([[{ do: 'dismiss', how: { why: 'wrong' } }]]);
  await pick('Duplicate');
  // The group stands beside every name, because two of them have the same. What is hidden cannot be picked.
  expect(labels()).toEqual(['Part of which one?', 'Security, Northwind', 'Billing, Lumen', 'Security, Lumen']);
  await type('sec lum');
  expect(labels()).toEqual(['Part of which one?', 'Security, Lumen']);
  await enter();
  expect(onAct.mock.calls.at(-1)).toEqual([{ do: 'dismiss', how: { why: 'duplicate', of: 'other' } }]);
  await pick('Part of which one?');
  expect(labels()[0]).toBe('Dismiss “Online shop”');
  await pick('Dismiss “Online shop”');
  expect(labels()[0]).toBe('Rename');
});

it('opens at once at the page that a key asks for, with no way back to a menu that nobody opened', async () => {
  view = await mount(pages(menuFor('shop', 'dismiss')));
  expect(labels()).toEqual(['Out of date', 'Duplicate', 'Wrong']);
});

it('moves to a group that is there, or to a new one by the name that was typed', async () => {
  view = await mount(pages(menuFor('shop', 'move')));
  // The last one opens its own group, whose line the list has only while something stands in it
  expect(labels()).toEqual(['Northwind', 'Lumen', 'About Northwind']);
  await type(' Fern  & Field ');
  expect(labels()).toEqual(['New group “Fern & Field”']);
  await enter();
  await type('lum');
  expect(labels()).toEqual(['Lumen', 'New group “lum”']);
  await enter();
  await type('LUMEN');
  expect(labels()).toEqual(['Lumen']);
  await type('');
  await pick('About Northwind');
  expect(onAct.mock.calls).toEqual([[{ do: 'newGroup', name: 'Fern & Field' }], [{ do: 'move', groupId: 'lumen' }], [{ do: 'about' }]]);
});

it('merges into one that is picked, and Enter does nothing before somebody typed', async () => {
  view = await mount(pages(menuFor('other', 'merge')));
  // One with a like name first, and then those of its own group
  expect(labels()).toEqual(['Security, Northwind', 'Billing, Lumen', 'Online shop, Northwind']);
  await enter();
  expect(onAct).not.toHaveBeenCalled();
  await pick('Billing');
  expect(onAct.mock.calls).toEqual([[{ do: 'merge', into: 'billing' }]]);
});

it('gives a repository to another workstream or one of its own, and says before that who else uses it', async () => {
  view = await mount(pages(placeMenu('shop', 'web')));
  const said = () => wordsOf((view.now() as { props: { children: unknown } }).props.children);
  expect([labels(), said().includes(SHARED_PLACE)]).toEqual([['Move to another workstream', 'Make it a workstream of its own', 'Tell the maintenance agent', 'Open in GitHub'], true]);
  await pick('Make it a workstream of its own');
  await pick('Move to another workstream');
  expect(labels()).toEqual(['Move northwind/shop-web to', 'Security, Northwind', 'Billing, Lumen', 'Security, Lumen']);
  await type('bill');
  await enter();
  expect(onAct.mock.calls).toEqual([[{ do: 'alone', place: web }], [{ do: 'place', place: web, into: 'billing' }]]);
  await pick('Move northwind/shop-web to');
  expect(labels()[0]).toBe('Move to another workstream');

  // Without a page there is none to open, and nobody else has it
  await view.again(pages(placeMenu('shop', 'board')));
  expect([labels(), said().includes(SHARED_PLACE)]).toEqual([['Move to another workstream', 'Make it a workstream of its own', 'Tell the maintenance agent'], false]);
  // It is all that this one has
  await view.again(pages(placeMenu('billing', 'billing-place')));
  expect(labels()).toEqual(['Move to another workstream', 'Tell the maintenance agent', 'Open in GitHub']);
  await view.again(pages(placeMenu('shop', 'elsewhere')));
  expect(said()).toBe('This one is no longer in the list.');
});

it('says which part of a project it moves', async () => {
  const part = place('platform#name:shop', 'Platform', { kind: 'linear', part: { by: 'name', text: 'Shop' }, shared: true });
  const own = [row('shop', 'north', { places: [part, web] }), ...rows.slice(1)];
  view = await mount(() => MenuPages({ open: true, menu: placeMenu('shop', part.id), groups, rows: own, without: [], onAct }));
  await pick('Move to another workstream');
  expect(labels()[0]).toBe('Move “Shop” in Platform to');
});

it('adds a repository or project that another workstream has, and names that one beside it', async () => {
  view = await mount(pages(placeMenu('shop')));
  expect(labels()).toEqual(['northwind/security, Security', 'northwind/billing, Billing', 'northwind/other, Security']);
  await enter();
  await type('lumen bill');
  await enter();
  expect(onAct.mock.calls).toEqual([[{ do: 'place', place: rows[2].places[0], into: 'shop' }]]);
  await type('nothing like it');
  expect(labels()).toEqual([]);
  // One that several use says so here too, because it belongs to this one alone after the press
  await view.again(pages(placeMenu('billing')));
  await type('shop-web');
  expect(find(view.now(), (props) => props['data-work-pick'] === 'web')?.description).toBe('Other workstreams use it too');
});

it('leaves the focus alone when something is picked before the page had it', async () => {
  const frames = new Set<number>();
  let count = 0;
  vi.stubGlobal('requestAnimationFrame', () => { frames.add(++count); return count; });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => void frames.delete(id));
  const menu = menuFor('shop');
  view = await mount(pages(menu));
  await pick('Dismiss');
  expect(frames.size).toBe(1);
  await pick('Out of date');
  await view.again(pages(menu, [], false));
  expect(frames.size).toBe(0);
});

it('closes once something is picked, also with Enter, and shows the same until it is gone', async () => {
  const told: string[] = [];
  const menu = menuFor('shop', 'dismiss');
  const whole = (open: OpenMenu | null, list = rows) => () =>
    WorkMenu({ menu: open, groups, rows: list, onClose: () => told.push('closed'), onAct: (of, act) => told.push(`${act.do} ${of.id}`) });
  view = await mount(whole(menu));
  const inside = () => find(view.now(), (_, type) => type === MenuPages) as unknown as Pages;
  await press(inside() as never, 'onAct', { do: 'dismiss', how: { why: 'wrong' } });
  expect(told).toEqual(['closed', 'dismiss shop']);
  // The change shows at once, while the menu still fades
  await view.again(whole(null, rows.slice(1)));
  expect([inside().menu, inside().rows]).toEqual([menu, rows]);
  await press(inside() as never, 'onAct', { do: 'dismiss', how: { why: 'wrong' } });
  expect(told).toHaveLength(2);
});
