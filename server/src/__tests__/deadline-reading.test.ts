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
    ['Can you confirm whether the cafe closes by 18:00 PKT on Friday?', 'none'],
    ['Could you check if the shop is open until 18:00 PKT?', 'none'],
    ['Please choose Friday at 10:00 PKT or Monday at 14:00 PKT.', 'none'],
    ['Can you confirm the shop is open today?', 'none'],
    ['If the shop opens by 18:00 PKT, should the banner change?', 'none'],
    ['Which hours are right: open until 18:00 PKT, or until 20:00 PKT?', 'none'],
    ['Which plan?', 'the small one, because the big one is sold out until Friday.'],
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
    ['Which plan?', 'wait. At 22:00 PKT I use the small plan.', '2026-12-23T17:00:00.000Z'],
    ['Which plan?', 'wait, and at 22:05 PKT take the small plan', '2026-12-23T17:05:00.000Z'],
    ['Which plan?', 'hold for now, I go on at 22:05 PKT', '2026-12-23T17:05:00.000Z'],
    ['Which plan?', 'wait until you answer; if nothing by 22:00 PKT, use the small plan', '2026-12-23T17:00:00.000Z'],
    // The question names the day of what the default does.
    ['Deploy the new build on Friday?', 'deploy it at 10:00 PKT.', '2026-12-25T05:00:00.000Z'],
    ['Should I deploy the new build on Friday?', 'yes, at 10:00 PKT.', '2026-12-25T05:00:00.000Z'],
    // Here it does not: the agent goes on today, and the time of the ask is not mixed with it.
    ['Which plan should the sale on Friday use?', 'the small plan, at 22:00 PKT.', '2026-12-23T17:00:00.000Z'],
    ['Pay the invoice on Friday at 10:00 PKT.', 'I remind you at 23:00 PKT', '2026-12-23T18:00:00.000Z'],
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
    ['Decision needed by 22:00 PKT: ship A or B?', '2026-12-23T17:00:00.000Z'],
    ['Need a decision by 22:00 PKT: ship or hold?', '2026-12-23T17:00:00.000Z'],
    ['Deadline 22:00 PKT: which plan do you want?', '2026-12-23T17:00:00.000Z'],
    ['By 22:00 PKT, which plan do you want?', '2026-12-23T17:00:00.000Z'],
    ['Will you approve the release today at 22:00 PKT?', '2026-12-23T17:00:00.000Z'],
    ['Can you join the call at 22:00 PKT?', '2026-12-23T17:00:00.000Z'],
    ['Tell me which plan you want by 22:00 PKT.', '2026-12-23T17:00:00.000Z'],
    ['Let me know if you agree by 22:00 PKT.', '2026-12-23T17:00:00.000Z'],
    ['The report goes out every Monday, please approve it by 22:00 PKT.', '2026-12-23T17:00:00.000Z'],
  ])('%s', (ask, due) => {
    expect(read(ask, 'none').deadlineAt).toBe(due);
  });

  it.each(['Can you approve this today?', 'Can you confirm the budget today?', 'Decide today.', 'Token needed today.'])(
    'as today: %s', (ask) => {
      expect(read(ask, 'none')).toEqual({ deadlinePkt: 'today', deadlineAt: '2026-12-23T18:59:00.000Z' });
    });

  it('also when the question goes on in the next line', () => {
    const items = parseClosingBlock([
      '1. Can you approve the budget by', '   22:00 PKT?', '   Default: wait', '2. Which banner goes up?', '   Default: the winter one', '',
      'NEEDS YOU', 'Needs operator: decisions 1 and 2 above', 'Default: wait',
    ].join('\n'), asked)?.items;
    expect(items?.map((item) => item.deadlineAt)).toEqual(['2026-12-23T17:00:00.000Z', null]);
  });

  it('over a mere time in the default', () => {
    expect(read('Which plan? Please answer by 22:00 PKT.', 'the small one, and I tell the team at 23:00 PKT.').deadlineAt)
      .toBe('2026-12-23T17:00:00.000Z');
  });

  it.each([
    'Can you approve this now?', 'The shop is down. I need your decision now.', 'Please confirm immediately.',
    'The shop is down. Can you restart the booking server now?', 'Sign in to the registry now.', 'Restart the server now.',
  ])(
    'as Now only when an answer is needed now: %s', (ask) => {
      expect(read(ask, 'restart it at 23:00 PKT.')).toEqual({ deadlinePkt: 'Now', deadlineAt: null });
    });
});
