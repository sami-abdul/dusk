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
/** What the person did in T3 before. The last one is open when the notice comes. */
const THREADS = [
  { title: 'Total of the January invoices', project: 'Invoices', text: 'Add up the January invoices.', answer: 'The total is right. Two invoices had the wrong date, and both are corrected.' },
  { title: 'Shorter words for the start page', project: 'Website', text: 'Make the first paragraph of the start page shorter.', answer: 'It has 28 words now, from 61.' },
  { title: 'Links in the footer', project: 'Website', text: 'Some links in the footer lead nowhere. Mend them, and check the rest of the page.',
    answer: ['Four links led to pages that have moved. They work again:', '', '- Delivery', '- Returns', '- Opening hours', '- Contact', '', 'I opened every other link on the page as well, and all of them work.'].join('\n') },
];
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 't3-pictures-'));

// Mid-morning, whatever the hour: the times in the pictures are a person's, and Dusk tells of nothing at night.
const ahead = (46 - new Date().getUTCHours()) % 24 - 12;
process.env.TZ = `Etc/GMT${ahead > 0 ? '-' : '+'}${Math.abs(ahead)}`;
// T3 shows the name of the computer beside each thread.
if (process.env.GITHUB_ACTIONS) execFileSync('sudo', ['hostname', 'laptop']);
nameWorkspaces();
const dusk = await bootSyntheticApp();
fillWithCards(dusk);
const t3 = await getApp(version, temp);

// T3 has threads of its own first, so that its sidebar looks as it does for a person.
let open = await openWindow(t3, { tools: process.env.TOOLS });
await t3.addAgent(process.execPath);
let thread;
for (const { answer, ...one } of THREADS) thread = await t3.thread({ ...one, steps: [{ say: answer }] });
const { environmentId } = await t3.identity();
await open.close();

const folder = path.join(temp, 'interface');
fs.mkdirSync(folder);
execFileSync('tar', ['-xzf', path.join(built, fs.readdirSync(built).find(readName)), '-C', folder]);
fs.writeFileSync(path.join(folder, 'companion.json'), JSON.stringify({ address: dusk.baseUrl, key: 'made-up' }));
useInterface(t3, folder);
open = await openWindow(t3, { tools: process.env.TOOLS, scale: 2 });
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
  await inside().locator('[data-chat-row]').first().waitFor({ timeout: 20_000 });
}

try {
  await look(false);
  await goToDusk();
  await take('needs-you');
  await look(true);
  await take('dark');

  // A new request while the person reads a thread.
  await look(false);
  await page.evaluate((hash) => { location.hash = hash; }, `#/${environmentId}/${thread}`);
  await sleep(2_000);
  fillWithCards(dusk, { newest: { ...CARDS[2], thread: 'Newsletter', priority: 'high', items: [{ ask: 'Which subject line for the newsletter?', answer: 'The short one' }] } });
  await page.getByText('Newsletter').first().waitFor({ timeout: 30_000 });
  await take('notice');
} finally {
  await page.screenshot({ path: path.join(temp, 'last.png') }).catch(() => {});
  await open.close().catch(() => {});
  t3.end();
  await dusk.stop();
}
process.exit(0);
