import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LATER_ACTIVITY_CODE, readDraftLaterActivity, type DraftLaterActivity } from '@dusk/shared';
import { LaterActivityNotice, laterActivityTitle } from '@/components/composer/LaterActivityNotice';
import { createQueuedMessageItem, markQueueItemFailed, markQueueItemSending, resetFailedItemForRetry } from '@/components/composer/useMessageQueue';
import { cardReplyFailureAction, textToRestoreAfterAskChange } from '@/components/composer/useCardReply';
import { emptyDraft, parseStoredDraft, withNote } from '@/components/decision/logic';
import {
  executeCommsRevisionRequest,
  laterRevisionRequest,
  writeUncertainCommsRevision,
  clearUncertainCommsRevision,
} from '@/components/CommsView';
import { toast } from '@/components/liquid-glass/glass-toast';
import { api, ApiError } from '@/lib/api';
import { sha256Hex } from '@/lib/draft-store';
import type { CommsItem } from '@/lib/types';

/** A message ID in the shape T3 writes: `%3A` in it, and long. */
const t3Id = (name: string, length = 563) => {
  let id = `native-item:msg_${name}%3Atext%3A0`;
  while (id.length < length) id += '%3Ap'.slice(0, length - id.length);
  return id;
};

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

describe('the third review of the draft question', () => {
  afterEach(() => vi.restoreAllMocks());

  const laterError = (activity: DraftLaterActivity) => {
    const err = new ApiError('Something happened in this thread after this draft. Nothing was sent to T3.', 409, true, true);
    err.laterActivity = activity;
    return err;
  };
  const item: CommsItem = {
    id: 'comms-review-3',
    workspace: 'ws-alpha',
    channel: 'Email',
    direction: 'outbound_draft',
    state: 'pending_review',
    contact: 'Alex Example',
    subject: 'Draft',
    preview: 'Hello Alex.',
    fullText: 'Hello Alex, the venue opens at nine.',
    sourceMessageId: t3Id('draft', 163),
    sourceFile: null,
    threadId: 'th-review-3',
    threadLink: null,
    createdAt: '2026-01-05T09:00:00.000Z',
    updatedAt: '2026-01-05T09:00:00.000Z',
  };
  const newer: DraftLaterActivity = { reason: 'draft', messageId: t3Id('newer', 230), excerpt: 'Hi Alex, nine thirty.', at, contact: 'Alex Example', channel: 'Email' };

  it('shows the question for an interrupted Inbox revision retried after a newer draft, instead of clearing it', () => {
    const base = { status: 409, message: laterError(newer).message, uncertainDelivery: false, hasThread: true, hasOriginal: true };
    expect(cardReplyFailureAction({ ...base, laterActivity: true })).toBe('ask');
    expect(cardReplyFailureAction({ ...base, laterActivity: false })).toBe('conflict');
  });

  it('asks for the change in the box now, not the note the question was asked about', () => {
    const next = laterRevisionRequest({ note: 'Make it shorter.', activity: newer }, '  Make it shorter and warmer.  ');
    expect(next.note).toBe('Make it shorter and warmer.');
    expect(next.opts).toEqual({ sendAnyway: newer.messageId });
  });

  it('keeps the retry flags and request ID when a retried revision is answered, so it is not blocked as uncertain', async () => {
    vi.spyOn(toast, 'success').mockReturnValue('ok');
    vi.spyOn(toast, 'warning').mockReturnValue('warn');
    const note = 'Make it shorter.';
    const requestId = `rev-${t3Id('request', 388)}`;
    writeUncertainCommsRevision({
      commsId: item.id, workspace: item.workspace, bodyHash: sha256Hex(item.fullText), note, text: note,
      storageKey: 'ci.review3', clientRequestId: requestId, detail: 'timed out', duplicateConflict: false,
    });
    const confirmComms = vi.fn()
      .mockRejectedValueOnce(laterError(newer))
      .mockResolvedValueOnce({ ok: true, snapshot: {} });
    const retry = { allowRetry: true as const, confirmNotDelivered: true, overrideClientRequestId: requestId };
    const first = await executeCommsRevisionRequest({ item, note, currentUncertain: null, ...retry, confirmComms });
    expect(first.outcome).toBe('asked');
    // Answered without the retry flags, as before this fix, it stays blocked as uncertain.
    const bare = await executeCommsRevisionRequest({ item, note, currentUncertain: null, sendAnyway: newer.messageId, confirmComms });
    expect(bare.outcome).toBe('blocked_uncertain');
    const next = laterRevisionRequest({ note, retry, activity: newer }, note);
    const second = await executeCommsRevisionRequest({ item, note: next.note, currentUncertain: null, ...next.opts, confirmComms });
    expect(second.outcome).toBe('sent');
    expect(confirmComms).toHaveBeenLastCalledWith(item.id, 'request_revision', note, expect.objectContaining({
      clientRequestId: requestId, confirmNotDelivered: true, sendAnyway: newer.messageId,
    }));
    clearUncertainCommsRevision(item.workspace, item.id);
  });

  it('uses an answer for one attempt only, so a plain Retry after a reload asks again', () => {
    const queued = createQueuedMessageItem('card-review-3', {
      kind: 'reply',
      text: 'Make it shorter',
      outgoingText: 'Make it shorter',
      expectedAskMessageId: t3Id('ask', 163),
      markDone: false,
      lane: null,
      attachments: [],
      sendAnyway: newer.messageId,
    });
    const [sending] = markQueueItemSending([queued], queued.id);
    expect(sending.payload.sendAnyway).toBeUndefined();
    const stored = JSON.parse(JSON.stringify(sending)) as typeof sending;
    const [failed] = markQueueItemFailed([stored], stored.id, { message: 'x', status: 504, timedOut: true });
    const [retried] = resetFailedItemForRetry([failed], failed.id);
    expect(retried.payload.sendAnyway).toBeUndefined();
  });
});

