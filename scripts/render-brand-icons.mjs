#!/usr/bin/env node
/**
 * Draws the install icons, and those for T3's window, from the logo in packages/shared/src/brand.ts.
 *
 *   pnpm icons
 *
 * Run it after changing the logo or the light canvas colour, and commit web/public/icon-*.png and
 * scripts/inside-t3/icons/. A new product name does not need it, because the icons hold no text. Each
 * file records which drawing it came from, and a test fails when that is no longer the current one.
 * Needs a local Chrome.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { renderAppIconSvg } from '../packages/shared/dist/brand.js';
import { openBrowser, pngChunk, REPO_ROOT } from './lib/synthetic-app.mjs';

/** A PNG starts with an 8-byte signature and a 25-byte header. Text may follow them. */
const PNG_HEAD = 33;

const browser = await openBrowser();
try {
  for (const size of [16, 32, 48, 180, 192, 512]) {
    const svg = renderAppIconSvg(size);
    // An install of the app takes the two large ones. T3's window needs all of them.
    const file = path.join(REPO_ROOT, size < 192 ? `scripts/inside-t3/icons/${size}.png` : `web/public/icon-${size}.png`);
    await browser.cdp.setViewport({ width: size, height: size });
    await browser.navigate(
      `data:text/html,${encodeURIComponent(`<!doctype html><style>body{margin:0}svg{display:block}</style>${svg}`)}`
    );
    await browser.cdp.screenshot(file);
    const png = fs.readFileSync(file);
    const source = pngChunk('tEXt', Buffer.from(`Source\0${crypto.createHash('sha256').update(svg).digest('hex')}`, 'latin1'));
    fs.writeFileSync(file, Buffer.concat([png.subarray(0, PNG_HEAD), source, png.subarray(PNG_HEAD)]));
    console.log(path.relative(REPO_ROOT, file));
  }
} finally {
  await browser.close();
}
