import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LATER_ACTIVITY_CODE, readDraftLaterActivity, type DraftLaterActivity } from '@dusk/shared';
import { LaterActivityNotice, laterActivityTitle } from '@/components/composer/LaterActivityNotice';
import { createQueuedMessageItem, markQueueItemFailed, resetFailedItemForRetry } from '@/components/composer/useMessageQueue';
import { api, ApiError } from '@/lib/api';

const at = '2026-01-05T10:00:00.000Z';
const user: DraftLaterActivity = { reason: 'user', messageId: 'msg-user-2', excerpt: 'Any updates?', at };
const draft: DraftLaterActivity = {
  reason: 'draft',
  messageId: 'msg-draft-2',
  excerpt: 'Hi Alex, the venue opens at nine.',
  at,
  contact: 'Alex Example',
  channel: 'Email',
};
const done: DraftLaterActivity = { reason: 'done', messageId: 'msg-done-1', excerpt: null, at };

describe('the question asked before a draft goes to T3', () => {
  afterEach(() => vi.restoreAllMocks());

  it('names what came after the draft', () => {
    expect(laterActivityTitle(user)).toBe('You wrote in this thread after this draft');
    expect(laterActivityTitle(draft)).toBe('There is a newer draft for Alex Example by Email');
    expect(laterActivityTitle(done)).toBe('The agent has finished since this draft');
  });

  it('shows the excerpt, the time and both answers to a confirm', () => {
    const html = renderToStaticMarkup(
      <LaterActivityNotice activity={draft} mode="send" onSendAnyway={() => {}} onDontSend={() => {}} />
    );
    expect(html).toContain('data-later-activity="draft"');
    expect(html).toContain('Hi Alex, the venue opens at nine.');
    expect(html).toContain(`dateTime="${at}"`);
    expect(html).toContain('I sent this one');
    expect(html).toContain('Go back');
    expect(html).not.toContain('Send anyway');
    expect(html.indexOf('data-send-anyway')).toBeLessThan(html.indexOf('data-dont-send'));
  });

  it('words a revision as a change', () => {
    const html = renderToStaticMarkup(
      <LaterActivityNotice activity={done} mode="revise" onSendAnyway={() => {}} onDontSend={() => {}} />
    );
    expect(html).toContain('Ask for the change anyway');
    expect(html).toContain('Go back');
    expect(html).not.toContain('I sent this one');
    expect(html).not.toContain('data-later-activity-excerpt');
  });

  it('reads the question from a 409 and keeps it on the error', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          error: 'Something happened in this thread after this draft. Nothing was sent to T3.',
          code: LATER_ACTIVITY_CODE,
          laterActivity: user,
          dispatchFailedBeforeDelivery: true,
        }),
        { status: 409, headers: { 'content-type': 'application/json' } }
      )
    );
    const err = await api.confirmComms('comms-1', 'approved_sent').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).laterActivity).toEqual(user);
    expect((err as ApiError).dispatchFailedBeforeDelivery).toBe(true);
  });

  it('ignores a 409 that is not the question', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ error: 'This draft is no longer the latest in T3.', laterActivity: user }), {
        status: 409,
        headers: { 'content-type': 'application/json' },
      })
    );
    const err = await api.confirmComms('comms-1', 'approved_sent').catch((e: unknown) => e);
    expect((err as ApiError).laterActivity).toBeUndefined();
  });

  it('rejects a malformed question', () => {
    expect(readDraftLaterActivity({ reason: 'other', messageId: 'x' })).toBeNull();
    expect(readDraftLaterActivity({ reason: 'user', messageId: '' })).toBeNull();
    expect(readDraftLaterActivity(null)).toBeNull();
  });

  it('a queued revision held by the question is cleared when it is retried', () => {
    const item = createQueuedMessageItem('card-1', {
      kind: 'reply',
      text: 'Make it shorter',
      outgoingText: 'Make it shorter',
      expectedAskMessageId: 'msg-ask-1',
      markDone: false,
      lane: null,
      attachments: [],
    });
    const held = markQueueItemFailed([item], item.id, { message: 'asked', status: 409, timedOut: false }).map((i) => ({
      ...i,
      laterActivity: user,
    }));
    const [retried] = resetFailedItemForRetry(held, item.id);
    expect(retried.delivery).toBe('queued');
    expect(retried.laterActivity).toBeNull();
  });
});
