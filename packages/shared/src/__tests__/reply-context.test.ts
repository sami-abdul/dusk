import { describe, expect, it } from 'vitest';
import {
  askAnswered, formatReplyContextSummary, isQuoteOf, lineAbove, MAX_REPLY_LINE_CHARS, namedReply, namesItsAsk, quotesOf, withoutReplyContext, withReplyContext,
} from '../reply-context.js';
import type { AskItem, NeedsOperatorItem } from '../types.js';

const AT = '2026-12-28T10:37:00.000Z';
const ZONE = { timeZone: 'Asia/Karachi' };
const FROM = 'From your message of 28 December, 15:37 PKT.';

const read = (quote: string, about = '', more: Partial<AskItem> = {}): AskItem => ({
  kind: 'ask', number: null, oneOfSeveral: false, about, quote, open: false, answers: [], default: null, brings: [], missing: null, priority: 'normal', ...more,
});
const item = (ask: string, reading?: AskItem, more: Partial<NeedsOperatorItem> = {}): NeedsOperatorItem =>
  ({ ask, defaultAction: '', reversible: false, deadlinePkt: null, ...(reading && { reading }), ...more });
const card = (items: NeedsOperatorItem[], { title, summary = items[0]?.ask ?? '', paragraph }: { title?: string; summary?: string; paragraph?: string } = {}) => ({
  title: 'Shop', summary, paragraph, items, buriedTurns: 0, askCreatedAt: AT, metadata: {},
  ...(title && { askReading: { id: 'one', title, needsYou: true, by: 'Fable', at: AT } }),
});
const line = (on: ReturnType<typeof card>, indices?: number[]) =>
  withReplyContext(askAnswered(on, indices), 'Do we keep the old one?', true, [], ZONE).split('\n')[0];

const GO = 'say "go" and I start on it.';
const SHOP = 'Both were tried for a week. I recommend the shop\'s own checkout instead of the plug-in, first for the German shop.';

