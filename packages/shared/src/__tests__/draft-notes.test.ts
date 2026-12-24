import { describe, expect, it } from 'vitest';
import { draftNote, LATER_ACTIVITY_CODE, readDraftCheckAnswer } from '../index.js';
import * as schemas from '../schemas.js';

const draft = { contact: 'Dana Reyes', channel: 'WhatsApp', body: 'Hi Dana,\nthe "small" hall is booked.' };
const which = `This is about your WhatsApp draft that reads "Hi Dana, the 'small' hall is booked."`;

describe('the note an agent gets about a draft', () => {
  it('quotes the draft, on one line and in its own quotes', () => {
    expect(draftNote(draft)).toBe(`Sent message to Dana Reyes. ${which}.`);
    expect(draftNote(draft, { newer: true })).toBe(`Sent message to Dana Reyes. ${which}, not the newest one.`);
    expect(draftNote(draft, { change: 'Shorter.\nAnd warmer.' }))
      .toBe(`Revise the draft for Dana Reyes: Shorter.\nAnd warmer.\n\n${which}.`);
  });

  it('takes the words that differ when another draft starts the same', () => {
    const opening = 'Hello Dana, thank you for the quick answer about the venue, the food and the music for the evening.';
    const closing = 'Please send me the bill and the keys before Friday noon, so that we can set up the tables in time.';
    const [small, large] = ['small', 'large'].map((hall) => ({ ...draft, body: `${opening} We take the ${hall} hall. ${closing}` }));
    expect(draftNote(small)).toBe(draftNote(large));
    expect(draftNote(small, { others: [large.body] })).toContain('small hall');
    expect(draftNote(large, { others: [small.body] })).toContain('large hall');
  });
});

describe('the answer of the check before a confirm', () => {
  it('is read only as one of its states, with the later activity it names', () => {
    const laterActivity = { reason: 'done', messageId: 'm-1', excerpt: null, at: null };
    expect(readDraftCheckAnswer({ state: 'later', laterActivity })).toEqual({ state: 'later', laterActivity });
    expect(readDraftCheckAnswer({ state: 'later', laterActivity: null })).toBeNull();
    for (const state of ['clear', 'gone', 'sent', 'unknown'] as const) {
      expect(readDraftCheckAnswer({ state, laterActivity: null })).toEqual({ state, laterActivity: null });
    }
    for (const other of [null, 'clear', [], {}, { state: LATER_ACTIVITY_CODE }]) expect(readDraftCheckAnswer(other)).toBeNull();
  });
});

describe('IDs that T3 made', () => {
  it('fit in every request, as long as they are known to get and more', () => {
    const takes = (id: string) => [
      schemas.commsActionRequestSchema.safeParse({ action: 'approved_sent', expectedEventId: id, sendAnyway: id }),
      schemas.cardReplyRequestSchema.safeParse({ message: 'ok', expectedAskMessageId: id, sendAnyway: id }),
      schemas.cardDecideRequestSchema.safeParse({ decisions: [{ index: 0, choice: 'approve' }], expectedAskMessageId: id }),
      schemas.takeDefaultRequestSchema.safeParse({ expectedAskMessageId: id }),
      schemas.cardStatusRequestSchema.safeParse({ status: 'done', expectedAskMessageId: id }),
      schemas.batchCardStatusRequestSchema.safeParse({ ids: ['a'], status: 'done', expectedAskMessageIds: { a: id } }),
    ].map((r) => r.success);
    expect(new Set(takes('x'.repeat(574)))).toEqual(new Set([true]));
    expect(new Set(takes('x'.repeat(4097)))).toEqual(new Set([false]));
  });
});
