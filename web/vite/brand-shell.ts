import { readFileSync } from 'node:fs';
import type { Plugin } from 'vite';
import { BRAND, buildWebManifest, renderLogoSvg, scenicGradient } from '@dusk/shared/brand';
import { T3_WINDOW } from '@dusk/shared/types';
import { awayWords, OPENING, REMOVED, START_WITH, type Away } from '../src/lib/away-words';

/**
 * Fills the files a browser loads before React with the product's name, colours and logo, so that a
 * rename needs no edit outside `packages/shared/src/brand.ts`.
 *
 * - `index.html`: `%BRAND_NAME%` becomes the name, escaped for HTML, `%LOGO%` the mark, and
 *   `%T3_WINDOW%` the address of T3's desktop app.
 * - `shell/sw.js`: `__BRAND_NAME__` becomes the name as a quoted JavaScript string, and
 *   `__AWAY_PAGE__` the page from `shell/away.html`, with the words the open page has for the same.
 * - `/manifest.json` and `/icon.svg` are written from the brand module.
 */

const VALUES: Record<string, string> = {
  NAME: BRAND.name,
  SHORT_NAME: BRAND.shortName,
  DESCRIPTION: BRAND.description,
  CANVAS_LIGHT: BRAND.theme.light.canvas,
  CANVAS_DARK: BRAND.theme.dark.canvas,
  SURFACE_LIGHT: BRAND.theme.light.surface,
  SURFACE_DARK: BRAND.theme.dark.surface,
  INK_LIGHT: BRAND.theme.light.ink,
  INK_DARK: BRAND.theme.dark.ink,
  SKY_LIGHT: scenicGradient('light'),
  SKY_DARK: scenicGradient('dark'),
};

function valueOf(key: string): string {
  const value = VALUES[key];
  if (value === undefined) throw new Error(`Unknown brand placeholder: ${key}`);
  return value;
}

function escapeHtml(text: string): string {
  const entities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return text.replace(/[&<>"']/g, (char) => entities[char]);
}

export function fillHtml(source: string): string {
  return source
    .replace(/%BRAND_([A-Z_]+)%/g, (_match, key: string) => escapeHtml(valueOf(key)))
    .replaceAll('%T3_WINDOW%', T3_WINDOW)
    .replace('%LOGO%', () => renderLogoSvg().trim());
}

/**
 * Puts the stylesheet of the app behind everything else in the body. A browser draws what stands above
 * it without waiting for it, so a slow network shows the mark first. The program still waits for it.
 */
export function stylesheetLast(html: string): string {
  const links: string[] = [];
  const rest = html.replace(/\s*<link rel="stylesheet"[^>]*>/g, (link) => {
    links.push(link.trim());
    return '';
  });
  return rest.replace('</body>', () => `${links.map((link) => `  ${link}\n  `).join('')}</body>`);
}

export function fillScript(source: string): string {
  return source.replace(/__BRAND_([A-Z]+(?:_[A-Z]+)*)__/g, (_match, key: string) => JSON.stringify(valueOf(key)));
}

const inShell = (file: string) => readFileSync(new URL(`../shell/${file}`, import.meta.url), 'utf8');

/** What a browser shows when it opens the product and gets no answer. `{name}` stands for the computer. */
export function awayPage(): string {
  const words = (computer: string | null) =>
    Object.fromEntries((['updating', 'stopped', 'silent', 'offline'] satisfies Away[]).map((away) => [away, awayWords(away, computer)]));
  const all = JSON.stringify({
    here: words(null), named: words('{name}'), nameless: words(''), opening: OPENING, startWith: START_WITH, removed: REMOVED,
  });
  return fillHtml(inShell('away.html'))
    // A name with `</script>` in it must not end the script.
    .replace('__WORDS__', () => all.replaceAll('<', '\\u003c'));
}

/** The generated files, by the path they are served from. */
export function shellFiles(): Record<string, { type: string; body: string }> {
  return {
    'manifest.json': { type: 'application/manifest+json', body: `${JSON.stringify(buildWebManifest(), null, 2)}\n` },
    'icon.svg': { type: 'image/svg+xml', body: renderLogoSvg() },
    'sw.js': {
      type: 'text/javascript',
      body: fillScript(inShell('sw.js')).replace('__AWAY_PAGE__', () => JSON.stringify(awayPage())),
    },
  };
}

export function brandShell(): Plugin[] {
  return [{
    name: 'brand-shell',
    transformIndexHtml: { order: 'pre', handler: fillHtml },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const file = shellFiles()[(req.url ?? '').split('?')[0].slice(1)];
        if (!file) return next();
        res.setHeader('Content-Type', file.type);
        res.setHeader('Cache-Control', 'no-cache');
        res.end(file.body);
      });
    },
    generateBundle() {
      for (const [fileName, { body }] of Object.entries(shellFiles())) {
        this.emitFile({ type: 'asset', fileName, source: body });
      }
    },
  }, {
    name: 'stylesheet-last',
    transformIndexHtml: { order: 'post', handler: stylesheetLast },
  }];
}
