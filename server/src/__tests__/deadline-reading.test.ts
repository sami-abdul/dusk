import { beforeEach, describe, expect, it, vi } from 'vitest';
import { extractDeadlineLabel, itemDeadline, parseClosingBlock } from '../collectors/t3.js';
import { objectionDeadline } from '../collectors/deadlines.js';
import { setPersonTimeZone } from '../person-time.js';

// Wednesday 23 December 2026, 20:30 in Pakistan.
const asked = '2026-12-23T15:30:00.000Z';
const none = { deadlinePkt: null, deadlineAt: null };
const TONIGHT = '2026-12-23T17:00:00.000Z';
const TOMORROW = '2026-12-24T17:00:00.000Z';
const FRIDAY = '2026-12-25T05:00:00.000Z';
beforeEach(() => setPersonTimeZone('Asia/Karachi'));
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

describe('a time without a zone is the person\'s own', () => {
  /** When the winter banner goes up for a person who lives in `zone`. */
  const due = (zone: string | null, when: string, at = asked) => {
    setPersonTimeZone(zone);
    return itemDeadline('Which banner goes up?', `the winter one ${when}`, at).deadlineAt;
  };

  // Asked at 16:30 in Berlin, 10:30 in New York, 21:00 in Kolkata, and at 04:30 the next day in Auckland.
  it.each([
    ['Europe/Berlin', 'at 18:00', '2026-12-23T17:00:00.000Z'],
    ['America/New_York', 'at 18:00', '2026-12-23T23:00:00.000Z'],
    ['Asia/Kolkata', 'at 18:00', '2026-12-24T12:30:00.000Z'],
    ['Pacific/Auckland', 'at 18:00', '2026-12-24T05:00:00.000Z'],
    ['Pacific/Auckland', 'today', '2026-12-24T10:59:00.000Z'],
    ['Pacific/Auckland', 'tomorrow at 9 am', '2026-12-24T20:00:00.000Z'],
    ['Pacific/Auckland', 'on Friday', '2026-12-25T05:00:00.000Z'],
    ['America/New_York', 'on 24 Dec at 08:00', '2026-12-24T13:00:00.000Z'],
    ['America/New_York', 'by 2026-12-24T08:00', '2026-12-24T13:00:00.000Z'],
  ])('%s: %s', (zone, when, expected) => {
    expect(due(zone, when)).toBe(expected);
  });

  it('follows the clock of the day it is due, when the clocks change before that', () => {
    expect(due('Europe/Berlin', 'by Monday 18:00', '2026-10-23T10:00:00.000Z')).toBe('2026-10-26T17:00:00.000Z');
    expect(due('Europe/Berlin', 'by Monday 18:00', '2026-03-27T10:00:00.000Z')).toBe('2026-03-30T16:00:00.000Z');
    expect(due('America/New_York', 'tomorrow at 09:00', '2026-10-31T15:00:00.000Z')).toBe('2026-11-01T14:00:00.000Z');
  });

  it('is the computer\'s own until a zone is saved, or when the saved one is unknown here', () => {
    const own = new Date(2026, 11, 28, 18, 0).toISOString();
    expect(due(null, 'on 28 Dec at 18:00')).toBe(own);
    expect(due('Not/AZone', 'on 28 Dec at 18:00')).toBe(own);
  });

  it('reads the end of a span as a time, not as a zone', () => {
    expect(due('Europe/Berlin', 'today, 17:00-19:00')).toBe('2026-12-23T16:00:00.000Z');
    expect(due('Europe/Berlin', 'at 22:00-23:00')).toBe('2026-12-23T21:00:00.000Z');
    expect(due('Europe/Berlin', 'on 24 Dec, 09:00-11:00')).toBe('2026-12-24T08:00:00.000Z');
    expect(due('Europe/Berlin', 'on 24 Dec, 09:00 UTC-11:00 UTC')).toBe('2026-12-24T09:00:00.000Z');
  });

  it.each([
    'at 18:00 est. 30 minutes', 'at 18:00 (est. 30 minutes)', 'at 18:00 +10 minutes', 'at 18:00 -10%', 'at 18:00, UTC is fine too',
    'at 18:00 Europe/Nowhere', 'at 18:00 WAT', 'at 18:00 Nowhere', 'at 18:00 Istanbulite',
    // Somebody, or a place that does something then.
    'at 18:00 Stanley', 'at 18:00 London needs it', 'at 18:00 New York wakes up',
  ])('reads no zone in: %s', (when) => {
    expect(due('Europe/Berlin', when)).toBe('2026-12-23T17:00:00.000Z');
  });

  // The person lives in Berlin, and each of these names a moment of its own.
  it.each([
    ['at 20:00 UTC', '20:00 UTC', '2026-12-23T20:00:00.000Z'],
    ['at 20:00 (UTC)', '20:00 UTC', '2026-12-23T20:00:00.000Z'],
    ['at 20:00 UTC+1', '20:00 UTC+1', '2026-12-23T19:00:00.000Z'],
    ['at 20:00 UTC +8', '20:00 UTC +8', '2026-12-24T12:00:00.000Z'],
    ['at 20:00 GMT-3:30', '20:00 GMT-3:30', '2026-12-23T23:30:00.000Z'],
    ['at 20:00 -03', '20:00 -03', '2026-12-23T23:00:00.000Z'],
    ['at 20:00 (-03:00)', '20:00 -03:00', '2026-12-23T23:00:00.000Z'],
    ['at 20:00 UTC\u22123', '20:00 UTC\u22123', '2026-12-23T23:00:00.000Z'],
    ['at 20:00 Etc/GMT+3', '20:00 Etc/GMT+3', '2026-12-23T23:00:00.000Z'],
    ['at 20:00 Etc/GMT-1', '20:00 Etc/GMT-1', '2026-12-23T19:00:00.000Z'],
    ['at 20:00 utc', '20:00 utc', '2026-12-23T20:00:00.000Z'],
    ['at 20:00 gmt+1', '20:00 gmt+1', '2026-12-23T19:00:00.000Z'],
    ['today, 17:00-19:00 UTC', 'today 17:00-19:00 UTC', '2026-12-23T17:00:00.000Z'],
    ['17:00 to 19:00 UTC', '17:00-19:00 UTC', '2026-12-23T17:00:00.000Z'],
    ['between 17:00 and 19:00 UTC', '17:00-19:00 UTC', '2026-12-23T17:00:00.000Z'],
    ['at 5pm \u2013 6pm ET', '5 pm-6 pm ET', '2026-12-23T22:00:00.000Z'],
    ['at **17:00**-**19:00** (UTC)', '17:00-19:00 UTC', '2026-12-23T17:00:00.000Z'],
    ['tomorrow from 09:00 to 11:00 UTC', 'tomorrow 09:00-11:00 UTC', '2026-12-24T09:00:00.000Z'],
    ['from 17:00 until 19:00 UTC', '19:00 UTC', '2026-12-23T19:00:00.000Z'],
    ['at 20:00 +0100', '20:00 +0100', '2026-12-23T19:00:00.000Z'],
    ['at 20:00+01:00', '20:00+01:00', '2026-12-23T19:00:00.000Z'],
    ['on 2026-12-26T18:00:00-05:00', '2026-12-26 18:00:00-05:00', '2026-12-26T23:00:00.000Z'],
    ['on 2026-12-26 18:00:00-05:00', '2026-12-26 18:00:00-05:00', '2026-12-26T23:00:00.000Z'],
    ['on 2026-12-26 18:00-05:00', '2026-12-26 18:00 -05:00', '2026-12-26T23:00:00.000Z'],
    ['on 2026-12-26 18:00-0500', '2026-12-26 18:00-0500', '2026-12-26T23:00:00.000Z'],
    ['on 2026-12-26 09:00-11:00 UTC', '2026-12-26 09:00-11:00 UTC', '2026-12-26T09:00:00.000Z'],
    ['at 5pm ET', '5pm ET', '2026-12-23T22:00:00.000Z'],
    ['at 5 PM PT', '5 PM PT', '2026-12-24T01:00:00.000Z'],
    ['at 20:00 America/Sao_Paulo', '20:00 America/Sao_Paulo', '2026-12-23T23:00:00.000Z'],
    ['at 18:00 US/Eastern', '18:00 US/Eastern', '2026-12-23T23:00:00.000Z'],
    ['at 09:00 JST', '09:00 JST', '2026-12-24T00:00:00.000Z'],
    ['at 22:00 pkt', '22:00 pkt', TONIGHT],
    ['at 5pm est', '5pm est', '2026-12-23T22:00:00.000Z'],
    ['at 5 pm et', '5 pm et', '2026-12-23T22:00:00.000Z'],
    ['at `22:00` **PKT**', '22:00 PKT', TONIGHT],
    ['at 20:30 Istanbul', '20:30 Istanbul', '2026-12-23T17:30:00.000Z'],
    ['at 20:30 in Istanbul', '20:30 in Istanbul', '2026-12-23T17:30:00.000Z'],
    ['at 20:30 istanbul time', '20:30 istanbul time', '2026-12-23T17:30:00.000Z'],
    ['at 20:30 (Istanbul)', '20:30 Istanbul', '2026-12-23T17:30:00.000Z'],
    ['at 20:30 Istanbul or later', '20:30 Istanbul', '2026-12-23T17:30:00.000Z'],
    ['at 20:30 Istanbul for the reviews', '20:30 Istanbul', '2026-12-23T17:30:00.000Z'],
    ['at 20:30 Istanbul please', '20:30 Istanbul', '2026-12-23T17:30:00.000Z'],
    ['at 20:30 Istanbul, then it closes', '20:30 Istanbul', '2026-12-23T17:30:00.000Z'],
    ['at 20:30 Istanbul unless you say no', '20:30 Istanbul', '2026-12-23T17:30:00.000Z'],
    ['at 20:30 TRT', '20:30 TRT', '2026-12-23T17:30:00.000Z'],
    ['at 5 pm New York', '5 pm New York', '2026-12-23T22:00:00.000Z'],
    ['at 18:00 Washington DC', '18:00 Washington DC', '2026-12-23T23:00:00.000Z'],
    ['at 18:00 in S\u00e3o Paulo', '18:00 in S\u00e3o Paulo', '2026-12-23T21:00:00.000Z'],
    ['at 18:00 Stanley time', '18:00 Stanley time', '2026-12-23T21:00:00.000Z'],
    ['17:00-19:00 London', '17:00-19:00 London', '2026-12-23T17:00:00.000Z'],
  ])('keeps the zone it names: %s', (when, label, expected) => {
    setPersonTimeZone('Europe/Berlin');
    expect(itemDeadline('Which banner goes up?', `the winter one ${when}`, asked)).toEqual({ deadlinePkt: label, deadlineAt: expected });
  });

  it.each([
    ['at 5:00 p.m.', '5:00 pm', '2026-12-23T16:00:00.000Z'],
    ['at 5 p.m. ET', '5 pm ET', '2026-12-23T22:00:00.000Z'],
    ['at 9 a.m. tomorrow', 'tomorrow 9 am', '2026-12-24T08:00:00.000Z'],
    ['at 9 a.m. Friday', 'Friday 9 am', '2026-12-25T08:00:00.000Z'],
    ['today, 5:00-7:00 pm', 'today 5:00 pm-7:00 pm', '2026-12-23T16:00:00.000Z'],
    ['today, 5:00 p.m.-7:00 p.m. ET', 'today 5:00 pm-7:00 pm ET', '2026-12-23T22:00:00.000Z'],
    ['at 5:00 p.m. \u2013 7:00 p.m. ET', '5:00 pm-7:00 pm ET', '2026-12-23T22:00:00.000Z'],
    ['at 5 p.m. **ET**', '5 pm ET', '2026-12-23T22:00:00.000Z'],
    ['tomorrow, 1-3 pm', 'tomorrow 1 pm-3 pm', '2026-12-24T12:00:00.000Z'],
    ['at 5-6 pm ET', '5 pm-6 pm ET', '2026-12-23T22:00:00.000Z'],
    ['between 5 and 6 pm ET', '5 pm-6 pm ET', '2026-12-23T22:00:00.000Z'],
    ['tomorrow, 11:00-1:00 pm', 'tomorrow 11:00 am-1:00 pm', '2026-12-24T10:00:00.000Z'],
    ['tomorrow, 9:00-12:00 pm', 'tomorrow 9:00 am-12:00 pm', '2026-12-24T08:00:00.000Z'],
    ['tomorrow, 11:00-1:00 am', 'tomorrow 11:00 pm-1:00 am', '2026-12-24T22:00:00.000Z'],
    ['tomorrow, 12:30-1:30 am', 'tomorrow 12:30 am-1:30 am', '2026-12-23T23:30:00.000Z'],
    ['tomorrow, 00:30-1:00 am', 'tomorrow 00:30-1:00 am', '2026-12-23T23:30:00.000Z'],
    ['tomorrow, 17:00-7 pm', 'tomorrow 17:00-7 pm', '2026-12-24T16:00:00.000Z'],
    ['tomorrow, 01:00-03:00 pm', 'tomorrow 01:00 pm-03:00 pm', '2026-12-24T12:00:00.000Z'],
    ['tomorrow, 08:00 to 9 pm', 'tomorrow 08:00-9 pm', '2026-12-24T07:00:00.000Z'],
    ['with option 2 - 5 pm ET', '5 pm ET', '2026-12-23T22:00:00.000Z'],
  ])('knows the half of the day: %s', (when, label, expected) => {
    setPersonTimeZone('Europe/Berlin');
    expect(itemDeadline('Which banner goes up?', `the winter one ${when}`, asked)).toEqual({ deadlinePkt: label, deadlineAt: expected });
  });

  // Asked on Wednesday at 16:30.
  it.each([
    ['by 09:00-11:00 on Friday', '2026-12-25T08:00:00.000Z'],
    ['at 17:00-19:00 tomorrow', '2026-12-24T16:00:00.000Z'],
    ['today 22:00-02:00 tomorrow', '2026-12-23T21:00:00.000Z'],
    // These had begun, so what is left of them ends at 23:00 or at 02:00.
    ['today, 09:00-23:00', '2026-12-23T22:00:00.000Z'],
    ['on Wednesday from 09:00 to 23:00', '2026-12-23T22:00:00.000Z'],
    ['at 09:00-23:00', '2026-12-23T22:00:00.000Z'],
    ['at 15:00-02:00', '2026-12-24T01:00:00.000Z'],
    ['today, 09:00-11:00', '2026-12-23T08:00:00.000Z'],
  ])('takes the start of a span while that is ahead: %s', (when, expected) => {
    expect(due('Europe/Berlin', when)).toBe(expected);
  });

  it.each(['at 02:00-04:00 every night', 'nightly from 02:00 to 04:00 UTC', 'that was deployed at 17:00-19:00 today'])(
    'reads no deadline in: %s', (when) => {
      expect(due('Europe/Berlin', when)).toBeNull();
    }
  );

  it.each([
    ['The shop is open from 09:00 to 17:00.', null],
    ['The launch moved from 18:00 to 20:00 today.', '2026-12-23T19:00:00.000Z'],
    ['The window is 09:00 until 17:00.', '2026-12-23T16:00:00.000Z'],
    ['- The scan finished at 14:00\n- 18:00 today is the cutoff', '2026-12-23T17:00:00.000Z'],
    ['The scan finished at 14:00 and 18:00 today is the cutoff.', '2026-12-23T17:00:00.000Z'],
  ])('reads two times that are no span each by itself: %s', (ask, expected) => {
    setPersonTimeZone('Europe/Berlin');
    expect(read(ask).deadlineAt).toBe(expected);
  });

  it.each([
    ['Should I restart it by 22:00 (UTC)?', null, '2026-12-23T22:00:00.000Z'],
    ['Should I restart it by 20:00 - 22:00 UTC?', null, '2026-12-23T20:00:00.000Z'],
    ['Deploy at 5 p.m. tomorrow?', 'yes', '2026-12-24T16:00:00.000Z'],
    ['Deploy at 5 p.m. ET?', 'yes', '2026-12-23T22:00:00.000Z'],
    ['Restart it at 17:00 until 19:00 UTC?', 'yes', '2026-12-23T17:00:00.000Z'],
  ])('reads it whole in a question: %s Default: %s', (ask, fallback, expected) => {
    setPersonTimeZone('Europe/Berlin');
    expect(read(ask, fallback).deadlineAt).toBe(expected);
  });

  it('keeps the end of a sentence after "p.m."', () => {
    setPersonTimeZone('Europe/Berlin');
    // As one sentence with the question, it would only tell what the agent asks about.
    expect(read('The winter one goes up at 5:00 p.m. Did Dana see it?').deadlineAt).toBe('2026-12-23T16:00:00.000Z');
  });

  it.each(['UTC', 'Asia/Tokyo', 'America/New_York'])('reads the time of a city as the moment there, whoever reads it and on a computer in %s', (computer) => {
    vi.stubEnv('TZ', computer);
    try {
      for (const zone of ['Asia/Karachi', 'Europe/Istanbul', 'America/Los_Angeles', null]) {
        expect(due(zone, 'by 20:30 Istanbul')).toBe('2026-12-23T17:30:00.000Z');
        expect(due(zone, 'by tomorrow 09:00 Istanbul')).toBe('2026-12-24T06:00:00.000Z');
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('takes the summer clock of a place in summer', () => {
    expect(due('Europe/Berlin', 'at 5pm ET', '2026-07-01T12:00:00.000Z')).toBe('2026-07-01T21:00:00.000Z');
    expect(due('Asia/Tokyo', 'at 18:00 Europe/Berlin', '2026-07-01T12:00:00.000Z')).toBe('2026-07-01T16:00:00.000Z');
    expect(due('Asia/Tokyo', 'at 18:00 London', '2026-07-01T12:00:00.000Z')).toBe('2026-07-01T17:00:00.000Z');
  });

  it('takes a short name that means two zones as the person\'s own where they live', () => {
    expect(due('Europe/Berlin', 'at 18:00 CST')).toBe('2026-12-24T00:00:00.000Z');
    expect(due('Asia/Shanghai', 'at 18:00 CST')).toBe('2026-12-24T10:00:00.000Z');
    expect(due('Europe/London', 'at 23:00 IST')).toBe('2026-12-23T17:30:00.000Z');
    expect(due('Asia/Jerusalem', 'at 23:00 IST')).toBe('2026-12-23T21:00:00.000Z');
  });

  it('reads the zone of a computer once, not for every ask', () => {
    setPersonTimeZone('Asia/Tokyo');
    const made = vi.spyOn(Intl, 'DateTimeFormat');
    for (let minute = 10; minute < 60; minute += 1) read('Which banner goes up?', `the winter one on Friday at 18:${minute}`);
    expect(made.mock.calls.length).toBeLessThanOrEqual(1);
    made.mockRestore();
  });

  it('counts a future run from the end of the message, even across midnight', () => {
    expect(objectionDeadline('I will run the cleanup in 30 minutes unless you object.', '2026-12-23T18:45:00Z'))
      .toEqual({ deadlinePkt: '2026-12-24 00:15', deadlineAt: '2026-12-23T19:15:00.000Z' });
  });

  it.each([
    ['Unless you object within 2 hours, I will archive them to cold storage and delete the local copies automatically.', '2026-12-23 22:30', '2026-12-23T17:30:00.000Z'],
    ['I will rotate the staging API keys in 30 minutes unless you object first.', '2026-12-23 21:00', '2026-12-23T16:00:00.000Z'],
    ['Unless you stop me within an hour, I will merge the branch.', '2026-12-23 21:30', '2026-12-23T16:30:00.000Z'],
    ['I will clear the cache in half an hour unless I hear otherwise.', '2026-12-23 21:00', '2026-12-23T16:00:00.000Z'],
    ['Unless you object within 2 days, I will archive the old exports.', '2026-12-25', '2026-12-25T18:59:00.000Z'],
    ['If there are no objections within 2 hours, I will delete the local copies.', '2026-12-23 22:30', '2026-12-23T17:30:00.000Z'],
    ['If nobody minds in 30 minutes, I will restart the worker.', '2026-12-23 21:00', '2026-12-23T16:00:00.000Z'],
    ["If you don't mind within 2 hours, I will archive the old logs.", '2026-12-23 22:30', '2026-12-23T17:30:00.000Z'],
    ['If nobody stops me in 30 minutes, I will rotate the staging API keys.', '2026-12-23 21:00', '2026-12-23T16:00:00.000Z'],
    ["If you don't tell me not to in 30 minutes, I will archive the old logs.", '2026-12-23 21:00', '2026-12-23T16:00:00.000Z'],
  ])('counts a relative duration from when the message finished: %s', (ask, label, due) => {
    expect(objectionDeadline(ask, asked)).toEqual({ deadlinePkt: label, deadlineAt: due });
  });

  it.each([
    ['I found 14 log files older than 30 days. Should I archive them?', 'none'],
    ['The build finished in 20 minutes. Should I deploy it?', 'none'],
    ['The job runs in 30 minutes. Should I start it?', 'none'],
    ['The test completes within 5 minutes. Should I run it?', 'none'],
    ['Errors spiked in the last 2 hours. Should I roll back?', 'none'],
    ['Should I deploy in 30 minutes?', 'none'],
    ['Should I expire unverified invitations within 7 days?', 'none'],
    ['Should I purge sessions not used within 7 days?', 'none'],
    ["I found 14 users who haven't confirmed within 3 days. Should I send a reminder?", 'none'],
    ['Three nightly jobs failed on staging in 2 days. Should I pause the worker?', 'none'],
    ['The test suite ran all 400 specs in 2 minutes. Should I merge #42?', 'none'],
    ['The migration copied 2M rows in 15 minutes. Should I switch traffic?', 'none'],
    ['I processed 500 invoices in 20 minutes. Should I email the summary?', 'none'],
    ['The cache TTL expires in 30 minutes. Should I raise it to 2 hours?', 'none'],
    ['File the grant above so the deploy finishes cleanly in 10 minutes.', 'none'],
  ])('reads no relative deadline in: %s / %s', (ask, fallback) => {
    expect(read(ask, fallback)).toEqual(none);
  });

  it('extractDeadlineLabel ignores elapsed runtime durations in grant sentences', () => {
    expect(extractDeadlineLabel('File the grant above so the deploy finishes cleanly in 10 minutes.')).toBeNull();
  });
});
