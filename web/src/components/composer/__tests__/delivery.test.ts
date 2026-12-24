import { describe, expect, it } from 'vitest';
import { buildCardChat } from '@/components/inbox/CardDetail';
import { ApiError } from '@/lib/api';
import type { ThreadMessageItem } from '@/lib/types';
import { needsReplyContext, withReplyContext } from '@dusk/shared';
import { matchesDelivery, matchesOutgoingMessage, replyNeedle } from '../reply-matching';
import {
  createQueuedMessageItem, formatQueueErrorMessage, markQueueItemFailed, markQueueItemSending,
  markQueueItemSent, reconcileOptimisticWithTimeline,
} from '../useMessageQueue';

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
const attempt = {
  expectedAskMessageId: ask.askMessageId, clientRequestId: 'req-a', preSendMessageIds: ['prior'],
  startedAt: start, outgoing: 'resume', needle: 'resume', attachments: [],
};
function sending() {
  const queued = createQueuedMessageItem(ask.id, {
    kind: 'reply', text: 'resume', outgoingText: 'resume', expectedAskMessageId: ask.askMessageId,
    markDone: true, lane: null, attachments: [],
  }, new Date(start).toISOString(), 'req-a');
  return markQueueItemSending([queued], queued.id, start, ['prior']);
}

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
    expect(replyNeedle(echo.text)).toBe('resume');
    expect(matchesOutgoingMessage(echo.text, 'resume', 'resume')).toBe(true);
  });

  it.each([
    { dispatchedCardId: 'card-b', dispatchedRequestId: 'req-b' },
    { dispatchedAskMessageId: 'ask-b' },
    { dispatchedRequestId: 'req-b' },
    { id: 'prior' },
    { sentByOperator: undefined },
    { role: 'assistant' as const },
    { createdBy: 'user', sentByOperator: undefined, dispatchedCardId: undefined, dispatchedRequestId: undefined },
    { dispatchedRequestId: undefined, createdAt: new Date(start - 1).toISOString() },
    { dispatchedRequestId: undefined, text: 'resume later' },
  ])('never verifies an unrelated copy of the reply: %o', (change) => {
    const turn = { ...echo, ...change };
    const failed = markQueueItemFailed(sending(), 'req-a', formatQueueErrorMessage(new ApiError('timeout', 504)));
    expect(matchesDelivery(turn, ask.id, attempt)).toBe(false);
    expect(reconcileOptimisticWithTimeline(failed, [turn])).toEqual(failed);
  });

  it('reconciles both the timeout and a refused retry without consuming a second identical send', () => {
    const timeout = formatQueueErrorMessage(new ApiError('timeout', 504));
    const duplicate = formatQueueErrorMessage(new ApiError('This reply was already dispatched.', 409));
    expect(duplicate.timedOut).toBe(true);
    for (const error of [timeout, duplicate, { ...duplicate, timedOut: false }]) {
      const failed = markQueueItemFailed(sending(), 'req-a', error);
      const next = createQueuedMessageItem(ask.id, { ...failed[0].payload, clientRequestId: 'req-b' });
      expect(reconcileOptimisticWithTimeline([...failed, next], [echo])).toEqual([next]);
    }
    expect(matchesDelivery(echo, ask.id, attempt)).toBe(true);
    expect(matchesDelivery({ ...echo, dispatchedRequestId: null }, ask.id, attempt)).toBe(true);
  });

  it('uses the returned ID and dispatched text even when the response took a minute', () => {
    const sent = markQueueItemSent(sending(), 'req-a', start + 60_000, {
      messageId: echo.id, dispatchedMessage: echo.text,
    });
    expect(sent[0].outgoingText).toBe(echo.text);
    expect(reconcileOptimisticWithTimeline(sent, [{ ...echo, id: 'different' }])).toEqual(sent);
    expect(reconcileOptimisticWithTimeline(sent, [{ ...echo, text: 'masked' }])).toEqual([]);
    const failed = markQueueItemFailed(sending(), 'req-a', { message: 'timeout', status: 504, timedOut: true }, echo.id);
    expect(reconcileOptimisticWithTimeline(failed, [{ ...echo, id: 'different' }])).toEqual(failed);
    expect(reconcileOptimisticWithTimeline(failed, [echo])).toEqual([]);
  });

  it('rejects a baseline replay even for a successful response and consumes each native echo once', () => {
    const a = markQueueItemSent(sending(), 'req-a', start)[0];
    const b = { ...a, id: 'req-b', payload: { ...a.payload, clientRequestId: 'req-b' } };
    const native = { ...echo, createdBy: 'user', sentByOperator: undefined, dispatchedRequestId: undefined };
    expect(reconcileOptimisticWithTimeline([a, b], [{ ...native, id: 'prior' }])).toEqual([a, b]);
    expect(reconcileOptimisticWithTimeline([a, b], [native])).toEqual([b]);
  });
});
