import type { ReactElement, ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { find, installBrowser, mount } from '@/components/comms/__tests__/harness';
import { NOW, detailOf, fromApp, group, piece, question, row } from '@/lib/__tests__/work-builders';
import type { FinishedWork, WorkstreamWait } from '@/lib/types';
import type { PanelPart } from '@/lib/workstreams-list';
import { GroupPanel } from '../GroupPanel';
import { NoneLeft } from '../PanelParts';
import type { WorkDoneFootProps } from '../WorkDoneFoot';
import { WorkPanel } from '../WorkPanel';

const nothing = () => {};
const review: WorkstreamWait = { on: 'you', kind: 'review', text: 'Checkout in one step', ref: '#214', since: null, url: null, about: null };
const shop = row('shop', 'north', { standing: 'needs_you', counts: { threads: 1, tasks: 0, pullRequests: 2 } });
const panel = (waits: WorkstreamWait[], part: PanelPart | null = null, of = shop) => (): ReactNode =>
  WorkPanel({ row: of, detail: detailOf(of, { waits }), failed: false, onRetry: nothing, nowMs: NOW, part, onPart: nothing });

let view: Awaited<ReturnType<typeof mount<ReactNode>>>;
const noneLeft = () => find(view.now(), (_, type) => type === NoneLeft);
/** The part that shows, and whether a line above it says that nothing is left. */
const seen = () => [find(view.now(), (props) => props.shown !== undefined)?.shown, noneLeft() !== null];

beforeEach(() => void installBrowser());
afterEach(async () => {
  await view.unmount();
  vi.restoreAllMocks();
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

it('says in the panel of a group that its questions are done, and that a row still has something else for the person', async () => {
  const north = group('north', 'Northwind');
  const inGroup = (cards: ReturnType<typeof question>[], more = false) => (): ReactNode =>
    GroupPanel({ group: north, detail: { ...north, waits: [], tasks: [], pullRequests: [] }, failed: false, onRetry: nothing, nowMs: NOW, onPart: nothing, cards, asks: fromApp(cards), more });
  const left = () => noneLeft()?.rows;
  view = await mount(inGroup([question('a', 'Which day?')], true));
  expect(left()).toBeUndefined();
  await view.again(inGroup([], true));
  expect(left()).toBe(true);
  await view.again(inGroup([]));
  expect(left()).toBe(false);
});

describe('what an agent finished', () => {
  const [flow, prices] = [piece('flow', 'The booking flow'), piece('prices', 'The price list')];
  const good = vi.fn();
  const done = (finished: FinishedWork[], cards: ReturnType<typeof question>[] = [], part: PanelPart | null = null) => (): ReactNode => {
    const of = row('shop', 'north', { standing: cards.length > 0 ? 'needs_you' : 'done', finished });
    return WorkPanel({ row: of, detail: undefined, failed: false, onRetry: nothing, nowMs: NOW, part, onPart: nothing, cards, asks: fromApp(cards), onGood: good });
  };
  const parts = () => find(view.now(), (props) => props.parts !== undefined)!;
  const foot = () => (parts().foot || null) as ReactElement<WorkDoneFootProps> | null;

  it('stands behind an open question, and is what the panel begins with once that is answered', async () => {
    const asks = [question('a', 'Which day?')];
    view = await mount(done([flow], asks));
    expect([parts().parts, parts().counts, parts().shown, foot()]).toEqual([['needs', 'done', 'about'], { needs: 1, done: 1, pulls: 0 }, 'needs', null]);
    await view.again(done([flow], asks, 'done'));
    expect([parts().shown, foot()!.props.piece]).toEqual(['done', flow]);
    await view.again(done([flow]));
    expect([parts().shown, foot()!.props.piece, noneLeft()]).toEqual(['done', flow, null]);
  });

  it('is taken off by one press, and the second one of a double press leaves the next piece alone', async () => {
    let now = 10_000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    view = await mount(done([flow, prices]));
    foot()!.props.onGood();
    expect(good.mock.calls).toEqual([[flow]]);
    await view.again(done([prices]));
    now += 300;
    foot()!.props.onGood();
    expect(good).toHaveBeenCalledTimes(1);
    now += 500;
    foot()!.props.onGood();
    expect(good.mock.calls).toEqual([[flow], [prices]]);
    // Nothing waits here any more
    await view.again(done([]));
    expect([foot(), parts().shown, noneLeft()]).toEqual([null, 'about', { rows: undefined }]);
  });
});
