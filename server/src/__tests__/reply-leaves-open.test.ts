import { describe, expect, it } from 'vitest';
import { isAuthFollowUp, isExplicitAuthCompletion, isGeneralFollowUp } from '../collectors/t3.js';

/** The page sends a reply as it is. Only the server tells from its words whether the card still waits. */
describe('whether a reply leaves its card open', () => {
  it.each([
    'Please clarify step 2 without approval.',
    'Can you double check?',
    'Hold on this one',
    'Quick question. Which font comes next?',
    'Hi. Can you explain both options?',
    'Read only. Which option is faster?',
    'Thanks. What is the status?',
    'Sorry. What were the options again?',
    'Not sure. What do you recommend?',
    'Need more info. What are the risks?',
    'Before I decide. What are the options?',
    'Wait. What are the risks?',
    'Read-only question. What are the risks?',
    'Too slow. Any other options?',
    'Too complex. Why do we need this tier?',
    'Not ideal. What else can we use?',
    'Seems fragile. Can we simplify it?',
    "Don't send it. I will review it tomorrow.",
    'Hold off on sending it. I will review it tomorrow.',
    'Send me the options first.',
    'Status update please.',
    'Progress update.',
    'Update me on this.',
    'Not yet, we can revisit next week.',
    'Blue for now, let me think.',
    'Blue for now. Actually, hold.',
    'Blue for now, actually hold.',
    'Go with staging, never mind, wait for me.',
    'Merge it, actually hold on, the deploy is broken.',
    'Ship it, actually not yet, let me look at it first.',
    "Go ahead, on second thought, please don't. We hold it until Friday.",
    'Go with staging, actually no, wait for me.',
    'Ship it, actually I want to wait until Friday.',
    'Go with A. The numbers look good. Actually, hold on.',
    'Go with A but actually hold off on the email.',
    'Hold on. Actually, the deploy is broken.',
    'Please explain why we need this tier.',
    'Explain why.',
    'I need time to decide.',
    'I need to think.',
    'No preference yet.',
    'No verdict yet.',
    'More info, please.',
    'Details, please.',
    'I have a question.',
    'Tell me more.',
    'Walk me through it.',
    'Show me the diff.',
    'Please check the logs.',
    'Please send me the file.',
    'I need a new link.',
    'Before approving, check the logs.',
    'Status check.',
    'Send a status report.',
    'Tell me what is left.',
  ])('waits on after "%s"', (reply) => {
    expect(isGeneralFollowUp(reply)).toBe(true);
  });

  it.each([
    'Looks good, proceed.',
    'Proceed now.',
    'Go with read-only.',
    'Go with Canary',
    'Go with Tonight.',
    'Postgres. When can we start the migration?',
    'Use the read-only role. Which permission tier next?',
    'Read-only role.',
    'Include more details in the summary.',
    'Yes. When does it deploy?',
    'Go ahead. I will check it tomorrow.',
    "Proceed. I'll review it later.",
    'We went with Option B. Give me a progress update.',
    'Picked staging. Give me an ETA.',
    'Selected Redis. Please summarize what you have done so far.',
    'Decided on Blue. Please give me an update.',
    'Not sure, actually go with option B.',
    'Not sure. Actually, go with option B.',
    'Hold on, actually go ahead and deploy it.',
    'Not yet, actually do it now.',
    'Hold off, never mind, ship it.',
    'Ship it, never mind waiting for the tests.',
    'Go ahead, actually no need to wait for me.',
    "Go ahead, actually don't wait for me.",
    'Go with option B, never mind, no need to wait for the review.',
    'Use Postgres, actually pause the old job first.',
    'Go ahead. Actually, no need to wait for me.',
    'Ship it. Never mind waiting for the tests.',
    'Not sure. Actually, the second one.',
    'Not yet. Actually, start the release.',
    "Go ahead. I'll check it tomorrow. Actually, Dana will.",
    'The second one, no need to wait.',
    "Blue. Don't wait for me.",
    'Please send it to the client.',
    'Explain the change in the release notes.',
    'Add a question to the form.',
    'Question 2: blue.',
    'Put the new link in the footer.',
    'Add a status check to the workflow.',
    'We need time zones in the export.',
    'Go with B. Please send me the link.',
    'No preference.',
  ])('closes with "%s"', (reply) => {
    expect(isGeneralFollowUp(reply)).toBe(false);
  });

  const signedIn = (reply: string) => !isAuthFollowUp(reply) && isExplicitAuthCompletion(reply);

  it.each([
    'Not done. I will do this later',
    'The email was approved but I still cannot log in',
    'I signed in to the wrong account.',
    'I will tell you when it is done.',
    "The button says 'approved' but the page is blank.",
    'You said I signed in. The page still wants a password.',
  ])('waits on for a sign-in after "%s"', (reply) => {
    expect(signedIn(reply)).toBe(false);
  });

  it('takes a sign-in as done when the reply says so', () => {
    expect(signedIn('Signed in again, carry on.')).toBe(true);
  });
});
