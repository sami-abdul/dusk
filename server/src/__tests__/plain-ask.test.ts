import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readPlainAsk } from '../collectors/plain-ask.js';
import { ASKS, OFFERS, REPORTS } from './fixtures/plain-messages.js';

/** What the rule makes of a message: the agent waits, it offers more, or nothing. */
const read = (text: string) => {
  const found = readPlainAsk(text);
  return found ? (found.offer ? 'offer' : 'ask') : 'none';
};
const not = (kind: string, texts: readonly string[]) => texts.filter((text) => read(text) !== kind).map((text) => `${read(text)}: ${text}`);

describe('What an agent asks in plain words', () => {
  it('is found in every way of asking, with and without a question mark', () => {
    expect(not('ask', ASKS.map(([text]) => text))).toEqual([]);
  });

  it('heads the card with the words that ask', () => {
    expect(ASKS.filter(([text, card]) => card && !readPlainAsk(text)?.ask.includes(card)).map(([, card]) => card)).toEqual([]);
  });

  it('names what a list asks for, so that the card can be understood without its message', () => {
    expect(readPlainAsk('To finish the invoice I need:\n\n- the VAT number\n- the address of the client')?.ask)
      .toBe('To finish the invoice I need: the VAT number, the address of the client');
    expect(readPlainAsk('I have a few questions before I start:\n\n1. Is the old shop still open?\n2. **Currency:** euro or dollar. Both work.')?.ask)
      .toBe('Is the old shop still open? Currency: euro or dollar.');
  });

  it('says with a short question what the choices above it are about, and leaves out the choices', () => {
    for (const choices of ['1. `prices`\n2. `price_list`', '- Keep the old name.\n- Use the new name.']) {
      expect(readPlainAsk(`I can rename the table in two ways:\n\n${choices}\n\nWhich one do you want?`)?.ask)
        .toBe('I can rename the table in two ways. Which one do you want?');
    }
    expect(readPlainAsk('- prices\n- price_list\n\nWhich one do you want?')?.ask).toBe('Which one do you want?');
  });

  it('is only an offer once the work is done', () => {
    expect(not('offer', OFFERS)).toEqual([]);
  });

  // Only such an ask counts when the agent went on after it in the same run, or was cut short.
  it('is surely for the person when it speaks to them, and may be the agent\'s own when it does not', () => {
    const sure = (texts: string[]) => texts.map((text) => [text, readPlainAsk(text)?.sure ?? null]);
    const forPerson = ['Monday or Tuesday? Tell me which day you want.', 'Should I publish it now, or wait until Monday?', 'Which one do you prefer?\n\n- blue\n- green',
      'Tell me which date is right and I\'ll send the mail.', 'To go on, I need the VAT number from you.', 'Soll ich weitermachen, oder willst du es erst ansehen?'];
    expect(sure(forPerson)).toEqual(forPerson.map((text) => [text, true]));
    const itsOwn = ['I need the log first.', 'Is the build through?', 'The tests take long. How far are they?', 'Should I look at the log first? Let me see.'];
    expect(sure(itsOwn).filter(([, found]) => found === true)).toEqual([]);
  });

  it('is nothing when the message only tells what somebody else asked', () => {
    expect(not('none', ['The customer wrote: Can you send the invoice again? I sent it.', 'Dana asked in the ticket: Could you make the logo larger? It is larger now.',
      'On the form a visitor commented: Do you ship to Norway?', 'The customer wrote:\n\nCan you send the invoice again? I need it today.\n\nI sent it.',
      'Dana asked two things in the ticket:\n\n1. Could the logo be larger?\n2. Which font is that?\n\nBoth are answered there.'])).toEqual([]);
    expect(['I asked you above: Should the page go online today?', 'I asked you above:\n\nShould the page go online today?',
      'The customer wrote:\n\nCan you send the invoice again?\n\nShould I send it?'].map(read)).toEqual(['ask', 'ask', 'ask']);
  });

  it('is nothing in a report, however much that reads like a question', () => {
    expect(not('none', REPORTS)).toEqual([]);
  });

  // What is right for one sentence has to be right for its neighbours too.
  it('is told apart in whole families of sentences', () => {
    const all = (...parts: string[][]) => parts.reduce((said, words) => said.flatMap((one) => words.map((word) => one + word)), ['I renamed the table. ']);
    expect(not('none', [
      ...all(['No action', 'No further input', 'No change to the API'], [' is needed', ' needed', ' required'], ['', ' from you'],
        ['.', ', the job runs by itself.', ' but keep an eye on the logs.', ' because the job runs by itself.']),
      ...all(['Nothing', 'None of this', 'None of the two changes', 'Neither change'], [' needs your approval', ' needs a decision from you'], ['.', ', so I went ahead.']),
      ...all(["I don't", 'I no longer', "I don't think I"], [' need anything', ' need anything else', ' need your approval'], ['', ' for this'],
        ['.', ' any more.', ' but keep an eye on the logs.']),
    ])).toEqual([]);
    expect(not('ask', [
      ...all(["I don't need anything", "I don't need anything else", 'I need nothing else'], [' from you'],
        [' except the API key.', ' other than the VAT number.', ' apart from your OK.', ', just the VAT number.', ' but the API key.']),
      ...all(['Nothing is merged', "I couldn't finish it", 'None of the pages is live', 'I did not touch the data'],
        [' and I need your OK first.', ', but I need the password from you.', ' because I need your decision on the price.', ', so I need your approval.', ': I need the address from you.']),
      ...all(['It is not deleted. '], ['Should I delete it?', 'Do you want me to go ahead?', 'Which of the two do you want?', 'What should I do with it?', 'Can I drop it?'],
        [' It is still used by the nightly job.', ' There are two of them.', ' No rush.', ' No one uses it.', ' Yes or no is enough.', ' It was added last week.']),
    ])).toEqual([]);
  });

  // How Claude and Codex ended made-up tasks when nothing told them how to end a message. Kept as they came.
  it('is told apart in the real last messages of agents', () => {
    const endings = JSON.parse(readFileSync(new URL('./fixtures/plain-endings.json', import.meta.url), 'utf8')) as
      { id: string; is: 'ask' | 'offer' | 'none'; text: string }[];
    const ids = (is: string, ...wrong: string[]) => endings.filter((e) => e.is === is && wrong.includes(read(e.text))).map((e) => e.id);
    expect(ids('ask', 'offer', 'none')).toEqual([]);
    expect(ids('none', 'offer', 'ask')).toEqual([]);
    // A quiet card or none is right for an offer. Only one that alerts is not.
    expect(ids('offer', 'ask')).toEqual([]);
  });

  it('fits the first lines of a card and an alert, with the question itself in front of long reasons', () => {
    const reason = 'The two files disagree about the price of the large box, and the notes from last week do not say which one is newer. ';
    expect(readPlainAsk(`${reason}Which one is right?`)?.ask).toBe('Which one is right?');
    expect(readPlainAsk(`Nothing is changed yet. ${'Should I keep the very long list of names that I found in the old folder '.repeat(8)}?`)!.ask.length)
      .toBeLessThanOrEqual(280);
  });

  it.each([
    ['one long line', 'a'.repeat(400_000) + ' Should I go on?'],
    ['many short lines', 'I moved the file and then the next one.\n'.repeat(20_000) + '\nShould I go on?'],
    ['a list of many items', '- one more file\n'.repeat(16_000) + '\nShould I go on?'],
    ['backticks that never end', '`'.repeat(60_000) + '\n\nShould I go on?'],
    ['open brackets and quotes', '["(“'.repeat(40_000) + '\n\nShould I go on?'],
    ['open brackets in the paragraph that asks', `${'['.repeat(2_000)}\n`.repeat(50) + 'Should I go on?'],
    ['many short lists of what it needs', 'To go on I need:\n- a name\n\n'.repeat(8_000) + 'Should I go on?'],
  ])('is read in a moment from %s', (_, text) => {
    const start = performance.now();
    readPlainAsk(text);
    expect(performance.now() - start).toBeLessThan(2_000);
  });

  it('is found at the end of a message without a single line break, however long', () => {
    const told = 'I moved the old file to the archive and then went on with the next one. ';
    expect([10, 100, 1_000].map((times) => readPlainAsk(told.repeat(times) + 'Should I go on?')?.ask.endsWith('Should I go on?'))).toEqual([true, true, true]);
  });
});
