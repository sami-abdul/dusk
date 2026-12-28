import { describe, expect, it } from 'vitest';
import { ownDefault, waitsForTheirWord } from '../decision-policy.js';
import { asLabel, wordsToSay } from '../words-to-say.js';

const words = (ask: string) => wordsToSay(ask).map(({ says }) => says);

describe('a word in quotation marks that an ask wants to hear', () => {
  it.each<[string, string[]]>([
    ['Say "fix it" to have the repair built: the page loads twice as fast then.', ['fix it']],
    ['Say "go" to start the trial with the new shelf.', ['go']],
    ['Reply "go" and I begin with the pages.', ['go']],
    ['Reply with "ship it" or "hold it".', ['ship it', 'hold it']],
    ['say "a" or "b"', ['a', 'b']],
    ['Say “red”, “blue” or “green”.', ['red', 'blue', 'green']],
    ['The repair is ready to build. Just say "fix it".', ['fix it']],
    ['Reply "browser" or "email" for the reviews.', ['browser', 'email']],
    ['Tell me "yes" if the small one is enough.', ['yes']],
    ['Say "go" when you want it to start.', ['go']],
    ['Answer "yes" or "no" here.', ['yes', 'no']],
    ['Say "go" when you are ready.', ['go']],
    ['Reply "go" when ready.', ['go']],
    ['Say "go" when you\u2019d like it to start.', ['go']],
  ])('is an answer: %s', (ask, says) => {
    expect(words(ask)).toEqual(says);
  });

  it.each([
    'The button "Send" is broken, say when I may look at it',
    'He said "go on" yesterday. Which of the two do you want?',
    'Reply with the text "See you at ten" to Robin',
    'Reply "See you at ten" to Robin',
    'Say "thank you" to the client',
    'Read the page "How we pay" and say what is missing',
    'Answer "Opening hours" first, then the rest',
    'The label should say "Open".',
    'Do not say "go" before the backup is done.',
    'The sign says "Closed", which day does it change?',
    'Dana asked: say "fix it" when you are there',
    // It is the word for a step of the person, and "Done" says it.
    'Sign in to the registry, then say "ready".',
    'Say "ready" once you are signed in to the registry.', 'Reply "done" when it is paid.', 'Say "done" when you are ready with the sign-in.',
    // One of the choices is no word to say, so the other would look like all of them.
    'Say "a" or tell me which other "colour" you like',
    'Say "a", "b", "c", "d" or "e".',
    'Say "not now" to leave it.',
    'Which colour do you want?',
  ])('is no answer: %s', (ask) => {
    expect(words(ask)).toEqual([]);
  });

  it('has the name of a button, the words behind it and what the agent marks', () => {
    expect(wordsToSay('Say "fix it" (recommended) to have the repair built, or "leave it".')).toEqual([
      { label: 'Fix it', says: 'fix it', does: 'to have the repair built', recommended: true },
      { label: 'Leave it', says: 'leave it', does: '.' },
    ]);
    expect(wordsToSay('Say "fix it" to have the repair built, and say "leave it" to drop the idea.').map(({ does }) => does)).toEqual(['to have the repair built', 'to drop the idea.']);
    expect(wordsToSay('Say "red" (recommended) or "blue" (recommended).').some(({ recommended }) => recommended)).toBe(false);
    expect(['yes', 'iPhone', 'npm-safe', 'Blue one'].map(asLabel)).toEqual(['Yes', 'iPhone', 'npm-safe', 'Blue one']);
  });

  it('is a yes where the ask is to approve what the agent recommends', () => {
    expect(wordsToSay('Approve the recommendation or override it.')).toEqual([{ label: 'Yes', says: 'Yes, as you recommend.', does: '', recommended: true }]);
    expect(words('The sign is ready. Please accept my recommendation.')).toEqual(['Yes, as you recommend.']);
    for (const ask of [
      'Should we follow the recommendation of the auditor?', 'Did the vendor accept the recommendation?', 'The vendor wants us to accept the recommendation, I would not. What do you want?',
      'Shall I take the recommendation out of the page?', 'Approve my recommendation for the shop or the one for the office?', 'Approve the recommendation of the auditor.', 'Approve the recommendation?', 'They approve the recommendation.',
    ]) expect(words(ask)).toEqual([]);
    expect([words('Do not approve the recommendation before Monday.'), words('Approve the invoice.')]).toEqual([[], []]);
  });
});

describe('a default that leaves all as it is until the person says something', () => {
  it.each([
    'Keep due today until you decide.', 'Keep it due today until you decide', 'The page stays as it is until you decide.', 'It is not built until you say so.',
    'Neither is built until you say so.', 'Nothing is sent without your yes.', 'Leave both as they are until you answer.', 'No text goes out before you say so.',
    'I will not merge it until you say so.', 'The new page is not published before you decide.', 'Do not send it without your yes.', "It won't be built until you say so.",
    'Not merged until you decide.', 'No deploy without your yes.', 'Main is not touched until you say so.', 'Both pages are not published until you say so.', 'PR 12 is not merged until you say so.',
    'I cannot start without your yes.', "I'm not merging it until you say so.", 'No text is sent unless you say so.', 'Nothing happens until you answer.', 'Nothing goes out without your word.', 'Keep everything as it is until you decide.',
  ])('only waits: %s', (line) => {
    expect(waitsForTheirWord(line)).toBe(true);
    expect(ownDefault({ hasDefault: true, defaultAction: line, defaultNote: null })).toEqual({ text: line, rests: true });
  });

  it.each([
    'Keep the small plan', 'Keep it until Friday, then delete it.', 'Keep sending the texts until you decide.', 'I keep it until 18:00 and then I send it.',
    'The old page is deleted until you say so.', 'I stop nothing until you say so and pay the bill.', 'Keep it until you decide, or until 18:00.',
    'Merge with no review unless you object.', 'Delete the branches not in use unless you object.', 'I delete what is not in use unless you object.',
    'The pages that are not in use get deleted unless you object.', 'It is not kept and the copies go too until you say so.', 'Publish it without you',
    'Do not stop the machine until you say so.', 'Use the winter one',
    'No review is needed so the branch gets merged unless you object.', 'No review is needed unless you object.', 'No review unless you object.', 'No review is needed - the branch gets merged unless you object.',
    'Keep on paying for the ads until you decide', 'Keep on sending the texts until you decide', 'Keep the ads running until you decide', 'Nothing more is asked before your files are deleted',
    'No further question is asked before your page goes live', 'Nothing blocks the release unless you object', 'Publishing is not blocked unless you object', 'Keep it until your files are deleted', 'The plan is not cancelled until you say so.',
    'Say it is not ready unless you object.', 'Tell Robin main is not ready unless you object.', 'Not only merged until you say so.', 'Keep it open so the texts go out until you decide.', 'I publish it unless you say no.', '', null,
  ])('does something, or nobody can tell: %s', (line) => {
    expect(waitsForTheirWord(line)).toBe(false);
  });
});
