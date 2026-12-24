import { expect, it } from 'vitest';
import { askOf } from '@/lib/outgoing';
import { finishedCard, isFinishedCard, threadOfFinished } from '@/lib/finished-card';
import { piece } from './work-builders';

const flow = piece('flow', 'The booking flow', { threadId: 'thread-1' });

it('stands for the conversation, and says when that has something newer', () => {
  const card = finishedCard(flow, 'north', 'studio');
  expect(card).toMatchObject({ title: 'The booking flow', threadId: 'thread-1', groupId: 'north', status: 'open', items: [] });
  expect([isFinishedCard(card.id), threadOfFinished(card.id), isFinishedCard('thread-1')]).toEqual([true, 'thread-1', false]);
  const newer = finishedCard({ ...flow, id: 'flow-2', what: 'The booking flow, with a calendar' }, 'north', 'studio');
  expect([newer.id === card.id, askOf(newer) === askOf(card)]).toEqual([true, false]);
  // The plan found better words for the same one
  expect(askOf(finishedCard({ ...flow, what: 'Booking in one step' }, 'north', 'studio'))).toBe(askOf(card));
});

it('belongs to another computer unless T3 here has its conversation', () => {
  const machine = (link: string) => finishedCard({ ...flow, link }, 'north', 'studio').metadata.environment;
  expect([machine('t3-thread://v2/local/thread-1'), machine('t3-thread://v2/studio/thread-1')]).toEqual([undefined, undefined]);
  expect(machine('t3-thread://v2/laptop/thread-1')).toEqual({ environmentName: 'Studio', thisDevice: false });
});
