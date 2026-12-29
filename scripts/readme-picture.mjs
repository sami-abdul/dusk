#!/usr/bin/env node
/**
 * Takes the picture in the README: the inbox with made-up people and projects, at mid-morning.
 *
 *   node scripts/readme-picture.mjs [file.webp]
 *
 * Needs a build (`pnpm build`) and a local Chrome. Without a name it replaces docs/inbox.webp.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CARDS, conversation, fillWithCards, nameWorkspaces } from './lib/picture-cards.mjs';
import { bootSyntheticApp, openBrowser, REPO_ROOT, sleep } from './lib/synthetic-app.mjs';

const file = path.resolve(process.argv[2] ?? path.join(REPO_ROOT, 'docs', 'inbox.webp'));
nameWorkspaces();
// A newcomer has T3's app. On Linux it leaves this file, and the open card then has the button that opens its thread there.
const share = fs.mkdtempSync(path.join(os.tmpdir(), 'readme-picture-'));
fs.mkdirSync(path.join(share, 'applications'));
fs.writeFileSync(path.join(share, 'applications', 'com.t3tools.T3Code.desktop'), `Exec="${process.execPath}" %U\n`);
process.env.XDG_DATA_HOME = share;
const app = await bootSyntheticApp();
const { tmpRoot, baseUrl, stop } = app;
// A newcomer's agents know no lanes, so the reply field offers none.
fs.rmSync(path.join(tmpRoot, 'wattson'), { recursive: true });
const browser = await openBrowser();
try {
  fillWithCards(app);
  const { cdp } = browser;
  // Half past ten or so wherever it is taken. These zones count the other way round.
  const east = ((10 - new Date().getUTCHours() + 36) % 24) - 12;
  await cdp.send('Emulation.setTimezoneOverride', { timezoneId: `Etc/GMT${east > 0 ? '-' : '+'}${Math.abs(east)}` });
  await cdp.setViewport({ width: 1200, height: 800, scale: 2 });
  await browser.navigate(baseUrl);
  await cdp.waitFor(`document.querySelectorAll('[data-queue-row]').length === ${CARDS.length}`, 'the cards');
  await cdp.evalJs(`[...document.querySelectorAll('[data-queue-row]')].find((row) => row.textContent.includes('Shop database')).click()`);
  await cdp.waitFor(`document.querySelectorAll('[data-chat-row]').length >= ${conversation.length}`, 'the conversation');
  await cdp.evalJs('document.fonts.ready.then(() => true)');
  await sleep(1500);
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'webp', quality: 80 });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.from(data, 'base64'));
  console.log(`${file}, ${Math.round(fs.statSync(file).size / 1000)} KB`);
} finally {
  await browser.close();
  await stop();
  fs.rmSync(share, { recursive: true });
}
