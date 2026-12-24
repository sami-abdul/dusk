import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { InlineMarkdown } from '@/components/MarkdownText';
import { MessageBoundary, readMarkdown, RichContent } from '../RichContent';

const draw = (content: string) => renderToStaticMarkup(<RichContent content={content} />);
/** Whether a text takes too much. Drawing a long one takes far longer than reading it. */
const isAsWritten = (content: string) => readMarkdown(content) === null;
/** A text of about this many characters, made of one piece. */
const filled = (piece: string, chars: number) => piece.repeat(Math.ceil(chars / piece.length));
/** The longest text that reaches the page by itself, line by line. */
function lines(line: (at: number) => string): string {
  let text = '';
  for (let at = 0; text.length < 23_800; at++) text += line(at);
  return text;
}

const MARKS = [...'[]()*_~`>-|<!\\=#:^a \n', 'sentence'];
/** A text by chance, always the same one for a number: up to three pieces of a few marks, each of them once, often, or all through the text. */
function byChance(seed: number): string {
  let next = seed;
  const pick = (of: number) => (next = (next * 48_271) % 2_147_483_647) % of;
  const pieces = Array.from({ length: 1 + pick(3) }, () => Array.from({ length: 1 + pick(5) }, () => MARKS[pick(MARKS.length)]).join(''));
  return pieces.map((piece) => filled(piece, [1, 99 * piece.length, 12_000, 24_000][pick(4)])).join('').slice(0, 24_000);
}

/** The processor time a call takes, in milliseconds. */
function cost(run: () => unknown): number {
  const before = process.cpuUsage();
  run();
  const used = process.cpuUsage(before);
  return (used.user + used.system) / 1000;
}

afterEach(() => vi.restoreAllMocks());

