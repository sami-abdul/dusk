import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { find, installBrowser, mount } from '@/components/comms/__tests__/harness';
import { toast } from '@/components/liquid-glass/glass-toast';
import { NOW, answer, fromApp, group, need, piece, question, row } from '@/lib/__tests__/work-builders';
import { finishedCard } from '@/lib/finished-card';
import * as api from '@/lib/found-workstreams-api';
import { arrived, askOf, noteArrival, noteShown, outgoing, send } from '@/lib/outgoing';
import type { FinishedWork, InboxCard, WorkstreamNeed, WorkstreamsAnswer, WorkstreamsChanged } from '@/lib/types';
import type { WorkSection } from '@/lib/workstreams-list';
import { NextUp, type NextUpProps } from '../NextUp';
import { WorkList } from '../WorkList';
import { WorkPanel } from '../WorkPanel';
import { WorkstreamsPage, forgetWorkPageForTest } from '../WorkstreamsPage';

vi.mock('@/lib/found-workstreams-api');
vi.mock('@/components/liquid-glass/glass-toast', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), dismiss: vi.fn() }) }));

const nothing = () => {};
const groups = [group('north', 'Northwind')];
const flow = piece('flow', 'The booking flow');
const others = [row('gifts', 'north'), row('stores', 'north', { standing: 'waiting' })];
const done = answer(groups, [...others, row('booked', 'north', { standing: 'done', finished: [flow] })]);
/** What the server says once it was looked at. */
const seen = answer(groups, [...others, row('booked', 'north', { standing: 'waiting' })]);
const commit = { current: null };

let known: WorkstreamsAnswer;
let cards: InboxCard[];
const change = async (post: () => Promise<WorkstreamsChanged>, also?: (changed: WorkstreamsChanged) => void) => {
  const changed = await post();
  known = changed;
  also?.(changed);
  return changed;
};
const page = () => WorkstreamsPage({
  work: { answer: known, round: 1, failed: false, reading: false, checking: false, asking: false, again: nothing, checkNow: nothing, sort: nothing, change },
  commit, workspaceFilter: 'all', nowMs: NOW, asks: fromApp(cards),
});
let view: Awaited<ReturnType<typeof mount<ReturnType<typeof page>>>>;
const rows = () => (find(view.now(), (_, type) => type === WorkList)!.sections as WorkSection[]).flatMap((section) => section.rows.map((hit) => hit.row));
const names = () => rows().map(({ id, standing }) => `${id}:${standing}`);
const panel = () => find(view.now(), (_, type) => type === WorkPanel) as { row: { id: string }; part: string | null; left: unknown; onGood: (piece: FinishedWork) => void; onPart: (part: string) => void };
const note = () => vi.mocked(toast.success).mock.calls.at(-1)! as unknown as [string, { action: { label: string; onAction: () => void }; onDismiss: (details: { reason: string }) => void }];
const pressKey = (key: string) => act(async () => void window.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key })));
const settle = async () => {
  await act(async () => void (await new Promise((next) => setTimeout(next, 0))));
  await view.again(page);
};

beforeEach(async () => {
  installBrowser();
  const body = { closest: () => null };
  vi.stubGlobal('document', { body, activeElement: body, visibilityState: 'visible', hidden: false, querySelector: () => null, addEventListener() {}, removeEventListener() {} });
  vi.stubGlobal('cancelAnimationFrame', nothing);
  vi.stubGlobal('Element', class {});
  forgetWorkPageForTest();
  vi.clearAllMocks();
  vi.mocked(api.readFoundWorkstream).mockReturnValue(new Promise(nothing));
  vi.mocked(api.readWorkGroup).mockReturnValue(new Promise(nothing));
  vi.mocked(api.seenFinished).mockResolvedValue({ ...seen, undo: 'good' });
  known = done;
  cards = [];
  view = await mount(page);
});
afterEach(async () => {
  await view.unmount();
  noteShown(new Set(arrived().map(({ messageId }) => messageId)));
  vi.unstubAllGlobals();
});

