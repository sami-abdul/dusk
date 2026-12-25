import { describe, expect, it } from 'vitest';
import {
  agreesToWait, doneAnswerText, doneReplyWord, isPlainQuestion, ownDefault, proposedDefaultAction, readDefaultNote, stepAsksForWords, whatComesThen,
} from '../index.js';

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
    'wait an hour',
    'wait until merged',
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
    'By 31 December: take one letter through the studio, and get me the staff login.',
    'Press Generate at https://ideas.example/draft and tell me whether the ideas are any good.',
    'Sign in to AWS?', 'Log in to the payments portal?', 'Approve the AWS SSO grant?',
    'Have you signed in to GitHub?', 'Signed in to the portal?',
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

describe('an open ask that asks for a task vs a plain question', () => {
  it.each([
    'File the winter grant tonight for 25 December, 09:00 PKT: https://grants.example/apply',
    'Press Generate at https://ideas.example/draft and tell me if the ideas are any good.',
    'Press Generate at https://ideas.example/draft?tab=1 and tell me whether the ideas are any good.',
    'By 31 December: take one letter through the studio, and get me the staff login.',
    'Upload the signed PDF to the portal',
    'Set the NPM_TOKEN secret in the repository settings',
    'Press "Generate" or "Refresh" at https://ideas.example/draft',
    "I'll need you to sign in to AWS.",
    'I will need you to upload the signed PDF to the portal.',
    "I'm going to need you to file the grant request.",
    'I will deploy once you sign in. Sign in to AWS.',
  ])('keeps Done available for "%s"', (ask) => {
    expect(isPlainQuestion(ask)).toBe(false);
  });

  it.each([
    'Who is on call during the window?',
    'Which region should it run in',
    'Which three texts go live? Reply "accept A, B and C", or "no" to any one.',
    'Reply "browser" or "email" for the reviews.',
    'Choose between blue and amber.',
    'Pick the retry count',
    'Pick the maintenance banner wording',
    'Approve the defaults we discussed yesterday.',
    'File the winter grant tonight. Which account should the receipt go to?',
  ])('recognises "%s" as a question or choice without Done', (ask) => {
    expect(isPlainQuestion(ask)).toBe(true);
  });
});

describe('"Done" on whatever names something to do', () => {
  // The ask, and what "Done" tells the agent when it is the only question.
  it.each([
    ['file the request above and reply "filed" here before 09:05 on Tuesday. Pat also has to approve it', 'Done: "filed"'],
    ['file the request above, then reply "approved" here once it\'s active', 'Done: "approved"'],
    ['file the grant request, then reply “approved” here once it shows under Active access', 'Done: "approved"'],
    ['save the bypass on the settings page and say "done".', 'Done.'],
    ['send this to Robin by 18:30.', 'I did it.'],
    ['Send Robin two texts', 'I did it.'],
    ['send Pat the reply. Also revoke the grant if you haven\'t, though it ended at 13:00 anyway.', 'I did it.'],
    ['before 23 December, 12:00: file the request, and send your user ID', 'I did it.'],
    ['merge #12', 'I did it.'],
    ['approve #16.', 'I did it.'],
    ['open the app and send the coach one message', 'I did it.'],
    ['get one approval on #235 from Pat, and check two tasks today', 'I did it.'],
    ['ABC-12, please file the request', 'I did it.'],
    ['by 18:30, send the reply to Robin', 'I did it.'],
    ['Can you send the reply to Robin?', 'I did it.'],
    // Two words to choose from are the person's own to say.
    ['merge #12, then reply "merged" or "not yet"', 'I did it.'],
  ])('stands on "%s"', (ask, says) => {
    expect(isPlainQuestion(ask)).toBe(false);
    expect(doneAnswerText(ask, '')).toBe(says);
    // One of several says nothing of the others.
    expect(doneAnswerText(ask, '1. ')).toBe(says === 'I did it.' ? '1. Done.' : `1. ${says}`);
  });

  it.each([
    'ABC-12, name a login for the benchmark',
    'OK to merge #12?',
    'Which of the two wordings do you want?',
    'who creates the test accounts, you or Pat.',
    'reply "merge 254" by 09:00 tomorrow',
    'reply "full pace" or "ceiling 60" with any number',
    'choose option 1, 2 or 3 and make it yourself or tell me to',
    'by 18:30, tell me which of the two you want',
    'Can you tell me the account?',
    'Unless you object within 2 hours, I will archive them to cold storage and delete the local copies automatically.',
    'I will rotate the staging API keys in 30 minutes unless you object first.',
    "I'll keep three retries at 13:00 unless you say otherwise.",
    'In 30 minutes, I will rotate the staging API keys unless you object.',
    'Within 2 hours, I will archive them and delete the local copies unless you object.',
    "Found 14 stale logs. I'll merge unless you object.",
    "Found 14 logs. I'll go if no one minds.",
    "Found 14 logs. I'll go if nobody stops me.",
    "Found 14 logs. I'll go if there are no objections.",
    "Found 14 logs. I'll go if you don't mind.",
    "Found 14 logs. I'll go if you don't tell me not to.",
  ])('does not stand on "%s"', (ask) => {
    expect(isPlainQuestion(ask)).toBe(true);
  });

  it('knows the one word that the agent asked for', () => {
    expect(doneReplyWord('file it and reply with "filed today" here')).toBe('filed today');
    expect(['send this to Robin', 'reply "a" or "b"', 'say "one", then say "two"', 'press "Generate" at https://ideas.example/draft'].map(doneReplyWord))
      .toEqual([null, null, null, null]);
  });

  it('leaves a sign-in that ends with a code or a key to an answer in words', () => {
    expect(stepAsksForWords('file the grant request, then reply "approved" here once it shows under Active access')).toBe(false);
    expect(stepAsksForWords('save the bypass on the settings page and say "done".')).toBe(false);
    expect(stepAsksForWords('Sign in to the registry, reply "in" here and send me the code it shows')).toBe(true);
    expect(stepAsksForWords('before 23 December, 12:00: file the request, and send your user ID')).toBe(true);
  });
});

