import { describe, expect, it } from 'vitest';
import { phrasesOf, plainWords, sourceOf } from '../markdown.js';

const FENCE = '```';

describe('the words of a text in one line', () => {
  it('has none of the marks', () => {
    const said: [string, string][] = [
      ['Approve **the new price list** *today*', 'Approve the new price list today'],
      ['Approve __the new price list__ _today_, ***please***', 'Approve the new price list today, please'],
      ['Use ~~the old~~ the new `price.list`', 'Use the old the new price.list'],
      ['Pass `**kwargs` and ``a`b`` on', 'Pass **kwargs and a`b on'],
      ['Read [the plan](https://plan.northwind.example/a_b "Plan") first', 'Read the plan first'],
      ['Read [the `plan` for **May**][1] first\n\n[1]: https://plan.northwind.example', 'Read the plan for May first'],
      ['Look at ![the new page](https://pictures.northwind.example/page.png)', 'Look at the new page'],
      ['![](https://pictures.northwind.example/page.png)', 'page.png'],
      ['# Launch\n\nShip it on Friday', 'Launch: Ship it on Friday'],
      ['Launch\n======\nShip it on Friday', 'Launch: Ship it on Friday'],
      ['> Ship **it**\n> on Friday', 'Ship it on Friday'],
      ['Which colour?\n\n- **Blue**\n- Green\n  - dark\n  - light', 'Which colour? Blue, Green: dark, light'],
      ['Pick a plan\n1. Shop\n2. Home\n\nI wait.', 'Pick a plan: 1. Shop 2. Home. I wait.'],
      ['- [x] Write the text\n- [ ] Ask Dana', 'Write the text, Ask Dana'],
      ['Pick a plan:\n• Shop\n• Home', 'Pick a plan: Shop, Home'],
      ['| Item | Price |\n|---|--:|\n| **Tea** | `4.00` |\n| Cup | 9.00 |', 'Item, Price; Tea, 4.00; Cup, 9.00'],
      [`Run this:\n${FENCE}sh\npnpm build\npnpm test\n${FENCE}\nthen tell me`, 'Run this: pnpm build pnpm test then tell me'],
      ['One\n\n---\n\nTwo<br>three', 'One Two three'],
      ['Fish &amp; chips \\*not marked\\*', 'Fish & chips *not marked*'],
      ['A note[^1]\n\n[^1]: with its source', 'A note'],
    ];
    for (const [text, words] of said) expect(plainWords(text), text).toBe(words);
  });

  it('closes what the writer or the end of the text left open', () => {
    const said: [string, string][] = [
      // A pair that Markdown does not take for one
      ['**Default: **use the blue one', 'Default: use the blue one'],
      ['**Note:**ship it', 'Note:ship it'],
      ['** Ship it** now', 'Ship it now'],
      ['**Read `a.b`: **then ship', 'Read a.b: then ship'],
      // The end of a text that was cut
      ['Approve **the new pri…', 'Approve the new pri…'],
      ['Approve **the new', 'Approve the new'],
      ['Approve **the `new.pri', 'Approve the new.pri'],
      ['Approve **the new price list and **ship it', 'Approve the new price list and ship it'],
      ['Approve *the new pri…', 'Approve the new pri…'],
      ['Approve ~~the new', 'Approve the new'],
      ['Run `pnpm bui', 'Run pnpm bui'],
      ['Read [the plan](https://plan.north', 'Read the plan'],
      ['Read [the plan](https://plan.north…', 'Read the plan'],
      ['Read [the pl', 'Read the pl'],
      ['See ![the new page](https://pic', 'See the new page'],
      [`Run this:\n${FENCE}sh\npnpm bui`, 'Run this: pnpm bui'],
      // A line of two texts that were cut, as in the name of a thread and what it asks
      ['Launch of **the sh…: approve the new price list, and **read the pla…', 'Launch of the sh…: approve the new price list, and read the pla…'],
      ['Launch of ~~the sh…: approve *the new pri…: and `ship it', 'Launch of the sh…: approve the new pri…: and ship it'],
      ['Launch of [the sh…: approve [the plan](https://plan.northwind.example)', 'Launch of the sh…: approve the plan'],
      ['Look at src/**/*.ts and **the new pri…', 'Look at src/**/*.ts and the new pri…'],
      // A mark that begins the line, and one whose other half was cut off
      ['**Approve the new price list\n\nDefault: yes', 'Approve the new price list Default: yes'],
      ['approve the new price list**', 'approve the new price list'],
      ['approve all of it***', 'approve all of it'],
      ['Approve ***all of it', 'Approve all of it'],
      ['Read [the **new** plan (short) of', 'Read the new plan (short) of'],
    ];
    for (const [text, words] of said) expect(plainWords(text), text).toBe(words);
  });

  it('leaves alone what is no mark', () => {
    for (const text of [
      '~5 minutes, ~10 at most', 'Fix #107 for Dana, -5 degrees', 'Prices exclude tax *', 'A -> B, 3 > 2 and a < b', "It's 5 o'clock [Urgent]", 'Keep R&D and AT&T',
      '3 options | 2 of them new', '2026-12-24 at 18:00', 'Blue • Green', 'Schreib an @dana', '24. December is free', '1. December is free', '---', '***',
      'Name*, E-mail*', '[Read more…]', '[1, 2, …, 10]', 'Pick t in [0, 1) for the fade', 'Pick t in [0, 1) for the fa…',
    ]) expect(plainWords(text), text).toBe(text);
  });

  it('keeps a sign that begins a line and belongs to its words', () => {
    for (const text of ['> 1 week', '>500', '>= 5', '> $500', '+ 10%', '- 10%', '- $5 for Dana', '# of seats: 5']) expect(plainWords(text), text).toBe(text);
    expect(plainWords('How long?\n- < 1 week\n- > 1 week')).toBe('How long? < 1 week, > 1 week');
    expect(sourceOf(`- > 1 week\n${FENCE}\n- > 1 week\n${FENCE}`)).toBe(`- \\> 1 week\n${FENCE}\n- > 1 week\n${FENCE}`);
    // These are marks.
    for (const [text, words] of [['> Ship it', 'Ship it'], ['> 1. Ship it', '1. Ship it'], ['- 3 files changed', '3 files changed'], ['## Decision needed', 'Decision needed']]) expect(plainWords(text), text).toBe(words);
  });

  it('keeps the stars that stand for a secret or for a part of a number', () => {
    for (const text of [
      'The key is ****, or sk-****1234', 'a***@northwind.example and b***@northwind.example', 'postgres://app:***@db.example/shop is down', 'app:***@one.example, app:***@two.example', 'key=***&token=***',
      'Password: ***', 'KEY="***"', 'sk-***1234', 'Visa **4242 was declined, and Dana asks for…', '***-**-1234', '+1 *** ***1234',
      'The key ghp_ab12*** leaked, revoke it?', 'sk-ab12*** and sk-cd34***',
    ]) expect(plainWords(text), text).toBe(text);
  });

  it('keeps the signs of a path, a name, a sum and code, since without them it would say something else', () => {
    for (const text of [
      // Paths and patterns for files
      'Delete *.log', 'Look at src/**/*.ts', 'Delete src/**/*.old and test/**/*.old, *.env* and *.tmp, **/*.tmp', 'I changed src/** and test/** only', 'Delete dist/*, build/* now?', 'src/**, test/**',
      'Upgrade @radix-ui/*, @types/*', 'feat/*-ui and fix/*-ui', 'Delete "dist/*" and "build/*"?', 'foo-*, bar-*', '*.ts,*.js', 'Leave out **/node_modules/** here', 'Delete **/* now', 'Accept: */*', '10.*.*.*', '~/a and ~/b',
      // Names
      'Bump __version__ to 2', 'Read __class__, __slots__ and __post_init__', 'Look in src/__tests__/a.ts, src/__mocks__ and __init__.py', 'Change def __init__(self) in the store?', 'Remove the if __name__ == "__main__" part?', 'Set _id and snake_case_name to 5', 'Look at _app.tsx…', 'Squash HEAD~3..HEAD~1?',
      // Sums
      '(a+b)**2', 'x[i]**2 + y[i]**2', '(a+b)**2, x**2', '(1+r)**years', 'price*qty*(1+tax)', '2 * 3 * 4 and 2 ** 3 ** 4', '2*30 and 4*15 make 120', 'Is 2*3*4 = 24 right?', 'Record at 1920*1080*60?', 'x**2 + y**2', 'Set x**2', '(a+b)*c*d', '3~5 days or 10~15',
      // Code
      'pass **kwargs and **args on', 'def f(*args, **kwargs)', 'f(*args, …)', 'Merge them with {**defaults, **overrides} first', 'Then call create_user(**data)', 'foo(bar(1), **opts)', 'f(x, **opts, y=1)', 'main(int argc, char **argv)',
      'SELECT count(*), sum(*)', 'SELECT a.*, b.*', 'The char **argv parameter is unused', 'Pass **opts to the client', 'pass **opts and **more on', 'Allow "*" and "*", or \'**\'', 'Include "**/*.ts", "**/*.tsx"',
      // The backslashes of a path and of a pattern
      String.raw`C:\Users\dana\.cache`, String.raw`\\server\files`, String.raw`Delete src\pages\*.tsx`, String.raw`src\__tests__\a.ts`, String.raw`Match \d+\.\d+ only`,
    ]) expect(plainWords(text), text).toBe(text);
    // Also inside of a mark and in the label of a link, and where the writer escaped them.
    expect(plainWords('**Fix src/__tests__/a.ts** and [src/**/*.ts](https://host.example), **src/**/*.ts**')).toBe('Fix src/__tests__/a.ts and src/**/*.ts, src/**/*.ts');
    expect(plainWords('Write \\*\\*so\\*\\* and \\~\\~so\\~\\~, **yes')).toBe('Write **so** and ~~so~~, yes');
    expect(plainWords(String.raw`snake\_case, 1\. First and C:\\Users\\dana`)).toBe(String.raw`snake_case, 1. First and C:\Users\dana`);
  });

  it('ends each mark where it was meant to end', () => {
    const bold = (text: string) => phrasesOf(text).map((one) => (one.bold ? `<${one.text}>` : one.text)).join('');
    const said: [string, string][] = [
      ['**Note:**yes, **Home: **no', '<Note:>yes, <Home: >no'],
      ['(**Note:**yes) and (**Default: **yes)', '(<Note:>yes) and (<Default: >yes)'],
      ['**Colour (optional)**yes, ***Home:***no', '<Colour (optional)>yes, <Home:>no'],
      ['Pass **Note: **yes, and **3 things need your…', 'Pass <Note: >yes, and <3 things need your…>'],
      // Beside code, a path, a number, a bracket, a colon and quotes
      ['**Use `x` (optional)**yes', '<Use ><x>< (optional)>yes'],
      [String.raw`**C:\Users\dana: **yes, delete **D:\old and…`, String.raw`<C:\Users\dana: >yes, delete <D:\old and…>`],
      ['Send it to **1500 people on the new pri…', 'Send it to <1500 people on the new pri…>'],
      ['***3 things need your…', '<3 things need your…>'],
      ['[Urgent]**Approve the new pri…', '[Urgent]<Approve the new pri…>'],
      ['[Urgent]**Approve**the list', '[Urgent]<Approve>the list'],
      [':warning:**Breaking:** the API changed', ':warning:<Breaking:> the API changed'],
      ['Run "**`pnpm build`**" first', 'Run "<pnpm build>" first'],
      ['Expand **the scope: **yes', 'Expand <the scope: >yes'],
      ['The invoice is __missing__', 'The invoice is <missing>'],
      ['The **`price`**s, and `a`**Approve the new pri…', 'The <price>s, and a<Approve the new pri…>'],
      ['***.env*** is missing, **~5 days and the new pri…', '<.env> is missing, <~5 days and the new pri…>'],
      ['**Note ** and more', '<Note >and more'],
      ['[**Note:**yes](https://host.example)', '<Note:>yes'],
      ['请**批准新的价格：**好', '请<批准新的价格：>好'],
      ['Launch of **the sh…: approve **the new pri…', 'Launch of <the sh…>: approve <the new pri…>'],
      ['**✅ Done: the new pri…', '<✅ Done: the new pri…>'],
      ['**Blue**/**Gre…', '<Blue>/<Gre…>'],
      // Without a cut it goes on to the end of its line.
      ['Please **approve the list\n\nDefault: yes', 'Please <approve the list> Default: yes'],
      ['Please **approve\n\nthe list** now', 'Please <approve> the list now'],
      ['Look in **src/**, **pre-** and **.env**.', 'Look in <src/>, <pre-> and <.env>.'],
      ['It is __not__ done, __all__ of it', 'It is <not> done, <all> of it'],
      ['**5*4*3** is 60', '<5*4*3> is 60'],
    ];
    for (const [text, words] of said) expect(bold(text), text).toBe(words);
  });

  it('is one line, also for a text without a mark', () => {
    expect(plainWords('  Hi Dana\r\n\r\ncan you   call me?\n')).toBe('Hi Dana can you call me?');
    expect(plainWords(' \n ')).toBe('');
    expect(phrasesOf('')).toEqual([]);
  });

  it('says how the words were marked, for a place that shows it', () => {
    expect(phrasesOf('Use **the `blue` one**, see [the *new* plan](https://plan.northwind.example) or https://a.example/b_c.')).toEqual([
      { text: 'Use ' }, { text: 'the ', bold: true }, { text: 'blue', bold: true, code: true }, { text: ' one', bold: true }, { text: ', see ' },
      { text: 'the ', href: 'https://plan.northwind.example' }, { text: 'new', italic: true, href: 'https://plan.northwind.example' },
      { text: ' plan', href: 'https://plan.northwind.example' }, { text: ' or ' }, { text: 'https://a.example/b_c', href: 'https://a.example/b_c' }, { text: '.' },
    ]);
  });

  it('keeps every word of a very long text, and reads as much of it as anyone sees in one line', () => {
    const words = 'word '.repeat(3_000);
    expect(plainWords(`**Ship** it. ${words}*end*`)).toBe(`Ship it. ${words}*end*`);
  });

  it('ends for each beginning of a text with every kind of mark, and shows none of them', () => {
    const text = 'The **new price** is *ready* and ***all of it*** is ~~old~~ `pay.total`, see [the plan](https://plan.northwind.example/a) or **use `x` and [y](https://b.example)** now';
    for (let end = 1; end <= text.length; end++) {
      const words = plainWords(`${text.slice(0, end).trimEnd()}…`);
      expect(words, text.slice(0, end)).not.toMatch(/\*[\p{L}`]|\*\*|~~|`|\]\(/u);
    }
  });

  it('keeps the numbers that stand in a list, and counts when every line has 1.', () => {
    expect(plainWords('1. Defer for now.\n\n1. Move to Tuesday.\n2. Move to Tuesday.\n3. Move to 31 Dec.'))
      .toBe('1. Defer for now. 1. Move to Tuesday. 2. Move to Tuesday. 3. Move to 31 Dec.');
    expect(plainWords('3. Third\n4. Fourth\n7. Seventh')).toBe('3. Third 4. Fourth 7. Seventh');
    expect(plainWords('1. First\n1. Second\n1. Third')).toBe('1. First 2. Second 3. Third');
    expect(plainWords('3. Same three\n3. Another three')).toBe('3. Same three 3. Another three');
    expect(plainWords('1. Outer\n   1. Inner one\n   1. Inner again\n   2. Inner two\n3. Second\n   1. Auto one\n   1. Auto two'))
      .toBe('1. Outer: 1. Inner one 1. Inner again 2. Inner two. 3. Second: 1. Auto one 2. Auto two');
    expect(plainWords('1. Outer\n\n   3. Inner three\n   7. Inner seven\n\n3. Second'))
      .toBe('1. Outer: 3. Inner three 7. Inner seven. 3. Second');
    expect(plainWords('> 1. Defer for now.\n>\n> 1. Move to Tuesday.\n> 2. Move to Tuesday.'))
      .toBe('1. Defer for now. 1. Move to Tuesday. 2. Move to Tuesday.');
  });
});
