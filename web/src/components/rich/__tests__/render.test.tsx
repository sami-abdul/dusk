import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { normalizeTypedBullets } from '@dusk/shared/markdown';
import { FilesOn, RichContent } from '../RichContent';
import { resolveImage } from '../ImageCard';
import { localPathFromUrl, transformLocalMedia, type MdNode } from '../remarkLocalMedia';

const render = (content: string) => renderToStaticMarkup(<RichContent content={content} />);

const paragraph = (...children: MdNode[]): MdNode => ({ type: 'paragraph', children });
const text = (value: string): MdNode => ({ type: 'text', value });
const root = (...children: MdNode[]): MdNode => ({ type: 'root', children });

describe('local media in a Markdown tree', () => {
  it('lifts a bare image path out of its sentence and keeps the words around it', () => {
    const tree = transformLocalMedia(
      root(paragraph(text('Before /srv/shots/home.png after.')))
    );
    expect(tree.children?.map((n) => n.type)).toEqual(['paragraph', 'mediaGroup', 'paragraph']);
    expect(tree.children?.[0].children?.[0].value).toBe('Before');
    expect(tree.children?.[1].children?.[0]).toMatchObject({ type: 'image', url: '/srv/shots/home.png', alt: 'home.png' });
    expect(tree.children?.[2].children?.[0].value).toBe('after.');
  });

  it('groups images that sit together and drops the punctuation left behind', () => {
    const tree = transformLocalMedia(
      root(paragraph(text('See (/srv/shots/a.png\n/srv/shots/b.jpg).')))
    );
    expect(tree.children?.map((n) => n.type)).toEqual(['paragraph', 'mediaGroup']);
    expect(tree.children?.[0].children?.[0].value).toBe('See (');
    expect(tree.children?.[1].children?.map((n) => n.url)).toEqual(['/srv/shots/a.png', '/srv/shots/b.jpg']);
  });

  it('turns a backticked path and a link to a local file into media, and leaves web links alone', () => {
    const tree = transformLocalMedia(
      root(
        paragraph({ type: 'inlineCode', value: '/srv/out/report.csv' }),
        paragraph({ type: 'link', url: 'file:///srv/out/page.html', children: [text('the page')] }),
        paragraph({ type: 'link', url: 'https://example.com/a/b.png', children: [text('https://example.com/a/b.png')] }),
        paragraph({ type: 'inlineCode', value: 'npm run build' })
      )
    );
    expect(tree.children?.[0]).toMatchObject({ type: 'mediaGroup' });
    expect(tree.children?.[0].children?.[0].data?.hProperties).toEqual({ dataPath: '/srv/out/report.csv', dataKind: 'table' });
    expect(tree.children?.[1].children?.[0].data?.hProperties).toEqual({ dataPath: '/srv/out/page.html', dataKind: 'html', dataLabel: 'the page' });
    expect(tree.children?.[2]).toMatchObject({ type: 'paragraph' });
    expect(tree.children?.[2].children?.[0].type).toBe('link');
    expect(tree.children?.[3].children?.[0]).toMatchObject({ type: 'inlineCode', value: 'npm run build' });
  });

  it('never reads a path inside a code block, and keeps single line breaks', () => {
    const tree = transformLocalMedia(
      root({ type: 'code', value: 'open /srv/shots/home.png' }, paragraph(text('line one\nline two')))
    );
    expect(tree.children?.[0]).toMatchObject({ type: 'code', value: 'open /srv/shots/home.png' });
    expect(tree.children?.[1].children?.map((n) => n.type)).toEqual(['text', 'break', 'text']);
  });

  it('keeps a percent sign or a space in a file name through the address round trip', () => {
    const tree = transformLocalMedia(root(paragraph(text('/srv/shots/50%25.png'))));
    const url = tree.children?.[0].children?.[0].url ?? '';
    expect(url).toBe('/srv/shots/50%2525.png');
    expect(localPathFromUrl(url)).toBe('/srv/shots/50%25.png');
    expect(localPathFromUrl('file:///srv/my%20shots/a.png')).toBe('/srv/my shots/a.png');
    expect(localPathFromUrl('https://example.com/a/b.png')).toBeNull();
    expect(localPathFromUrl('/srv/notes/readme.txt')).toBeNull();
  });
});

