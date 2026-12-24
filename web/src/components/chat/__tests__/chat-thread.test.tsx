import { act, useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ChatBubble } from '@/components/chat/ChatBubble';
import { ChatThread } from '@/components/chat/ChatThread';
import { groupChatMessages, type ChatMessage } from '@/components/chat/grouping';
import { buildCardChat } from '@/components/inbox/CardDetail';
import { findAll, mount, stubWindow, unmountAll } from '@/components/onboarding/__tests__/harness';
import type { ThreadMessageItem } from '@/lib/types';

const said = (id: string, minute: number, variant?: ChatMessage['variant']): ChatMessage =>
  ({ id, side: 'in', sender: 'Agent', sentAt: `2026-12-01T09:${minute}:00.000Z`, text: id, variant });

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  stubWindow();
});
afterEach(async () => {
  await unmountAll();
  vi.unstubAllGlobals();
});

it('takes in the history that joins without a move, and lets only what is new spring in', async () => {
  const ask = said('ask', 30, 'ask');
  let show!: (next: { messages: ChatMessage[]; epoch: number }) => void;
  const { view } = await mount(() => {
    const [now, set] = useState({ messages: [ask], epoch: 0 });
    show = set;
    return ChatThread(now);
  });
  /** The bubbles on the page, and which of them spring in. */
  const bubbles = () => findAll(view(), (el) => el.type === ChatBubble).map(({ key, props }) => [key, props.animateIn]);
  expect(bubbles()).toEqual([['ask', false]]);

  // The first read brings what was said before the question, and also what was said after it.
  const history = [said('first', 20), ask, said('note', 40)];
  await act(async () => show({ messages: history, epoch: 1 }));
  expect(bubbles()).toEqual([['first', false], ['ask', false], ['note', false]]);

  await act(async () => show({ messages: [...history, said('new', 50)], epoch: 1 }));
  expect(bubbles()).toEqual([['first', false], ['ask', false], ['note', false], ['new', true]]);

  // Earlier messages, by the button above them.
  await act(async () => show({ messages: [said('older', 10), ...history, said('new', 50)], epoch: 2 }));
  expect(bubbles().every(([, springs]) => !springs)).toBe(true);
});

it('keeps the day of the question on the page when its message turns out to be of another day', async () => {
  let show!: (next: ChatMessage[]) => void;
  const { view } = await mount(() => {
    const [messages, set] = useState([said('ask', 30, 'ask')]);
    show = set;
    return ChatThread({ messages });
  });
  const days = () => findAll(view(), (el) => el.type === 'section').map(({ key }) => key);
  const [alone] = days();
  await act(async () => show([said('first', 20), { ...said('ask', 30, 'ask'), sentAt: '2026-12-03T09:30:00.000Z' }]));
  expect(days()).toHaveLength(2);
  expect(days()[1]).toBe(alone);
});

it.each([
  ['the id that the card names', 'message-ask', false],
  ['the time of the card', null, false],
  ['the id that a card from another computer names', 'message-ask', true],
])('keeps the bubble of the question once its message is there, found by %s', (_how, askMessageId, linked) => {
  const at = '2026-12-01T09:30:00.000Z';
  const card = { id: 'card-1', kind: 'decision' as const, askMessageId, askCreatedAt: at, summary: 'Which size?', body: 'Which size?' };
  const ask = (items: ThreadMessageItem[]) =>
    groupChatMessages(buildCardChat(card, items, { linked })).flatMap((row) => (row.type === 'message' && row.message.variant === 'ask' ? [row] : []));
  const [alone] = ask([]);
  const [found] = ask([{ id: 'message-ask', role: 'assistant', createdBy: 'agent', createdAt: at, text: 'Which size?' }]);
  expect([alone.message.id, found.message.id]).toEqual(['ask:card-1', 'message-ask']);
  expect(found.key).toBe(alone.key);
});
