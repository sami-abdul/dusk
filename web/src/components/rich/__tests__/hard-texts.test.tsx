import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { isTooMuchMarkdown } from '@dusk/shared/markdown';
import { InlineMarkdown } from '@/components/MarkdownText';
import { MessageBoundary, RichContent } from '../RichContent';

const draw = (content: string) => renderToStaticMarkup(<RichContent content={content} />);
/** A text of about this many characters, made of one piece. */
const filled = (piece: string, chars: number) => piece.repeat(Math.ceil(chars / piece.length));

/** The processor time a call takes, in milliseconds. */
function cost(run: () => unknown): number {
  const before = process.cpuUsage();
  run();
  const used = process.cpuUsage(before);
  return (used.user + used.system) / 1000;
}

afterEach(() => vi.restoreAllMocks());

describe('a message that is too much for Markdown', () => {
  it('shows as it was written when its marks stand thousands deep', () => {
    for (const piece of ['> ', '>', '- ', '+ ', '* ', '1. ', '12) ', '> - ', '- 1. > ', '[^a]: ']) {
      const text = `${filled(piece, 20_000)}the end`;
      const markup = draw(text);
      expect(markup, piece).toContain('data-as-written');
      expect(markup, piece).toContain('the end');
      expect(markup, piece).not.toMatch(/<(?:blockquote|ul|ol)/);
    }
    // A line of inline code opens no block of code.
    expect(draw(`\`\`\`a\`\`\`\n\n${'> '.repeat(300)}the end`)).toContain('data-as-written');
    // One level more on each line, as far as a message goes.
    const steps = Array.from({ length: 300 }, (_, level) => `${'  '.repeat(level)}- step`).join('\n');
    expect(draw(steps)).toContain('data-as-written');
  });

  it('shows as it was written when it is very long, and at once', () => {
    for (const piece of ['a line of a log\n', '- a\n', 'a\n---\n', ']', '[a](', 'x']) {
      const text = filled(piece, 500_000);
      expect(isTooMuchMarkdown(text), piece).toBe(true);
      expect(cost(() => draw(text)), piece).toBeLessThan(2_000);
    }
    for (const piece of [']', '```\n', '~~~\na\n']) expect(isTooMuchMarkdown(filled(piece, 20_000)), piece).toBe(true);
    // Word for word, also where a drawn message reads a typed bullet as a list.
    expect(draw(filled('• one\r\n', 80_000))).toContain('• one\n• one\n');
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

  it('is not a message people and agents write', () => {
    const nested = Array.from({ length: 12 }, (_, level) => `${'    '.repeat(level)}- step ${level}`).join('\n');
    const quotes = Array.from({ length: 9 }, (_, level) => `${'> '.repeat(9 - level)}answer ${level}`).join('\n');
    const rules = `${'-'.repeat(400)}\n${'='.repeat(400)}\n${'* '.repeat(140)}\n\n${'- '.repeat(140)}\n${'>'.repeat(60)}`;
    for (const text of [nested, quotes, rules]) expect(draw(text)).not.toContain('data-as-written');
    const table = `| a | b |\n|---|---|\n${filled('| 1 | 2 |\n', 5_000)}`;
    const code = `\`\`\`json\n${filled('[[1, 2], [3]],\n', 9_000)}\`\`\``;
    const inList = `- \`\`\`\n  ${'>'.repeat(120)}\n  ${'- '.repeat(120)}ready\n  \`\`\`\n\n[one] step`;
    const log = `\`\`\`\n${'12:00:01] started\n'.repeat(1_100)}\`\`\``;
    const aligned = `\`\`\`\n${' '.repeat(260)}right\n${' '.repeat(300)}\n${'\t'.repeat(210)}\n\`\`\``;
    for (const text of [table, code, inList, log, aligned, filled('A sentence of a long report. ', 40_000)]) {
      expect(isTooMuchMarkdown(text), text.slice(0, 40)).toBe(false);
    }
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

  it('reads links as a whole message does', () => {
    const line = (text: string) => renderToStaticMarkup(<InlineMarkdown text={text} />);
    expect(line('[a](https://a.example/x_(y)) now')).toMatch(/href="https:\/\/a\.example\/x_\(y\)"[^>]*>a<\/a> now/);
    expect(line('[[DK-1] Title](https://a.example)')).toMatch(/href="https:\/\/a\.example\/"[^>]*>\[DK-1\] Title<\/a>/);
    expect(line('See https://a.example/b?c=1!?.')).toMatch(/href="https:\/\/a\.example\/b\?c=1"[^>]*>https:\/\/a\.example\/b\?c=1<\/a>!\?\./);
  });
});
