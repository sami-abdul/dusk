import type { AskItem } from '@dusk/shared';
import { askedWords, quotedAsk } from '@dusk/shared/decisions';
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
const meant = (text: string, asks: AskedAt[], sentFor?: string | null) => Object.fromEntries(asks.map((own) => {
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
const kept = (words: string) => (words.includes('Move') ? 'none, kept' : 'none');

describe('An answer that says from which card it came', () => {
  it.each(WORDS)('is for the ask of that card alone, whatever the line above it says and whatever others ask: %j', (words) => {
    for (const line of [BANK, LEASE, COLOUR, 'Reply requested']) {
      for (const items of [[BANK, COLOUR], [COLOUR, LEASE], [BANK, LEASE], [LEASE, BANK, BAND], [BANK, LEASE, BAND, HALL]]) {
        expect(meant(quoting(line, words), [OLDER, newer(...items)], 'older')).toEqual({ older: 'it', newer: 'older' });
        expect(meant(quoting(line, words), [OLDER, newer(...items)], 'newer')).toEqual({ older: 'newer', newer: 'it' });
      }
    }
    // Without a line it is the same, also for one that the agent has asked something after.
    expect(meant(words, [OLDER, newer(COLOUR)], 'older')).toEqual({ older: 'it', newer: 'older' });
  });

  it('is for the same ask once more too, as long as that has the same under each number', () => {
    for (const words of WORDS) {
      expect(meant(quoting(BANK, words), [OLDER, newer(BANK, LEASE, BAND)], 'older')).toEqual({ older: 'it', newer: 'it' });
      const renumbered = newer(BANK, LEASE, BAND);
      renumbered.ask.items = renumbered.ask.items.map((item, i) => ({ ...item, itemNumber: i + 2 }));
      expect(meant(quoting(BANK, words), [OLDER, renumbered], 'older')).toEqual({ older: 'it', newer: 'older' });
    }
  });

  it('is for none when its ask is not known here, and what may move stays', () => {
    for (const words of WORDS) {
      const asks = [OLDER, newer(COLOUR, HALL)];
      expect(meant(quoting(BANK, words), asks, null)).toEqual({ older: kept(words), newer: 'none' });
      expect(meant(quoting('Water the plants', words), asks, null)).toEqual({ older: 'none', newer: 'none' });
      // Without a line above it nobody can tell what it moves.
      expect(meant(words, asks, null)).toEqual({ older: kept(words), newer: kept(words) });
      // It went out from a card here, so it is known to be for none of these.
      expect(meant(quoting(BANK, words), asks, 'gone')).toEqual({ older: 'none', newer: 'none' });
    }
  });
});

describe('A line above an answer that does not say from which card it came', () => {
  it.each(WORDS)('names no ask, also not the only one here that has it, and what may move stays: %j', (words) => {
    const asks = [OLDER, newer(COLOUR, LEASE)];
    expect(meant(quoting(BANK, words), asks)).toEqual({ older: kept(words), newer: 'none' });
    expect(meant(quoting(LEASE, words), asks)).toEqual({ older: kept(words), newer: kept(words) });
    expect(meant(quoting(COLOUR, words), asks)).toEqual({ older: 'none', newer: kept(words) });
    // The one that it is for can be missing here.
    expect(meant(quoting(LEASE, words), asks.slice(1))).toEqual({ newer: kept(words) });
    expect(meant(quoting('Water the plants', words), asks)).toEqual({ older: 'none', newer: 'none' });
  });

  const guests = (what: string, more = '') =>
    `Look through the ${what} list of the guests, with their seats and their meals and all that they wrote to us since the summer, ${more}and say who sits at the ${what} table`;
  const key = (what: string, times = 30) => `Compare the ${what} key: ${what.repeat(times)}`;
  const LONG = 'and what they want to drink with each course and who drives them home, '.repeat(4);
  it.each<[string, (what: string) => string, ((what: string) => string) | null, string?]>([
    ['only begins like it', (what) => `Approve the ${what}`, (what) => `Approve the ${what} for production`],
    ['has more in the middle', (what) => guests(what, LONG), null],
    ['goes on after it', (what) => key(what, 70), null],
    // Up to 28 December a line had no more than a hundred letters of its question.
    ['has more in the middle than an older line shows', guests, null, 'Look through the first list of the guests, ... the summer, and say who sits at the first table'],
    ['goes on after an older line', (what) => key(what), null, `${key('first').slice(0, 97)}...`],
    ['names a link by its last part', (what) => `Read the [report](https://files.example.com/${what}/summer/report.pdf)`, null],
  ])('may mean an item that %s', (_which, quoted, whole, older) => {
    const [first, second] = [quoted('first'), quoted('second')];
    const quote = older ?? (whole ? first : formatReplyContextSummary(first, [first, second]));
    expect(quote === first).toBe(whole !== null);
    const asks = [asked('older', 10, BANK, whole?.('first') ?? first), newer(COLOUR, second)];
    expect(meant(quoting(quote, '2. Move to Tuesday next week.'), asks)).toEqual({ older: 'none, kept', newer: 'none' });
    expect(meant(quoting(quote, '2. Done.'), asks)).toEqual({ older: 'none', newer: 'none' });
  });

  it('may mean an item that a plan read, in the words of the agent and not in the sentence of the plan', () => {
    const quote = 'Tell me "browser" or "email" for the reviews, and whether customers may see the new page before the release goes out.';
    const { at, ask } = newer('Where should the reviews go?', COLOUR);
    const read: AskedAt = { at, ask: { ...ask, items: ask.items.map((item, index) => (index ? item : { ...item, reading: { quote } as AskItem })) } };
    const older = formatReplyContextSummary(askedWords(read.ask.items[0]));
    expect(older).toMatch(/^Tell me 'browser' or 'email' for the reviews, .*\.\.\.$/);
    for (const line of [older, formatReplyContextSummary(quotedAsk(read.ask.items[0]))]) {
      for (const words of WORDS) expect(meant(quoting(line, words), [OLDER, read])).toEqual({ older: 'none', newer: kept(words) });
    }
  });
});

describe('An ask that the agent wrote to its end after the words', () => {
  const said = (text: string) => ({ messageId: 'words', text, at: hour(12) });
  const early = (text: string, sentFor?: string | null, later = asked('later', 13, BANK, COLOUR)) => theirAsk(said(text), later, [OLDER, newer(LEASE, COLOUR)], sentFor);

  it('gets the one that they were for, and nothing else', () => {
    expect(early('1. Done.').to?.askMessageId).toBe('newer');
    expect(early('1. Done.', 'older').to).toBe(OLDER.ask);
    expect(early(quoting(LEASE, '2. Done.'), 'older').to).toBe(OLDER.ask);
    expect(early(quoting(BANK, '1. Done.'))).toEqual(said(quoting(BANK, '1. Done.')));
  });

  it('is not answered by those from the card of another one, also when nobody knows that one here', () => {
    expect(early('Yes', 'older')).toEqual({ ...said('Yes'), to: OLDER.ask, isForAnother: true });
    for (const sentFor of [null, 'gone']) expect(early('Yes', sentFor)).toEqual({ ...said('Yes'), isForAnother: true });
    expect(early('Yes').isForAnother).toBeUndefined();
    // What is the same once more is no other one.
    expect(early('Yes', 'older', asked('later', 13, BANK, LEASE, BAND)).isForAnother).toBeUndefined();
  });
});

it('takes what is typed in T3 itself for an answer to what the agent asked last', () => {
  expect(meant('1. Done.', [OLDER, newer(BANK, COLOUR)])).toEqual({ older: 'newer', newer: 'any' });
});
