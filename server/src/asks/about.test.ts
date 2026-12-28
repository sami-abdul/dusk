import { describe, expect, it } from 'vitest';
import { askAnswered } from '@dusk/shared/reply-context';
import type { InboxCard } from '@dusk/shared/types';
import { hashReplyText } from '../collectors/t3.js';
import { readableText } from '../long-texts.js';
import { withReading } from './on-card.js';

const GO = 'say "go" and I start on it.';
const SHOP = 'Both were tried for a week. I recommend the shop\'s own checkout instead of the plug-in, first for the German shop.';
const closing = (above: string, ask = GO) => `${above}\n\nNEEDS YOU\nNeeds operator: ${ask}\nDefault: none`;
/** What the line above an answer to the last of these questions says that it is about. */
function about(above: string, ...asks: string[]): string | null {
  const items = (asks.length ? asks : [GO]).map((ask) => ({ ask, defaultAction: '', reversible: true, deadlinePkt: null }));
  const last = items.at(-1)!.ask;
  const card = { title: 'Shop', summary: last, body: closing(above, last), items, buriedTurns: 0, askCreatedAt: '2026-12-28T10:37:00.000Z', metadata: {} } as unknown as InboxCard;
  return askAnswered(withReading(card), [items.length - 1]).about ?? null;
}

describe('what a short question is about', () => {
  it('is the agent\'s own paragraph above it, and nothing where the question says enough', () => {
    expect(about(`I looked at the footer.\n\n${SHOP}`)).toBe(SHOP);
    expect(about(SHOP, 'Which of the two hotels in Lisbon should I book?')).toBeNull();
    expect(about(`My recommendation:\n\n${SHOP}`)).toBe(SHOP);
    expect(about(`Итог: проверено.\n\n${SHOP}`)).toBe(SHOP);
    expect(about('Done.')).toBeNull();
    expect(about('')).toBeNull();
  });

  const HARBOUR = 'The parcels wait at the harbour office.';
  it.each([
    ['a mail between marks', 'The mail to Kim is ready.\n\n> Hi Kim,\n>\n> yes, go ahead tomorrow with all parcels.'],
    ['a mail below a line that names it', 'Kim from Northwind wrote about the parcels:\n\nHello Dana,\n\nyes, please send all of them tomorrow.\n\nBest, Kim'],
    ['a letter without a word about it', 'Dear Kim,\n\nyes, please send all of them tomorrow.'],
    ['a block of code', '```\nsend --all --tomorrow parcels\n\ngo\n```'],
    ['a list of somebody else', 'Kim wrote about the parcels:\n\n- yes, send all of them\n- tomorrow, please'],
    ['a draft between two rules', 'The draft for Kim about the parcels:\n\n---\n\nyes, send all of them tomorrow\n\n---'],
    ['a draft below its heading', '## Draft for Kim\n\nPlease send all of them tomorrow.\n\n### The rest\n\nPlease keep two of them.'],
    ['a message below a heading in bold', '**Message to Kim**\n\nPlease send all of them tomorrow.'],
    ['a letter below a headline without marks', 'Letter for Kim\n\nPlease send all of them tomorrow.'],
    ['words of somebody on the same line', 'Kim wrote: Please send all of them tomorrow.'],
    ['a mail on the same line', 'The mail from Kim: Please send all of them tomorrow.'],
    ['a mail that was passed on', 'Forwarded message\n\nPlease send all of them tomorrow.'],
    ['a table', '| Box | State |\n| --- | --- |\n| parcels | send them tomorrow |'],
    ['a table without bars at its edges', 'Box | State\n--- | ---\nparcels | send them tomorrow'],
  ])('is never %s', (_, theirs) => {
    for (const text of [theirs, `${HARBOUR}\n\n${theirs}`]) expect(about(text) ?? '').not.toMatch(/send|tomorrow|keep/);
  });

  it('is the agent\'s own again below the next heading', () => {
    expect(about(`## Draft for Kim\n\nPlease send all of them.\n\n## Where they are\n\n${HARBOUR}`)).toBe(HARBOUR);
  });

  it.each(['The password of the shop is Harbour12.', 'The parcels are paid. The token is made-up-77 for now.', 'The parcels wait at [masked:link] for now.'])(
    'is not there at all where the paragraph hides something: %s', (secret) => {
      expect(about(secret)).toBeNull();
      expect(about(`${HARBOUR}\n\n${secret}`)).toBeNull();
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
  ])('finds what the agent wrote about "%s" among several matters', (ask, expected) => {
    expect(about(REPORT, 'Which of the two hotels in Lisbon should I book?', ask)).toBe(expected);
  });

  it('is the last paragraph for a question that names nothing only when it is the only one of its card', () => {
    expect(about(REPORT)).toContain('Sign-in with Lee.');
    expect(about(REPORT, GO, 'Say yes and I continue.')).toBeNull();
  });

  it('is the last of several that speak of it, and none that would be cut before it does', () => {
    const price = (...own: string[]) => about(own.join('\n\n'), 'Dana\'s price?');
    expect(price('The price for Dana was 810 EUR.', 'The price for Dana is 760 EUR by now.', 'Dana\'s price?', 'The footer is live.')).toBe('The price for Dana is 760 EUR by now.');
    expect(price('The price for Dana is 760 EUR by now.', 'What the price of Dana covers:')).toBe('The price for Dana is 760 EUR by now.');
    expect(price(`${'The footer is live and looks good. '.repeat(6)}The price for Dana is 760 EUR for all the rooms and the boat.`)).toBeNull();
  });

  it('knows a word with another ending, and no other word that begins like it', () => {
    expect(about('The port opens on Tuesday.\n\nThe portfolio holds five stocks.', 'Approve port?')).toBe('The port opens on Tuesday.');
    expect(about('The ports open on Tuesday.\n\nThe portal has five pages.', 'Approve port?')).toBe('The ports open on Tuesday.');
  });

  it.each([
    ['The parcels wait in https://git.example/kim/shop/pull/16.', 'The parcels wait in shop#16.'],
    ['The parcels wait in <https://git.example/kim/shop/pull/16>, all of them.', 'The parcels wait in <shop#16>, all of them.'],
    ['The parcels wait at https://kim:word@shop.example, all of them.', 'The parcels wait at shop.example, all of them.'],
  ])('names an address in "%s" by what it is for', (text, expected) => {
    expect(about(text)).toBe(expected);
  });
});

it('knows a very long reply again, whatever its line says beside the question', () => {
  const reply = (above: string) => `[Re: ${GO} | About: ${above} | From your message of 28 December, 15:37 PKT.]\n\n${'Paint the door blue on Thursday. '.repeat(900)}`;
  expect(hashReplyText(reply(SHOP))).toBe(hashReplyText(reply('The door.')));
  expect(hashReplyText(reply(SHOP))).toBe(hashReplyText(readableText(reply(SHOP))));
  expect(hashReplyText(reply(SHOP))).not.toBe(hashReplyText(`${reply(SHOP)}Not yet.`));
});