it('leaves a row where it is after Looks good until its note has gone, and lets it go where it belongs then', async () => {
  expect([names(), panel().row.id]).toEqual([['booked:done', 'gifts:moving', 'stores:waiting'], 'booked']);
  await act(async () => panel().onGood(flow));
  await settle();
  expect(vi.mocked(api.seenFinished).mock.calls).toEqual([['flow']]);
  expect([names(), panel().row.id]).toEqual([['booked:waiting', 'gifts:moving', 'stores:waiting'], 'booked']);
  expect([note()[0], note()[1].action.label]).toEqual(['Looks good', 'Undo']);
  await act(async () => note()[1].onDismiss({ reason: 'timeout' }));
  expect([names(), panel().row.id]).toEqual([['gifts:moving', 'stores:waiting', 'booked:waiting'], 'booked']);
});

it('leaves it there after a second Looks good in it too, until the note about that one has gone', async () => {
  const prices = piece('prices', 'The price list');
  const both = (finished: FinishedWork[]) => answer(groups, [...others, row('booked', 'north', { standing: 'done', finished })]);
  known = both([flow, prices]);
  await view.again(page);
  vi.mocked(api.seenFinished).mockResolvedValueOnce({ ...both([prices]), undo: 'good-1' });
  await act(async () => panel().onGood(flow));
  await settle();
  const [, first] = note();
  await act(async () => panel().onGood(prices));
  await settle();
  // The second note takes the place of the first
  await act(async () => first.onDismiss({ reason: 'replaced' }));
  expect([names(), vi.mocked(api.seenFinished).mock.calls]).toEqual([['booked:waiting', 'gifts:moving', 'stores:waiting'], [['flow'], ['prices']]]);
  await act(async () => note()[1].onDismiss({ reason: 'timeout' }));
  expect(names()).toEqual(['gifts:moving', 'stores:waiting', 'booked:waiting']);
});

it('goes into the field for what to change with the key A, also where a review waits as well', async () => {
  expect(panel().part).toBeNull();
  await pressKey('a');
  expect(panel().part).toBe('done');
});

it('goes there with the key A before a question that has time, unless that one is open', async () => {
  cards = [question('colour', 'Which colour?')];
  const with1 = (day: string) => answer(groups, [row('booked', 'north', { standing: 'done', apart: 'done', finished: [flow], asks: 1, askCards: ['colour'], nextNeeded: need('Which colour?', { day, card: 'colour' }) })]);
  known = with1('2026-12-31');
  await view.again(page);
  await pressKey('a');
  expect(panel().part).toBe('done');
  await act(async () => panel().onPart('needs'));
  await pressKey('a');
  expect(panel().part).toBe('needs');
  await act(async () => panel().onPart('done'));
  known = with1('2026-12-24');
  await view.again(page);
  await pressKey('a');
  expect(panel().part).toBe('needs');
});

it('has it back as it was after Undo', async () => {
  vi.mocked(api.undoWorkstreams).mockResolvedValue(done);
  await act(async () => panel().onGood(flow));
  await settle();
  // The toast goes with the press on its button, and that is not the end of it
  await act(async () => {
    note()[1].action.onAction();
    note()[1].onDismiss({ reason: 'action' });
  });
  await settle();
  expect([vi.mocked(api.undoWorkstreams).mock.calls, names()]).toEqual([[['good']], ['booked:done', 'gifts:moving', 'stores:waiting']]);
});

it('says that the agent has it as soon as T3 has what to change, before the server has another list', async () => {
  const card = finishedCard(flow, 'north', undefined);
  await act(async () => void send({
    cardId: card.id, title: flow.what, machine: null, ask: askOf(card), text: 'Bigger buttons', draft: '{}',
    request: { to: 'finished', piece: flow.id, message: 'Bigger buttons', options: { expectedAskMessageId: flow.id } },
  }));
  // Not before
  expect(names()[0]).toBe('booked:done');
  await act(async () => noteArrival(outgoing()[0], 'message-1'));
  expect(rows()[0]).toMatchObject({ id: 'booked', standing: 'moving', status: 'The agent has it.', finished: [] });
  expect(names().slice(1)).toEqual(['gifts:moving', 'stores:waiting']);
});