describe('a message that is too much for Markdown', () => {
  it.each(['> ', '>', '- ', '+ ', '* ', '1. ', '12) ', '> - ', '- 1. > ', '[^a]: '])('shows as it was written when its marks stand thousands deep (%j)', (piece) => {
    const markup = draw(`${filled(piece, 20_000)}the end`);
    expect(markup).toContain('data-as-written');
    expect(markup).toContain('the end');
    expect(markup).not.toMatch(/<(?:blockquote|ul|ol)/);
  });

  it('shows as it was written when each line goes one level deeper', () => {
    // As far as a message goes.
    const steps = Array.from({ length: 300 }, (_, level) => `${'  '.repeat(level)}- step`).join('\n');
    expect(isAsWritten(steps)).toBe(true);
    // A line of inline code opens no block of code.
    expect(isAsWritten(`\`\`\`a\`\`\`\n\n${'> '.repeat(300)}the end`)).toBe(true);
  });

  it('shows as it was written when it is very long, and at once', () => {
    for (const piece of ['a line of a log\n', '- a\n', 'a\n---\n', ']', '[a](', 'x']) {
      const text = filled(piece, 500_000);
      expect(cost(() => expect(isAsWritten(text), piece).toBe(true)), piece).toBeLessThan(2_000);
    }
    // Word for word, also where a drawn message reads a typed bullet as a list.
    expect(draw(filled('• one\r\n', 80_000))).toContain('• one\n• one\n');
  });

  // One text for each price in `markdown-limits.ts`: without that price it is drawn, some of them only after a long time.
  it.each([
    3_774, 5_796, 64_783, 71_428, 89_504, 213_167, 243_524, 1_362_798, 2_885_941, 10_096_348, 11_284_798, 15_778_833, 135_354_442, 346_148_898,
  ])('shows as it was written when it takes the reader too many steps (text %i)', (seed) => {
    expect(isAsWritten(byChance(seed))).toBe(true);
  });

  it.each(Object.entries({
    'brackets in brackets': filled(`[${'x'.repeat(20)} `, 12_000) + filled(`] ${'x'.repeat(20)} `, 12_000),
    'a wide table with short rows': `${'| a '.repeat(200)}|\n${'|---'.repeat(200)}|\n${filled('| b |\n', 14_000)}`,
    'a long address, used many times': `[a]: https://a.example/${'b'.repeat(12_000)}\n\n${'[a] '.repeat(1_000)}`,
  }))('shows as it was written when it takes too many steps: %s', (_what, text) => {
    expect(isAsWritten(text)).toBe(true);
  });

  it('shows a hundred of its files as cards, and the others in their line', () => {
    const shots = '![Step 7](/srv/shots/a.png) '.repeat(20);
    const markup = draw(`${shots.repeat(4)}\n\n${'[March](/srv/out/03.csv) '.repeat(30)}\n\n${shots} the end`);
    expect(markup.split('<figure')).toHaveLength(101);
    expect(markup.split('March <code>/srv/out/03.csv</code>')).toHaveLength(11);
    expect(markup.split('data-inline-image="true">Step 7</a>')).toHaveLength(21);
    expect(markup).toContain('the end');
    // A file in a table is never a card, so it takes no place of one.
    const listing = draw(`| Shot |\n|---|\n${'| ![Step 7](/srv/shots/a.png) |\n'.repeat(101)}\nThe sum: /srv/shots/sum.png`);
    expect(listing.split('data-inline-image="true">Step 7</a>')).toHaveLength(102);
    expect(listing).toContain('data-image-card');
  });

  it.each(Object.entries({
    'steps in steps': Array.from({ length: 12 }, (_, level) => `${'    '.repeat(level)}- step ${level}`).join('\n'),
    'answers in answers': Array.from({ length: 9 }, (_, level) => `${'> '.repeat(9 - level)}answer ${level}`).join('\n'),
    dividers: `${'-'.repeat(400)}\n${'='.repeat(400)}\n${'* '.repeat(140)}\n\n${'- '.repeat(140)}\n${'>'.repeat(60)}`,
    'a table': `| a | b |\n|---|---|\n${filled('| 1 | 2 |\n', 5_000)}`,
    'long code': `\`\`\`json\n${filled('[[1, 2], [3]],\n', 9_000)}\`\`\``,
    'code in a list': `- \`\`\`\n  ${'>'.repeat(120)}\n  ${'- '.repeat(120)}ready\n  \`\`\`\n\n[one] step`,
    'a log in code': `\`\`\`\n${'12:00:01] started\n'.repeat(1_100)}\`\`\``,
    'aligned code': `\`\`\`\n${' '.repeat(260)}right\n${' '.repeat(300)}\n${'\t'.repeat(210)}\n\`\`\``,
    'a long report': filled('A sentence of a long report. ', 40_000),
    // As long as a message comes to the page by itself.
    'a report with all kinds of marks': lines((i) =>
      `## Part ${i}\n\n**Two** files were changed, see \`export.ts\` and [the change](https://a.example/pull/${i}).\n\n- one\n  - two *of them*\n- four\n\n| File | Lines |\n|---|---|\n| a.ts | 12 |\n\n`),
    'a list of links': lines((i) => `- **Point ${i}**: \`file-${i}.ts\` was changed, see https://a.example/${i}\n`),
    'a wide table': `| a | b | c | d | e | f |\n|---|---|---|---|---|---|\n${lines((i) => `| ${i} | \`x_${i}\` | **yes** | 12.5 | [a](https://a.example/${i}) | none |\n`)}`,
    'a log of its own': lines((i) => `12:00:${10 + (i % 50)} worker ${i % 7} wrote ${i} rows to made_up_table_${i % 40}\n`),
    'a conversation by mail': lines((i) => `${'> '.repeat(i % 12)}On Monday somebody wrote line ${i} of it\n`),
  }))('is none that people and agents write: %s', (_what, text) => {
    expect(isAsWritten(text)).toBe(false);
  });
});

describe('a message whose drawing fails', () => {
  it('shows as it was written and leaves the rest of the page alone', () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const boundary = new MessageBoundary({ text: 'two\nlines', children: 'drawn' });
    expect(boundary.render()).toBe('drawn');
    Object.assign(boundary.state, MessageBoundary.getDerivedStateFromError());
    boundary.componentDidCatch(new RangeError('too deep'));
    expect(said).toHaveBeenCalledOnce();
    expect(renderToStaticMarkup(boundary.render())).toBe(
      '<p data-as-written="true" class="whitespace-pre-wrap [overflow-wrap:anywhere]">two\nlines</p>'
    );
    // The next text of the same message is drawn again.
    const next = vi.spyOn(boundary, 'setState').mockImplementation(() => undefined);
    boundary.componentDidUpdate({ text: 'two\nlines' }, { failed: true });
    // The text that has just failed is not tried a second time.
    boundary.componentDidUpdate({ text: 'before' }, { failed: false });
    expect(next).not.toHaveBeenCalled();
    boundary.componentDidUpdate({ text: 'before' }, { failed: true });
    expect(next).toHaveBeenCalledWith({ failed: false });
  });

  it('never empties the page: the Inbox has a boundary as every other view does', () => {
    const app = readFileSync(new URL('../../../App.tsx', import.meta.url), 'utf8');
    // Another card picked in the palette, or opened by an alert, tries again.
    expect(app).toMatch(/<ChunkErrorBoundary key="inbox" label="Inbox" resetKey=\{`\$\{selectedCardId\} \$\{jumpRequest\?\.nonce\}`\}>\s*<InboxView\b/);
    expect(app.match(/<InboxView\b/g)).toHaveLength(1);
  });
});

describe('one line of light Markdown', () => {
  it('takes no longer for marks that never close', () => {
    for (const text of [filled('[', 60_000), filled('[a](', 60_000), `https://a.example/${'.'.repeat(60_000)}`]) {
      expect(cost(() => renderToStaticMarkup(<InlineMarkdown text={text} />)), text.slice(0, 20)).toBeLessThan(2_000);
    }
  });

  it('is read in a moment, or shows as it was written', () => {
    for (const seed of [5_796, 64_783, 213_167, 243_524, 1_362_798]) {
      expect(cost(() => renderToStaticMarkup(<InlineMarkdown text={byChance(seed)} />)), String(seed)).toBeLessThan(1_000);
    }
  });

  it('reads links as a whole message does', () => {
    const line = (text: string) => renderToStaticMarkup(<InlineMarkdown text={text} />);
    expect(line('[a](https://a.example/x_(y)) now')).toMatch(/href="https:\/\/a\.example\/x_\(y\)"[^>]*>a<\/a> now/);
    expect(line('[[DK-1] Title](https://a.example)')).toMatch(/href="https:\/\/a\.example\/"[^>]*>\[DK-1\] Title<\/a>/);
    expect(line('See https://a.example/b?c=1!?.')).toMatch(/href="https:\/\/a\.example\/b\?c=1"[^>]*>https:\/\/a\.example\/b\?c=1<\/a>!\?\./);
  });
});
