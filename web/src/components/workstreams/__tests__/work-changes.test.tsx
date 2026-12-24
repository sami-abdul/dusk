import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installBrowser, mount } from '@/components/comms/__tests__/harness';
import { answer, group, piece, row } from '@/lib/__tests__/work-builders';
import { ApiError } from '@/lib/api';
import * as api from '@/lib/found-workstreams-api';
import type { WorkstreamsAnswer, WorkstreamsChanged } from '@/lib/types';
import { describeWork, dismissWork, looksGood, moveWork, pinWork } from '@/lib/workstreams-changes';
import type { Commit } from '../useFoundWork';
import { useWorkChanges, type WorkNote } from '../useWorkChanges';

vi.mock('@/lib/found-workstreams-api');
const sent = vi.mocked(api.changeWorkstream);
const undone = vi.mocked(api.undoWorkstreams);

const [north, lumen] = [group('north', 'Northwind'), group('lumen', 'Lumen')];
const shop = row('shop', 'north', { name: 'Online shop' });
const list = answer([north, lumen], [shop, row('billing', 'lumen')]);
const inLumen = answer([north, lumen], [{ ...shop, groupId: 'lumen' }, row('billing', 'lumen')]);
const commit = { current: null as Commit | null };

let known: WorkstreamsAnswer;
let notes: (WorkNote | null)[];
const again = vi.fn();
/** The part of `useFoundWork` that sends: the server's answer becomes the list. */
const change = async (send: () => Promise<WorkstreamsChanged>, also?: (changed: WorkstreamsChanged) => void) => {
  const changed = await send();
  known = changed;
  also?.(changed);
  return changed;
};
const hook = () => useWorkChanges({ answer: known, change, again }, commit, (note) => notes.push(note));
let view: Awaited<ReturnType<typeof mount<ReturnType<typeof hook>>>>;
const groupOfShop = () => view.now().answer.workstreams.find(({ id }) => id === 'shop')?.groupId;
/** Lets what is on its way arrive, and draws again as the page does when the list is a new one. */
const settle = async () => {
  await act(async () => void (await new Promise((done) => setTimeout(done, 0))));
  await view.again(hook);
};

beforeEach(async () => {
  installBrowser();
  known = list;
  notes = [];
  vi.clearAllMocks();
  view = await mount(hook);
});
afterEach(async () => {
  await view.unmount();
  vi.unstubAllGlobals();
});

it('shows a change at once, keeps it once the server has answered, and takes it back on a press', async () => {
  let answered = (_: WorkstreamsChanged) => {};
  sent.mockReturnValue(new Promise((done) => { answered = done; }));
  const [also, back] = [vi.fn(), vi.fn()];
  await act(async () => void view.now().make({ ...moveWork(shop, lumen), also, undone: back }));
  expect([groupOfShop(), also.mock.calls.length, notes]).toEqual(['lumen', 1, []]);

  await act(async () => answered({ ...inLumen, undo: 'token' }));
  await settle();
  expect(groupOfShop()).toBe('lumen');
  expect(notes).toEqual([{ title: '“Online shop” moved to Lumen', refused: false, undo: expect.any(Function) }]);

  undone.mockResolvedValue(list);
  await act(async () => expect(await notes[0]!.undo!()).toBeNull());
  await settle();
  expect([undone.mock.calls, groupOfShop(), back.mock.calls.length, notes.at(-1)]).toEqual([[['token']], 'north', 1, null]);
  // There is nothing left to take back
  expect(view.now().undo()).toBe(false);
});

it('goes back when the server refuses it, says why, and reads the list again', async () => {
  sent.mockRejectedValue(new ApiError('This workstream is no longer in the list.', 404));
  const back = vi.fn();
  let result: unknown;
  await act(async () => { result = await view.now().make({ ...pinWork(shop, 'Northwind'), undone: back }); });
  await settle();
  expect(result).toBeInstanceOf(ApiError);
  expect([view.now().answer.workstreams[0].pinned, back.mock.calls.length, again.mock.calls.length]).toEqual([false, 1, 1]);
  expect(notes).toEqual([{ title: '“Online shop” could not be pinned', description: 'This workstream is no longer in the list.', refused: true }]);
});

