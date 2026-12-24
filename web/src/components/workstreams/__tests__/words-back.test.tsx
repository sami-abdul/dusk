import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installBrowser, mount } from '@/components/comms/__tests__/harness';
import { parseStoredDraft } from '@/components/decision/logic';
import { piece, question, row } from '@/lib/__tests__/work-builders';
import { fileKey, getStagedCardAttachments, readCardDraft, setStagedCardAttachments, writeCardDraft } from '@/lib/draft-store';
import { finishedCard } from '@/lib/finished-card';
import { askOf, change, outgoing, send, take, type Outgoing } from '@/lib/outgoing';
import type { FinishedWork, InboxCard } from '@/lib/types';
import { useWordsBack } from '../useWordsBack';

const flow = piece('flow', 'The booking flow', { threadId: 'thread-ask' });
const card = finishedCard(flow, 'north', undefined);
const ask = question('ask', 'Which calendar?');
const again = vi.fn();
/** The list after `round` answers, with what is finished in it and what is asked. */
const hook = (round: number, finished: FinishedWork[], cards: InboxCard[] = [], spare?: string) => () => useWordsBack({ rows: [row('booked', 'north', { finished })], cards, round, again, spare });
let view: Awaited<ReturnType<typeof mount<ReturnType<typeof useWordsBack>>>>;
let hidden = false;
/** Hears when the window comes back into sight. */
let heard: (() => void) | undefined;
const write = (message: string) => act(async () => void send({
  cardId: card.id, title: '', machine: null, ask: askOf(card), text: message, draft: '{}', request: { to: 'finished', piece: 'flow', message, options: { expectedAskMessageId: 'flow' } },
}));
const type = (note: string) => writeCardDraft(`ci.draft.${card.id}`, JSON.stringify({ rows: {}, note, reopened: [] }));
const stop = (more: Partial<Outgoing> = {}) => act(async () => outgoing().forEach(({ id }) => change(id, (message) => ({ ...message, stopped: true, ...more }))));
const box = () => parseStoredDraft(readCardDraft(`ci.draft.${ask.id}`), ask.askMessageId ?? null);

beforeEach(() => {
  installBrowser();
  hidden = false;
  vi.stubGlobal('document', {
    get hidden() { return hidden; }, removeEventListener() {},
    addEventListener: (kind: string, listener: () => void) => { if (kind === 'visibilitychange') heard = listener; },
  });
  again.mockReset();
});
afterEach(async () => {
  await view.unmount();
  for (const { id } of outgoing()) take(id);
  for (const id of [card.id, ask.id]) {
    writeCardDraft(`ci.draft.${id}`, null);
    setStagedCardAttachments(id, null);
  }
  vi.unstubAllGlobals();
});

it('puts what the person wrote into the reply box of what the agent asks now, and that box says so', async () => {
  view = await mount(hook(1, [flow]));
  await write('Bigger buttons');
  await write('And a calendar');
  await stop();
  type('In blue');
  // The box that they were written in is still there, and takes them itself
  await view.again(hook(2, [flow], [ask]));
  expect([outgoing().length, again.mock.calls.length]).toEqual([2, 0]);
  await view.again(hook(3, [], [question('other', 'Red or blue?'), ask]));
  // The list can be older than the words, so the next one decides
  expect([outgoing().length, again.mock.calls.length]).toEqual([2, 1]);
  await view.again(hook(4, [], [question('other', 'Red or blue?'), ask]));
  expect([outgoing(), box()]).toMatchObject([[], { note: 'Bigger buttons\n\nAnd a calendar\n\nIn blue', askChanged: 'text' }]);
  expect([readCardDraft(`ci.draft.${card.id}`), view.now().left]).toEqual([null, null]);
});

it('takes the files and the lane along, and says of words that may have arrived that they need a look', async () => {
  const [sketch, plan] = [new File(['a'], 'sketch.png'), new File(['b'], 'plan.pdf')];
  setStagedCardAttachments(ask.id, { ask: askOf(ask), files: [plan], uploads: { [fileKey(plan)]: { status: 'ready', path: '/made-up/plan.pdf' } }, lane: null });
  view = await mount(hook(1, []));
  setStagedCardAttachments(card.id, { ask: askOf(card), files: [sketch], uploads: { [fileKey(sketch)]: { status: 'ready', path: '/made-up/sketch.png' } }, lane: 'max' });
  await write('Bigger buttons');
  await stop({ mayHaveArrived: true });
  await view.again(hook(2, [], [ask]));
  await view.again(hook(3, [], [ask]));
  expect(box()).toMatchObject({ note: 'Bigger buttons', askChanged: 'reply' });
  const { files, uploads, lane } = getStagedCardAttachments(ask.id)!;
  expect([files.map(({ name }) => name), uploads[fileKey(sketch)], lane]).toEqual([['plan.pdf', 'sketch.png'], { status: 'ready', path: '/made-up/sketch.png' }, 'max']);
  expect(getStagedCardAttachments(card.id)).toBeNull();
});

it('leaves what is still on its way alone', async () => {
  view = await mount(hook(1, [], [ask]));
  await write('Bigger buttons');
  await view.again(hook(2, [], [ask]));
  await view.again(hook(3, [], [ask]));
  expect([outgoing().length, box().note, view.now().left]).toEqual([1, '', null]);
});

it('does nothing in a window that nobody sees, because its list can be old', async () => {
  hidden = true;
  view = await mount(hook(1, [], [ask]));
  type('Bigger buttons');
  await view.again(hook(2, [], [ask]));
  await view.again(hook(3, [], [ask]));
  expect([box().note, again.mock.calls.length]).toEqual(['', 0]);
  hidden = false;
  await act(async () => heard!());
  expect([box().note, again.mock.calls.length]).toEqual(['', 1]);
  await view.again(hook(4, [], [ask]));
  expect(box().note).toBe('Bigger buttons');
});

it('hands it back where the agent asks nothing that takes words, until it is dropped', async () => {
  view = await mount(hook(1, [flow]));
  type('Bigger buttons');
  // It looked good, and as long as that can be taken back its box can come back too
  await view.again(hook(2, [], [], card.id));
  await view.again(hook(3, [], [], card.id));
  expect([view.now().left, again.mock.calls.length]).toEqual([null, 0]);
  await view.again(hook(3, [], [{ ...ask, status: 'done' }]));
  await view.again(hook(4, [], [{ ...ask, status: 'done' }]));
  const words = { cardId: card.id, of: 'booked', what: 'The booking flow', text: 'Bigger buttons' };
  expect(view.now().left).toEqual({ ...words, sent: 'no' });
  await write('And a calendar');
  await stop();
  expect(view.now().left).toEqual({ ...words, text: 'And a calendar\n\nBigger buttons', sent: 'refused' });
  await stop({ mayHaveArrived: true });
  expect(view.now().left).toMatchObject({ sent: 'maybe' });
  await act(async () => view.now().drop());
  expect([view.now().left, outgoing(), readCardDraft(`ci.draft.${card.id}`)]).toEqual([null, [], null]);
});
