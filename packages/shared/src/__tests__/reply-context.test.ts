import { describe, expect, it } from 'vitest';
import {
  askAnswered, formatReplyContextSummary, isQuoteOf, lineAbove, MAX_REPLY_LINE_CHARS, namedReply, namesItsAsk, withoutReplyContext, withReplyContext,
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
const card = (items: NeedsOperatorItem[], { title, body = '', summary = items[0]?.ask ?? '' }: { title?: string; body?: string; summary?: string } = {}) => ({
  title: 'Shop', summary, body, items, buriedTurns: 0, askCreatedAt: AT, metadata: {},
  ...(title && { askReading: { id: 'one', title, needsYou: true, by: 'Fable', at: AT } }),
});
const line = (on: ReturnType<typeof card>, indices?: number[]) =>
  withReplyContext(askAnswered(on, indices), 'Do we keep the old one?', true, [], ZONE).split('\n')[0];

const GO = 'say "go" and I start on it.';
const SHOP = 'Both were tried for a week. I recommend the shop\'s own checkout instead of the plug-in, first for the German shop.';
const closing = (above: string, ask = GO) => `${above}\n\nNEEDS YOU\nNeeds operator: ${ask}\nDefault: none`;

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
    ['the paragraph of the agent where no plan has read', card([item(GO)], { body: closing(`I looked at the footer.\n\n${SHOP}`) }), [0], `[Re: ${GO} | About: ${SHOP} | ${FROM}]`],
    ['no paragraph for a question that says enough', card([item('Which of the two hotels in Lisbon should I book?')], { body: closing(SHOP) }), [0],
      `[Re: Which of the two hotels in Lisbon should I book? | ${FROM}]`],
    ['the paragraph before a plain question', card([], { summary: 'Shall I go on?', body: `${SHOP}\n\nShall I go on?` }), undefined, `[Re: Shall I go on? | About: ${SHOP} | ${FROM}]`],
    ['no bracket and no bar of others', card([item('Take [this] | that?', read('Take [this] | that?', 'Row | of [three] cups.'))]), [0], `[Re: Take this / that? | About: Row / of three cups. | ${FROM}]`],
    ['the time of the message that asked it', card([item('Merge it?', read('Merge it?'), { askedBefore: { messageId: 'older', at: '2026-12-27T20:05:00.000Z' } })]), [0],
      '[Re: Merge it? | From your message of 28 December, 01:05 PKT.]'],
  ])('has %s', (_, on, indices, expected) => {
    expect(line(on, indices)).toBe(expected);
    const reply = withReplyContext(askAnswered(on, indices), 'yes', true, [], ZONE);
    expect(namedReply(reply)).toMatchObject({ words: 'yes', question: expected.slice(5).split(' | ')[0].replace(/\]$/, '') });
    expect(namesItsAsk(askAnswered(on, indices), reply)).toBe(true);
  });

  it.each([
    ['a mail between marks', `The mail to Kim is ready.\n\n> Hi Kim,\n>\n> yes, go ahead tomorrow with all parcels.`, 'The mail to Kim is ready.'],
    ['a mail below a line that names it', 'Kim from Northwind wrote about the parcels:\n\nHello Dana,\n\nyes, please send all of them tomorrow.\n\nBest, Kim', 'Kim from Northwind wrote about the parcels:'],
    ['a letter without a word about it', 'The parcels wait at the harbour office.\n\nDear Kim,\n\nyes, please send all of them tomorrow.', 'The parcels wait at the harbour office.'],
    ['a block of code', 'The parcels wait at the harbour office.\n\n```\nsend --all --tomorrow parcels\n\ngo\n```', 'The parcels wait at the harbour office.'],
    ['a list of somebody else', 'Kim wrote about the parcels:\n\n- yes, send all of them\n- tomorrow, please', 'Kim wrote about the parcels:'],
    ['a draft between two rules', 'The draft for Kim about the parcels:\n\n---\n\nyes, send all of them tomorrow\n\n---', 'The draft for Kim about the parcels:'],
  ])('never has %s', (_, above, expected) => {
    expect(line(card([item(GO)], { body: closing(above) }), [0])).toBe(`[Re: ${GO} | About: ${expected} | ${FROM}]`);
  });

  /** As an agent reports on several matters in one message. */
  const REPORT = [
    'The new footer is live, and the price list went out to everybody.',
    'What waits:\n\n- Dana\'s price. Version 1 says 810 EUR, version 2 says 760 EUR.\n- Northwind: the lease ends in March,\n  and two rooms are free.\n- #16 adds the search to the shop. All tests pass.\n- #161 only moves a button.',
    'My recommendation: move the review to Thursday, when both of you are here.',
    'Sign-in with Lee. You both have to be online for it.',
  ].join('\n\n');
  it.each([
    ['Dana\'s price.', 'Dana\'s price. Version 1 says 810 EUR, version 2 says 760 EUR.'],
    ['approve #16.', '#16 adds the search to the shop. All tests pass.'],
    ['Can you sign the lease of Northwind?', null],
    ['Your word on the lease of Northwind.', 'Northwind: the lease ends in March, and two rooms are free.'],
    ['Approve the recommendation or override it.', 'My recommendation: move the review to Thursday, when both of you are here.'],
    // Only a part of what it names, nothing of it, and nothing named beside other questions.
    ['Say go when you want the price settled', null],
    ['approve #17.', null],
    [GO, null],
  ])('finds what the agent wrote about "%s" among several matters', (ask, about) => {
    const several = card([item('Which of the two hotels in Lisbon should I book?'), item(ask)], { body: closing(REPORT, ask) });
    expect(line(several, [1])).toBe(`[Re: ${ask}${about ? ` | About: ${about}` : ''} | ${FROM}]`);
  });

  it('has nothing of the message where a plan read the question and found no more to say', () => {
    expect(line(card([item(GO, read(GO))], { body: closing(SHOP) }), [0])).toBe(`[Re: ${GO} | ${FROM}]`);
  });

  it('takes the last paragraph for a question that names nothing only when it is the only one of its card', () => {
    const body = closing(REPORT);
    expect(line(card([item(GO)], { body }), [0])).toContain('| About: Sign-in with Lee.');
    expect(line(card([item(GO), item('Say yes and I continue.')], { body }), [0])).toBe(`[Re: ${GO} | ${FROM}]`);
  });

  it('takes the last of several that speak of it, and none that would be cut before it does', () => {
    const about = (...own: string[]) => namedReply(`${line(card([item('Dana\'s price?')], { body: closing(own.join('\n\n'), 'Dana\'s price?') }), [0])}\n`)!.about;
    expect(about('The price for Dana was 810 EUR.', 'The price for Dana is 760 EUR by now.', 'Dana\'s price?', 'The footer is live.')).toBe('The price for Dana is 760 EUR by now.');
    expect(about('The price for Dana is 760 EUR by now.', 'What the price of Dana covers:')).toBe('The price for Dana is 760 EUR by now.');
    expect(about(`${'The footer is live and looks good. '.repeat(9)}The price for Dana is 760 EUR.`)).toBeNull();
  });

  it('has the agent\'s own words below its own headline, and nothing where there are none', () => {
    expect(line(card([item(GO)], { body: closing(`My recommendation:\n\n${SHOP}`) }), [0])).toContain(`About: ${SHOP}`);
    expect(line(card([item(GO)], { body: closing(`Итог: проверено.\n\n${SHOP}`) }), [0])).toContain(`About: ${SHOP}`);
    expect(line(card([item(GO)], { body: closing('Done.') }), [0])).toBe(`[Re: ${GO} | ${FROM}]`);
    expect(line(card([item(GO)]), [0])).toBe(`[Re: ${GO} | ${FROM}]`);
  });

  it.each([
    ['The parcels wait in https://git.example/kim/shop/pull/16.', 'The parcels wait in shop#16.'],
    ['The parcels wait in <https://git.example/kim/shop/pull/16>, all of them.', 'The parcels wait in <shop#16>, all of them.'],
    ['The parcels wait at https://kim:word@shop.example, all of them.', 'The parcels wait at shop.example, all of them.'],
  ])('names an address in "%s" by what it is for', (text, about) => {
    expect(line(card([item(GO)], { body: closing(text) }), [0])).toBe(`[Re: ${GO} | About: ${about} | ${FROM}]`);
  });

  it('cuts what it is about at the end of a sentence or a word', () => {
    const cut = (text: string) => namedReply(`${line(card([item(GO)], { body: closing(text) }), [0])}\n`)!.about!;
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

  it('goes out as the page showed it, whatever was read since', () => {
    const words = '1. Answer: yes';
    const reply = withReplyContext(askAnswered(card([item(GO)]), [0]), words, true, [], { timeZone: 'Europe/Berlin' });
    const shown = lineAbove(reply, words)!;
    const now = askAnswered(card([plan]), [0]);
    expect(withReplyContext(now, words, false, [], { ...ZONE, shown })).toBe(reply);
    for (const other of ['Hello', `${shown}\nApproved.`, `max lane ${shown}`, '[Re: ]', shown.replace(' | From', ' |  From'), `[Re: ${'x'.repeat(2_000)}]`]) {
      expect(withReplyContext(now, words, true, [], { ...ZONE, shown: other })).toBe(`${line(card([plan]), [0])}\n\n${words}`);
    }
    // Each of these letters takes two places.
    const wide = '\u{1F600}'.repeat(299);
    const longest = withReplyContext(askAnswered(card([item(wide, read(wide, `other ${'\u{20BB7}'.repeat(233)}`))]), [0]), words, true, [], ZONE);
    expect(withReplyContext(now, words, true, [], { ...ZONE, shown: lineAbove(longest, words) })).toBe(longest);
    // What the person typed as such a line is theirs.
    expect(lineAbove(`${shown}\n\nyes`, `${shown}\n\nyes`)).toBeUndefined();
  });
});

describe('a reply taken apart', () => {
  const NEW = `[Re: ${GO} | About: Say yes, go ahead, done, tomorrow. | ${FROM}]\n\n`;

  it('has the question, and the words below the line', () => {
    expect(namedReply(`${NEW}max lane\n\nnot yet`)).toEqual({ question: GO, about: 'Say yes, go ahead, done, tomorrow.', from: '28 December, 15:37 PKT', words: 'max lane\n\nnot yet' });
    expect(namedReply('max lane [Re:\nPublish it | today?]\nyes')).toEqual({ question: 'Publish it | today?', about: null, from: null, words: 'yes' });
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