it('sends one after the other, and the last one is what ⌘Z takes back', async () => {
  const waiting: ((changed: WorkstreamsChanged) => void)[] = [];
  sent.mockImplementation(() => new Promise((done) => { waiting.push(done); }));
  await act(async () => { void view.now().make(moveWork(shop, lumen)); void view.now().make(pinWork(shop, 'Northwind')); });
  expect(sent).toHaveBeenCalledTimes(1);
  expect(view.now().answer.workstreams[0]).toMatchObject({ groupId: 'lumen', pinned: true });
  await act(async () => waiting[0]({ ...inLumen, undo: 'first' }));
  await settle();
  expect(sent).toHaveBeenCalledTimes(2);
  // The second one shows on top of the answer to the first
  expect(view.now().answer.workstreams[0]).toMatchObject({ groupId: 'lumen', pinned: true });
  await act(async () => waiting[1]({ ...inLumen, undo: 'second' }));
  await settle();
  undone.mockRejectedValue(new ApiError('This can no longer be taken back.', 404));
  await act(async () => expect(view.now().undo()).toBe(true));
  await settle();
  expect(undone.mock.calls).toEqual([['second']]);
  expect(notes.at(-1)).toEqual({ title: 'This could not be taken back', description: 'This can no longer be taken back.', refused: true });
});

it('takes back a change that is still on its way once it is done, and none in place of a refused one', async () => {
  const waiting: { done: (changed: WorkstreamsChanged) => void; refuse: (error: unknown) => void }[] = [];
  sent.mockImplementation(() => new Promise((done, refuse) => { waiting.push({ done, refuse }); }));
  undone.mockResolvedValue(list);
  await act(async () => void view.now().make(moveWork(shop, lumen)));
  expect(view.now().undo()).toBe(true);
  expect(undone).not.toHaveBeenCalled();
  await act(async () => waiting[0].done({ ...inLumen, undo: 'first' }));
  await settle();
  expect([undone.mock.calls, groupOfShop()]).toEqual([[['first']], 'north']);

  await act(async () => void view.now().make(moveWork(shop, lumen)));
  await act(async () => waiting[1].done({ ...inLumen, undo: 'second' }));
  await settle();
  await act(async () => void view.now().make(pinWork(shop, 'Northwind')));
  expect(view.now().undo()).toBe(true);
  await act(async () => waiting[2].refuse(new ApiError('No.', 409)));
  await settle();
  expect(undone).toHaveBeenCalledTimes(1);
});

it('leaves a change alone when something else was done after it, also after a refused change', async () => {
  let now = 1_000;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  sent.mockResolvedValueOnce({ ...inLumen, undo: 'token' });
  undone.mockResolvedValue(list);
  await act(async () => void view.now().make(moveWork(shop, lumen)));
  await settle();
  // A refused change later does not let an earlier one step ahead of a card move made in between
  now = 7_000;
  sent.mockRejectedValueOnce(new ApiError('No.', 409));
  await act(async () => void (await view.now().make(pinWork(shop, 'Northwind'))));
  await settle();
  // An answer that was marked done at 5_000 is what ⌘Z means
  now = 9_000;
  expect([view.now().undo(5_000), undone.mock.calls.length]).toEqual([false, 0]);
  await act(async () => expect(view.now().undo(500)).toBe(true));
  await settle();
  expect(undone.mock.calls).toEqual([['token']]);
});

it('takes a change back before the next one goes out, however fast the person is', async () => {
  const asked: string[] = [];
  const waiting: (() => void)[] = [];
  const answers = (what: string, given: object) => new Promise<WorkstreamsChanged>((done) => {
    asked.push(what);
    waiting.push(() => done({ ...list, ...given }));
  });
  sent.mockImplementationOnce(() => answers('pin', { undo: 'pinned' })).mockImplementationOnce(() => answers('move', { ...inLumen, undo: 'moved' }));
  undone.mockImplementationOnce(() => answers('undo', {}));
  await act(async () => {
    void view.now().make(pinWork(shop, 'Northwind'));
    // Twice, as a finger that is too fast does
    expect([view.now().undo(), view.now().undo()]).toEqual([true, true]);
    void view.now().make(moveWork(shop, lumen));
  });
  for (const at of [0, 1, 2]) {
    await act(async () => waiting[at]());
    await settle();
  }
  expect([asked, undone.mock.calls, groupOfShop()]).toEqual([['pin', 'undo', 'move'], [['pinned']], 'lumen']);
  expect(notes.map((note) => note?.title)).toEqual([undefined, '“Online shop” moved to Lumen']);
});

