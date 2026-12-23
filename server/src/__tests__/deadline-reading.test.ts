import { describe, expect, it } from 'vitest';
import { itemDeadline, parseClosingBlock } from '../collectors/t3.js';

// Wednesday 23 December 2026, 20:30 in Pakistan.
const asked = '2026-12-23T15:30:00.000Z';
const none = { deadlinePkt: null, deadlineAt: null };
const TONIGHT = '2026-12-23T17:00:00.000Z';
const TOMORROW = '2026-12-24T17:00:00.000Z';
const FRIDAY = '2026-12-25T05:00:00.000Z';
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
    ['Two prices are wrong. Fix them now or wait for the review?', 'none'],
    ['Should I reply now or on Monday at 10:00?', 'none'],
    ['Should I deploy on Friday at 10:00 PKT?', 'none'],
    ['May I restart the server now?', 'none'],
    ['Would you like me to deploy at 22:00 PKT?', 'none'],
    ['Does the cafe close by 18:00 on Friday?', 'none'],
    ['Should the cafe close by 18:00 PKT?', 'none'],
    ['Stop the mail until Friday?', 'none'],
    ['Would you like the report by 09:00 on Monday?', 'none'],
    ['Are you free on Friday at 10:00 PKT?', 'none'],
    ['When should I deploy: by 22:00 PKT or later?', 'none'],
    ['Is the deadline 22:00 PKT?', 'none'],
    ['Is Dana back by Friday?', 'none'],
    ['Did Dana pay by Friday?', 'none'],
    ['Does Dana need the deck by Friday?', 'none'],
    ['Deploy at 22:00 PKT?', 'no'],
    ['Deploy now or at 22:00 PKT?', 'deploy now'],
    ['Stop the mail until Friday?', 'yes'],
    ['Which banner goes up on Friday at 10:00 PKT?', 'the winter one'],
    ['Pick one: (a) ship now, (b) ship on Friday.', '(b)'],
    ['Which rollout?\n- A: ship now\n- B: ship by Friday', 'A'],
    ['Which rollout?\nOption A: ship now\nOption B: ship by Friday', 'A'],
    ['Can you confirm whether the cafe closes by 18:00 PKT on Friday?', 'none'],
    ['Could you check if the shop is open until 18:00 PKT?', 'none'],
    ['Can you confirm the shop is open today?', 'none'],
    ['Let me know if you can start on Friday.', 'none'],
    ['If the shop opens by 18:00 PKT, should the banner change?', 'none'],
    ['Which hours are right: open until 18:00 PKT, or until 20:00 PKT?', 'none'],
    ['Which hours go in the footer?', 'the summer ones, open on Friday.'],
    ['Which text?', '"Back on Monday at 09:00"'],
    ['Which plan?', 'the small one, because the big one is sold out until Friday.'],
  ])('%s / %s', (ask, fallback) => {
    expect(read(ask, fallback)).toEqual(none);
    expect(block(ask, fallback)).toMatchObject(none);
  });

  it.each([
    'Dana lands on Friday at 10:00. Which hotel should I book?',
    'The page now loads in two seconds. Merge it?',
    'I fixed the header just now. Merge it?',
    'The shop is down now; nobody can book. Restart it?',
    'Northwind now pays per seat. Keep the plan?',
    'The shop is open today. Which banner goes up?',
  ])('nor is a time in what the agent tells: %s', (ask) => {
    expect(read(ask, 'none')).toEqual(none);
  });

  it.each([
    ['Clear the old logs every night?', 'yes, every night at 02:00 PKT.'],
    ['Where does the weekly report go?', 'to the team, on Mondays at 09:00 PKT.'],
    ['When should the copy run?', 'nightly at 02:00 PKT.'],
    ['When should the copy run?', 'at 02:00 PKT daily.'],
    ['Where does the report go?', 'to the team, at 09:00 PKT every Monday.'],
  ])('nor one that comes back: %s / %s', (ask, fallback) => {
    expect(read(ask, fallback)).toEqual(none);
  });
});

