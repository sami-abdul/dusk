import { describe, expect, it } from 'vitest';
import { itemDeadline, parseClosingBlock } from '../collectors/t3.js';

// Wednesday 23 December 2026, 20:30 in Pakistan.
const asked = '2026-12-23T15:30:00.000Z';
const none = { deadlinePkt: null, deadlineAt: null };
const read = (ask: string, fallback: string | null = null) => itemDeadline(ask, fallback, asked);
const block = (ask: string, fallback: string) =>
  parseClosingBlock(`NEEDS YOU\nNeeds operator: ${ask}\nDefault: ${fallback}`, asked)?.items[0];

describe('a time inside a question is not its deadline', () => {
  it.each([
    ['Round the tax once on the order total, or on every line as the shop does now?', 'once on the order total, and I add a test.'],
    ['Send this report to the team every Monday at 09:00?', 'yes, starting next Monday.'],
    ['Is the cafe closed on 1 January?', 'I write "closed on 1 January" on every page.'],
    ['Publish the page today?', 'wait, because the old prices stay in search results for days.'],
    ['Bookings are blocked. Restart the booking database now?', 'wait, because nobody can book for two minutes.'],
    ['Should I reply now or on Monday at 10:00?', 'none'],
    ['Does the cafe close by 18:00 on Friday?', 'none'],
    ['Stop the mail until Friday?', 'none'],
    ['Would you like the report by 09:00 on Monday?', 'none'],
    ['Dana lands on Friday at 10:00. Which hotel should I book?', 'wait'],
    ['Which hours go in the footer?', 'the summer ones, open on Friday.'],
  ])('%s / %s', (ask, fallback) => {
    expect(read(ask, fallback)).toEqual(none);
    expect(block(ask, fallback)).toMatchObject(none);
  });

  it.each([
    ['Clear the old logs every night?', 'yes, every night at 02:00 PKT.'],
    ['Where does the weekly report go?', 'to the team, on Mondays at 09:00 PKT.'],
    ['When should the copy run?', 'nightly at 02:00 PKT.'],
  ])('a time that comes back is no deadline either: %s / %s', (ask, fallback) => {
    expect(read(ask, fallback)).toEqual(none);
  });
});

describe('the default says when the agent goes on', () => {
  it.each([
    ['Round the tax once on the order total, or on every line as the shop does now?',
      'once on the order total, at 22:05 PKT, and I add a test for orders with two tax rates.', '2026-12-23T17:05:00.000Z'],
    ['Is the cafe closed on 1 January?', 'I write "closed on 1 January" at 00:00 PKT.', '2026-12-23T19:00:00.000Z'],
    ['Bookings are blocked. Restart the booking database now?', 'restart it at 00:00 PKT.', '2026-12-23T19:00:00.000Z'],
    ['The shop opens at 09:00 PKT. Which banner goes up?', 'the winter one, at 22:05 PKT.', '2026-12-23T17:05:00.000Z'],
    ['Pick how to stop double bookings: (a) hold the table for 10 minutes, (b) confirm by hand.', '(a), at 22:30 PKT.', '2026-12-23T17:30:00.000Z'],
    ['Publish the page today?', 'publish it on Friday at 10:00 PKT.', '2026-12-25T05:00:00.000Z'],
  ])('%s / %s', (ask, fallback, due) => {
    expect(read(ask, fallback).deadlineAt).toBe(due);
    expect(block(ask, fallback)?.deadlineAt).toBe(due);
  });
});

describe('a deadline the agent states in the ask counts', () => {
  it.each([
    ['Can you approve the budget by 22:00 PKT?', '2026-12-23T17:00:00.000Z'],
    ['Could I have your answer before 22:00 PKT?', '2026-12-23T17:00:00.000Z'],
    ['Approve the rollout by 22:00 PKT?', '2026-12-23T17:00:00.000Z'],
    ['Which plan do you want? I need to know by 22:00 PKT.', '2026-12-23T17:00:00.000Z'],
    ['Which plan do you want? The offer ends, so please say so no later than Friday 10:00 PKT.', '2026-12-25T05:00:00.000Z'],
    ['Pay the invoice on Friday at 10:00 PKT.', '2026-12-25T05:00:00.000Z'],
  ])('%s', (ask, due) => {
    expect(read(ask, 'none').deadlineAt).toBe(due);
  });

  it('over a mere time in the default', () => {
    expect(read('Which plan? Please answer by 22:00 PKT.', 'the small one, and I tell the team at 23:00 PKT.').deadlineAt)
      .toBe('2026-12-23T17:00:00.000Z');
  });

  it.each(['Can you approve this now?', 'The shop is down. I need your decision now.', 'Please confirm immediately.'])(
    'as Now only when an answer is needed now: %s', (ask) => {
      expect(read(ask, 'restart it at 23:00 PKT.')).toEqual({ deadlinePkt: 'Now', deadlineAt: null });
    });
});