describe('text that Go back put back', () => {
  const askA = t3Id('ask-a', 163);
  const askB = t3Id('ask-b', 163);
  const stored = (draft: ReturnType<typeof emptyDraft>) => JSON.stringify(draft);

  it('a queued reply put back by Go back survives one change of ask, once, without its answers', () => {
    const before = { ...emptyDraft(askA), rows: { '0': { choice: 'approve' as const, text: '' } } };
    const wentBack = withNote(before, 'Make it shorter.', undefined, true);
    const underB = parseStoredDraft(stored(wentBack), askB);
    expect(underB.note).toBe('Make it shorter.');
    expect(underB.rows).toEqual({});
    expect(underB.carryNote).toBeUndefined();
    expect(parseStoredDraft(stored(underB), t3Id('ask-c', 163)).note).toBe('');
  });

  it('typed text with no question is cleared by a newer ask, as on main', () => {
    const typed = withNote(emptyDraft(askA), 'Typed by hand.', undefined);
    expect(typed.carryNote).toBeUndefined();
    expect(parseStoredDraft(stored(typed), askB).note).toBe('');
    // Clearing text that Go back put back drops the mark, so what is typed next is plain text.
    const cleared = withNote(withNote(emptyDraft(askA), 'Put back.', undefined, true), '', undefined);
    expect(withNote(cleared, 'New text.', undefined).carryNote).toBeUndefined();
  });

  it('a retried reply kept by Go back returns to an empty composer when a newer ask clears it', () => {
    const requestId = `req-${t3Id('retry', 388)}`;
    const record = { clientRequestId: requestId, note: 'Make it shorter.' };
    expect(textToRestoreAfterAskChange(record, requestId, '')).toBe('Make it shorter.');
    expect(textToRestoreAfterAskChange(record, requestId, 'Newer text.')).toBeNull();
    expect(textToRestoreAfterAskChange(record, null, '')).toBeNull();
    expect(textToRestoreAfterAskChange(record, `req-${t3Id('other', 388)}`, '')).toBeNull();
  });

  it('an emptied revision box sends nothing, unless the question came from Retry revision', () => {
    const activity = { messageId: t3Id('newer', 230) };
    expect(laterRevisionRequest({ note: 'Make it shorter.', activity }, '   ').note).toBe('');
    const retry = { allowRetry: true as const, confirmNotDelivered: true, overrideClientRequestId: `rev-${t3Id('r', 388)}` };
    expect(laterRevisionRequest({ note: 'Make it shorter.', retry, activity }, '').note).toBe('Make it shorter.');
  });
});
