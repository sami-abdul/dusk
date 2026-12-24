import { describe, expect, it } from 'vitest';
import { buildCardChat } from '@/components/inbox/CardDetail';
import type { ThreadMessageItem } from '@/lib/types';
import { needsReplyContext, withReplyContext } from '@dusk/shared';

const start = Date.parse('2026-01-01T04:00:00Z');
const ask = {
  id: 'card-a', kind: 'decision' as const, title: 'First task', summary: 'Start the count',
  body: 'Run a count', askMessageId: 'ask-a', askCreatedAt: new Date(start - 30_000).toISOString(), buriedTurns: 0,
};
const echo: ThreadMessageItem = {
  id: 'reply-a', role: 'user', createdBy: 'agent', text: '[Re: Start the count]\n\nresume',
  createdAt: new Date(start + 500).toISOString(), sentByOperator: true,
  dispatchedCardId: ask.id, dispatchedAskMessageId: ask.askMessageId, dispatchedRequestId: 'req-a',
};

describe('thread delivery', () => {
  it('keeps Inbox echoes on the outgoing side without relabeling system, scheduled or assistant turns', () => {
    const messages = buildCardChat(ask, [
      echo,
      { ...echo, id: 'native', createdBy: 'user', sentByOperator: undefined },
      { ...echo, id: 'heartbeat', sentByOperator: undefined },
      { ...echo, id: 'scheduled', createdBy: 'scheduler', sentByOperator: undefined },
      { ...echo, id: 'assistant', role: 'assistant' },
    ]);
    expect(messages.filter((m) => m.variant !== 'ask').map((m) => [m.side, m.sender])).toEqual([
      ['out', 'You'], ['out', 'You'], ['in', 'System'], ['in', 'System'], ['in', 'Agent'],
    ]);
  });

  it('previews the same header for a sibling, a buried ask or newer prose, and omits it on the latest ask', () => {
    expect(needsReplyContext(ask, false, ask.askCreatedAt)).toBe(false);
    expect(needsReplyContext(ask, true)).toBe(true);
    expect(needsReplyContext({ ...ask, buriedTurns: 1 }, false)).toBe(true);
    // An agent that goes on is somewhere else by the time it reads the answer.
    for (const [closingState, quoted] of [['NEEDS YOU', false], ['RUNNING', true], ['DONE', true]] as const) {
      expect(needsReplyContext({ ...ask, metadata: { closingState } }, false, ask.askCreatedAt), closingState).toBe(quoted);
    }
    const needed = needsReplyContext(ask, false, new Date(start).toISOString());
    expect(withReplyContext(ask, 'resume', needed)).toBe(echo.text);
    expect(withReplyContext(ask, 'Confirmed sent.', needed)).toBe('Confirmed sent.');
  });
});
