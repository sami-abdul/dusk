import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { find, installBrowser, mount, press } from '@/components/comms/__tests__/harness';
import { toast } from '@/components/liquid-glass/glass-toast';
import { NOW, answer, group, row } from '@/lib/__tests__/work-builders';
import * as api from '@/lib/found-workstreams-api';
import { resolveFilter } from '@/lib/groups';
import type { DashboardSnapshot, WorkstreamsChanged } from '@/lib/types';
import { WorkstreamsPage } from '../WorkstreamsPage';

vi.mock('@/lib/found-workstreams-api');
vi.mock('@/components/liquid-glass/glass-toast', () => ({ toast: { success: vi.fn(), error: vi.fn(), dismiss: vi.fn() } }));

const list = answer([group('north', 'Northwind'), group('acme', 'Acme'), group('harbor', 'Harbor')], [row('shop', 'north'), row('pier', 'harbor')]);
/** The live state, with Harbor hidden or not. */
const state = (hidden: boolean) => ({
  contextVisibility: { contexts: list.groups.map(({ id, name }) => ({ contextId: id, label: name, workspaceIds: [], hidden: hidden && id === 'harbor' })) },
}) as unknown as DashboardSnapshot;

/** The app around the page: its filter, and the state that reached it last. */
let filter: string;
let now: DashboardSnapshot;
let view: Awaited<ReturnType<typeof mount<ReturnType<typeof page>>>>;
const onWorkspaceFilter = (next: string) => { filter = resolveFilter(next, now); };
const change = async (send: () => Promise<WorkstreamsChanged>, also?: (changed: WorkstreamsChanged) => void) => {
  const changed = await send();
  also?.(changed);
  return changed;
};
const work = { answer: list, round: 1, failed: false, reading: false, checking: false, asking: false, again: vi.fn(), checkNow: vi.fn(), sort: vi.fn(), change };
const commit = { current: null };
const page = () => WorkstreamsPage({ work, commit, workspaceFilter: filter, contexts: now.contextVisibility!.contexts, nowMs: NOW, onWorkspaceFilter });
/** Draws until the filter that the page asked for is in it. */
const draw = async () => {
  for (let before = ''; before !== filter;) {
    before = filter;
    await view.again(page);
  }
};
const arrives = (hidden: boolean) => {
  now = state(hidden);
  filter = resolveFilter(filter, now);
  return draw();
};
const choose = (group: string) => {
  onWorkspaceFilter(group);
  return draw();
};
const hide = async (id = 'harbor') => {
  await press(find(view.now(), (props) => 'onAct' in props && 'menu' in props), 'onAct', { kind: 'group', id, from: 'row' }, { do: 'hide' });
  await draw();
};
/** A press somewhere on the page, one second from now unless it says otherwise. */
const pressed = (kind: string, more: Record<string, unknown> = { key: 'Shift' }, after = 1000) => {
  const event = Object.defineProperty(new Event(kind), 'timeStamp', { value: performance.now() + after });
  return act(async () => void window.dispatchEvent(Object.assign(event, more)));
};
/** The press in the note, which stays when the page is left. */
const undo = async () => {
  await press({ ...vi.mocked(toast.success).mock.calls.at(-1)![1]!.action }, 'onAction');
  await act(async () => void (await Promise.resolve()));
  if (view.now()) await draw();
};

