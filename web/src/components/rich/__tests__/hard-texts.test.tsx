import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { InlineMarkdown } from '@/components/MarkdownText';
import { MessageBoundary, RichContent } from '../RichContent';
import { isTooMuchMarkdown } from '../text';

const draw = (content: string) => renderToStaticMarkup(<RichContent content={content} />);
/** A text of about this many characters, made of one piece. */
const filled = (piece: string, chars: number) => piece.repeat(Math.ceil(chars / piece.length));

/** The processor time a call takes, in milliseconds, the best of three: other programs run too. */
function cost(run: () => unknown): number {
  return Math.min(...[0, 1, 2].map(() => {
    const before = process.cpuUsage();
    run();
    const used = process.cpuUsage(before);
    return (used.user + used.system) / 1000;
  }));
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
    // One level more on each line, as far as a message goes.
    const steps = Array.from({ length: 300 }, (_, level) => `${'  '.repeat(level)}- step`).join('\n');
    expect(draw(steps)).toContain('data-as-written');
  });

  it('shows as it was written when it is very long, and at once', () => {
    for (const piece of ['a line of a log\n', '- a\n', 'a\n---\n', ']', '[a](', 'x']) {
      const text = filled(piece, 500_000);
      expect(isTooMuchMarkdown(text), piece).toBe(true);
      expect(cost(() => draw(text)), piece).toBeLessThan(400);
    }
    for (const piece of [']', '```\n', '~~~\na\n']) expect(isTooMuchMarkdown(filled(piece, 20_000)), piece).toBe(true);
    // Word for word, also where a drawn message reads a typed bullet as a list.
    expect(draw(filled('• one\r\n', 80_000))).toContain('• one\n• one\n');
  });

  it('shows a hundred of its files as cards, and the others in their line', () => {
    for (const piece of [
      '/srv/shots/a.png ', '![a](/srv/shots/a.png) ', '![a](https://a.example/a.png) ', '`/srv/out/a.csv` ', '[a](/srv/out/a.html) ', '/srv/out/a.html\n\n',
    ]) {
      expect(draw(piece.repeat(100)).split('<figure'), piece).toHaveLength(101);
      const markup = draw(`${piece.repeat(400)} the end`);
      expect(markup.split('<figure'), piece).toHaveLength(101);
      expect(markup.split(/<code>\/srv\/|data-inline-image/), piece).toHaveLength(301);
      expect(markup, piece).toContain('the end');
    }
    // A file in a table is never a card, so it takes no place of one.
    const listing = `| Shot |\n|---|\n${'| ![Step 7](/srv/shots/a.png) |\n'.repeat(120)}\nThe sum: /srv/shots/sum.png`;
    expect(draw(listing).split('<figure')).toHaveLength(3);
    expect(draw(listing).split('>Step 7</a>')).toHaveLength(121);
  });

  it('is not a message people and agents write', () => {
    const table = `| a | b |\n|---|---|\n${filled('| 1 | 2 |\n', 5_000)}`;
    const nested = Array.from({ length: 12 }, (_, level) => `${'    '.repeat(level)}- step ${level}`).join('\n');
    const quotes = Array.from({ length: 9 }, (_, level) => `${'> '.repeat(9 - level)}answer ${level}`).join('\n');
    const code = `\`\`\`json\n${filled('[[1, 2], [3]],\n', 9_000)}\`\`\``;
    const divider = `${'-'.repeat(400)}\n${'='.repeat(400)}\n${'* '.repeat(40)}\n${'>'.repeat(60)}`;
    const aligned = `\`\`\`\n${' '.repeat(260)}right\n${' '.repeat(300)}\n${'\t'.repeat(210)}\n\`\`\``;
    for (const text of [table, nested, quotes, code, divider, aligned, filled('A sentence of a long report. ', 40_000)]) {
      expect(isTooMuchMarkdown(text), text.slice(0, 40)).toBe(false);
      expect(draw(text)).not.toContain('data-as-written');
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
    boundary.componentDidUpdate({ text: 'two\nlines' });
    expect(next).not.toHaveBeenCalled();
    boundary.componentDidUpdate({ text: 'before' });
    expect(next).toHaveBeenCalledWith({ failed: false });
  });

  it('never empties the page: the Inbox has a boundary as every other view does', () => {
    const app = readFileSync(new URL('../../../App.tsx', import.meta.url), 'utf8');
    expect(app).toMatch(/<ChunkErrorBoundary key="inbox" label="Inbox">\s*<InboxView\b/);
    expect(app.match(/<InboxView\b/g)).toHaveLength(1);
  });
});

describe('one line of light Markdown', () => {
  it('takes no longer for marks that never close', () => {
    for (const piece of ['[', '[a', '[a](', '[a](b', '![', '![a](', '`', '`a', '*', '**', '*a **a ', 'https://', 'https://a.example/. ', 'a', '(']) {
      expect(cost(() => renderToStaticMarkup(<InlineMarkdown text={filled(piece, 24_000)} />)), piece).toBeLessThan(250);
    }
    expect(cost(() => renderToStaticMarkup(<InlineMarkdown text={`https://a.example/${'.'.repeat(24_000)}`} />))).toBeLessThan(250);
  });

  it('reads links as before', () => {
    const line = (text: string) => renderToStaticMarkup(<InlineMarkdown text={text} />);
    expect(line('[a](https://a.example/x_(y)) now')).toMatch(/href="https:\/\/a\.example\/x_\(y"[^>]*>a<\/a>\) now/);
    expect(line('[[DK-1] Title](https://a.example)')).toContain('href="https://a.example/"');
    expect(line('See https://a.example/b?c=1!?.')).toMatch(/href="https:\/\/a\.example\/b\?c=1"[^>]*>https:\/\/a\.example\/b\?c=1<\/a>!\?\./);
  });
});