describe('the default says when the agent goes on', () => {
  it.each([
    ['Round the tax once on the order total, or on every line as the shop does now?',
      'once on the order total, at 22:00 PKT, and I add a test for orders with two tax rates.', TONIGHT],
    ['Is the cafe closed on 1 January?', 'I write "closed on 1 January" at 22:00 PKT.', TONIGHT],
    ['Bookings are blocked. Restart the booking database now?', 'restart it at 22:00 PKT.', TONIGHT],
    ['Should I send the report by 18:00 PKT?', 'yes, at 22:00 PKT.', TONIGHT],
    ['The shop opens at 21:00 PKT. Which banner goes up?', 'the winter one, at 22:00 PKT.', TONIGHT],
    ['The call with Northwind is at 21:00 PKT. Which deck do I use?', 'the short one, at 22:00 PKT.', TONIGHT],
    ['Pick how to stop double bookings: (a) hold the table for 10 minutes, (b) confirm by hand.', '(a), at 22:00 PKT.', TONIGHT],
    ['Publish the page today?', 'publish it on Friday at 10:00 PKT.', FRIDAY],
    ['Which plan?', 'wait. At 22:00 PKT I use the small plan.', TONIGHT],
    ['Which plan?', 'wait, and at 22:00 PKT take the small plan', TONIGHT],
    ['Which plan?', 'hold for now, I go on at 22:00 PKT', TONIGHT],
    ['Which plan?', 'wait until you answer; if nothing by 22:00 PKT, use the small plan', TONIGHT],
    ['Which plan?', 'because it is cheaper I take the small one at 22:00 PKT', TONIGHT],
    ['Which plan?', 'the small one at 22:00 PKT, since the offer ends at 23:00 PKT.', TONIGHT],
    // The default agrees to the time in the question.
    ['Deploy to production at 22:00 PKT?', 'yes', TONIGHT],
    ['Would you like me to deploy at 22:00 PKT?', 'yes', TONIGHT],
    ['Is it fine if I merge at 22:00 PKT?', 'yes', TONIGHT],
    ['Deploy at 22:00 PKT?', 'I will deploy it', TONIGHT],
    ['Should I deploy on Friday at 10:00 PKT?', 'go ahead', FRIDAY],
    // The ask names the day of what the default does.
    ['Deploy it tomorrow?', 'yes, at 22:00 PKT', TOMORROW],
    ['Deploy the new build on Friday?', 'deploy it at 10:00 PKT.', FRIDAY],
    ['Should I deploy the new build on Friday?', 'yes, at 10:00 PKT.', FRIDAY],
    ['Approve the change on Friday.', 'I go on at 10:00 PKT', FRIDAY],
    ['Please decide by Friday.', 'at 10:00 PKT I take the small one', FRIDAY],
    // Here it does not, so the agent goes on today.
    ['Which plan should the sale on Friday use?', 'the small plan, at 22:00 PKT.', TONIGHT],
    ['Pick the banner for the sale on Friday.', 'the winter one, at 22:00 PKT.', TONIGHT],
    ['Dana wants the deck on Friday. Which one?', 'the short one, at 22:00 PKT.', TONIGHT],
    ['Does the sale end on Friday?', 'yes, I write that at 22:00 PKT.', TONIGHT],
    ['Deploy it tomorrow?', 'I tell Dana at 22:00 PKT', TONIGHT],
    ['Dana is away until Friday. Which deck do I use?', 'the short one, at 22:00 PKT', TONIGHT],
    ['The invoice is due on Friday. Which account pays it?', 'the main one, at 22:00 PKT', TONIGHT],
    ['Merge before Friday or after?', 'after, and I tell the team at 22:00 PKT', TONIGHT],
  ])('%s / %s', (ask, fallback, due) => {
    expect(read(ask, fallback).deadlineAt).toBe(due);
    expect(block(ask, fallback)?.deadlineAt).toBe(due);
  });
});