describe('image sources', () => {
  it('sends a local path through the media route and marks a remote address', () => {
    expect(resolveImage({ source: '/srv/shots/home page.png' })).toMatchObject({
      src: '/api/media?path=%2Fsrv%2Fshots%2Fhome%20page.png',
      name: 'home page.png',
      remote: false,
    });
    expect(resolveImage({ source: 'https://example.com/img/logo.png?v=2', alt: 'Logo' })).toMatchObject({
      src: 'https://example.com/img/logo.png?v=2',
      name: 'logo.png',
      alt: 'Logo',
      remote: true,
      host: 'example.com',
    });
  });

  it('refuses a source it cannot load instead of guessing', () => {
    expect(resolveImage({ source: 'shots/relative.png' }).src).toBeNull();
    expect(resolveImage({ source: '//example.com/a.png' }).src).toBeNull();
    expect(resolveImage({ source: '' }).src).toBeNull();
  });
});

describe('typed bullets', () => {
  it('rewrites chat bullets to list items outside code fences only', () => {
    expect(normalizeTypedBullets('• one\n  • two\n```\n• stays\n```\n• three')).toBe(
      '- one\n  - two\n```\n• stays\n```\n- three'
    );
    expect(normalizeTypedBullets('no bullets here')).toBe('no bullets here');
  });
});

