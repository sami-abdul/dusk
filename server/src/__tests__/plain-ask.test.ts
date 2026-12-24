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

  it('is only an offer once the work is done', () => {
    expect(not('offer', OFFERS)).toEqual([]);
  });

  it('is nothing in a report, however much that reads like a question', () => {
    expect(not('none', REPORTS)).toEqual([]);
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
  ])('is read in a moment from %s', (_, text) => {
    const start = performance.now();
    readPlainAsk(text);
    expect(performance.now() - start).toBeLessThan(2_000);
  });
});
