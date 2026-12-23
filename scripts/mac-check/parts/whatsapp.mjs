/**
 * WhatsApp for Mac next to Dusk as a login service, up to the code that a phone would scan. Nobody
 * signs in here: the chats at the end are made up and put into the file that WhatsApp itself made.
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
import { lookAtScreen } from '../lib/screen.mjs';
import { sleep, Terminal } from '../lib/terminal.mjs';

export const title = 'WhatsApp on the Mac';

const WHATSAPP = '/Applications/WhatsApp.app';
const PERMISSIONS = '/Library/Application Support/com.apple.TCC/TCC.db';

/** Presses a button of another program, wherever it is in the window. Says what came of it. */
function press(program, button) {
  const { status, stdout, stderr } = spawnSync('osascript', ['-e', `
    tell application "System Events" to tell process "${program}"
      set frontmost to true
      repeat with one in (entire contents of window 1)
        if class of one is button and (name of one is "${button}" or description of one is "${button}") then
          click one
          return "pressed"
        end if
      end repeat
      return "no such button"
    end tell`], { encoding: 'utf8', timeout: 30_000 });
  return status === 0 ? stdout.trim() : `${stderr.trim() || 'no answer within 30 s'}`;
}

export default async function run(report, { repo, out, home, temp }) {
  const folder = path.join(home, 'dusk');
  const container = path.join(home, 'Library', 'Group Containers', 'group.net.whatsapp.WhatsApp.shared');
  const database = path.join(container, 'ChatStorage.sqlite');
  const look = (name, options) => lookAtScreen(path.join(out, `${name}.jpg`), { temp, ...options });
  let terminal;
  let browser;
  let page;
  let node;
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
    node = fs.realpathSync(job().program);
    return node;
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
    const seen = [];
    let pressed;
    for (let i = 0; i < 12; i++) {
      await sleep(5000);
      const now = look(`4-whatsapp-${i + 1}`, { secret: true });
      seen.push(now.text);
      if (now.codes > 0) {
        const files = fs.existsSync(container) ? fs.readdirSync(container).sort().join(', ') : 'no folder';
        return `The code came after ${(i + 1) * 5} s. It is covered in the picture and was not read.\nWhatsApp's folder: ${files}`;
      }
      pressed = press('WhatsApp', 'Continue');
    }
    throw new Error(`No code came. Its button "Continue": ${pressed}. The screen at the end:\n${seen.at(-1)}\nWhatsApp's folder: ${fs.existsSync(container) ? fs.readdirSync(container).sort().join(', ') : 'none'}`);
  }, { needs: installed });

  await report.point(`${APP} before the permission`, async () => {
    await api('/api/whatsapp/connect', { method: 'POST', body: {} }).catch(() => {});
    const first = await ask();
    const after = look('5-screen-before-permission', { secret: true }).text;
    const log = fs.readFileSync(path.join(home, 'Library', 'Logs', 'command-inbox.log'), 'utf8').split('\n').filter((line) => /whatsapp/i.test(line)).slice(-5).join('\n');
    const story = `${told(first)}\n-- the panel:\n${await panel('5-panel-before-permission')}\n-- the whole screen after it:\n${after}\n-- the log:\n${log}`;
    check(first.others, story);
    return story;
  }, { needs: [runs, 'WhatsApp is there and was never opened'] });

  await report.point(`The permission, given while ${APP} runs`, async () => {
    // What the switch in System Settings writes. Its list is the only place that needs a password.
    const row = `INSERT OR REPLACE INTO access (service, client, client_type, auth_value, auth_reason, auth_version, indirect_object_identifier_type, indirect_object_identifier, flags, last_modified) VALUES ('kTCCServiceSystemPolicyAllFiles', '${node}', 1, 2, 4, 1, 0, 'UNUSED', 0, CAST(strftime('%s','now') AS INTEGER));`;
    execFileSync('sudo', ['sqlite3', PERMISSIONS, row], { stdio: 'pipe' });
    const { pid } = job();
    const from = Date.now();
    let now;
    while (Date.now() - from < 40_000) {
      now = await ask();
      if (now.value?.state === 'ready') break;
      await sleep(2000);
    }
    const seconds = ((Date.now() - from) / 1000).toFixed(0);
    const story = `${told(now)}\nafter ${seconds} s, ${job().pid === pid ? 'by the same process' : 'after a restart'}\n-- the panel:\n${await panel('6-panel-with-permission')}`;
    check(now.value?.state === 'ready', story);
    return story;
  }, { needs: `${APP} before the permission` });

  await report.point("Made-up chats in WhatsApp's own file reach Comms", async () => {
    spawnSync('osascript', ['-e', 'tell application "WhatsApp" to quit'], { timeout: 20_000 });
    spawnSync('pkill', ['-x', 'WhatsApp']);
    await sleep(3000);
    const sql = (statement) => execFileSync('sqlite3', [database, statement], { encoding: 'utf8' }).trim();
    const now = Math.floor(Date.now() / 1000) - 978_307_200;
    sql(`INSERT INTO ZWACHATSESSION (Z_PK, Z_ENT, Z_OPT, ZCONTACTJID, ZPARTNERNAME, ZLASTMESSAGEDATE, ZSESSIONTYPE) VALUES (9001, 0, 1, '15550100001@s.whatsapp.net', 'Dana Reyes', ${now}, 0), (9002, 0, 1, '15550100002-1@g.us', 'Northwind launch', ${now - 60}, 1);
      INSERT INTO ZWAMESSAGE (Z_PK, Z_ENT, Z_OPT, ZCHATSESSION, ZISFROMME, ZMESSAGETYPE, ZTEXT, ZMESSAGEDATE, ZSTANZAID) VALUES (9001, 0, 1, 9001, 0, 0, 'Can you send me the invoice today?', ${now}, 'MADEUP1'), (9002, 0, 1, 9002, 0, 0, 'Who brings the posters tomorrow?', ${now - 60}, 'MADEUP2');`);
    const listed = await api('/api/whatsapp/chats');
    const words = await panel('7-panel-with-chats');
    await api('/api/whatsapp/selection', { method: 'PUT', body: { allChats: true, chatIds: [] } });
    let comms = [];
    for (let i = 0; i < 40 && comms.length < 2; i++) {
      await sleep(1000);
      const snapshot = await api('/api/snapshot');
      comms = JSON.stringify(snapshot).match(/Can you send me the invoice today\?|Who brings the posters tomorrow\?/g) ?? [];
      comms = [...new Set(comms)];
    }
    const story = `${listed.chats.map((chat) => `${chat.name} (${chat.kind})`).join(', ')}\n${words}\nin Comms: ${comms.join(' / ') || 'nothing'}`;
    check(listed.chats.length === 2 && comms.length === 2, story);
    await page.goto(`${BASE}/?view=comms`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2000);
    await shot('8-comms');
    return story;
  }, { needs: `The permission, given while ${APP} runs` });

  await browser?.close();
  if (terminal) {
    await terminal.run(UNINSTALL, { timeoutMs: 90_000 });
    await terminal.close();
  }
}
