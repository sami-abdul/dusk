import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { BRAND, buildWebManifest, LOGO_CUTOUT, logoWedges, renderAppIconSvg } from '@dusk/shared';
import { DuskLogo } from '@/components/DuskLogo';
import { fillHtml, fillScript, shellFiles, stylesheetLast } from '../../../vite/brand-shell';

const inWeb = (path: string) => new URL(`../../../${path}`, import.meta.url);

describe('brand colours', () => {
  const css = readFileSync(inWeb('src/index.css'), 'utf8');
  const tokens = (selector: string) => {
    const block = css.slice(css.indexOf(`\n${selector} {`)).split('\n}')[0];
    return (name: string) => block.match(new RegExp(`\\n\\s*--${name}: ([^;]+);`))?.[1];
  };

  it.each([['light', ':root'], ['dark', '.dark']] as const)('equal the %s theme in the stylesheet', (theme, selector) => {
    const token = tokens(selector);
    expect({
      canvas: token('canvas'), surface: token('surface'), ink: token('ink'),
      brand: token('brand'), violet: token('violet'), urgent: token('u-urgent'),
    }).toEqual(BRAND.theme[theme]);
  });
});

describe('DuskLogo', () => {
  it('is decoration beside the product name, and an image when it stands alone', () => {
    const beside = renderToStaticMarkup(<DuskLogo />);
    expect(beside).toContain('aria-hidden="true"');
    expect(beside).not.toContain('role=');
    const alone = renderToStaticMarkup(<DuskLogo label={BRAND.name} />);
    expect(alone).toContain(`role="img" aria-label="${renderToStaticMarkup(<>{BRAND.name}</>)}"`);
    expect(alone).not.toContain('aria-hidden');
  });

  it('draws the shared wedges and cuts the opening out of them', () => {
    const markup = renderToStaticMarkup(<DuskLogo size={28} className="mb-3" />);
    expect(markup).toContain('width="28" height="28"');
    expect(markup).toContain('class="shrink-0 mb-3"');
    expect(markup).toContain('shape-rendering="crispEdges"');
    expect(markup.match(/<polygon/g)).toHaveLength(logoWedges().length);
    expect(markup).toContain(`points="${logoWedges()[5].points}" fill="${logoWedges()[5].fill}"`);
    const { opening } = LOGO_CUTOUT;
    expect(markup).toContain(`<circle cx="${opening.cx}" cy="${opening.cy}" r="${opening.r}" fill="#000">`);
  });

  it('gives each logo on a page its own mask', () => {
    const markup = renderToStaticMarkup(<><DuskLogo /><DuskLogo /></>);
    const ids = [...markup.matchAll(/<mask id="([^"]+)"/g)].map((match) => match[1]);
    expect(new Set(ids).size).toBe(2);
    for (const id of ids) {
      expect(id).toMatch(/^[\w-]+$/);
      expect(markup).toContain(`mask="url(#${id})"`);
    }
  });

  it('can be drawn without its glow', () => {
    expect(renderToStaticMarkup(<DuskLogo />)).toContain(BRAND.logo.glow);
    expect(renderToStaticMarkup(<DuskLogo glow={false} />)).not.toContain('box-shadow');
  });
});

describe('files a browser loads before React', () => {
  const html = fillHtml(readFileSync(inWeb('index.html'), 'utf8'));
  const files = shellFiles();

  it('fills the page title, install name, description and colours', () => {
    expect(html).toContain(`<title>${fillHtml('%BRAND_NAME%')}</title>`);
    expect(html).toContain(`name="apple-mobile-web-app-title" content="${fillHtml('%BRAND_SHORT_NAME%')}"`);
    expect(html).toContain(`name="description" content="${fillHtml('%BRAND_DESCRIPTION%')}"`);
    expect(html).toContain(`name="theme-color" content="${BRAND.theme.light.canvas}"`);
    expect(html).toContain(`'${BRAND.theme.dark.canvas}' : '${BRAND.theme.light.canvas}'`);
    for (const text of [html, ...Object.values(files).map((file) => file.body)]) {
      expect(text).not.toMatch(/%BRAND_|__BRAND_/);
    }
  });

  it('draws the mark in the page itself, and puts the stylesheet behind it', () => {
    expect(html).toContain(`${files['icon.svg'].body.trim()}\n        <div id="boot-words" role="status"></div>`);
    const built = stylesheetLast(html.replace('</head>', '  <link rel="modulepreload" href="/a.js">\n    <link rel="stylesheet" crossorigin href="/a.css">\n  </head>'));
    expect(built).toMatch(/<\/main>\s*<\/div>[^]*<link rel="stylesheet" crossorigin href="\/a\.css">\s*<\/body>/);
    expect(built.match(/\/a\.css/g)).toHaveLength(1);
    expect(built.indexOf('/a.js')).toBeLessThan(built.indexOf('<body>'));
  });

  it('writes the manifest and the tab icon', () => {
    expect(JSON.parse(files['manifest.json'].body)).toEqual(buildWebManifest());
    expect(files['icon.svg'].body).toMatch(/^<svg xmlns=/);
  });

  it('shows the product name on a notification that has no title', async () => {
    const handlers: Record<string, (event: unknown) => void> = {};
    const showNotification = vi.fn().mockResolvedValue(undefined);
    const worker = {
      addEventListener: (type: string, run: (event: unknown) => void) => { handlers[type] = run; },
      registration: { showNotification }, clients: { matchAll: async () => [] },
    };
    new Function('self', files['sw.js'].body)(worker);
    await new Promise((resolve) => handlers.push({ data: { json: () => ({ body: 'Pick a region' }) }, waitUntil: resolve }));
    expect(showNotification).toHaveBeenCalledWith(BRAND.name, expect.objectContaining({ body: 'Pick a region' }));
  });

  it('escapes a name with quotes, ampersands and angle brackets', async () => {
    const name = `Tom & "Jo's" <Inbox> $& $1`;
    vi.resetModules();
    vi.doMock('@dusk/shared/brand', async (importOriginal) => {
      const original = await importOriginal<typeof import('@dusk/shared/brand')>();
      return { ...original, BRAND: { ...original.BRAND, name } };
    });
    try {
      const shell = await import('../../../vite/brand-shell');
      expect(shell.fillHtml('<title>%BRAND_NAME%</title>'))
        .toBe('<title>Tom &amp; &quot;Jo&#39;s&quot; &lt;Inbox&gt; $&amp; $1</title>');
      expect(new Function(`return ${shell.fillScript('__BRAND_NAME__')}`)()).toBe(name);
    } finally {
      vi.doUnmock('@dusk/shared/brand');
      vi.resetModules();
    }
  });

  it('stops the build on a placeholder it does not know', () => {
    expect(() => fillHtml('%BRAND_SLOGAN%')).toThrow('SLOGAN');
    expect(() => fillScript('__BRAND_SLOGAN__')).toThrow('SLOGAN');
  });
});

describe('install icons', () => {
  it.each([192, 512])('the %ipx file is the current drawing (run `pnpm icons` if this fails)', (size) => {
    const png = readFileSync(inWeb(`public/icon-${size}.png`));
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([size, size]);
    const drawing = createHash('sha256').update(renderAppIconSvg(size)).digest('hex');
    expect(png.subarray(0, 200).toString('latin1')).toContain(`Source\0${drawing}`);
  });
});
