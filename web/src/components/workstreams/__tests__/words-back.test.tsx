import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installBrowser, mount } from '@/components/comms/__tests__/harness';
import { parseStoredDraft } from '@/components/decision/logic';
import { piece, question, row } from '@/lib/__tests__/work-builders';
import { readCardDraft } from '@/lib/draft-store';
import { finishedCard } from '@/lib/finished-card';
import { askOf, change, outgoing, send, take } from '@/lib/outgoing';
import type { FinishedWork, InboxCard } from '@/lib/types';
import { useWordsBack } from '../useWordsBack';

const flow = piece('flow', 'The booking flow', { threadId: 'thread-ask' });
const ask = question('ask', 'Which calendar?');
const hook = (finished: FinishedWork[], cards: InboxCard[]) => () => useWordsBack([row('booked', 'north', { finished })], cards);
let view: Awaited<ReturnType<typeof mount>>;
const write = (message: string) => act(async () => {
  const card = finishedCard(flow, 'north', undefined);
  send({ cardId: card.id, title: '', machine: null, ask: askOf(card), text: message, draft: '{}', request: { to: 'finished', piece: 'flow', message, options: { expectedAskMessageId: 'flow' } } });
});
const stop = () => act(async () => void change(outgoing()[0].id, (message) => ({ ...message, stopped: true })));
const box = () => parseStoredDraft(readCardDraft(`ci.draft.${ask.id}`), ask.askMessageId ?? null).note;

beforeEach(() => void installBrowser());
afterEach(async () => {
  await view.unmount();
  for (const { id } of outgoing()) take(id);
  vi.unstubAllGlobals();
});

it('puts words that did not go out into the reply box of what the agent asks now', async () => {
  view = await mount(hook([flow], []));
  await write('Bigger buttons');
  await write('And a calendar');
  await stop();
  // The box that they were written in is still there, and takes them itself
  expect(outgoing()).toHaveLength(2);
  await view.again(hook([], [question('other', 'Red or blue?'), { ...ask, status: 'done' }]));
  expect(outgoing()).toHaveLength(2);
  await view.again(hook([], [ask]));
  expect([outgoing(), box()]).toEqual([[], 'Bigger buttons\n\nAnd a calendar']);
});

it('leaves what is still on its way alone', async () => {
  view = await mount(hook([], [ask]));
  await write('Bigger buttons');
  expect([outgoing().length, box()]).toEqual([1, '']);
});