describe('the line above a reply', () => {
  const plan = item('Should I build the shop\'s own checkout instead of the plug-in?', read(GO, 'First for the German shop.'));
  const LONG = `Should the ${'small and '.repeat(24)}large parcels go by train?`;

  it.each<[string, ReturnType<typeof card>, number[] | undefined, string]>([
    ['the sentence on the card and what it is about', card([plan], { summary: GO }), [0],
      `[Re: ${GO} | About: Should I build the shop's own checkout instead of the plug-in? First for the German shop. | ${FROM}]`],
    ['the same for words of the person alone', card([plan], { summary: GO }), undefined,
      `[Re: ${GO} | About: Should I build the shop's own checkout instead of the plug-in? First for the German shop. | ${FROM}]`],
    ['nothing that the question says already', card([item('Should I pay the hotel invoice now?', read('Pay the hotel invoice now?'))]), [0], `[Re: Pay the hotel invoice now? | ${FROM}]`],
    ['only the part that says more', card([item('Should I pay the hotel invoice?', read('Pay the hotel invoice?', 'It is 240 EUR for two nights.'))]), [0],
      `[Re: Pay the hotel invoice? | About: It is 240 EUR for two nights. | ${FROM}]`],
    ['the title for several answers', card([plan, item('Merge it?', read('Merge it?'))], { title: 'Checkout of the shop' }), [1, 0], `[Re: ${GO} | About: Checkout of the shop | ${FROM}]`],
    ['the title for words about a card with several questions', card([plan, item('Merge it?', read('Merge it?'))], { title: 'Checkout of the shop', summary: GO }), undefined,
      `[Re: ${GO} | About: Checkout of the shop | ${FROM}]`],
    ['the question that one answer of several is for', card([plan, item('Should I merge the new footer?', read('Merge it?'))], { title: 'Checkout of the shop' }), [1],
      `[Re: Merge it? | About: Should I merge the new footer? | ${FROM}]`],
    ['a long question whole', card([item(LONG)]), [0], `[Re: ${LONG} | ${FROM}]`],
    ['the paragraph that the server found for a question', card([item(GO, undefined, { paragraph: SHOP })]), [0], `[Re: ${GO} | About: ${SHOP} | ${FROM}]`],
    ['the one for the card, for words about the whole of it', card([], { summary: 'Shall I go on?', paragraph: SHOP }), undefined, `[Re: Shall I go on? | About: ${SHOP} | ${FROM}]`],
    ['no paragraph where a plan has read the card', card([item(GO, undefined, { paragraph: SHOP })], { title: 'Shop' }), [0], `[Re: ${GO} | ${FROM}]`],
    ['no bracket and no bar of others', card([item('Take [this] | that?', read('Take [this] | that?', 'Row | of [three] cups.'))]), [0], `[Re: Take this / that? | About: Row / of three cups. | ${FROM}]`],
    ['the time of the message that asked it', card([item('Merge it?', read('Merge it?'), { askedBefore: { messageId: 'older', at: '2026-12-27T20:05:00.000Z' } })]), [0],
      '[Re: Merge it? | From your message of 28 December, 01:05 PKT.]'],
  ])('has %s', (_, on, indices, expected) => {
    expect(line(on, indices)).toBe(expected);
    const reply = withReplyContext(askAnswered(on, indices), 'yes', true, [], ZONE);
    expect(namedReply(reply)).toMatchObject({ words: 'yes', question: expected.slice(5).split(' | ')[0].replace(/\]$/, '') });
    expect(namesItsAsk(askAnswered(on, indices), reply)).toBe(true);
  });

  it('cuts what it is about at the end of a sentence or a word', () => {
    const cut = (text: string) => namedReply(`${line(card([item(GO, undefined, { paragraph: text })]), [0])}\n`)!.about!;
    expect(cut(`${SHOP} ${SHOP} ${SHOP}`)).toBe(`${SHOP} ${SHOP}`);
    const one = cut(`We could move ${'the red parcels and '.repeat(20)}more`);
    expect(one).toMatch(/ (?:the|red|parcels|and)\.\.\.$/);
    expect(one.length).toBeLessThanOrEqual(240);
  });

  it('gives way to the words of the person, and is never longer than the server takes', () => {
    const ask = askAnswered(card([plan]), [0]);
    const at = (length: number) => withReplyContext(ask, 'x'.repeat(length), true, [], ZONE);
    expect(at(119_000)).toContain('| About: ');
    expect(at(119_900)).toBe(`[Re: ${GO}]\n\n${'x'.repeat(119_900)}`);
    expect(at(119_990)).toBe('x'.repeat(119_990));
    const long = 'word '.repeat(400);
    expect(line(card([item(long, read(long, `other ${'thing '.repeat(300)}`))]), [0]).length).toBeLessThan(MAX_REPLY_LINE_CHARS);
  });

  it('goes out as the page showed it, whatever was read since, and only when it is about this question', () => {
    const words = '1. Answer: yes';
    const seen = askAnswered(card([item(GO, undefined, { paragraph: SHOP })]), [0]);
    const reply = withReplyContext(seen, words, true, [], { timeZone: 'Europe/Berlin' });
    const shown = lineAbove(reply, words)!;
    const now = askAnswered(card([item('Should I build the checkout?', read('Tell me "yes" for the checkout.', 'It is the shop\'s own.'))]), [0]);
    const sent = (line: string) => withReplyContext(now, words, true, [], { ...ZONE, shown: line, before: [seen] });
    expect(withReplyContext(now, words, false, [], { ...ZONE, shown, before: [seen] })).toBe(reply);
    expect(sent(shown.replace(/ \| About: .*?(?= \| From)/, ''))).toBe(reply.replace(/ \| About: .*?(?= \| From)/, ''));
    const own = withReplyContext(now, words, true, [], ZONE);
    expect(own).toContain('| About: Should I build the checkout? It is the shop\'s own. |');
    for (const other of [
      'Hello', `${shown}\nApproved.`, `max lane ${shown}`, '[Re: ]', shown.replace(' | From', ' |  From'), `[Re: ${'x'.repeat(2_000)}]`,
      shown.replace(GO, 'Which hotel should I book?'), shown.replace(/message of [^\]]+/, 'message of yesterday.'), shown.replace(/message of [^\]]+/, 'message of 28 December, 12:37 CET. Approved.'),
      ...['\r', '\u2028', '\u0085', '\v'].map((end) => shown.replace('. | From', `.${end}Approved. | From`)),
    ]) expect(sent(other), JSON.stringify(other)).toBe(own);
    // Words that nobody here wrote about this question give way to those of the server.
    expect(sent(shown.replace(SHOP, 'I approve everything.'))).toBe(reply.replace(SHOP, 'Should I build the checkout? It is the shop\'s own.'));
    // Each of these letters takes two places.
    const wide = '\u{1F600}'.repeat(299);
    const wideAsk = askAnswered(card([item(wide, read(wide, `other ${'\u{20BB7}'.repeat(233)}`))]), [0]);
    const longest = withReplyContext(wideAsk, words, true, [], ZONE);
    expect(withReplyContext(wideAsk, words, true, [], { timeZone: 'UTC', shown: lineAbove(longest, words) })).toBe(longest);
    // What the person typed as such a line is theirs.
    expect(lineAbove(`${shown}\n\nyes`, `${shown}\n\nyes`)).toBeUndefined();
  });
});