describe('a deadline the agent states in the ask counts', () => {
  it.each([
    ['Can you approve the budget by 22:00 PKT?', TONIGHT],
    ['Could I have your answer before 22:00 PKT?', TONIGHT],
    ['May I have the password by 22:00 PKT?', TONIGHT],
    ['Approve the rollout by 22:00 PKT?', TONIGHT],
    ['Do you approve this by 22:00 PKT?', TONIGHT],
    ['Are you able to approve this by 22:00 PKT?', TONIGHT],
    ['Are you OK with this by 22:00 PKT?', TONIGHT],
    ['Is the budget fine, and can you say so by 22:00 PKT?', TONIGHT],
    ['Is it fine to merge this by 22:00 PKT?', TONIGHT],
    ['Is the plan OK by 22:00 PKT?', TONIGHT],
    ['Does this plan work for you, yes or no by 22:00 PKT?', TONIGHT],
    ['Would you like to approve it by 22:00 PKT?', TONIGHT],
    ['Have you got a minute to sign in before 22:00 PKT?', TONIGHT],
    ['Pick one by 22:00 PKT: (a) ship now, (b) ship on Friday.', TONIGHT],
    ['Any objections before I publish at 22:00 PKT?', TONIGHT],
    ['Which plan do you want? I need to know by 22:00 PKT.', TONIGHT],
    ['Which plan do you want? The offer ends, so please say so no later than Friday 10:00 PKT.', FRIDAY],
    ['Decision needed by 22:00 PKT: ship A or B?', TONIGHT],
    ['Need a decision by 22:00 PKT: ship or hold?', TONIGHT],
    ['Deadline 22:00 PKT: which plan do you want?', TONIGHT],
    ['By 22:00 PKT, which plan do you want?', TONIGHT],
    ['Ship A or B (deadline 22:00 PKT)?', TONIGHT],
    ['Ship A or B - decision needed by 22:00 PKT?', TONIGHT],
    ['Is the budget fine (answer by 22:00 PKT)?', TONIGHT],
    ['Will you approve the release today at 22:00 PKT?', TONIGHT],
    ['Can you join the call at 22:00 PKT?', TONIGHT],
    ['Tell me which plan you want by 22:00 PKT.', TONIGHT],
    ['Let me know if you agree by 22:00 PKT.', TONIGHT],
    ['Let me know whether the plan works for you by 22:00 PKT.', TONIGHT],
    ['Please confirm that the budget is fine by 22:00 PKT.', TONIGHT],
    ['Please approve PR 214, which now passes every check, by 22:00 PKT.', TONIGHT],
    ['Approve the plan by 22:00 PKT. Run it now or later, as you like.', TONIGHT],
    ['The report goes out every Monday, please approve it by 22:00 PKT.', TONIGHT],
    ['The token expires at 22:00 PKT. Can you sign in again?', TONIGHT],
    ['Please check the numbers before the shop opens at 22:00 PKT.', TONIGHT],
    ['Pay the invoice on Friday at 10:00 PKT.', FRIDAY],
    ['Transfer the domain on Friday at 10:00 PKT.', FRIDAY],
  ])('%s', (ask, due) => {
    expect(read(ask, 'none').deadlineAt).toBe(due);
  });

  it.each([
    'Can you approve this today?', 'Can you confirm the budget today?', 'Decide today.', 'Token needed today.',
    'Please confirm the new homepage hero text today.', 'Please choose one of these three plans today.', 'Click the sign-in link today.',
    'Answer needed today: ship A now, or B on Friday?', 'The invoice is due today. Pay it?',
  ])('as today: %s', (ask) => {
    expect(read(ask, 'none')).toEqual({ deadlinePkt: 'today', deadlineAt: '2026-12-23T18:59:00.000Z' });
  });

  it.each([
    'Can you approve this now?', 'The shop is down. I need your decision now.', 'Please confirm immediately.',
    'The shop is down. Can you restart the booking server now?', 'Sign in to the registry now.', 'Restart the server now.',
    'Rotate the key now.', 'The disk is full, so free some space now.', 'Now send the mail.',
  ])('as Now: %s', (ask) => {
    expect(read(ask, 'restart it at 23:00 PKT.')).toEqual({ deadlinePkt: 'Now', deadlineAt: null });
  });

  it.each([
    [['Can you approve the budget by', '22:00 PKT?'], TONIGHT],
    [['**Banner text**', 'Decision needed by 22:00 PKT', 'Which one do you prefer?'], TONIGHT],
    [['Restart the booking server now', 'or wait until Monday?'], null],
  ])('over two lines: %j', (lines, due) => {
    const items = parseClosingBlock([
      `1. ${lines.join('\n   ')}`, '   Default: wait', '2. Which banner goes up?', '   Default: the winter one', '',
      'NEEDS YOU', 'Needs operator: decisions 1 and 2 above', 'Default: wait',
    ].join('\n'), asked)?.items;
    expect(items?.map((item) => item.deadlineAt ?? item.deadlinePkt)).toEqual([due, null]);
  });
});

describe('numbered questions take the time of the closing lines', () => {
  it.each([
    ['decisions 1 and 2 above', 'wait. At 22:00 PKT I use the small plan.', [TONIGHT, null]],
    ['decisions 1 and 2 above by 22:00 PKT', 'wait', [TONIGHT, TONIGHT]],
    ['decisions 1 and 2 above by 22:00 PKT', 'the defaults above', [TONIGHT, TONIGHT]],
    ['decisions 1 and 2 above', 'the defaults above, at 22:00 PKT', [null, null]],
    ['decisions 1 and 2 above', 'wait', [null, null]],
  ])('%s / %s', (ask, fallback, due) => {
    const items = parseClosingBlock([
      '1. Which plan do you want?', '2. Merge pull request 214?', '   Default: wait, because a merge goes live at once', '',
      'NEEDS YOU', `Needs operator: ${ask}`, `Default: ${fallback}`,
    ].join('\n'), asked)?.items;
    expect(items?.map((item) => item.deadlineAt)).toEqual(due);
  });
});

describe('when both lines name a time, the earlier one counts', () => {
  it.each([
    ['Which plan? Please answer by 22:00 PKT.', 'the small one, and I tell the team at 23:00 PKT.', TONIGHT],
    ['Which plan? Please answer by 23:00 PKT.', 'the small one, at 22:00 PKT.', TONIGHT],
    ['Approve the rollout by Friday 10:00 PKT.', 'I go on without it at 12:00 PKT.', FRIDAY],
    ['Pay the invoice on Friday at 10:00 PKT.', 'I remind you at 23:00 PKT', FRIDAY],
    ['Decide on Friday.', 'the big one on Friday at 10:00 PKT.', FRIDAY],
    ['Decide today.', 'I go on at 22:00 PKT.', TONIGHT],
    // Midnight and the next morning come after the end of today.
    ['Can you send the signed contract for the venue today?', 'I go on without it at 00:00 PKT.', '2026-12-23T18:59:00.000Z'],
    ['Pay the hosting invoice for the shop today.', 'I pause the shop at 09:00 PKT.', '2026-12-23T18:59:00.000Z'],
  ])('%s / %s', (ask, fallback, due) => {
    expect(read(ask, fallback).deadlineAt).toBe(due);
  });
});
