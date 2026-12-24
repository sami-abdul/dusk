import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { find, installBrowser, mount, press } from '@/components/comms/__tests__/harness';
import { toast } from '@/components/liquid-glass/glass-toast';
import { NOW, answer, group, row } from '@/lib/__tests__/work-builders';
import * as api from '@/lib/found-workstreams-api';
import type { WorkstreamsChanged } from '@/lib/types';
import { WorkstreamsPage } from '../WorkstreamsPage';

vi.mock('@/lib/found-workstreams-api');
vi.mock('@/components/liquid-glass/glass-toast', () => ({ toast: { success: vi.fn(), error: vi.fn(), dismiss: vi.fn() } }));

const list = answer([group('north', 'Northwind'), group('harbor', 'Harbor')], [row('shop', 'north'), row('pier', 'harbor')]);
const [onWorkspaceFilter, onFilterAgain] = [vi.fn(), vi.fn()];
const change = async (send: () => Promise<WorkstreamsChanged>, also?: (changed: WorkstreamsChanged) => void) => {
  const changed = await send();
  also?.(changed);
  return changed;
};
/** Hides Harbor in the menu of its line, leaves the page, and presses Undo in the note that stays. */
const hideAndUndo = async (workspaceFilter: string) => {
  const work = { answer: list, round: 1, failed: false, reading: false, checking: false, asking: false, again: vi.fn(), checkNow: vi.fn(), sort: vi.fn(), change };
  const view = await mount(() => WorkstreamsPage({ work, commit: { current: null }, workspaceFilter, nowMs: NOW, onWorkspaceFilter, onFilterAgain }));
  await press(find(view.now(), (props) => 'onAct' in props && 'menu' in props), 'onAct', { kind: 'group', id: 'harbor', from: 'row' }, { do: 'hide' });
  await view.unmount();
  await press({ ...vi.mocked(toast.success).mock.calls[0][1]!.action }, 'onAction');
};

beforeEach(() => {
  installBrowser();
  vi.stubGlobal('document', Object.assign(new EventTarget(), { activeElement: null, querySelector: () => null }));
  vi.stubGlobal('cancelAnimationFrame', () => {});
  vi.clearAllMocks();
  // What stands in a workstream is of no matter here, so it is never told
  for (const read of [api.readFoundWorkstream, api.readWorkGroup]) vi.mocked(read).mockReturnValue(new Promise<never>(() => {}));
  vi.mocked(api.changeWorkGroup).mockResolvedValue({ ...list, undo: 'token' });
  vi.mocked(api.undoWorkstreams).mockResolvedValue(list);
});
afterEach(() => void vi.unstubAllGlobals());

it('takes the filter off a group that is hidden, and puts it back once that is taken back', async () => {
  await hideAndUndo('harbor');
  expect([onWorkspaceFilter.mock.calls, onFilterAgain.mock.calls]).toEqual([[['all']], [['harbor']]]);
});

it.each(['all', 'north'])('leaves the filter on %s when another group is hidden', async (filter) => {
  await hideAndUndo(filter);
  expect([onWorkspaceFilter.mock.calls, onFilterAgain.mock.calls]).toEqual([[], []]);
});