describe('RichContent rendering', () => {
  it('renders a GFM table in the Fluid table with numbers marked and both copy actions', () => {
    const html = render('| Plan | Seats | Price |\n| --- | ---: | --- |\n| Starter | 3 | $29 |\n| Team | 12 | $99 |');
    expect(html).toContain('data-md-table');
    expect(html).toContain('2 rows · 3 columns');
    expect(html).toContain('Copy as CSV');
    expect(html).toContain('Copy as Markdown');
    expect(html).toContain('border-separate');
    // Seats and Price are numeric columns; Plan is not
    expect(html.match(/data-numeric="true"/g)?.length).toBe(4);
    expect(html).toContain('data-fluid-hover-index="0"');
    expect(html).toContain('data-fluid-hover-index="1"');
  });

  it('never renders raw HTML from a message as markup', () => {
    const html = render('Hello <img src=x onerror="alert(1)"> and <script>alert(2)</script>\n\n<div onclick="x()">block</div>');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<img src="x"');
    expect(html).not.toContain('onerror="');
    expect(html).not.toContain('onclick="');
    expect(html).toContain('&lt;script&gt;');
  });

  it('drops unsafe link targets and opens web links in a new tab', () => {
    const html = render('[bad](javascript:alert(1)) [data](data:text/html;base64,AAAA) [ok](https://example.com/x) [mail](mailto:a@example.com)');
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('data:text/html');
    expect(html).toContain('<a href="https://example.com/x" target="_blank" rel="noopener noreferrer">ok</a>');
    expect(html).toContain('href="mailto:a@example.com"');
    expect(html).toContain('<span>bad</span>');
  });

  it('shows a local image path as an image card that loads through the media route', () => {
    const html = render('Screenshot: /srv/shots/home.png');
    expect(html).toContain('data-image-gallery="1"');
    expect(html).toContain('src="/api/media?path=%2Fsrv%2Fshots%2Fhome.png"');
    expect(html).toContain('aria-label="Open image home.png"');
    expect(html).toContain('<p>Screenshot:</p>');
  });

  it('keeps the stars and underscores of a path, and shows the picture it leads to', () => {
    const paths = 'Look at web/__tests__/a.ts, src/**/*.ts and lib/**/*.ts';
    expect(render(paths)).toContain(paths);
    expect(render('See /srv/__shots__/home.png')).toContain('path=%2Fsrv%2F__shots__%2Fhome.png');
  });

  it('keeps a sign that belongs to the words, and leaves code as it is', () => {
    const html = render('How long?\n\n- < 1 week\n- > 1 week\n\n```\n- > 1 week\n```');
    expect(html).toContain('&gt; 1 week</li>');
    expect(html).not.toContain('<blockquote');
    expect(html).not.toContain('\\');
    expect(render(String.raw`Look at C:\Users\dana\.cache`)).toContain(String.raw`C:\Users\dana\.cache`);
  });

  it('lays two or more images out as a grid and holds remote ones until asked', () => {
    const html = render('![one](/srv/shots/a.png)\n![two](/srv/shots/b.png)\n\n![remote](https://example.com/c.png)');
    expect(html).toContain('data-image-gallery="2"');
    expect(html).toContain('grid-cols-2');
    expect(html).toContain('data-image-state="blocked"');
    expect(html).toContain('Load remote image');
    expect(html).not.toContain('src="https://example.com/c.png"');
  });

  it('shows the paths of files on another machine, says where they are, and never opens the same path here', () => {
    const away = (content: string) => renderToStaticMarkup(<FilesOn value="Studio"><RichContent content={content} /></FilesOn>);
    const one = away('Screenshot: /srv/shots/home.png');
    expect(one).toContain('<p>Screenshot:</p>');
    expect(one).toMatch(/<code[^>]*>\/srv\/shots\/home\.png<\/code>/);
    expect(one).toContain('This file is on Studio.');
    const more = away('![one](/srv/shots/a.png) /srv/tables/sums.csv [the page](/srv/pages/start.html)');
    for (const path of ['/srv/shots/a.png', '/srv/tables/sums.csv', '/srv/pages/start.html']) expect(more).toContain(`>${path}</code>`);
    expect(more).toContain('These files are on Studio.');
    // The part says so once, below its last file.
    expect(more.match(/data-files-elsewhere/g)).toHaveLength(1);
    // In a heading or a cell of a table each file says it for itself.
    const among = away('## Look at ![the plan](/srv/shots/plan.png)\n\n| Page | Files |\n| --- | --- |\n| Home | /srv/shots/home.png and `/srv/tables/sums.csv` |');
    expect(among).toMatch(/<h2[^>]*>Look at <span>the plan <code>\/srv\/shots\/plan\.png<\/code> on Studio<\/span><\/h2>/);
    expect(among).toContain('<span><code>/srv/shots/home.png</code> on Studio</span> and <span><code>/srv/tables/sums.csv</code> on Studio</span>');
    for (const html of [one, more, among]) expect(html).not.toContain('/api/media');
    // What is on the web, or written out in the message, is there on every machine.
    const both = '![remote](https://example.com/c.png)\n\n```csv\nname,amount\nPartner One,1200\n```';
    expect(away(both)).toBe(render(both));
  });

  it('frames code with its language and tints a diff', () => {
    const html = render('```ts\nconst a = 1;\n```\n\n```diff\n@@ -1 +1 @@\n-old\n+new\n```');
    expect(html).toContain('data-code-frame="ts"');
    expect(html).toContain('TypeScript');
    expect(html).toContain('data-code-frame="diff"');
    expect(html).toContain('data-diff="add"');
    expect(html).toContain('data-diff="remove"');
  });

  it('keeps single line breaks and turns typed bullets into a list', () => {
    const html = render('first line\nsecond line\n\n• alpha\n• beta');
    expect(html).toMatch(/first line<br\/?>\s*second line/);
    expect(html).toContain('<li>alpha</li>');
    expect(html).toContain('<li>beta</li>');
  });

  it('keeps the numbers of a list as they were written, and counts where all are alike', () => {
    const items = (content: string) => render(content).match(/<ol[^>]*>|<li[^>]*>/g);
    expect(items('1. Default: the red one\n3. Not now\n\n2. Dana Reyes')).toEqual(['<ol>', '<li>', '<li value="3">', '<li value="2">']);
    expect(items('2. Shop\n3. Home\n7. Garden\n8. Roof')).toEqual(['<ol start="2">', '<li>', '<li>', '<li value="7">', '<li>']);
    expect(items('1. Shop\n1. Home\n1. Garden')).toEqual(['<ol>', '<li>', '<li>', '<li>']);
    expect(items('• Shop\n  1. today\n  4. on Friday')).toEqual(['<li>', '<ol>', '<li>', '<li value="4">']);
  });

  it('falls back to the code frame for CSV and HTML until their viewers load', () => {
    const csv = render('```csv\nname,amount\nPartner One,1200\n```');
    expect(csv).toContain('data-code-frame="csv"');
    const page = render('```html\n<!doctype html><html><body><h1>Hi</h1></body></html>\n```');
    expect(page).toContain('data-code-frame="html"');
    expect(page).not.toContain('<h1>Hi</h1>');
  });
});