describe('a default that names no step, which a person can agree with', () => {
  const read = (line: string) => ownDefault({ hasDefault: false, defaultAction: '', defaultNote: line });

  it.each([
    'wait', 'hold it', 'do nothing', 'no change', 'Make no changes.', 'take no action, the old rule stays', 'leave it open',
    'wait, because a sent message cannot be taken back', 'none, I wait for you', 'none, I will wait for your answer', 'none, main is red',
    'none. I will not send anything without you.', 'none, I hold the merge until you answer', 'wait, because only you can sign in',
    'None (nothing is published until you say so).', 'none, merge is blocked by a red test', 'wait, I send nothing without your word',
    'wait, because the prices and the deletion are final', 'wait because the bank needs two people',
    'No action needed.', 'I will take no action.', 'No further action required, main is red', "I'll hold", 'wait for your yes or no',
    'none, I asked Dana and she said no', 'wait, because once I send it, it cannot be taken back', 'none, I keep the old price until you decide',
    'wait, because the job sends the mail to 40 people', "none, I'm waiting for the bank", 'wait, when I merge it, it deploys at once',
    'wait until approved', 'wait, please sign in yourself', 'leave the question open', 'do not make any changes', 'wait for the login',
    'no change to the price', 'wait for your decision on the price', 'none, to be safe', 'none, as agreed', 'none, up to you',
    'none, approval needed', 'none for now', 'none, blocked by a red test', 'none, already merged', "none, Dana's answer is missing",
    'none, PR #12 is open', 'none, tests fail on main', 'none, since Monday main is red', 'none, leave it as it is', 'none (see above)',
  ])('rests with "%s"', (line) => expect(read(line)).toEqual({ text: line, rests: true }));

  it.each([
    'wait until 18:00, then I use the small plan', 'wait until Friday', 'no change until Monday', 'use the defaults above',
    'wait because the build is running, then I send the email to Dana', 'none. Delete the old branch on Friday',
    'wait for your reply and delete the old backups', 'none, I merge it tonight', 'none, the agent deletes the old branch',
    'none, the old branch goes on Friday', 'wait for you to sign in, then read the numbers', 'none, we deploy it with the next release',
    'wait, because main is red. Otherwise I merge it.', 'none - send the reply to Dana on Monday', 'none, I wait until 18:00 and use the small plan',
    'wait because main is red, and I run the migration at 18:00', 'wait for your reply and give Dana access', 'wait for your reply and hand it to Dana',
    'none, the job deletes the backups in an hour', "none, we're merging it", 'none, I keep sending the reminders', 'none, I stop the old server',
    'wait an hour', 'wait until morning', 'wait until merged', 'no action until Monday', 'wait for the build',
    // Without "I", and with a verb that no list has.
    'none, will send the reply to Dana once main is green', 'none, going with the small plan', 'none; will monitor', 'none. Decline the invitation',
    'wait, discard the old branch', 'wait because main is red, and decline the invitation', 'none, decline the text Dana has sent',
    'none, let Dana do it', 'none, leave a note for Dana', 'none, or the small plan', 'none, proceed with the small plan',
    'none, nothing is published until main is green', 'none, the reply goes out once main is green', 'none, the reply will be sent',
    // A line that was cut can go on with a step.
    'wait, because the old prices stay in search results for…',
  ])('does more than rest with "%s"', (line) => expect(read(line)).toEqual({ text: line, rests: false }));

  it.each([
    'none', 'None.', 'NONE!', 'nothing', 'Nothing.',
    'n/a', 'N/A.', 'tbd', 'no default', 'undecided', 'to be decided', '', '  ',
    'no default, because a sent message cannot be taken back', 'No default: I use the small plan at 18:00',
  ])('is not there with "%s"', (line) => expect(read(line)).toBeNull());

  it('is not one when the default is a step', () => {
    expect(ownDefault({ hasDefault: true, defaultAction: 'use the small plan', defaultNote: null })).toBeNull();
    expect(ownDefault({ hasDefault: true, defaultAction: 'wait', defaultNote: null })).toEqual({ text: 'wait', rests: true });
  });

  it('reads as one sentence for the agent', () => {
    expect(agreesToWait('wait.', 2)).toBe('Item 2: your default is fine: wait. Leave it so and ask again only when something changes.');
    expect(agreesToWait('none, main is red', null)).toBe('Your default is fine: none, main is red. Leave it so and ask again only when something changes.');
  });
});

describe('what comes after a step of the person', () => {
  it.each<[string, string[]]>([
    ['Read the page and tell me. Then I publish it, and you are done.', ['I publish it, and you are done.']],
    ['Sign in so I can deploy it.', ['I deploy it.']],
    ['Open the shop for me to deploy it.\nThat lets us send the letter.', ['I deploy it.', 'I send the letter.']],
    ['Read the page. After that all customers get it.', ['all customers get it.']],
    ['Press Publish in the shop, then tell me.', []],
    ['I need you to sign in. I cannot do that for you, and I asked Dana when I can start.', []],
  ])('is found in "%s"', (text, then) => expect(whatComesThen(text)).toEqual(then));
});
