/**
 * WhatsApp for Mac next to Dusk as a login service, up to the code that a phone would scan. Nobody
 * signs in here: the chats at the end are made up and put into WhatsApp's own folder.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { APP } from '../../lib/product.mjs';
import { api, BASE, buildApp, INSTALL, job, listener, UNINSTALL, waitFor } from '../lib/app.mjs';
import { goToStep, installBrowsers, openPage } from '../lib/browsers.mjs';
import { installApp, openApp } from '../lib/mac-apps.mjs';
import { installNodeFromItsSite } from '../lib/node.mjs';
import { check } from '../lib/report.mjs';
import { clickOn, lookAtScreen } from '../lib/screen.mjs';
import { sleep, Terminal } from '../lib/terminal.mjs';
import { ANSWERED, chatsFile, OPEN, whatsappFolder, writeChats } from '../lib/whatsapp-file.mjs';

export const title = 'WhatsApp on the Mac';

const WHATSAPP = '/Applications/WhatsApp.app';

export default async function run(report, { repo, out, home, temp }) {
  const folder = path.join(home, 'dusk');
  const container = whatsappFolder(home);
  const look = (name, options) => lookAtScreen(path.join(out, `${name}.jpg`), { temp, ...options });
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
      others = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(4000) }).then((r) => r.ok, () => false);
      screen = look(`while-waiting-${Date.now()}`, { secret: true }).text;
    }
    return { ...(await answer), others, screen };
  };
  const told = ({ value, error, seconds, others, screen }) => [
    `${value ? `${value.state ?? value.status?.state}: ${value.message ?? value.status?.message}` : error} (after ${seconds.toFixed(1)} s)`,
    ...(others ? [] : [`Meanwhile ${APP} answered nobody.`]),
    ...(screen ? [`The whole screen meanwhile:\n${screen}`] : []),
  ].join('\n');
  /** What the panel in setup says now, after its button to look again. */
  const panel = async (name) => {
    const box = page.locator('[data-whatsapp-panel]').first();
    const again = box.getByRole('button', { name: 'Try again' });
    if ((await again.count()) > 0) await again.click();
    await page.waitForTimeout(2500);
    await shot(name);
    return `${await box.getAttribute('data-state')}\n${(await box.innerText()).replace(/\n{2,}/g, '\n')}`;
  };

  await report.point(`${APP} runs as a login service`, async () => {
    await installNodeFromItsSite(temp);
    const left = listener();
    if (left) process.kill(left, 'SIGKILL');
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
    await goToStep(page, BASE, '[data-onb-service]');
    await page.waitForTimeout(1500);
    check((await page.locator('[data-onb-connect="whatsapp"]').count()) > 0, 'There is no row for WhatsApp.');
    await page.locator('[data-onb-connect="whatsapp"]').first().click();
    const said = await panel('1-no-whatsapp');
    check(said.startsWith('not_installed'), said);
    return said;
  }, { needs: runs });

  await report.point('WhatsApp from its maker', () => {
    installApp('whatsapp', WHATSAPP);
    const read = (key) => execFileSync('defaults', ['read', `${WHATSAPP}/Contents/Info`, key], { encoding: 'utf8' }).trim();
    return `${read('CFBundleShortVersionString')}, ${read('CFBundleIdentifier')}`;
  });
  const installed = 'WhatsApp from its maker';

  await report.point('WhatsApp is there and was never opened', async () => {
    const before = told(await ask());
    const button = page.locator('[data-whatsapp-connect]').first();
    const first = await panel('2-never-opened');
    if ((await button.count()) > 0) await button.click();
    await page.waitForTimeout(2000);
    return `${before}\n--\n${first}\n-- after Connect:\n${await panel('3-never-opened-connected')}`;
  }, { needs: [installed, 'The step about tools, without WhatsApp'] });

  await report.point('WhatsApp opens and shows a code to scan', async () => {
    openApp(WHATSAPP);
    const from = Date.now();
    const files = () => `WhatsApp's folder: ${fs.existsSync(container) ? fs.readdirSync(container).sort().join(', ') : 'none'}`;
    const pressed = [];
    let now;
    for (let i = 1; i <= 12; i++) {
      await sleep(5000);
      now = look(`4-whatsapp-${i}`, { secret: true });
      if (now.codes > 0) {
        return `The code came after ${((Date.now() - from) / 1000).toFixed(0)} s. It is covered in the picture and was not read.\n${pressed.join('\n')}\n${files()}`;
      }
      const read = (words) => now.words.find((one) => words.test(one.text.trim()));
      // The white words "Log in" are not always read. That button is right above the one for a new account.
      const other = read(/^create new account$/i);
      const next = read(/^((agree (and|&) )?continue|log in)$/i) ?? (other && { text: 'Log in', x: other.x, y: other.y - 36 });
      if (next) pressed.push(clickOn(next, temp));
    }
    throw new Error(`No code came. ${pressed.join(', ') || 'There was no button to go on'}. The screen at the end:\n${now.text}\n${files()}`);
  }, { needs: installed });

  const written = "Made-up chats in WhatsApp's own folder";
  await report.point(written, async () => {
    spawnSync('osascript', ['-e', 'tell application "WhatsApp" to quit'], { timeout: 20_000 });
    spawnSync('pkill', ['-x', 'WhatsApp']);
    await sleep(3000);
    return writeChats(home) ? 'in the file that WhatsApp made' : 'in a file of its name, since WhatsApp makes it only after a sign-in';
  }, { needs: installed });

  // GitHub's Macs run without System Integrity Protection, and then macOS guards no app's files. So the
  // right that Full Disk Access gives is taken from this one file, and given back.
  const refused = `${APP} may not read WhatsApp's file`;
  await report.point(refused, async () => {
    fs.chmodSync(chatsFile(home), 0);
    await api('/api/whatsapp/connect', { method: 'POST', body: {} }).catch(() => {});
    const first = await ask();
    const story = `${told(first)}\n-- the panel:\n${await panel('5-panel-refused')}`;
    check(first.others && first.value?.state === 'needs_full_disk_access', story);
    return story;
  }, { needs: [runs, written] });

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
    const story = `${told(now)}\nafter ${seconds} s, ${job().pid === pid ? 'by the same process' : 'after a restart'}\n-- the panel:\n${await panel('6-panel-allowed')}`;
    check(now.value?.state === 'ready', story);
    return story;
  }, { needs: refused });

  await report.point('The chats reach Comms', async () => {
    const listed = await api('/api/whatsapp/chats');
    const words = await panel('7-panel-with-chats');
    await api('/api/whatsapp/selection', { method: 'PUT', body: { allChats: true, chatIds: [] } });
    let comms = [];
    for (let i = 0; i < 40 && comms.length < 2; i++) {
      await sleep(1000);
      const now = JSON.stringify((await api('/api/snapshot')).comms);
      comms = [OPEN, ANSWERED].filter((one) => now.includes(one.question)).map((one) => `${one.chat}: ${one.question}`);
    }
    const story = `${listed.chats.map((chat) => `${chat.name} (${chat.kind})`).join(', ')}\n${words}\nin Comms: ${comms.join(' / ') || 'nothing'}`;
    check(listed.chats.length === 2 && comms.length === 2, story);
    await page.goto(`${BASE}/?view=comms`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2000);
    await shot('8-comms');
    return story;
  }, { needs: allowed });

  await browser?.close();
  if (terminal) {
    await terminal.run(UNINSTALL, { timeoutMs: 90_000 });
    await terminal.close();
  }
}
