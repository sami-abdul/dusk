import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { find, installBrowser, mount, withData } from '@/components/comms/__tests__/harness';
import { NOW, detailOf, row } from '@/lib/__tests__/work-builders';
import type { WorkstreamWait } from '@/lib/types';
import type { PanelPart } from '@/lib/workstreams-list';
import { WorkPanel } from '../WorkPanel';

const nothing = () => {};
const review: WorkstreamWait = { on: 'you', kind: 'review', text: 'Checkout in one step', ref: '#214', since: null, url: null, about: null };
const shop = row('shop', 'north', { standing: 'needs_you', counts: { threads: 1, tasks: 0, pullRequests: 2 } });
const panel = (waits: WorkstreamWait[], part: PanelPart | null = null, of = shop) => (): ReactNode =>
  WorkPanel({ row: of, detail: detailOf(of, { waits }), failed: false, onRetry: nothing, nowMs: NOW, part, onPart: nothing });

let view: Awaited<ReturnType<typeof mount<ReactNode>>>;
/** The part that shows, and whether a line above it says that nothing is left. */
const seen = () => [find(view.now(), (props) => props.shown !== undefined)?.shown, withData(view.now(), 'data-work-none-left') !== null];

beforeEach(() => void installBrowser());
afterEach(async () => {
  await view.unmount();
  vi.unstubAllGlobals();
});

it('says that nothing is left once the last thing is done, and goes on to the next part', async () => {
  view = await mount(panel([review]));
  expect(seen()).toEqual(['needs', false]);
  await view.again(panel([]));
  expect(seen()).toEqual(['pulls', true]);
  // Also for somebody who had pressed that part before
  await view.again(panel([], 'needs'));
  expect(seen()).toEqual(['pulls', true]);
  // A part that was asked for stands alone
  await view.again(panel([], 'about'));
  expect(seen()).toEqual(['about', false]);
  await view.again(panel([review]));
  expect(seen()).toEqual(['needs', false]);
});

it('says nothing about it where nothing ever needed the person', async () => {
  view = await mount(panel([], null, { ...shop, standing: 'moving' }));
  expect(seen()).toEqual(['pulls', false]);
});
