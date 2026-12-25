import { describe, expect, it } from 'vitest';
import { headOf, lineOf, namedIn } from './report.js';

const END = '\n\nDONE\nNeeds operator: none\nDefault: none';

describe('what a report says in one line', () => {
  it.each<[string, string, string]>([
    ['its first line', 'The start page loads twice as fast now. I also tidied the menu.', 'The start page loads twice as fast now. I also tidied the menu.'],
    ['without its marks', '**The start page** loads twice as fast, see [the page](https://example.com/start) and `start.tsx`.', 'The start page loads twice as fast, see the page and start.tsx.'],
    ['what stands under a heading', '## Summary\n\nThe start page loads twice as fast now.', 'The start page loads twice as fast now.'],
    ['what follows a word that only says that it is done', 'All done!\n\nThe start page loads twice as fast now.', 'The start page loads twice as fast now.'],
    ['what stands after code, a table and a quote', '```sh\npnpm build now and then\n```\n\n| Page | Seconds |\n|---|---|\n| Start | 0.8 |\n\n> Make the start page faster.\n\nThe start page loads twice as fast now.',
      'The start page loads twice as fast now.'],
    ['the first entry of a list when there is no sentence', '**What changed**\n\n- [x] The start page loads twice as fast\n- The menu is tidy', 'The start page loads twice as fast'],
  ])('is %s', (_what, report, line) => {
    expect(headOf(report + END)).toBe(line);
  });

  it.each(['', 'All done!', '## Summary', '```\nThe start page loads twice as fast now.\n```'])('says nothing for a report without either: %j', (report) => {
    expect(headOf(report + END)).toBeNull();
  });

  it('is the first sentence alone when all of it is too long, and is cut as the last way out', () => {
    const long = 'a very long story about it '.repeat(6);
    expect(headOf(`The start page loads twice as fast now. This is ${long}.${END}`)).toBe('The start page loads twice as fast now.');
    const cut = headOf(`This is ${long}.${END}`)!;
    expect(cut.length).toBeLessThanOrEqual(120);
    expect(cut).toMatch(/^This is a very long story about it .*…$/u);
  });

  it('never breaks into a second line', () => {
    expect(lineOf('One\r\ntwo\u2028three\n\nfour', 120)).toBe('One two three four');
  });
});

describe('what a report names to look at', () => {
  const PULL = 'https://github.com/northwind/app/pull/7';

  it.each<[string, string, string]>([
    ['a pull request', `Opened ${PULL}, please have a look.`, PULL],
    ['a page behind a name', `The new page is [here](${PULL} "The page").`, PULL],
    ['a preview in the last sentence', '**Preview:** https://start-7.example.com/new?tab=1.', 'https://start-7.example.com/new?tab=1'],
    ['a page with a bracket in its address', 'See https://example.com/start_(new) (and tell me).', 'https://example.com/start_(new)'],
    ['an address in brackets', 'It is live (https://example.com/start).', 'https://example.com/start'],
    ['an address in code', 'Open `https://example.com/start`.', 'https://example.com/start'],
    ['the same page twice', `[${PULL}](${PULL}) is ready. It is ${PULL}.`, PULL],
    ['the only one that opens everywhere', `It runs on http://localhost:5173/start, and the change is ${PULL}.`, PULL],
    ['an address in the quotes of a sentence', 'The page “https://example.com/start” is live.', 'https://example.com/start'],
    ['an address in other quotes', 'Look at »https://example.com/start« or ‘https://example.com/start’.', 'https://example.com/start'],
    ['an address before a dash', 'It is on https://example.com/start—the menu too.', 'https://example.com/start'],
    ['the one beside a page that shows a line of code', `Opened ${PULL}. It was slow because of https://github.com/northwind/app/blob/main/start.tsx#L42.`, PULL],
  ])('is %s, and that opens', (_what, text, url) => {
    expect(namedIn(text)).toEqual({ isThere: true, url });
  });

  it.each<[string, string]>([
    ['two pages', `It is live on https://example.com/start, by ${PULL}.`],
    ['a page of the computer that the agent runs on', 'It runs on http://localhost:5173 now.'],
    ['the same with a number', 'Open http://127.0.0.1:5173/start.'],
    ['a picture', '![The start page](/home/studio/out/start.png)'],
    ['a file', 'The offer is in [offer.pdf](/home/studio/out/offer.pdf).'],
    ['a file with blanks in its name', 'The offer is in [the offer](</home/studio/out/Offer for Northwind.pdf>).'],
    ['a file in the folder of the thread', 'The prices are in [the list](lists/prices.csv).'],
    ['a file on Windows', String.raw`The offer is in [offer.pdf](C:\out\offer.pdf).`],
  ])('is %s, with nothing to open from here', (_what, text) => {
    expect(namedIn(text)).toEqual({ isThere: true, url: null });
  });

  it.each<[string, string]>([
    ['no place', 'The start page loads twice as fast now.'],
    ['the line of a file that it talks of', 'It was slow because of [start.tsx:42](/home/studio/app/start.tsx:42) and [menu.tsx](/home/studio/app/menu.tsx#L7).'],
    ['the line of a file on a page', 'It was slow because of [start.tsx](https://github.com/northwind/app/blob/main/start.tsx#L42-L50).'],
    ['a file without a link', 'It was slow because of `/home/studio/app/start.tsx`.'],
    ['an address in what somebody else said', `> Look at ${PULL}\n\nI had a look.`],
    ['an address in a block of code', `\`\`\`sh\ncurl ${PULL}\n\`\`\``],
    ['code that looks like a link', 'It called `handlers[name](event.target)`.'],
    ['another conversation, a mail address and a heading', 'See [the thread](t3-thread://v2/studio/app), [Dana](mailto:dana@example.com) and [above](#summary).'],
    ['a page behind a sign-in in its address', 'See https://dana:secret@example.com/start.'],
  ])('is nothing for %s', (_what, text) => {
    expect(namedIn(text)).toEqual({ isThere: false, url: null });
  });

  it('reads a report of any length in a moment', () => {
    const started = performance.now();
    for (const text of ['['.repeat(100_000), '](('.repeat(50_000), `https://example.com/${'.'.repeat(200_000)}a`, 'https://a.b/('.repeat(20_000), `](${':1'.repeat(50_000)}x)`]) namedIn(text);
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});
