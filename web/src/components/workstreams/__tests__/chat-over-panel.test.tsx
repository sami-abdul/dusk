import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { find, installBrowser, mount, press } from '@/components/comms/__tests__/harness';
import { NOW, answer, group, row } from '@/lib/__tests__/work-builders';
import * as api from '@/lib/found-workstreams-api';
import { closeChat, forgetChatForTest, openChat, stateForTest } from '@/lib/maintenance-chat';
import { WorkstreamsPage, forgetWorkPageForTest } from '../WorkstreamsPage';

vi.mock('@/lib/found-workstreams-api');

const list = answer([group('north', 'Northwind')], [row('shop', 'north'), row('prices', 'north')]);
const work = { answer: list, round: 1, failed: false, reading: false, checking: false, asking: false, again: vi.fn(), checkNow: vi.fn(), sort: vi.fn(), change: vi.fn() };
const page = () => WorkstreamsPage({ work, commit: { current: null }, workspaceFilter: 'all', nowMs: NOW });
let view: Awaited<ReturnType<typeof mount<ReturnType<typeof page>>>>;
/** Where the panel of a workstream stands, or null. */
const panel = () => find(view.now(), (props) => 'data-work-side' in props)?.['data-work-side'] ?? null;
const rows = () => find(view.now(), (props) => 'onPulls' in props);
const menu = () => find(view.now(), (props) => 'onAct' in props && 'menu' in props);

beforeEach(async () => {
  installBrowser();
  // A window with room for the list and for one thing over it
  Object.assign(window, {
    matchMedia: (query: string) => ({ matches: query === '(min-width: 1024px)', addEventListener() {}, removeEventListener() {} }),
    history: { state: null, pushState() {}, replaceState() {}, back() {} },
  });
  vi.stubGlobal('document', Object.assign(new EventTarget(), { activeElement: null, querySelector: () => null }));
  vi.stubGlobal('cancelAnimationFrame', () => {});
  vi.stubGlobal('requestAnimationFrame', () => 0);
  for (const read of [api.readFoundWorkstream, api.readWorkGroup]) vi.mocked(read).mockReturnValue(new Promise<never>(() => {}));
  forgetWorkPageForTest();
  forgetChatForTest();
  view = await mount(page);
});
afterEach(async () => {
  await view.unmount();
  forgetChatForTest();
  vi.unstubAllGlobals();
});

it('gives the place of the panel to the chat, and takes it back when the chat closes', async () => {
  await press(rows(), 'onOpen', 'shop');
  expect(panel()).toBe('over');
  await act(async () => openChat());
  expect(panel()).toBeNull();
  // A press on another line meanwhile is for the chat, whose box names it
  await press(rows(), 'onOpen', 'prices');
  expect([panel(), stateForTest().open, stateForTest().shown?.id]).toEqual([null, true, 'prices']);
  await act(async () => closeChat());
  expect(panel()).toBe('over');
});

it('has the chat make way for what is read or written in the panel', async () => {
  for (const ask of [
    () => press(rows(), 'onPulls', 'prices'),
    () => press(menu(), 'onAct', { kind: 'work', id: 'shop', from: 'row' }, { do: 'context' }),
    () => press({ press: (find(view.now(), (props) => 'panel' in props)!.panel as { onPress: () => void }).onPress }, 'press'),
  ]) {
    await act(async () => openChat());
    expect(panel()).toBeNull();
    await ask();
    expect([panel(), stateForTest().open]).toEqual(['over', false]);
  }
});
