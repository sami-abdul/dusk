import { readFileSync } from 'node:fs';
import type { Plugin } from 'vite';
import { BRAND, buildWebManifest, renderLogoSvg } from '@dusk/shared/brand';

/**
 * Fills the files a browser loads before React with the product's name, colours and logo, so that a
 * rename needs no edit outside `packages/shared/src/brand.ts`.
 *
 * - `index.html`: `%BRAND_NAME%` becomes the name, escaped for HTML.
 * - `shell/sw.js`: `__BRAND_NAME__` becomes the name as a quoted JavaScript string.
 * - `/manifest.json` and `/icon.svg` are written from the brand module.
 */

const VALUES: Record<string, string> = {
  NAME: BRAND.name,
  SHORT_NAME: BRAND.shortName,
  DESCRIPTION: BRAND.description,
  CANVAS_LIGHT: BRAND.theme.light.canvas,
  CANVAS_DARK: BRAND.theme.dark.canvas,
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
  return source.replace(/%BRAND_([A-Z_]+)%/g, (_match, key: string) => escapeHtml(valueOf(key)));
}

export function fillScript(source: string): string {
  return source.replace(/__BRAND_([A-Z]+(?:_[A-Z]+)*)__/g, (_match, key: string) => JSON.stringify(valueOf(key)));
}

/** The generated files, by the path they are served from. */
export function shellFiles(): Record<string, { type: string; body: string }> {
  return {
    'manifest.json': { type: 'application/manifest+json', body: `${JSON.stringify(buildWebManifest(), null, 2)}\n` },
    'icon.svg': { type: 'image/svg+xml', body: renderLogoSvg() },
    'sw.js': {
      type: 'text/javascript',
      body: fillScript(readFileSync(new URL('../shell/sw.js', import.meta.url), 'utf8')),
    },
  };
}

export function brandShell(): Plugin {
  return {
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
  };
}
