import { SentText } from './words.js';
import { expect, it } from 'vitest';
import { decisions, settlementQuestion } from './settlement.js';

const P = 'Send the price to Dana.', C = 'Pay Dana the credit.', Y = 'Confirm the yearly price.', T = 'Top up the phone credit.';
const OPEN: [string, string][] = [[P, 'Nobody has sent Dana the price.'],
  [P, 'Please confirm that Dana has the price.'],
  [P, 'Check whether Dana has the price.'],
  [P, 'The price sent to Dana was wrong.'],
  [P, 'Dana has the old price.'],
  [P, 'The price is to be sent to Dana on Friday.'],
  [P, 'The price gets sent to Dana on Friday.'],
  [P, 'As long as you agree, the price is sent to Dana.'],
  [P, 'Assuming you agree, the price to Dana is settled.'],
  [C, 'Dana hopes to be paid the credit this week.'],
  [C, 'Dana refused to be paid the credit.'],
  [C, 'Dana says Lee paid the credit.'],
  [C, 'Half of the credit for Dana is paid.'],
  [Y, 'I need the yearly price confirmed by you.'],
  [Y, 'The yearly price has to be confirmed by you.'],
  [Y, 'I want the yearly price approved today.'],
  [C, 'Dana has not paid the credit yet.'],
  [P, 'I could not send the price to Dana.'],
  [P, 'I will send the price tomorrow.'],
  [T, 'Should Lee own the credit?'],
  [T, 'If you agree, Lee owns the credit.'],
  [T, 'The phone credit is still empty.'],
  [P, 'Dana likes the new door.'],
  [P, 'The price list for Dana has a new layout.'],
  [T, 'The other agent wrote: "Lee topped up the credit."'],
  ['Schick Dana den Preis.', 'Der Preis ist noch nicht bei Dana.'],
  ['Shall I delete the old backups?', 'The old backups take 40 GB.'],
  ['Sign in at the shop.', 'The shop shows the sign-in page again.'],
  [P, 'The draft with the price for Dana is ready.'],
  ['Approve the invoice for Kim.', 'The invoice for Kim is approved once you press the button.']];
const OVER: [string, string][] = [[T, 'None. Lee owns the credit.'],
  ['Confirm the yearly price of 750 for Dana.', 'The new message was your offer of 900 a year to Dana. I will record it as pending.'],
  ['Send Dana the message about the yearly price.', 'The new message was your offer of 900 a year to Dana. I will record it as pending.'],
  ['Send Dana the message about the yearly price.', 'You sent the price and the door replies.'],
  ['Shall I buy the domain for the shop?', 'I bought the domain for the shop.'],
  [P, 'Dana has had the price since noon.'],
  ['Transfer the 900 to Dana.', 'I transferred the 900 to Dana.'],
  ['Schick Dana den Preis.', 'Dana hat den Preis bekommen.'],
  [T, 'The credit is full again, Lee did it this morning.'],
  ['Shall I publish the page?', 'The page went live an hour ago.'],
  ['Which colour for the menu, green or blue?', 'You chose green yesterday, so the menu is green now.'],
  [P, 'Dana called it off, so nobody needs the price any more.'],
  ['Approve the invoice for Kim.', 'Kim withdrew the invoice.'],
  ['Sign in at the shop.', 'The shop sign-in works again, thank you.'],
  ['Merge the header change?', 'The header change is merged.']];

it('keeps each verdict with its own request when a line settles only one of several', () => {
  const pairs = [...OPEN, ...OVER].map(([request, line]) => ({ request, line, around: line }));
  expect([OPEN.length, OVER.length]).toEqual([30, 15]);
  const prompt = settlementQuestion('First message. '.repeat(80), pairs);
  const sent = JSON.parse(prompt.split('\n').at(-1)!);
  expect(sent.requests_come_from).toHaveLength(600);
  expect(sent.pairs).toEqual(pairs.map((pair, index) => ({ pair: index + 1, ...pair })));
  const result = decisions({ pairs: sent.pairs.map(({ pair, line }: { pair: number; line: string }) => ({
    pair, is: OVER.some(([, words]) => line === words) ? 'over' : 'open',
  })) }, pairs.length);
  expect(result).toEqual([...OPEN.map(() => 'open'), ...OVER.map(() => 'over')]);
});

it.each([
  undefined, {}, { pairs: [{ pair: 1, is: 'over' }] },
  { pairs: [{ pair: 2, is: 'over' }, { pair: 1, is: 'open' }] },
  { pairs: [{ pair: 1, is: 'over' }, { pair: 1, is: 'open' }] },
  { pairs: [{ pair: 1, is: 'over' }, { pair: 2, is: 'perhaps' }] },
])('does not use ambiguous or partial results', (answer) => expect(decisions(answer, 2)).toEqual([]));

it('uses a whole sentence and keeps a binding decision open beside a hard cut', () => {
  const paid = 'I paid the bill.';
  const text = paid + ' ' + 'Very long description '.repeat(100) + 'in the test shop only.';
  const near = new SentText(text, [], 80);
  expect(near.text.split('\n')[0]).toBe(paid);
  expect(near.whole(near.sentences[0], true)).toBe(true);
  const cut = new SentText(text, [], 900);
  expect(cut.whole(cut.sentences[0])).toBe(true);
  expect(cut.whole(cut.sentences[0], true)).toBe(false);
  expect(cut.whole(cut.sentences[1])).toBe(false);
  const full = new SentText(text, [], text.length);
  expect(full.whole(full.sentences[1], true)).toBe(false);
});
