import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { find, installBrowser, mount, press, wordsOf } from '@/components/comms/__tests__/harness';
import { NOW, detailOf, fromApp, group, need, piece, question, row, stands } from '@/lib/__tests__/work-builders';
import type { FinishedWork, WorkstreamWait } from '@/lib/types';
import type { PanelPart } from '@/lib/workstreams-list';
import { GroupPanel } from '../GroupPanel';
import { NoneLeft, PanelParts, type PanelPartsProps } from '../PanelParts';
import { WorkDone } from '../WorkDone';
import { WorkDoneFoot, type WorkDoneFootProps } from '../WorkDoneFoot';
import { WorkPanel } from '../WorkPanel';

const nothing = () => {};
const review: WorkstreamWait = { on: 'you', kind: 'review', text: 'Checkout in one step', ref: '#214', since: null, url: null, about: 'pull:214' };
const shop = row('shop', 'north', { standing: 'needs_you', nextNeeded: need('Checkout in one step', { now: true, about: 'pull:214' }), counts: { threads: 1, tasks: 0, pullRequests: 2 } });
const panel = (waits: WorkstreamWait[], part: PanelPart | null = null) => (): ReactNode => {
  const of = waits.length > 0 ? shop : stands(shop, 'moving');
  return WorkPanel({ row: of, detail: detailOf(of, { waits }), failed: false, onRetry: nothing, nowMs: NOW, part, onPart: nothing });
};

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
  view = await mount(panel([]));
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
  const onPart = vi.fn();
  const onLeave = vi.fn();
  const done = (finished: FinishedWork[], cards: ReturnType<typeof question>[] = [], part: PanelPart | null = null, left?: string) => (): ReactNode => {
    const asked = cards.length > 0 ? { standing: 'needs_you' as const, apart: 'done' as const, nextNeeded: need('Which day?', { now: true, card: cards[0].id }) } : { standing: 'done' as const };
    const of = row('shop', 'north', { finished, ...asked });
    return WorkPanel({ row: of, detail: undefined, failed: false, onRetry: nothing, nowMs: NOW, part, onPart, cards, asks: fromApp(cards), onGood: good, onLeave, left });
  };
  const parts = () => find(view.now(), (props) => props.parts !== undefined)!;
  const foot = () => find(parts().foot, (_, type) => type === WorkDoneFoot) as WorkDoneFootProps | null;

  it('stands behind an open question, and is what the panel begins with once that is answered', async () => {
    const asks = [question('a', 'Which day?')];
    view = await mount(done([flow], asks));
    expect([parts().parts, parts().counts, parts().shown, foot()]).toEqual([['needs', 'done', 'about'], { needs: 1, done: 1, pulls: 0 }, 'needs', null]);
    await view.again(done([flow], asks, 'done'));
    expect([parts().shown, foot()!.piece]).toEqual(['done', flow]);
    await view.again(done([flow]));
    expect([parts().shown, foot()!.piece, noneLeft()]).toEqual(['done', flow, null]);
  });

  it('is taken off by one press, and the second one of a double press leaves the next piece alone', async () => {
    let now = 10_000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    view = await mount(done([flow, prices]));
    foot()!.onGood();
    expect(good.mock.calls).toEqual([[flow]]);
    await view.again(done([prices]));
    now += 300;
    foot()!.onGood();
    expect(good).toHaveBeenCalledTimes(1);
    now += 500;
    foot()!.onGood();
    expect(good.mock.calls).toEqual([[flow], [prices]]);
    // Nothing waits here any more
    await view.again(done([]));
    expect([foot(), parts().shown, noneLeft()]).toEqual([null, 'about', { rows: undefined }]);
  });

  it('stays open while something newer is finished or a question comes in, because the person may be writing about it', async () => {
    view = await mount(done([prices]));
    await view.again(done([flow, prices]));
    expect([foot()!.piece, find(view.now(), (_, type) => type === WorkDone)!.piece]).toEqual([prices, prices]);
    // From the first focus in it on, a question does not take its place
    (parts().onEnter as () => void)();
    expect(onPart.mock.calls).toEqual([['done']]);
    await view.again(done([flow, prices], [question('a', 'Which day?')], 'done'));
    expect([parts().shown, foot()!.piece, parts().onEnter]).toEqual(['done', prices, undefined]);
    // The other one opens with a press
    await press(find(view.now(), (_, type) => type === WorkDone), 'onPiece', flow);
    expect(foot()!.piece).toEqual(flow);
    // What its own agent finishes since takes its place
    const newer = { ...flow, id: 'flow-2', what: 'The booking flow, with a calendar' };
    await view.again(done([prices, newer], [], 'done'));
    expect(foot()!.piece).toEqual(newer);
  });

  it('does not take the place of a question that the person is answering', async () => {
    const asks = [question('a', 'Which day?')];
    // This part was open before, and what stood in it has left since
    view = await mount(done([], asks, 'done'));
    const { shown, onEnter } = parts() as unknown as PanelPartsProps;
    expect(shown).toBe('needs');
    onEnter!();
    expect(onPart).toHaveBeenLastCalledWith('needs');
    await view.again(done([flow], asks, 'needs'));
    expect([parts().shown, parts().onEnter]).toEqual(['needs', undefined]);
    // A press counts as well, because it gives a button no focus in Safari
    const { now, unmount } = await mount(() => PanelParts({ of: shop, parts: ['needs', 'about'], counts: {}, shown: 'needs', onPart, onEnter, children: null }));
    const root = find(now(), (props) => props['data-work-panel'] !== undefined)!;
    expect([root.onPointerDownCapture, root.onKeyDownCapture, root.onFocusCapture]).toEqual([onEnter, onEnter, onEnter]);
    await unmount();
  });

  it('gives the focus on to the next piece, or else back to the line, and keeps words whose box is gone in sight', async () => {
    view = await mount(done([flow, prices], [], null, 'Bigger buttons'));
    expect(wordsOf(parts().foot)).toBe('Bigger buttons');
    const focus = vi.fn();
    const heading = find(view.now(), (_, type) => type === WorkDone)!.heading as { current: unknown };
    heading.current = { focus };
    foot()!.onGone!();
    expect([focus.mock.calls.length, onLeave.mock.calls.length]).toEqual([1, 0]);
    heading.current = null;
    foot()!.onGone!();
    expect([focus.mock.calls.length, onLeave.mock.calls.length]).toEqual([1, 1]);
    await view.again(done([], [], null, 'Bigger buttons'));
    expect([foot(), wordsOf(parts().foot)]).toEqual([null, 'Bigger buttons']);
  });
});
