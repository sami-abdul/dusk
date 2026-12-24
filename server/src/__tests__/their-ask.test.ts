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
/** What a message counts for in each ask: `it`, another one by its name, or `none`. `kept`: it may move something there. */
const meant = (text: string, asks: AskedAt[], at = 12) => Object.fromEntries(asks.map((own) => {
  const words = theirAsk({ messageId: 'words', text, at: hour(at) }, own, asks.filter((one) => one !== own));
  const count = words.isForIt ? 'it' : (words.after ?? words.to)?.askMessageId ?? (words.isElsewhere ? 'none' : 'any');
  return [own.ask.askMessageId, count + (words.isMaybe ? ', kept' : '')];
}));

const [BANK, LEASE, BAND, COLOUR] = ['Call the bank', 'Sign the lease', 'Write to the band', 'Pick a colour'];
const OLDER = asked('older', 10, BANK, LEASE, BAND);
const newer = (...items: string[]) => asked('newer', 11, ...items);

describe('The line above an answer from another computer', () => {
  it.each([
    ['1. Done.', BANK, [COLOUR, BANK]], ['1. Done.\n2. Done.', BANK, [COLOUR, BANK]], ['1. Done.\n2. Done.\n3. Done.', BANK, [BANK, COLOUR]],
    ['2. Done.', LEASE, [LEASE, COLOUR]], ['2. Done.\n3. Done.', LEASE, [LEASE, COLOUR, BANK]], ['1. Which bank?\n2. Done.', LEASE, [LEASE, COLOUR]],
    ['2. Done.\n\nThe keys are with Dana Reyes.', LEASE, [LEASE, COLOUR]], ['2. Move to Tuesday next week.\n3. Done.', LEASE, [LEASE, COLOUR, BAND]], ['3. Done.\n\n1. Move to Tuesday next week.', BAND, [BAND, COLOUR, LEASE]],
    ...['Answer: perhaps on Monday', 'Default: wait until they call', 'Approved: I sign it later', 'Approved. Please proceed.', 'Done: "signed"', 'Not now. Do not act on this yet.',
      'I approve the plan. Wait for me to complete this step.'].map((words): [string, string, string[]] => [`2. ${words}`, LEASE, [LEASE, COLOUR]]),
    ['Item 2: your default is fine: wait. Leave it so and ask again only when something changes.', LEASE, [LEASE, COLOUR]],
    ['Go ahead with all three.', BANK, [COLOUR, BANK]],
  ])('names the item that the answer begins with, under the number that it has: %j', (words, line, items) => {
    const text = `[Re: ${line}]\n\n${words}`;
    const kept = words.includes('Move') ? ', kept' : '';
    expect(meant(text, [OLDER, newer(...items)])).toEqual({ older: 'it', newer: `older${kept}` });
    // The older one was closed here by hand, and T3 no longer sends what it asked.
    expect(meant(text, [newer(...items)])).toEqual({ newer: `none${kept}` });
  });

  it('is an item word for word, and not one that only begins like it', () => {
    const [short, long] = ['Approve the grant', 'Approve the grant for production'];
    const asks = [asked('older', 10, short, BAND), newer(long, COLOUR)];
    expect(meant(`[Re: ${short}]\n\n1. Done.`, asks)).toEqual({ older: 'it', newer: 'older' });
    expect(meant(`[Re: ${long}]\n\n1. Done.`, asks)).toEqual({ older: 'newer', newer: 'it' });
    expect(meant(`[Re: ${short}]\n\n1. Done.`, asks.slice(1))).toEqual({ newer: 'none' });
    expect(meant(`[Re: ${short}]\n\nDone.`, asks.slice(1))).toEqual({ newer: 'none' });
    // What would move there stays.
    expect(meant(`[Re: ${short}]\n\n1. Move to Tuesday next week.`, asks.slice(1))).toEqual({ newer: 'none, kept' });
  });

  it.each([
    ['whose middle it leaves out', (what: string) => `Look through the ${what} list of the guests, with their seats and their meals and all that they wrote to us since the summer, and say who sits at the ${what} table`],
    ['whose end it leaves out', (what: string) => `Compare the ${what} key: ${what.repeat(30)}`],
    ['with a link that it tells from another one', (what: string) => `Read the [report](https://files.example.com/${what}/summer/report.pdf)`],
  ])('is an item too %s', (_which, asks) => {
    const [first, second] = [asks('first'), asks('second')];
    const both = [asked('older', 10, BANK, first, second), newer(second, COLOUR)];
    for (const [item, number] of [[first, 2], [second, 3]] as const) {
      const quote = formatReplyContextSummary(item, [first, second]);
      expect(quote).not.toBe(item);
      expect(meant(`[Re: ${quote}]\n\n${number}. Done.`, both)).toEqual({ older: 'it', newer: 'older' });
      expect(meant(`[Re: ${quote}]\n\n${number}. Done.`, both.slice(1))).toEqual({ newer: 'none' });
    }
  });

  it('means the later one of two asks that have the item under the same number', () => {
    const text = `[Re: ${BANK}]\n\n1. Done.\n2. Done.`;
    expect(meant(text, [OLDER, newer(BANK, COLOUR)])).toEqual({ older: 'newer', newer: 'it' });
    // The same ask once more.
    expect(meant(text, [OLDER, newer(BANK, LEASE, BAND)])).toEqual({ older: 'it', newer: 'it' });
    // What they move stays in both.
    expect(meant(`[Re: ${BANK}]\n\n1. Move to Tuesday next week.`, [OLDER, newer(BANK, COLOUR)])).toEqual({ older: 'newer, kept', newer: 'it' });
  });

  it('is the name of the card above lines that only move something', () => {
    const text = `[Re: ${BANK}]\n\n2. Move to Tuesday next week.\n3. Move to Friday.`;
    expect(meant(text, [OLDER, newer(COLOUR, LEASE)])).toEqual({ older: 'it', newer: 'older' });
    // Nobody can tell this from a move that was typed on the item of the newer one.
    expect(meant(text, [OLDER, newer(COLOUR, BANK, BAND)])).toEqual({ older: 'newer, kept', newer: 'it' });
  });

  it('counts for no ask that is known when it names none of them', () => {
    const both = [OLDER, newer(COLOUR, BANK)];
    for (const words of ['1. Done.', '1. Move to Tuesday next week.', 'Go ahead.']) {
      expect(meant(`[Re: Water the plants]\n\n${words}`, both)).toEqual({ older: 'none', newer: 'none' });
    }
    // They were written before the newer one was asked.
    const early = (words: string) => theirAsk({ messageId: 'words', text: words, at: hour(10) }, newer(BANK, COLOUR), [OLDER]);
    expect(early('1. Done.').to).toBe(OLDER.ask);
    expect(early(`[Re: ${LEASE}]\n\n2. Done.`).to).toBe(OLDER.ask);
    expect(early('[Re: Water the plants]\n\n1. Done.').to).toBeUndefined();
  });
});