beforeEach(async () => {
  installBrowser();
  vi.stubGlobal('document', Object.assign(new EventTarget(), { activeElement: null, querySelector: () => null }));
  vi.stubGlobal('cancelAnimationFrame', () => {});
  vi.clearAllMocks();
  // What stands in a workstream is of no matter here, so it is never told
  for (const read of [api.readFoundWorkstream, api.readWorkGroup]) vi.mocked(read).mockReturnValue(new Promise<never>(() => {}));
  vi.mocked(api.changeWorkGroup).mockResolvedValue({ ...list, undo: 'token' });
  vi.mocked(api.undoWorkstreams).mockResolvedValue(list);
  [filter, now] = ['harbor', state(false)];
  view = await mount(page);
});
afterEach(async () => {
  await view.unmount();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('goes to All when its group is hidden, and back as soon as the live state shows the group again', async () => {
  await hide();
  expect(filter).toBe('all');
  await arrives(true);
  await undo();
  expect(filter).toBe('all');
  await arrives(false);
  expect(filter).toBe('harbor');
});

it('ends on the group also when Undo is quicker than the state that hides it', async () => {
  await hide();
  await undo();
  expect(filter).toBe('harbor');
  await arrives(true);
  expect(filter).toBe('all');
  await arrives(false);
  expect(filter).toBe('harbor');
});

it('goes back when the server refuses to hide the group', async () => {
  vi.mocked(api.changeWorkGroup).mockRejectedValue(new Error('No answer'));
  await hide();
  await draw();
  expect(filter).toBe('harbor');
});

it('goes back also when it is taken back with a key that is held, or with two clicks', async () => {
  await hide();
  await arrives(true);
  await pressed('keydown', { key: 'z', metaKey: true });
  expect(api.undoWorkstreams).toHaveBeenCalledWith('token');
  await pressed('keydown', { key: 'z', metaKey: true, repeat: true });
  await arrives(false);
  expect(filter).toBe('harbor');

  await hide();
  await arrives(true);
  await undo();
  await pressed('pointerdown', {}, 200);
  await arrives(false);
  expect(filter).toBe('harbor');
});

it('goes back also when the key is pressed twice before the server has answered', async () => {
  let answered = (_: WorkstreamsChanged) => {};
  vi.mocked(api.changeWorkGroup).mockReturnValue(new Promise((done) => { answered = done; }));
  await hide();
  await pressed('keydown', { key: 'z', metaKey: true });
  await pressed('keydown', { key: 'z', metaKey: true });
  await act(async () => answered({ ...list, undo: 'token' }));
  await draw();
  expect([vi.mocked(api.undoWorkstreams).mock.calls.length, filter]).toEqual([1, 'harbor']);
});

it('stays on All when the person goes on before the server has answered', async () => {
  let answered = (_: typeof list) => {};
  vi.mocked(api.undoWorkstreams).mockReturnValue(new Promise((done) => { answered = done; }));
  await hide();
  await arrives(true);
  await undo();
  await pressed('pointerdown');
  await act(async () => answered(list));
  await arrives(false);
  expect(filter).toBe('all');

  let refused = (_: Error) => {};
  vi.mocked(api.changeWorkGroup).mockReturnValue(new Promise((_, fail) => { refused = fail; }));
  await choose('harbor');
  await hide();
  await pressed('pointerdown');
  // Another group that is hidden and taken back meanwhile says nothing about this one
  await hide('acme');
  await pressed('keydown', { key: 'z', metaKey: true });
  await act(async () => refused(new Error('No answer')));
  await draw();
  expect(filter).toBe('all');
});

it.each(['pointerdown', 'keydown', 'click'])('leaves the filter alone after a %s', async (event) => {
  await hide();
  await arrives(true);
  await undo();
  await pressed(event);
  await arrives(false);
  expect(filter).toBe('all');

  // Also when the filter is on the group again and the person chooses All
  await choose('harbor');
  await hide();
  await undo();
  expect(filter).toBe('harbor');
  await pressed(event);
  await choose('all');
  expect(filter).toBe('all');
});

it('stays on All after ten seconds, and once the person was on another group or page', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  await hide();
  await arrives(true);
  await undo();
  await act(async () => void vi.advanceTimersByTime(10_000));
  await arrives(false);
  expect(filter).toBe('all');

  await choose('harbor');
  await hide();
  await choose('north');
  await choose('all');
  await undo();
  expect(filter).toBe('all');

  await choose('harbor');
  await hide();
  await view.unmount();
  await press({ ...vi.mocked(toast.success).mock.calls.at(-1)![1]!.action }, 'onAction');
  expect(filter).toBe('all');
  view = await mount(page);
});

it.each(['all', 'north'])('leaves the filter on %s when another group is hidden', async (chosen) => {
  await choose(chosen);
  await hide();
  await undo();
  expect(filter).toBe(chosen);
});
