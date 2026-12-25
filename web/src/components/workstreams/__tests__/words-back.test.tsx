import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installBrowser, mount } from '@/components/comms/__tests__/harness';
import { piece, row } from '@/lib/__tests__/work-builders';
import { fileKey, getStagedCardAttachments, readCardDraft, setStagedCardAttachments, writeCardDraft } from '@/lib/draft-store';
import { finishedCard } from '@/lib/finished-card';
import { askOf, change, outgoing, send, take, type Outgoing } from '@/lib/outgoing';
import type { FinishedWork, InboxCard } from '@/lib/types';
import { useWordsBack } from '../useWordsBack';

const flow = piece('flow', 'The booking flow', { threadId: 'thread-flow' });
const page = piece('page', 'The new page', { threadId: 'thread-page' });
const [card, other] = [flow, page].map((one) => finishedCard(one, 'north', undefined));
const again = vi.fn();
/** The list after `round` answers, with what is finished in each of its two workstreams. */
const hook = (round: number, booked: FinishedWork[] = [], site: FinishedWork[] = [], spare?: string) => () =>
  useWordsBack({ rows: [row('booked', 'north', { finished: booked }), row('site', 'north', { finished: site })], round, again, spare });
let view: Awaited<ReturnType<typeof mount<ReturnType<typeof useWordsBack>>>>;
let hidden = false;
/** Hears when the window comes back into sight. */
let heard: (() => void) | undefined;
type Attached = { attachments?: { path: string }[] };
const write = (message: string, { attachments }: Attached = {}, of: InboxCard = card) => act(async () => void send({
  cardId: of.id, title: '', machine: null, ask: askOf(of), text: message, draft: '{}',
  request: { to: 'finished', piece: of.askMessageId!, message, options: { expectedAskMessageId: of.askMessageId!, attachments } },
} as Parameters<typeof send>[0]));
const type = (note: string, more: object = {}, of: InboxCard = card) =>
  writeCardDraft(`ci.draft.${of.id}`, JSON.stringify({ askMessageId: of.askMessageId, rows: {}, note, reopened: [], ...more }));
const stop = (ids: string[], more: Partial<Outgoing> = {}) => act(async () => ids.forEach((id) => change(id, (message) => ({ ...message, stopped: true, ...more }))));
const left = () => view.now().left;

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
  for (const { id } of [card, other]) {
    writeCardDraft(`ci.draft.${id}`, null);
    setStagedCardAttachments(id, null);
  }
  vi.unstubAllGlobals();
});

it('hands back what was typed, once a second answer has nothing there either', async () => {
  view = await mount(hook(1, [flow]));
  type('Bigger buttons');
  // Its box is there and has them
  await view.again(hook(2, [flow]));
  expect([left(), again.mock.calls.length]).toEqual([[], 0]);
  // The list can be older than the words, so the next one decides
  await view.again(hook(3));
  expect([left(), again.mock.calls.length]).toEqual([[], 1]);
  await view.again(hook(4));
  expect(left()).toEqual([{ cardId: card.id, of: 'booked', what: 'The booking flow', text: 'Bigger buttons', files: [], sent: 'no' }]);
  await view.again(hook(5, [flow]));
  expect(left()).toEqual([]);
});

it('hands back a refused message with those that waited behind it', async () => {
  view = await mount(hook(1, [flow]));
  await write('Bigger buttons');
  await write('And a calendar');
  type('In blue');
  await view.again(hook(2));
  await view.again(hook(3));
  // Both are on their way, and arrive or come back
  expect(left()).toEqual([]);
  await stop([outgoing()[0].id]);
  expect(left()).toMatchObject([{ text: 'Bigger buttons\n\nAnd a calendar\n\nIn blue', sent: 'refused' }]);
  await act(async () => view.now().drop(card.id));
  expect([left(), outgoing(), readCardDraft(`ci.draft.${card.id}`)]).toEqual([[], [], null]);
});

it('says of words that may have arrived that they need a look, also when they are back in the box', async () => {
  view = await mount(hook(1));
  await write('Bigger buttons');
  type('A calendar, too', { askChanged: 'again' }, other);
  await view.again(hook(2));
  await stop([outgoing()[0].id], { mayHaveArrived: true });
  await view.again(hook(3));
  expect(left()).toMatchObject([{ text: 'Bigger buttons', sent: 'maybe' }, { text: 'A calendar, too', sent: 'maybe' }]);
});

it('names every file, and lets go of a lane that was picked for nothing', async () => {
  // Pictures that were pasted often have the same name
  const sketches = [new File(['a'], 'image.png'), new File(['bc'], 'image.png')];
  view = await mount(hook(1));
  setStagedCardAttachments(card.id, { ask: askOf(card), files: sketches, uploads: Object.fromEntries(sketches.map((sketch, at) => [fileKey(sketch), { status: 'ready', path: `/made-up/${at}.png` }])), lane: 'max' });
  type('Like in these sketches');
  setStagedCardAttachments(other.id, { ask: askOf(other), files: [], uploads: {}, lane: 'max' });
  await view.again(hook(2));
  await view.again(hook(3));
  expect(left()).toMatchObject([{ text: 'Like in these sketches', files: ['image.png', 'image.png'] }]);
  expect(getStagedCardAttachments(other.id)).toBeNull();
  await act(async () => view.now().drop(card.id));
  // After a reload only the message knows what went along
  await write('See the attached files.', { attachments: [{ path: '/made-up/plan.pdf' }] });
  await stop(outgoing().map(({ id }) => id));
  await view.again(hook(4));
  await view.again(hook(5));
  expect(left()).toMatchObject([{ text: '', files: ['plan.pdf'], sent: 'refused' }]);
});

it('shows those of every piece, and goes on with the others when one is dropped', async () => {
  view = await mount(hook(1, [flow], [page]));
  type('Bigger buttons');
  type('In blue', {}, other);
  await view.again(hook(2));
  await view.again(hook(3));
  expect(left().map(({ of, text }) => [of, text])).toEqual([['booked', 'Bigger buttons'], ['site', 'In blue']]);
  await act(async () => view.now().drop(card.id));
  expect(left().map(({ of }) => of)).toEqual(['site']);
});

it('waits while "Looks good" can be taken back', async () => {
  view = await mount(hook(1, [flow]));
  type('Bigger buttons');
  await view.again(hook(2, [], [], card.id));
  await view.again(hook(3, [], [], card.id));
  expect([left(), again.mock.calls.length]).toEqual([[], 0]);
  await view.again(hook(3));
  await view.again(hook(4));
  expect(left()).toHaveLength(1);
});

it('does nothing in a window that nobody sees, because its list can be old', async () => {
  hidden = true;
  view = await mount(hook(1));
  type('Bigger buttons');
  await view.again(hook(2));
  await view.again(hook(3));
  expect([left(), again.mock.calls.length]).toEqual([[], 0]);
  hidden = false;
  await act(async () => heard!());
  expect([left(), again.mock.calls.length]).toEqual([[], 1]);
  await view.again(hook(4));
  expect(left()).toHaveLength(1);
});
