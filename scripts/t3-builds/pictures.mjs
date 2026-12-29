#!/usr/bin/env node
/**
 * Takes the pictures of the listing in T3's real desktop app, from made-up threads and requests:
 *
 *   node scripts/t3-builds/pictures.mjs <version> <folder with the build> [folder for the pictures]
 *
 * For one of GitHub's Linux machines, after `pnpm build`. `TOOLS` names a folder where playwright-core is
 * installed. Without a folder they replace the ones in scripts/t3-builds/pictures.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { APP } from '../lib/product.mjs';
import { CARDS, fillWithCards, nameWorkspaces } from '../lib/picture-cards.mjs';
import { bootSyntheticApp, sleep } from '../lib/synthetic-app.mjs';
import { getApp, openWindow, useInterface } from './lib/app.mjs';
import { readName } from './lib/rules.mjs';

/** The directory takes no larger file. */
const MOST = 650_000;
const [version, built, out = path.join(import.meta.dirname, 'pictures')] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 't3-pictures-'));

nameWorkspaces();
const dusk = await bootSyntheticApp();
fillWithCards(dusk);
const t3 = await getApp(version, temp);

// T3 has threads of its own first, so that its sidebar looks as it does for a person.
let open = await openWindow(t3, { tools: process.env.TOOLS });
await t3.addAgent(process.execPath);
const threads = await t3.content('done', 'one-ask', 'settled');
const { environmentId } = await t3.identity();
await open.close();

const folder = path.join(temp, 'interface');
fs.mkdirSync(folder);
execFileSync('tar', ['-xzf', path.join(built, fs.readdirSync(built).find(readName)), '-C', folder]);
fs.writeFileSync(path.join(folder, 'companion.json'), JSON.stringify({ address: dusk.baseUrl, key: 'made-up' }));
useInterface(t3, folder);
open = await openWindow(t3, { tools: process.env.TOOLS });
const { page, session } = open;

async function look(dark) {
  await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' });
  await sleep(1_500);
}
async function take(name) {
  await sleep(1_200);
  for (const quality of [88, 75, 60]) {
    const { data } = await session.send('Page.captureScreenshot', { format: 'webp', quality });
    const bytes = Buffer.from(data, 'base64');
    if (bytes.length > MOST) continue;
    fs.writeFileSync(path.join(out, `${name}.webp`), bytes);
    return console.log(`${name}.webp, ${Math.round(bytes.length / 1000)} KB`);
  }
  throw new Error(`${name} is larger than the directory takes.`);
}
const inside = () => page.frames().find((one) => one.url().startsWith(dusk.baseUrl));
async function goToDusk() {
  await page.locator(`button[aria-label^="${APP}"]`).first().click();
  for (let i = 0; i < 60 && !inside(); i++) await sleep(250);
  await inside().locator('[data-queue-row]').first().waitFor({ timeout: 20_000 });
}

try {
  await look(false);
  await goToDusk();
  await take('needs-you');
  await inside().locator('[data-queue-row]', { hasText: 'Shop database' }).first().click();
  await inside().locator('[data-chat-row]').first().waitFor({ timeout: 20_000 });
  await take('card');
  await look(true);
  await take('dark');

  // A new request while the person reads a thread.
  await look(false);
  await page.evaluate((hash) => { location.hash = hash; }, `#/${environmentId}/${threads.done}`);
  await sleep(2_000);
  const before = await page.locator('body').innerText();
  fillWithCards(dusk, { newest: { ...CARDS[2], thread: 'Newsletter', asked: 0, priority: 'high', items: [{ ask: 'Which subject line for the newsletter?', answer: 'The short one' }] } });
  await page.waitForFunction((old) => document.body.innerText !== old && /Newsletter|subject line/.test(document.body.innerText), before, { timeout: 60_000 });
  await take('notice');
} finally {
  await page.screenshot({ path: path.join(temp, 'last.png') }).catch(() => {});
  await open.close().catch(() => {});
  t3.end();
  await dusk.stop();
}
process.exit(0);
