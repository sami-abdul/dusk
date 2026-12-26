import { beforeEach, expect, it, vi } from 'vitest';
import { act } from 'react';
import { installBrowser, mount } from '@/components/comms/__tests__/harness';
import { ago, build } from '@/lib/__tests__/work-builders';
import { readOlderBuilds } from '@/lib/found-workstreams-api';
import type { WorkBuild } from '@/lib/types';
import { useOlderBuilds } from '../useOlderBuilds';

vi.mock('@/lib/found-workstreams-api');
const read = vi.mocked(readOlderBuilds);
beforeEach(() => {
  vi.clearAllMocks();
  installBrowser();
});

/** Merged so many days ago. */
const merged = (number: number, days: number) => build(number, 'landed', { landedAt: ago(days * 24) });
const [first, second, third, fourth, fifth] = [merged(5, 1), merged(4, 20), merged(3, 40), merged(2, 60), merged(1, 90)];
const numbers = (builds: readonly WorkBuild[]) => builds.map(({ pull }) => pull!.number);
const older = (landed: number, before: string) => ({ landed, before });

it('reads what was merged earlier one press at a time, from where the last answer ended', async () => {
  read.mockResolvedValueOnce({ builds: [third, fourth], older: older(1, fourth.landedAt!) }).mockResolvedValueOnce({ builds: [fifth], older: null });
  const hook = await mount(() => useOlderBuilds({ id: 'shop', builds: [first, second], older: older(3, second.landedAt!) }));
  expect([numbers(hook.now().builds), hook.now().left]).toEqual([[], 3]);
  await act(async () => hook.now().more());
  expect([numbers(hook.now().builds), hook.now().left]).toEqual([[3, 2], 1]);
  await act(async () => hook.now().more());
  expect([numbers(hook.now().builds), hook.now().left]).toEqual([[3, 2, 1], 0]);
  // There is nothing left to ask for
  await act(async () => hook.now().more());
  expect(read.mock.calls).toEqual([['shop', second.landedAt], ['shop', fourth.landedAt]]);
});

it('asks once however often it is pressed, and says when it could not be read', async () => {
  let refuse!: (err: Error) => void;
  read.mockReturnValueOnce(new Promise((_, reject) => { refuse = reject; })).mockResolvedValueOnce({ builds: [third], older: null });
  const hook = await mount(() => useOlderBuilds({ id: 'shop', builds: [first], older: older(1, first.landedAt!) }));
  await act(async () => void hook.now().more());
  await act(async () => void hook.now().more());
  expect([hook.now().state, read.mock.calls.length]).toEqual(['reading', 1]);
  await act(async () => refuse(new Error('away')));
  expect([hook.now().state, hook.now().left]).toEqual(['failed', 1]);
  await act(async () => hook.now().more());
  expect([hook.now().state, numbers(hook.now().builds)]).toEqual(['still', [3]]);
});

it('keeps one that the panel leaves out for a newer one, and shows none twice', async () => {
  read.mockResolvedValueOnce({ builds: [third], older: null });
  const hook = await mount(() => useOlderBuilds({ id: 'shop', builds: [first, second], older: older(1, second.landedAt!) }));
  // Before the first press only the panel has a say
  await hook.again(() => useOlderBuilds({ id: 'shop', builds: [first, second], older: older(1, second.landedAt!) }));
  expect(hook.now().builds).toEqual([]);
  await act(async () => hook.now().more());
  const newest = merged(6, 0);
  await hook.again(() => useOlderBuilds({ id: 'shop', builds: [newest, first], older: older(2, first.landedAt!) }));
  expect([numbers(hook.now().builds), hook.now().left]).toEqual([[4, 3], 0]);
  await hook.again(() => useOlderBuilds({ id: 'shop', builds: [newest, first, second, third], older: null }));
  expect(hook.now().builds).toEqual([]);
});

it('forgets previous and pending pages when the source goes away, even if the panel stays open', async () => {
  let finish!: () => void;
  read.mockResolvedValueOnce({ builds: [third], older: older(1, third.landedAt!) })
    .mockReturnValueOnce(new Promise((resolve) => { finish = () => resolve({ builds: [fourth], older: null }); }));
  const hook = await mount(() => useOlderBuilds({ id: 'shop', builds: [first], older: older(2, first.landedAt!) }));
  await act(async () => hook.now().more());
  await act(async () => void hook.now().more());
  await hook.again(() => useOlderBuilds({ id: 'shop', builds: [build(6, 'running')], older: null }));
  expect(hook.now()).toMatchObject({ builds: [], left: 0, state: 'still' });
  await act(async () => finish());
  await hook.again(() => useOlderBuilds({ id: 'shop', builds: [], older: older(1, second.landedAt!) }));
  expect(hook.now()).toMatchObject({ builds: [], left: 1, state: 'still' });
});

it('drops an earlier page when a different source takes its place with the same count', async () => {
  read.mockResolvedValueOnce({ builds: [third], older: null });
  const show = (key: string) => useOlderBuilds({ id: 'shop', builds: [first], older: { ...older(1, first.landedAt!), key } });
  const hook = await mount(() => show('old'));
  await act(async () => hook.now().more());
  await hook.again(() => show('new'));
  expect(hook.now()).toMatchObject({ builds: [], left: 1 });
});
