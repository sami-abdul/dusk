import type { AskItem } from '@dusk/shared';
import { askedWords } from '@dusk/shared/decisions';
import { formatReplyContextSummary } from '@dusk/shared/reply-context';
import { describe, expect, it } from 'vitest';
import type { OpenAsk } from '../answers/reader.js';
import { theirAsk, type AskedAt } from '../collectors/t3.js';

const hour = (at: number) => `2026-12-20T${at}:00:00.000Z`;
const asked = (id: string, at: number, ...items: string[]): AskedAt => ({
  at: Date.parse(hour(at)),
  ask: {
    threadId: 'th-1', askMessageId: id, askCreatedAt: hour(at), kind: 'decision', summary: items[0], body: '', recommendedDefault: null, workspace: 'work',
    items: items.map((ask) => ({ ask, defaultAction: '', hasDefault: false, reversible: true, deadlinePkt: null })),
  } as OpenAsk,
});
/** What a message counts for in each ask: `it`, another one by its name, or `none`. `kept`: what it moves may be of that one. */
const meant = (text: string, asks: AskedAt[], sentFor?: string) => Object.fromEntries(asks.map((own) => {
  const words = theirAsk({ messageId: 'words', text, at: hour(12) }, own, asks.filter((one) => one !== own), sentFor);
  const count = words.isForIt ? 'it' : (words.after ?? words.to)?.askMessageId ?? (words.isElsewhere ? 'none' : 'any');
  return [own.ask.askMessageId, count + (words.isMaybe ? ', kept' : '')];
}));
const quoting = (line: string, words: string) => `[Re: ${line}]\n\n${words}`;

const [BANK, LEASE, BAND, COLOUR, HALL] = ['Call the bank', 'Sign the lease', 'Write to the band', 'Pick a colour', 'Cancel the hall'];
const OLDER = asked('older', 10, BANK, LEASE, BAND);
const newer = (...items: string[]) => asked('newer', 11, ...items);
/** Pressed, typed with a number, typed without one, and moved to another day. */
const WORDS = ['1. Done.', '2. Done.\n3. Done.', 'Yes, both are done.', '2. Move to Tuesday next week.'];

