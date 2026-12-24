import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installBrowser, mount } from '@/components/comms/__tests__/harness';
import { api } from '@/lib/api';
import type { DashboardSnapshot } from '@/lib/types';
import { useFilterAgain } from '../useFilterAgain';

const STATE = { snapshotSeq: 2 } as DashboardSnapshot;
let filter: string;
let steps: string[];
const setFilter = vi.fn((next: string | ((now: string) => string)) => {
  filter = typeof next === 'string' ? next : next(filter);
  steps.push(filter);
});
const press = async (take = (state: DashboardSnapshot) => void steps.push(`state ${state.snapshotSeq}`)) => {
  const view = await mount(() => useFilterAgain(take, setFilter));
  view.now()('harbor');
  // The page that asked for it can be gone by the time the answer comes
  await view.unmount();
  await new Promise((done) => setTimeout(done, 0));
};

beforeEach(() => {
  installBrowser();
  [filter, steps] = ['all', []];
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('sets the filter back to a group at once, and again when the state that shows it is there', async () => {
  vi.spyOn(api, 'getSnapshot').mockImplementation(async () => {
    // By the state from before the group is hidden, so the app falls back
    filter = 'all';
    return STATE;
  });
  await press();
  expect(steps).toEqual(['harbor', 'state 2', 'harbor']);
});

it('leaves alone a group that the person picked in the meantime', async () => {
  vi.spyOn(api, 'getSnapshot').mockImplementation(async () => {
    filter = 'north';
    return STATE;
  });
  await press();
  expect(filter).toBe('north');
});

it('leaves the rest to the live state when nothing can be read', async () => {
  vi.spyOn(api, 'getSnapshot').mockRejectedValue(new Error('No answer'));
  await press();
  expect(steps).toEqual(['harbor']);
});
