import { expect, it } from 'vitest';
import { askOf } from '@/lib/outgoing';
import { finishedCard, isFinishedCard, isStandIn, typedUnder } from '@/lib/finished-card';
import { fieldOf, flowCardId } from '@/lib/flow-sending';
import { piece } from './work-builders';

const flow = piece('flow', 'The booking flow', { threadId: 'thread-1' });

it('stands for the conversation, and says when that has something newer', () => {
  const card = finishedCard(flow, 'north', 'studio');
  expect(card).toMatchObject({ title: 'The booking flow', threadId: 'thread-1', groupId: 'north', status: 'open', items: [] });
  expect([isFinishedCard(card.id), isFinishedCard('thread-1')]).toEqual([true, false]);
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

it('keeps what is typed on the card of a question where the page of Flow keeps it', () => {
  const card = { ...finishedCard(flow, 'north', 'studio'), id: 'card_1', metadata: { flowAsk: 'ask-12' } };
  expect(typedUnder(card)).toBe(flowCardId(fieldOf({ ask: 'ask-12' })));
  expect(isStandIn(typedUnder(card))).toBe(true);
  expect(typedUnder({ ...card, metadata: {} })).toBe('card_1');
});
