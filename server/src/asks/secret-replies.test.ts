import { expect, it } from 'vitest';
import { conversation, type Said } from '../__tests__/fixtures/asks.js';
import { askQuestion } from './question.js';
import { asksForAccess } from './reading.js';

it.each([
  'Reply "ready" when you are at your desk. I need it to confirm the 09:00 release and to read the token counts and cost per draft.',
  "Send Lee the login's picture.", 'Tell me when the token counts are back.',
  'Send me the list of people who can change the token counts.',
])('does not hide answers after %s', (line) => expect(asksForAccess(line)).toBe(false));

it.each(['Get me the staff login.', 'What is the login for the shop?', 'Tell me the old store manager password.'])(
  'recognises a request for a secret in %s', (line) => expect(asksForAccess(line)).toBe(true));

it.each(['fourth', 'missing', 'sign-in'])('keeps ordinary words with %s context', (source) => {
  const reply = '1. Sent with changes. 2. Sent.\nOverdue:\none\nWEB-12345\nTake harbour-7-lamp.';
  const before: Said[] = source === 'fourth' ? ['What is the password?', ['person', 'One moment.'], 'Fine.',
    ['person', 'It is cedar.'], ['person', 'Or clover.'], 'Thanks.'] : ['Sign in to the shop.'];
  const thread = conversation(...before, ['person', reply]);
  thread.at(-1)!.unknownPrevious = source === 'missing';
  const q = askQuestion(thread, thread[0].id, [], { isAccess: source === 'sign-in' })!;
  expect(q.messages.at(-1)!.text).toBe('1. Sent with changes. 2. Sent.\n[redacted]:\n[redacted]\nWEB-12345\nTake [redacted].');
  expect(q.prompt).not.toMatch(/cedar|clover/);
});
