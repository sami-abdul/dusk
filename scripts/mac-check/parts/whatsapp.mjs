/**
 * WhatsApp for Mac next to Dusk as a login service, up to the code that a phone would scan. Nobody
 * signs in here: the chats at the end are made up and put into WhatsApp's own folder.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { APP } from '../../lib/product.mjs';
import { api, askAnew, BASE, buildApp, INSTALL, job, UNINSTALL, waitFor } from '../lib/app.mjs';
import { goToStep, installBrowsers, openPage } from '../lib/browsers.mjs';
import { takeAway } from '../lib/commands.mjs';
import { installApp, openApp } from '../lib/mac-apps.mjs';
import { installNodeFromItsSite } from '../lib/node.mjs';
import { check } from '../lib/report.mjs';
import { clickOn, lookAtScreen, tryToLook } from '../lib/screen.mjs';
import { sleep, Terminal } from '../lib/terminal.mjs';
import { ANSWERED, chatsFile, OPEN, UNREADABLE, whatsappFolder, writeChats } from '../lib/whatsapp-file.mjs';

export const title = 'WhatsApp on the Mac';

const WHATSAPP = '/Applications/WhatsApp.app';

export default async function run(report, { repo, out, home, temp }) {
  const folder = path.join(home, 'dusk');
  const container = whatsappFolder(home);
  let terminal;
  let browser;
  let page;
  const shot = (name) => page.screenshot({ quality: 80, path: path.join(out, `${name}.jpg`) });

  /** Asks Dusk something about WhatsApp, and meanwhile whether it still answers anybody else. */
  const ask = async (route = '/api/whatsapp', options = {}) => {
    const from = Date.now();
    let done = false;
    const answer = api(route, { seconds: 60, ...options }).then(
      (value) => ({ value, seconds: (Date.now() - from) / 1000 }),
      (err) => ({ error: err.message, seconds: (Date.now() - from) / 1000 }),
    ).finally(() => {
      done = true;
    });
    await sleep(700);
    let screen = null;
    let others = true;
    if (!done) {
      others = await askAnew(`${BASE}/api/health`, { signal: AbortSignal.timeout(4000) }).then((r) => r.ok, () => false);
      const { text, missing } = tryToLook(path.join(out, `while-waiting-${Date.now()}.jpg`), { temp, secret: true });
      screen = text || missing.trim();
    }
    return { ...(await answer), others, screen };
  };
  const told = ({ value, error, seconds, others, screen }) => [
    `${value ? value.state : error} (after ${seconds.toFixed(1)} s)`,
    ...(others ? [] : [`Meanwhile ${APP} answered nobody.`]),
    ...(screen ? [`The whole screen meanwhile:\n${screen}`] : []),
  ].join('\n');
  /** Waits until the panel in setup is in this state by itself, and says what it shows then. */
  const turns = async (state, name, seconds = 20) => {
    const box = page.locator('[data-whatsapp-panel]').first();
    const from = Date.now();
    const came = await page.locator(`[data-whatsapp-panel][data-state="${state}"]`).first().waitFor({ timeout: seconds * 1000 }).then(() => true, () => false);
    const took = ((Date.now() - from) / 1000).toFixed(1);
    await page.waitForTimeout(900);
    await shot(name);
    const words = `${await box.getAttribute('data-state')} after ${took} s\n${(await box.innerText()).replace(/\n{2,}/g, '\n')}`;
    check(came, `The panel should have come to "${state}".\n${words}`);
    return words;
  };

  /** Looks for words as a look for what a request leaves out does, in the chat with these words in its name only. */
  const look = (words, chat) => {
    const script = `
      import { createWhatsAppMacAdapter } from './dist/adapters/whatsapp-mac.js';
      import { whatsappPlaces } from './dist/look/chats/whatsapp.js';
      import { whoseIs } from './dist/look/chats/whose.js';
      const adapter = createWhatsAppMacAdapter();
      const mayRead = ({ name }) => name === ${JSON.stringify(chat)};
      const intake = { isChosen: () => true, find: (words, _, ...rest) => adapter.findMessages(words, mayRead, ...rest), around: (keys, _, ...rest) => adapter.messagesAround(keys, mayRead, ...rest) };
      // Without clients every chat is nobody's.
      const whose = whoseIs({ workspaces: [] }, { groupOf: () => () => null, hiddenGroups: () => new Set(), getState: () => ({}) });
      const [place] = whatsappPlaces(intake, whose)({ groupId: null, workspace: null });
      const { signal } = new AbortController();
      try {
        const { hits } = await place.search(${JSON.stringify(words)}, signal);
        const opened = hits.length ? await place.open(hits[0].key, signal) : [];
        console.log(JSON.stringify({ hits, opened }));
      } catch (error) {
        console.log(JSON.stringify({ why: error.why ?? String(error) }));
      }`;
    const { stdout, stderr } = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: path.join(folder, 'server'), encoding: 'utf8', timeout: 60_000 });
    try {
      return JSON.parse(stdout.trim().split('\n').at(-1));
    } catch {
      throw new Error(`The look said nothing that can be read.\n${stdout}\n${stderr}`);
    }
  };

  await report.point(`${APP} runs as a login service`, async () => {
    await installNodeFromItsSite(temp);
    await takeAway(home);
    buildApp({ repo, folder, temp });
    fs.rmSync(path.join(folder, 'data'), { recursive: true, force: true });
    terminal = await Terminal.open({ log: path.join(out, 'terminal.txt'), home });
    await terminal.run(`cd ${JSON.stringify(folder)}`);
    const { status, output } = await terminal.run(INSTALL, { timeoutMs: 90_000 });
    check(status === 0 && (await waitFor(true, { seconds: 60 })) !== null, `${output}\nended with ${status}`);
    return fs.realpathSync(job().program);
  });
  const runs = `${APP} runs as a login service`;

  await report.point('The step about tools, without WhatsApp', async () => {
    browser = await installBrowsers(temp).chrome.launch();
    ({ page } = await openPage(browser));
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await goToStep(page, BASE, '[data-onb-service]');
    await page.waitForTimeout(1500);
    check((await page.locator('[data-onb-connect="whatsapp"]').count()) > 0, 'There is no row for WhatsApp.');
    await page.locator('[data-onb-connect="whatsapp"]').first().click();
    return turns('not_installed', '1-no-whatsapp');
  }, { needs: runs });

  await report.point('WhatsApp from its maker', () => {
    installApp('whatsapp', WHATSAPP);
    const read = (key) => execFileSync('defaults', ['read', `${WHATSAPP}/Contents/Info`, key], { encoding: 'utf8' }).trim();
    return `${read('CFBundleShortVersionString')}, ${read('CFBundleIdentifier')}`;
  });
  const installed = 'WhatsApp from its maker';

  await report.point('WhatsApp is there and was never opened', () => turns('not_opened', '2-never-opened'),
    { needs: [installed, 'The step about tools, without WhatsApp'] });

  await report.point('WhatsApp opens and shows a code to scan', async () => {
    openApp(WHATSAPP);
    const from = Date.now();
    const files = () => `WhatsApp's folder: ${fs.existsSync(container) ? fs.readdirSync(container).sort().join(', ') : 'none'}`;
    const pressed = [];
    let now;
    for (let i = 1; i <= 12; i++) {
      await sleep(5000);
      now = lookAtScreen(path.join(out, `4-whatsapp-${i}.jpg`), { temp, secret: true });
      if (now.codes > 0) {
        const took = ((Date.now() - from) / 1000).toFixed(0);
        return `The code came after ${took} s. It is covered in the picture and was not read.\n${pressed.join('\n')}\n${files()}\n-- the panel meanwhile:\n${page ? await turns('not_opened', '3-panel-at-the-code') : 'there is none'}`;
      }
      const read = (words) => now.words.find((one) => words.test(one.text.trim()));
      // The white words "Log in" are not always read. That button is right above the one for a new account.
      const other = read(/^create new account$/i);
      const next = read(/^((agree (and|&) )?continue|log in)$/i) ?? (other && { text: 'Log in', x: other.x, y: other.y - 36 });
      if (next) pressed.push(clickOn(next, temp));
    }
    throw new Error(`No code came. ${pressed.join(', ') || 'There was no button to go on'}. The screen at the end:\n${now.text}\n${files()}`);
  }, { needs: installed });

  // GitHub's Macs run without System Integrity Protection, and then macOS guards no app's files. So the
  // right that Full Disk Access gives is taken from this one file, and given back. The panel asks again until
  // it sees the chats, and then no more: it must never find the file open before.
  const written = "Made-up chats in WhatsApp's own folder";
  await report.point(written, async () => {
    spawnSync('osascript', ['-e', 'tell application "WhatsApp" to quit'], { timeout: 20_000 });
    spawnSync('pkill', ['-x', 'WhatsApp']);
    await sleep(3000);
    return writeChats(home, { locked: true }) ? 'in the file that WhatsApp made' : 'in a file of its name, since WhatsApp makes it only after a sign-in';
  }, { needs: installed });

  const refused = `${APP} may not read WhatsApp's file`;
  await report.point(refused, async () => {
    await api('/api/whatsapp/connect', { method: 'POST', body: {} }).catch(() => {});
    const story = `${await turns('needs_full_disk_access', '5-panel-refused')}\n-- the server:\n${told(await ask())}`;
    check(!story.includes('answered nobody'), story);
    return story;
  }, { needs: [runs, written] });

  await report.point('A look says that it may not read the file', () => {
    const { why } = look(OPEN.question, OPEN.chat);
    check(why === 'The chats of WhatsApp could not be read.', `It said: ${why}`);
    return why;
  }, { needs: refused });

  await report.point('The steps for the permission', async () => {
    // A Chrome without a window asks nobody whether it may open System Settings, and takes no click after that.
    await page.evaluate(() => addEventListener('click', (event) => event.target.closest?.('a[href^="x-apple"]') && event.preventDefault(), true));
    const story = [];
    for (let i = 1; i <= 8; i++) {
      const card = page.locator('[data-whatsapp-step][aria-current="step"]').first();
      const id = await card.getAttribute('data-whatsapp-step');
      await shot(`6-step-${i}-${id}`);
      story.push(`${i} ${id}: ${(await card.innerText()).replace(/\n+/g, ' / ')}`);
      if (id === 'back') break;
      const button = card.locator('[data-wa-go]').first();
      // System Settings needs minutes on this Mac to show a page, so only the way there is looked at.
      if (id === 'open') story.push(`  leads to ${await button.getAttribute('href')}`);
      await button.click({ timeout: 10_000 });
      await page.waitForTimeout(1500);
      if (id === 'copy') story.push(`  copied: ${await page.evaluate(() => navigator.clipboard.readText()).catch((err) => err.message)}`);
    }
    const all = story.join('\n');
    check(/ back: /.test(all) && all.includes('leads to x-apple.systempreferences:'), all);
    return all;
  }, { needs: refused });

  const allowed = `It may, and ${APP} went on running`;
  await report.point(allowed, async () => {
    fs.chmodSync(chatsFile(home), 0o600);
    const { pid } = job();
    const from = Date.now();
    let now;
    while (Date.now() - from < 40_000) {
      now = await ask();
      if (now.value?.state === 'ready') break;
      await sleep(2000);
    }
    const seconds = ((Date.now() - from) / 1000).toFixed(0);
    const same = job()?.pid === pid;
    const story = `${told(now)}\nafter ${seconds} s, ${same ? 'by the same process' : 'after a restart'}\n-- the panel:\n${await turns('ready', '7-panel-allowed')}`;
    check(now.value?.state === 'ready' && same, story);
    return story;
  }, { needs: refused });

  await report.point('A look finds words in a chosen chat, and in no other', () => {
    const found = look('posters car', ANSWERED.chat);
    const other = look('posters car', OPEN.chat);
    const story = `${JSON.stringify(found, null, 2)}\nin the other chat: ${JSON.stringify(other)}`;
    check(found.hits?.length === 2 && found.opened.map(({ text }) => text).join(' / ') === `${ANSWERED.question} / ${ANSWERED.answer}`, story);
    check(found.opened[1].who === ANSWERED.by && found.opened.every(({ by }) => by === 'other') && other.hits?.length === 0, story);
    check(!UNREADABLE.some((text) => JSON.stringify(found).includes(text)), `A name is not right.\n${story}`);
    return story;
  }, { needs: allowed });

  await report.point('The chats reach Comms', async () => {
    const listed = await api('/api/whatsapp/chats');
    const boxes = page.locator('[data-whatsapp-picker] ul input');
    await boxes.first().waitFor({ timeout: 10_000 });
    for (let i = 0; i < (await boxes.count()); i++) await boxes.nth(i).check();
    await shot('8-chosen');
    const words = (await page.locator('[data-whatsapp-panel]').first().innerText()).replace(/\n{2,}/g, '\n');
    await page.locator('[data-whatsapp-save]').first().click();
    await page.waitForTimeout(2500);
    await shot('8-saved');
    const row = (await page.locator('[data-onb-service="whatsapp"], [data-tool-row="whatsapp"]').first().innerText().catch(() => 'no row was found')).replace(/\n+/g, ' / ');
    let comms = [];
    let said = [];
    for (let i = 0; i < 40 && comms.length < 2; i++) {
      await sleep(1000);
      const now = (await api('/api/snapshot')).comms;
      said = now.flatMap(({ messages = [] }) => messages.map(({ sender, text }) => `${sender}: ${text}`));
      comms = [OPEN, ANSWERED].filter((one) => said.some((line) => line.includes(one.question))).map((one) => `${one.chat}: ${one.question}`);
    }
    const story = `${listed.chats.map((chat) => `${chat.name} (${chat.kind})`).join(', ')}\n${words}\nthe row then: ${row}\nin Comms: ${said.join(' / ') || 'nothing'}`;
    check(listed.chats.length === 2 && comms.length === 2, story);
    check(said.includes(`${ANSWERED.by}: ${ANSWERED.answer}`) && !UNREADABLE.some((text) => said.join().includes(text)), `A name is not right.\n${story}`);
    await page.goto(`${BASE}/?view=comms`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2000);
    await shot('9-comms');
    return story;
  }, { needs: allowed });

  await browser?.close();
  if (terminal) {
    await terminal.run(UNINSTALL, { timeoutMs: 90_000 });
    await terminal.close();
  }
}
