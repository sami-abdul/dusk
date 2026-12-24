import { describe, expect, it } from 'vitest';
import { headOf, lineOf } from './report.js';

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