it('can take a change back later when the server did not answer the first time', async () => {
  sent.mockResolvedValue({ ...inLumen, undo: 'token' });
  await act(async () => void (await view.now().make(moveWork(shop, lumen))));
  const lost = new Error('Failed to fetch');
  undone.mockRejectedValueOnce(lost).mockResolvedValue(list);
  // Whoever pressed it can wait for how it went
  await act(async () => expect(await notes.at(-1)!.undo!()).toBe(lost));
  await settle();
  expect(notes.at(-1)).toMatchObject({ refused: true, undo: expect.any(Function) });
  await act(async () => expect(view.now().undo()).toBe(true));
  await settle();
  expect(undone.mock.calls).toEqual([['token'], ['token']]);
});

it('leaves it to the field of a context to say how the saving went', async () => {
  sent.mockResolvedValueOnce({ ...list, undo: 'token' });
  await act(async () => expect(await view.now().make(describeWork('work', 'shop', 'Mine', null))).toBeNull());
  // The note of the change before leaves, because its press would now take back this one
  expect(notes).toEqual([null]);
  sent.mockRejectedValueOnce(new ApiError('Another window changed this text while you wrote.', 409));
  await act(async () => expect(await view.now().make(describeWork('work', 'shop', 'Mine', null))).toMatchObject({ status: 409 }));
  expect(notes).toEqual([null]);
});

it('brings a dismissed one back by its note, also when texts were saved meanwhile', async () => {
  const [dismissing, restoring] = [vi.mocked(api.dismissWorkstream), vi.mocked(api.restoreWorkstream)];
  dismissing.mockResolvedValue({ ...answer([north, lumen], [row('billing', 'lumen')]), undo: 'dismissed' });
  sent.mockResolvedValue({ ...list, undo: 'text' });
  await act(async () => void (await view.now().make(dismissWork(shop, { why: 'wrong' }, undefined, '2026-12-24T09:00:00.000Z'))));
  for (const text of ['Mine', 'Mine and yours']) await act(async () => void (await view.now().make(describeWork('work', 'billing', text, null))));
  expect(notes.map((note) => note?.title)).toEqual(['“Online shop” is taken apart']);

  undone.mockRejectedValueOnce(new ApiError('This can no longer be taken back.', 404));
  restoring.mockResolvedValue(list);
  await act(async () => notes[0]!.undo!());
  await settle();
  expect([undone.mock.calls, restoring.mock.calls, groupOfShop(), notes.at(-1)]).toEqual([[['dismissed']], [['shop']], 'north', null]);
});

it('knows when the way back from a change is gone: with its note, or with the next one, and not when it was taken back', async () => {
  vi.mocked(api.seenFinished).mockResolvedValue({ ...list, undo: 'good' });
  sent.mockResolvedValue({ ...inLumen, undo: 'moved' });
  undone.mockResolvedValue(list);
  const good = async () => {
    const over = vi.fn();
    await act(async () => void (await view.now().make({ ...looksGood(piece('flow', 'The booking flow')), over })));
    return over;
  };
  const byItself = await good();
  const { onGone } = notes.at(-1)!;
  expect(byItself).not.toHaveBeenCalled();
  onGone!();
  onGone!();
  expect(byItself).toHaveBeenCalledTimes(1);

  const byTheNext = await good();
  await act(async () => void (await view.now().make(moveWork(shop, lumen))));
  expect(byTheNext).toHaveBeenCalledTimes(1);

  const back = await good();
  await act(async () => expect(await notes.at(-1)!.undo!()).toBeNull());
  expect(back).not.toHaveBeenCalled();

  // It was too late for that, so the change stays, and says so until that note has gone
  const late = await good();
  undone.mockRejectedValueOnce(new ApiError('This can no longer be taken back.', 404));
  await act(async () => void (await notes.at(-1)!.undo!()));
  expect([notes.at(-1)!.title, late.mock.calls.length]).toEqual(['This could not be taken back', 0]);
  notes.at(-1)!.onGone!();
  expect(late).toHaveBeenCalledTimes(1);
});