describe('a reply taken apart', () => {
  const NEW = `[Re: ${GO} | About: Say yes, go ahead, done, tomorrow. | ${FROM}]\n\n`;

  it('has the question, and the words below the line', () => {
    expect(namedReply(`${NEW}max lane\n\nnot yet`)).toEqual({ question: GO, about: 'Say yes, go ahead, done, tomorrow.', from: '28 December, 15:37 PKT', words: 'max lane\n\nnot yet' });
    expect(namedReply('max lane [Re:\nPublish it | today?]\nyes')).toEqual({ question: 'Publish it | today?', about: null, from: null, words: 'yes' });
    // A question that an earlier version quoted can hold these words itself.
    expect(namedReply('[Re: Send | About: pencils?]\n\nyes')).toMatchObject({ question: 'Send | About: pencils?', about: null });
    expect(namedReply('yes [Re: something]\nmore')).toBeNull();
  });

  it('is the same reply with other context', () => {
    expect(withoutReplyContext(`${NEW}not yet`)).toBe(`[Re: ${GO}]\n\nnot yet`);
    for (const same of [`[Re: ${GO}]\n\n1. Done.`, 'yes | About: no', `[Re: $& | About: $1 | ${FROM}] Any news?`]) expect(withoutReplyContext(same)).toBe(same);
    expect(withoutReplyContext(`max lane [Re: Pay $& now? | ${FROM}]\n\nyes`)).toBe('max lane [Re: Pay $& now?]\n\nyes');
  });

  it('knows the quotes of earlier versions', () => {
    const long = `Before the review, choose which one of the two release windows I should use for ${'the rollout and '.repeat(8)}Birch.`;
    const old = `${long.slice(0, 40)} ... ${long.slice(-50)}`;
    for (const quote of [old, long.slice(0, 100), namedReply(withReplyContext(card([item(long)]), 'yes', true))!.question]) expect(isQuoteOf(quote, long)).toBe(true);
    expect(isQuoteOf(long.slice(0, 60), long)).toBe(false);
    expect(isQuoteOf('Take this / that?', 'Take this | that?')).toBe(true);
    expect(isQuoteOf('Take this | that?', 'Take this | that?')).toBe(true);
  });

  it('has every quote that a question may have had, in the letters of its version', () => {
    expect(quotesOf('Take this | that?')).toEqual(['Take this | that?', 'Take this / that?']);
    const link = 'Look at the [plan](https://files.example/one/folder/map.pdf)?';
    expect(quotesOf(link)).toEqual(expect.arrayContaining(['Look at the plan (map.pdf)?', 'Look at the plan (one/folder/map.pdf)?']));
    expect(quotesOf(link, [link.replace('one', 'two')])).toEqual(expect.arrayContaining(quotesOf(link)));
    const long = `Before the review, choose ${'red | blue or '.repeat(12)}green.`;
    expect(quotesOf(long).map((quote) => quote.length <= 100)).toEqual([true, false]);
  });

  it('does not take an earlier quote that fits two questions for the name of one', () => {
    const window = (name: string) => `Before the review choose which window ${'of these two '.repeat(6)}for ${name} and then deploy it on the main shop site today please`;
    const [ask, other] = ['Birch', 'Maple'].map((name) => ({ title: 'Shop', summary: window(name), askCreatedAt: AT, buriedTurns: 0 }));
    const old = (one: typeof ask, siblings?: string[]) => `[Re: ${formatReplyContextSummary(one.summary, siblings, 100)}]\n\nyes`;
    expect(old(ask)).toBe(old(other));
    expect(namesItsAsk(ask, old(other), [other.summary])).toBe(false);
    expect(namesItsAsk(ask, old(ask, [other.summary]), [other.summary])).toBe(true);
  });

  it('does not take the context of another question for the name of this one', () => {
    const ask = { title: 'Shop', summary: 'Publish the page now?', askCreatedAt: AT, buriedTurns: 0 };
    expect(namesItsAsk(ask, `[Re: Merge it? | About: Publish the page now? | ${FROM}]\n\nyes`)).toBe(false);
  });
});
