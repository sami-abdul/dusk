#!/usr/bin/env node
/**
 * Tries a packed build in T3's real desktop app of the same version:
 *
 *   node scripts/t3-builds/try.mjs <version> <number> <folder with the build> <folder for the result>
 *
 * `TOOLS` names a folder where playwright-core is installed. The app starts twice, first as it comes. What its
 * window reports then is T3's own, and only what is new with our build counts.
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sleep } from '../mac-check/lib/terminal.mjs';
import { APP } from '../lib/product.mjs';
import { sha256 } from './lib/archive.mjs';
import { getApp, openWindow, sameEachTime, useInterface } from './lib/app.mjs';
import { madeUpPage, PORT } from './lib/page.mjs';
import { isVersion, nameOf, plain } from './lib/rules.mjs';

const [t3Version, n, built, out] = process.argv.slice(2);
if (!isVersion(t3Version) || !/^\d+$/.test(n) || !built || !out) throw new Error('Name a version, a number and two folders.');
fs.mkdirSync(out, { recursive: true });
const points = [];
const archive = path.join(built, nameOf(t3Version, n));
const isThere = fs.existsSync(archive);
/** What is tried here is what may be published, and nothing else. */
const sum = isThere ? sha256(fs.readFileSync(archive)) : undefined;
const ended = (why) => fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify({ ok: !why, why, sha256: sum, points }));
ended('The try did not finish.');
if (!isThere) {
  ended('There is no build to try.');
  console.log('There is no build to try.');
  process.exit(0);
}

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 't3-try-'));
const tools = process.env.TOOLS;
let page;
let red;
async function point(name, work) {
  const from = Date.now();
  try {
    const said = await work();
    points.push({ name, ok: true });
    console.log(`ok      ${name}, ${((Date.now() - from) / 1000).toFixed(1)} s${said ? `: ${said}` : ''}`);
  } catch (err) {
    console.log(`FAILED  ${name}: ${err.message}`);
    if (page) await page.screenshot({ path: path.join(out, 'when-it-failed.png'), timeout: 10_000 }).catch(() => {});
    throw new Error(`${name}: ${err.message.split('\n')[0]}`);
  }
}
/** Waits until something is so, and says what was there instead when it never is. */
async function until(is, words, seconds = 15) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(200)) if (await is()) return;
  throw new Error(typeof words === 'function' ? await words() : words);
}

/** Our page looks for the address beside the interface. A build for everybody has none there, and Chromium says so. */
const NO_ADDRESS = 'Failed to load resource: the server responded with a status of 404 (Not Found) t3code://app/companion.json';

let server;
let t3;
let open;
let failed = null;
try {
  await point(`T3 Code ${t3Version} opens as it comes`, async () => {
    t3 = await getApp(t3Version, temp);
    open = await openWindow(t3, { tools });
    ({ page, red } = open);
  });
  let thread = null;
  try {
    // An agent that plays scripts, with no model and no network.
    await t3.addAgent(process.execPath);
    thread = await t3.thread({ title: 'Fix the links in the footer', project: 'Website', text: 'Fix the links in the footer.', steps: [{ say: 'All four links work again.' }] });
  } catch (err) {
    // T3 changed how threads are made. That is no fault of the build, which can still show that it goes to one.
    console.log(`No thread could be made here: ${err.message.split('\n')[0]}`);
  }
  const { environmentId } = await t3.identity();
  // An address of no thread, when none could be made. T3 by itself is sent there too, so what it says of that is known.
  const shownThread = thread ?? crypto.randomUUID();
  const walk = async () => {
    for (const hash of ['#/settings/general', '#/', `#/${environmentId}/${shownThread}`]) {
      await page.evaluate((to) => { location.hash = to; }, hash);
      await sleep(2_500);
    }
  };
  await walk();
  const known = new Set(red.map(sameEachTime));
  await open.close();
  page = null;

  const ours = path.join(temp, 'interface');
  fs.mkdirSync(ours);
  execFileSync('tar', ['-xzf', archive, '-C', ours]);
  useInterface(t3, ours);
  server = await madeUpPage();
  await point('It opens with the build', async () => {
    open = await openWindow(t3, { tools });
    ({ page, red } = open);
    await until(() => page.evaluate(() => window.desktopBridge?.isCustomFrontend?.() === true), "T3 shows its own interface.");
  });
  const entry = page.locator(`button[aria-label^="${APP}"]`).first();
  const inside = () => page.frames().find((one) => one.url().startsWith(`http://127.0.0.1:${PORT}`));
  await point('The entry is there', () => entry.waitFor({ timeout: 20_000 }));
  await point('The page answers in it', async () => {
    await entry.click();
    await until(async () => Boolean(inside()) && await inside().evaluate(() => window.heard?.some((one) => one.type === 'command-inbox:there')).catch(() => false), 'The page was never asked whether it is there.');
    await inside().locator('body').waitFor({ state: 'visible', timeout: 10_000 });
    await page.screenshot({ path: path.join(out, 'entry.png') });
  });
  await point('A thread opens', async () => {
    const id = shownThread;
    await page.evaluate(() => {
      window.been = [];
      const note = () => window.been.push(location.href);
      const { pushState, replaceState } = history;
      history.pushState = function push(...all) { pushState.apply(this, all); note(); };
      history.replaceState = function replace(...all) { replaceState.apply(this, all); note(); };
      addEventListener('hashchange', note);
    });
    await inside().evaluate((more) => window.tell('thread', more), { machine: environmentId, thread: id });
    await until(() => page.evaluate((one) => window.been.some((url) => url.includes(one)), id), () => `T3 stays at ${page.url()}.`);
    if (!thread) return 'a made-up one';
    await sleep(2_500);
    if (!page.url().includes(id)) throw new Error('T3 left the thread again.');
    await page.screenshot({ path: path.join(out, 'thread.png') });
    return undefined;
  });
  await point('The number of open requests shows', async () => {
    const shown = () => entry.evaluate((button) => `${button.getAttribute('aria-label')} ${(button.closest('li') ?? button).textContent}`);
    await entry.click();
    const tell = (count) => inside().evaluate((number) => window.tell('count', { open: number }), count);
    await tell(37);
    await until(async () => /\b37\b/.test(await shown()), async () => `The entry says "${await shown()}" and not 37.`);
    await page.screenshot({ path: path.join(out, 'number.png') });
    await tell(0);
    await until(async () => !/\d/.test(await shown()), async () => `The entry still says "${await shown()}" with nothing open.`);
  });
  // The last one, so that it has seen all of it.
  await point('Nothing red that T3 does not have itself', async () => {
    await walk();
    const added = [...new Set(red.filter((text) => text !== NO_ADDRESS && !known.has(sameEachTime(text))))];
    console.log(`T3 by itself reports ${known.size} kinds of errors.`);
    if (added.length) throw new Error(added.map((text) => text.split('\n').slice(0, 6).join('\n')).join('\n'));
  });
} catch (err) {
  failed = err;
}
await open?.close().catch(() => {});
server?.close();
t3?.end();
ended(failed && plain(failed.message));
if (failed) console.log(failed.stack);
process.exit(0);
