import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installBrowser, mount } from '@/components/comms/__tests__/harness';
import type { ContextVisibilityEntry } from '@/lib/types';
import { useFilterAgain } from '../useFilterAgain';

const groups = (hidden: boolean) => [{ contextId: 'north', hidden: false }, { contextId: 'harbor', hidden }] as ContextVisibilityEntry[];
const setFilter = vi.fn();
const hook = (filter: string, contexts: ContextVisibilityEntry[] | undefined) => () => useFilterAgain(filter, contexts, setFilter);

beforeEach(() => {
  installBrowser();
  setFilter.mockClear();
});
afterEach(() => void vi.unstubAllGlobals());

it('sets the filter back to a group that was hidden, once the app shows it again', async () => {
  const view = await mount(hook('all', groups(true)));
  await act(async () => view.now()('harbor'));
  await view.again(hook('all', groups(true)));
  // The app would fall back to All with it
  expect(setFilter).not.toHaveBeenCalled();
  await view.again(hook('all', groups(false)));
  expect(setFilter.mock.calls).toEqual([['harbor']]);
  await view.again(hook('harbor', groups(false)));
  await view.again(hook('all', groups(false)));
  expect(setFilter).toHaveBeenCalledOnce();
  await view.unmount();
});

it('does so at once when hiding it was refused, and leaves alone what the person picked in the meantime', async () => {
  const view = await mount(hook('all', groups(false)));
  await act(async () => view.now()('harbor'));
  expect(setFilter.mock.calls).toEqual([['harbor']]);
  await view.again(hook('all', groups(true)));
  await act(async () => view.now()('harbor'));
  await view.again(hook('north', groups(true)));
  await view.again(hook('all', groups(false)));
  expect(setFilter).toHaveBeenCalledOnce();
  await view.unmount();
});