it('shows a question that was put off once its row was pressed for it, and lets it go when it is put off anew, also until the same hour', async () => {
  const monday = '2026-12-28T04:00:00.000Z';
  const now = async (more: Partial<InboxCard>) => {
    cards = [question('green', 'Which shade of green?', more)];
    await view.again(page);
    return (panel() as unknown as { cards: InboxCard[] }).cards.map(({ id }) => id);
  };
  known = answer(groups, [row('booked', 'north', { nextNeeded: need('Which shade of green?', { day: '2026-12-28', is: 'from', card: 'green' }) })]);
  const later = { status: 'snoozed', snoozedUntil: monday } as const;
  expect(await now(later)).toEqual([]);
  await act(async () => (find(view.now(), (_, type) => type === WorkList) as { onNeed: (one: { kind: 'work'; id: string }) => void }).onNeed({ kind: 'work', id: 'booked' }));
  expect([await now(later), await now({}), await now(later)]).toEqual([['green'], ['green'], []]);
});

it('leads from the line over the list to what is overdue, and to just what that names next', async () => {
  const grant = need('File the grant', { day: '2026-12-29', about: 'task:nw-9' });
  known = answer(groups, [row('booked', 'north', { standing: 'needs_you', nextNeeded: need('Pay the printer', { day: '2026-12-01' }), thenNeeded: [grant] }), row('gifts', 'north')]);
  await view.again(page);
  const line = () => find(view.now(), (_, type) => type === NextUp) as unknown as NextUpProps;
  const list = () => find(view.now(), (_, type) => type === WorkList) as { sections: WorkSection[] };
  expect(line().line).toMatchObject({ overdue: 1, next: { of: { kind: 'work', id: 'booked' }, need: grant } });
  await act(async () => line().onNext({ kind: 'work', id: 'booked' }, grant));
  expect(panel()).toMatchObject({ row: { id: 'booked' }, part: 'needs', needed: 'task:nw-9', press: 1 });
  // Whoever scrolled away from it presses once more
  await act(async () => line().onNext({ kind: 'work', id: 'booked' }, grant));
  expect(panel()).toMatchObject({ needed: 'task:nw-9', press: 2 });
  await act(async () => line().onOverdue());
  expect(list().sections.map(({ id, count }) => [id, count])).toEqual([['overdue', 1]]);
});

it('keeps the list after the only question in it was answered', async () => {
  const asks = (nextNeeded: WorkstreamNeed | null) => answer([group('north', 'Northwind', { nextNeeded })], []);
  const lines = async (nextNeeded: WorkstreamNeed | null) => {
    known = asks(nextNeeded);
    await view.again(page);
    return (find(view.now(), (_, type) => type === WorkList)?.sections as WorkSection[] | undefined)?.map((one) => [one.id, one.nextNeeded?.what ?? one.nextNeeded]);
  };
  expect([await lines(need('Pick a colour', { now: true })), await lines(null)]).toEqual([[['north', 'Pick a colour']], [['north', null]]]);
});

it('goes with the arrow keys through the rows of a day and what stands between them', async () => {
  await view.unmount();
  forgetWorkPageForTest('needs_you');
  const at = (hours: number) => need('Pick a day', { day: '2026-12-24', at: new Date(2026, 11, 24, hours).toISOString() });
  known = answer([group('north', 'Northwind', { nextNeeded: at(16) })], [13, 20].map((hours) => row(`at-${hours}`, 'north', { standing: 'needs_you', nextNeeded: at(hours) })));
  view = await mount(page);
  const went = [];
  for (const key of ['', 'ArrowDown', 'ArrowDown', 'ArrowUp', 'ArrowUp']) {
    if (key) await pressKey(key);
    went.push((find(view.now(), (_, type) => type === WorkList) as { chosen: { id: string } }).chosen.id);
  }
  expect(went).toEqual(['at-13', 'north', 'at-20', 'north', 'at-13']);
});