describe('The line above an answer from another computer', () => {
  it.each(WORDS)('names the only ask that has it, whatever the words under it say: %j', (words) => {
    for (const line of [BANK, LEASE, BAND]) {
      expect(meant(quoting(line, words), [OLDER, newer(COLOUR, HALL)])).toEqual({ older: 'it', newer: 'older' });
    }
    // The other way round, and an ask of which only another item is the same.
    expect(meant(quoting(COLOUR, words), [OLDER, newer(LEASE, COLOUR)])).toEqual({ older: 'newer', newer: 'it' });
    expect(meant(quoting(BANK, words), [OLDER, newer(LEASE, COLOUR)])).toEqual({ older: 'it', newer: 'older' });
  });

  it.each(WORDS)('names none of two asks that both have it and differ, and what may move stays in both: %j', (words) => {
    const none = words.includes('Move') ? 'none, kept' : 'none';
    for (const [line, items] of [
      [BANK, [BANK, COLOUR]], [BANK, [COLOUR, BANK]], [BANK, [BANK, LEASE]], [LEASE, [LEASE, COLOUR]], [LEASE, [COLOUR, LEASE]], [BAND, [LEASE, BAND]],
    ] as const) {
      expect(meant(quoting(line, words), [OLDER, newer(...items)])).toEqual({ older: none, newer: none });
      expect(meant(quoting(line, words), [OLDER, newer(...items), asked('other', 11, HALL)])).toEqual({ older: none, newer: none, other: 'none' });
    }
  });

  it('means the latest when the agent asked the same once more', () => {
    for (const words of WORDS) {
      expect(meant(quoting(BANK, words), [OLDER, newer(BANK, LEASE, BAND), asked('other', 11, HALL)])).toEqual({ older: 'it', newer: 'it', other: 'newer' });
    }
  });

  it('is an item word for word, and not one that only begins like it', () => {
    const [short, long] = ['Approve the grant', 'Approve the grant for production'];
    const asks = [asked('older', 10, short, BAND), newer(long, COLOUR)];
    for (const words of WORDS) {
      expect(meant(quoting(short, words), asks)).toEqual({ older: 'it', newer: 'older' });
      expect(meant(quoting(long, words), asks)).toEqual({ older: 'newer', newer: 'it' });
      // The older one is not known here. What the words move may be of the other one all the same.
      expect(meant(quoting(short, words), asks.slice(1))).toEqual({ newer: words.includes('Move') ? 'none, kept' : 'none' });
    }
  });

  it.each([
    ['whose middle it leaves out', (what: string) => `Look through the ${what} list of the guests, with their seats and their meals and all that they wrote to us since the summer, and say who sits at the ${what} table`],
    ['whose end it leaves out', (what: string) => `Compare the ${what} key: ${what.repeat(30)}`],
    ['with a link that it tells from another one', (what: string) => `Read the [report](https://files.example.com/${what}/summer/report.pdf)`],
  ])('is an item too %s', (_which, asks) => {
    const [first, second] = [asks('first'), asks('second')];
    const both = [asked('older', 10, BANK, first), newer(COLOUR, second)];
    for (const [item, older, newest] of [[first, 'it', 'older'], [second, 'newer', 'it']] as const) {
      const quote = formatReplyContextSummary(item, [first, second]);
      expect(quote).not.toBe(item);
      expect(meant(quoting(quote, '2. Done.'), both)).toEqual({ older, newer: newest });
    }
    expect(meant(quoting(formatReplyContextSummary(first, [first, second]), '2. Done.'), both.slice(1))).toEqual({ newer: 'none' });
  });

  it('is an item that a plan read, in the words of the agent and not in the sentence of the plan', () => {
    const quote = 'Tell me "browser" or "email" for the reviews, and whether customers may see the new page before the release goes out.';
    const { at, ask } = newer('Where should the reviews go?', COLOUR);
    const read: AskedAt = { at, ask: { ...ask, items: ask.items.map((item, index) => (index ? item : { ...item, reading: { quote } as AskItem })) } };
    const line = formatReplyContextSummary(askedWords(read.ask.items[0]));
    expect(line).toMatch(/^Tell me 'browser' or 'email' for the reviews, .*\.\.\.$/);
    for (const words of WORDS) expect(meant(quoting(line, words), [OLDER, read])).toEqual({ older: 'newer', newer: 'it' });
  });

  it('counts for no ask that is known when none has it', () => {
    for (const words of WORDS) expect(meant(quoting('Water the plants', words), [OLDER, newer(COLOUR, BANK)])).toEqual({ older: 'none', newer: 'none' });
  });

  it('gives a later ask the only one that has it, and no other', () => {
    const early = (words: string, ...others: AskedAt[]) => theirAsk({ messageId: 'words', text: words, at: hour(12) }, asked('later', 13, BANK, COLOUR), others);
    expect(early('1. Done.', OLDER).to).toBe(OLDER.ask);
    expect(early(quoting(LEASE, '2. Done.'), OLDER, newer(COLOUR, HALL)).to).toBe(OLDER.ask);
    for (const line of ['Water the plants', LEASE]) {
      expect(early(quoting(line, '1. Done.'), OLDER, newer(LEASE, COLOUR))).toEqual({ messageId: 'words', text: quoting(line, '1. Done.'), at: hour(12) });
    }
  });

  it('says nothing of an answer that went out from a card here', () => {
    const asks = [OLDER, newer(BANK, COLOUR)];
    expect(meant(quoting(BANK, '1. Done.'), asks, 'older')).toEqual({ older: 'it', newer: 'older' });
    expect(meant(quoting(BANK, '1. Done.'), asks, 'newer')).toEqual({ older: 'newer', newer: 'it' });
    expect(meant(quoting(BANK, '1. Done.'), asks, 'gone')).toEqual({ older: 'none', newer: 'none' });
  });
});
