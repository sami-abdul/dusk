import { describe, expect, it } from 'vitest';
import { proposedDefaultAction, readDefaultNote, stepAsksForWords } from '../index.js';

describe('what a default says when it proposes no action', () => {
  it.each([
    ['wait, because a sent message cannot be taken back', 'a sent message cannot be taken back'],
    ['wait, because the old prices stay in search results for days.', 'the old prices stay in search results for days'],
    ['wait, nothing is imported until you choose.', 'nothing is imported until you choose'],
    ['Wait. The domain cannot be returned.', 'The domain cannot be returned'],
    ['none, because the deletion cannot be undone', 'the deletion cannot be undone'],
    ['None (nothing is published until you say so).', 'nothing is published until you say so'],
    ['wait because the bank needs two people', 'the bank needs two people'],
    ['none - I cannot do this without you', 'I cannot do this without you'],
    ['I will wait for your answer, as the refund goes out at once', 'the refund goes out at once'],
    ['Hold the release until you confirm; the old version stays live.', 'the old version stays live'],
    ['Do not proceed: the key is missing', 'the key is missing'],
    ['wait, because I use the small plan at 18:00 anyway', 'I use the small plan at 18:00 anyway'],
    ['wait, 412 files would be gone', '412 files would be gone'],
    ["wait, we don't have the key", "we don't have the key"],
    ['hold, because main is red', 'main is red'],
    ['Hold because the key is missing.', 'the key is missing'],
    ['I will pause (because the quota is used up).', 'the quota is used up'],
    ['stop, as the refund goes out at once', 'the refund goes out at once'],
    ['Hold, as a merge to main deploys at once', 'a merge to main deploys at once'],
    ['wait, as agreed', 'as agreed'],
  ])('keeps the reason in "%s"', (line, reason) => {
    expect(readDefaultNote(line)).toEqual({ waits: true, text: reason });
  });

  it.each([
    'wait', 'Wait.', 'none', 'None.', 'N/A', 'hold it', 'Hold off for now', 'do nothing', 'tbd',
    'Wait for your answer.', 'wait until you decide', 'Do nothing until you confirm.', 'leave it open', '', '   ', null, undefined,
  ])('has nothing to add for "%s"', (line) => {
    expect(readDefaultNote(line)).toBeNull();
  });

  it.each([
    'Wait until 18:00, then use the small plan',
    'wait until Friday',
    'Wait. Then I use the small plan.',
    'wait for the next window',
    'use the recommended option above',
    'make no changes',
    'wait until you answer; if nothing by 18:00, use the small plan',
    'wait. At 22:00 PKT I use the small plan.',
    'none, I decide at 22:05 PKT',
    "hold for now, we'll go on at 22:05 PKT",
    'wait, as soon as CI is green I merge',
  ])('keeps the agent\'s own words when they are more than waiting: "%s"', (line) => {
    expect(readDefaultNote(line)).toEqual({ waits: false, text: line });
  });

  it.each([
    'yes', 'use the small plan at 22:05', 'nothing but the header changes', 'Stop the old server and start the new one',
    'hold, and ship the old build instead', 'pause, then restart the worker', 'hold as a draft',
    'Stop, as agreed, the nightly job', 'Hold, as a draft, the release notes', 'Hold: as soon as CI is green, I merge and deploy',
  ])('leaves the proposal "%s" alone', (line) => {
    expect(proposedDefaultAction(line)).toBe(line);
    expect(readDefaultNote(line)).toBeNull();
  });
});

describe('a step that only the person can do', () => {
  it.each([
    'Sign in to the registrar', 'Can you sign in to the registry?', 'You need to sign in to AWS', 'Complete the OAuth consent',
    '**Sign in to AWS**: run `aws sso login` on the laptop', 'Run `gh auth login` or open the link below',
    "Sign in to the registry and let me know when you're done", 'Tell me when you are signed in',
    'Enter the device code ABCD-1234 at https://example.com/device', 'Open the page and enter the code below.',
    'Go to https://example.com/device, then enter the code here: ABCD-1234', 'Enter your password in the window that opened',
    'Set the NPM_TOKEN secret in the repository settings', 'Provide access to the staging database',
    'Give the bot access to the repository', 'Give me write access to the repository', 'Send me an invite to the workspace',
    'Send Dana the link', 'Share the link with Dana', 'Send the email to the client',
  ])('is done or not: "%s"', (ask) => {
    expect(stepAsksForWords(ask)).toBe(false);
  });

  it.each([
    'What is the 6-digit code from your authenticator app?', 'Which account should I sign in with?', 'The code from your phone?',
    'Do you have access to the bank account?', 'Should I send the email to the client?', 'Would you like me to sign in with the shop account?',
    'Send me the verification code', 'Could you send me the code?', 'Send the code to me', 'Sign in and send me the code it shows',
    'Give me the API key for the payments sandbox', 'Give me the access key for the bucket', 'Please provide the API key', 'Provide AWS access keys',
    'Reply with the code', 'I need the OTP from your phone', 'Let me know which account to use', 'Sign in to the registry. Then tell me the account name.',
    'Enter the one-time code here', 'Paste the code from the login page in this thread', 'Open the link, sign in, then paste the code below.',
  ])('ends with words for the agent: "%s"', (ask) => {
    expect(stepAsksForWords(ask)).toBe(true);
  });
});
