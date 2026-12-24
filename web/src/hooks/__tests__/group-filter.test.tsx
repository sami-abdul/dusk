import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installBrowser, mount } from '@/components/comms/__tests__/harness';
import type { DashboardSnapshot } from '@/lib/types';
import { useGroupFilter } from '../useGroupFilter';

/** The live state, with Harbor hidden or not. */
const state = (hidden: boolean) => ({
  contextVisibility: { contexts: ['north', 'acme', 'harbor'].map((id) => ({ contextId: id, label: id, workspaceIds: [], hidden: hidden && id === 'harbor' })) },
}) as unknown as DashboardSnapshot;
const [SHOWN, HIDDEN] = [state(false), state(true)];

let view: Awaited<ReturnType<typeof mount<ReturnType<typeof useGroupFilter>>>>;
const open = async (search = '') => {
  Object.assign(window, { location: { search } });
  view = await mount(() => useGroupFilter(SHOWN));
};
const arrives = (next: DashboardSnapshot) => view.again(() => useGroupFilter(next));
const filter = () => view.now()[0];
const choose = (group: string) => act(async () => view.now()[1](group));
const goBackTo = (group: string) => act(async () => view.now()[2](group));

beforeEach(async () => {
  installBrowser();
  await open();
  await choose('harbor');
  await arrives(HIDDEN);
});
afterEach(async () => {
  await view.unmount();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('goes back to a group that was hidden as soon as the state shows it again, and keeps it over a reload', async () => {
  expect(filter()).toBe('all');
  await goBackTo('harbor');
  await arrives({ ...HIDDEN });
  expect(filter()).toBe('all');
  await arrives(SHOWN);
  expect(filter()).toBe('harbor');
  await view.unmount();
  await open();
  expect(filter()).toBe('harbor');
  // Only a link opens its card in whichever group it is
  await view.unmount();
  await open('?card=card-1');
  expect(filter()).toBe('all');
});

it('goes back at once when the state was faster', async () => {
  await arrives(SHOWN);
  expect(filter()).toBe('all');
  await goBackTo('harbor');
  expect(filter()).toBe('harbor');
  // And waits for nothing after that
  await choose('all');
  await arrives({ ...SHOWN });
  expect(filter()).toBe('all');
});

it.each(['all', 'north'])('stays on %s when the person chooses that while the group is on its way', async (group) => {
  await goBackTo('harbor');
  await choose(group);
  await arrives(SHOWN);
  expect(filter()).toBe(group);
});

it('stays on another group that the person chose before they took it back', async () => {
  await choose('north');
  await goBackTo('harbor');
  await arrives(SHOWN);
  expect(filter()).toBe('north');
});

it('waits for ten seconds and no longer', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  await goBackTo('harbor');
  vi.setSystemTime(Date.now() + 10_001);
  await arrives(SHOWN);
  expect(filter()).toBe('all');
});
