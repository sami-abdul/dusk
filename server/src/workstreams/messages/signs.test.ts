import { describe, expect, it } from 'vitest';
import { addressOf, lineOf, namesNothing, signsIn } from './signs.js';

describe('what a message names', () => {
  const keys = (text: string) => signsIn(text).keys.map(({ key, sure }) => [key, sure]);
  const numbers = (text: string) => signsIn(text).numbers.map(({ number, beside }) => [number, ...beside]);

  it('reads a key as its tracker writes it, and in small letters only with a longer number', () => {
    expect(keys('NW-131 is ready, NW-7 is not')).toEqual([['NW-131', true], ['NW-7', true]]);
    expect(keys('nw-131 is ready')).toEqual([['NW-131', true]]);
    expect(keys('it only happens on ios-18, see step-2')).toEqual([['IOS-18', false], ['STEP-2', false]]);
    expect(keys('ios-18 or IOS-18')).toEqual([['IOS-18', true]]);
    expect(keys('(NW-131), "NW-140".')).toEqual([['NW-131', true], ['NW-140', true]]);
    expect(keys('on 24-12 and 2026-12-24, xNW-1x')).toEqual([]);
  });

  it('spells an address in one way, and takes no key out of it', () => {
    const text = 'See https://linear.app/northwind/issue/NW-131/return-policy?x=1#comment, and https://nw-140.preview.northwind.example/shop.';
    expect(signsIn(text)).toMatchObject({ keys: [], addresses: ['linear.app/northwind/issue/nw-131', 'nw-140.preview.northwind.example/shop'] });
    expect(signsIn('<https://github.com/acme/shop/pull/214/files|#214> is up').addresses).toEqual(['github.com/acme/shop/pull/214']);
    expect(signsIn('github.com/acme/shop/pull/214).').addresses).toEqual(['github.com/acme/shop/pull/214']);
    expect(addressOf('https://GitHub.com/Acme/Shop/pull/214#issuecomment-1')).toBe('github.com/acme/shop/pull/214');
    expect(addressOf('https://app.plane.so/acme/projects/1a/issues/2b/')).toBe('app.plane.so/acme/projects/1a/issues/2b');
  });

  it('reads the number of a pull request with what stands beside it', () => {
    expect(numbers('acme/shop#214 and shop#215')).toEqual([[214, 'acme/shop'], [215, 'shop']]);
    // A word that is no repository finds none later on.
    expect(numbers('Can you look at PR 214 in shop?')).toEqual([[214, 'at', 'shop']]);
    expect(numbers('the pull request #214 of acme/shop.')).toEqual([[214, 'the', 'acme/shop']]);
    expect(numbers('checkout-service #214')).toEqual([[214, 'checkout-service']]);
    expect(numbers('Order #214 in the shop')).toEqual([[214]]);
    expect(numbers('Is #214 in acme/shop yours?')).toEqual([[214, 'acme/shop']]);
    expect(numbers('#214, #215')).toEqual([[214], [215]]);
    expect(numbers('We need 214 of them, or &#39; more')).toEqual([]);
  });

  it('says that a text names nothing', () => {
    expect(namesNothing(signsIn('Thanks, see you on Monday at 10-12.'))).toBe(true);
    expect(namesNothing(signsIn('Look at #214'))).toBe(false);
  });

  it('is quick with a long text without a space', () => {
    const start = performance.now();
    for (const letter of ['a', '1', 'a.', 'a-', '<https:', '*a', '[a](', 'PR ']) signsIn(letter.repeat(30_000));
    for (const letter of ['a', '<https:', '*a', '[a](']) lineOf(letter.repeat(30_000), 'b');
    expect(performance.now() - start).toBeLessThan(2_000);
  });
});

describe('a message in one line', () => {
  it('leaves out the marks of Slack and Markdown', () => {
    expect(lineOf('Hi <@U123>,\n\n*Return policy* is <https://github.com/acme/shop/pull/214|up>:\n- `cart` and _more_')).toBe('Hi , Return policy is up: cart and more');
    expect(lineOf('## Done\n[The page](https://a.example/b) is **live**\u0085\u2028now')).toBe('Done The page is live now');
    expect(lineOf('snake_case_name and 2 * 3 * 4')).toBe('snake_case_name and 2 * 3 * 4');
  });

  it('keeps the part of a long message that names the matter', () => {
    const long = `${'We talked about many things. '.repeat(20)}NW-131 is ready for you. ${'And then some more of it. '.repeat(20)}`;
    expect(lineOf(long)).toMatch(/^We talked .*…$/);
    expect(lineOf(long, 'NW-131')).toMatch(/^…NW-131 is ready for you\. .*…$/);
    expect(lineOf(long, 'NW-131').length).toBeLessThanOrEqual(240);
    expect(lineOf('Short, about NW-131', 'NW-131')).toBe('Short, about NW-131');
    expect(lineOf(`${'word '.repeat(200)}NW-131 is ready`, 'NW-131')).toMatch(/^…(?:word )+NW-131 is ready$/);
  });
});
