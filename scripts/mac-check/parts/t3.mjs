/** Dusk next to the real T3 for Mac: found, paired, answered from Dusk, and both restarted. */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { answerCard, installBrowsers, openPage, walkScreens, walkSetup } from '../lib/browsers.mjs';
import { api, BASE, buildDusk, INSTALL, UNINSTALL, waitFor } from '../lib/dusk.mjs';
import { cardOf, cards, machine, machineIs, thisMac } from '../lib/inbox.mjs';
import { check } from '../lib/report.mjs';
import { installT3App, T3OnMac } from '../lib/t3-mac.mjs';
import { rigFolder } from '../lib/t3-server.mjs';
import { sleep, Terminal } from '../lib/terminal.mjs';

export const title = 'Dusk with the real T3 for Mac';

export default async function run(report, { repo, out, home, temp }) {
  const folder = path.join(home, 'dusk');
  const START = 'node server/dist/start.js';
  const picture = (name) => spawnSync('screencapture', ['-x', path.join(out, `${name}.png`)]);
  const tidy = (text) => text.replaceAll(home, '~');

  let terminal;
  let browsers;
  let browser;
  let page;
  let faults;
  let t3;
  const shot = (name) => page.screenshot({ path: path.join(out, `${name}.png`) });
  const words = async () => (await page.locator('body').innerText()).replace(/\n{2,}/g, '\n').trim();

  await report.point('A built copy of Dusk, and Chrome', async () => {
    buildDusk({ repo, folder, temp });
    fs.rmSync(path.join(folder, 'data'), { recursive: true, force: true });
    browsers = installBrowsers(temp);
    terminal = await Terminal.open({ log: path.join(out, 'terminal.txt'), home });
    await terminal.run(`cd ${JSON.stringify(folder)}`);
    const { ready, output } = await terminal.start(START, /http:\/\/127\.0\.0\.1:8470/);
    check(ready, output);
    browser = await browsers.chrome.launch();
    ({ page, faults } = await openPage(browser));
  });
  const ground = 'A built copy of Dusk, and Chrome';

  const t3Step = async () => {
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    for (let i = 0; i < 6; i++) {
      await page.waitForTimeout(800);
      if ((await page.locator('[data-onb-no-local], [data-onb-local-connect], [data-onb-local-retry]').count()) > 0) return;
      const button = page.locator('[data-onb-step] :is([data-onb-continue], [data-onb-finish])');
      if ((await button.innerText()).includes('Scan')) return;
      await button.click();
    }
    throw new Error(`The step about T3 did not come. On the screen:\n${await words()}`);
  };
  await report.point('Setup on a Mac without T3', async () => {
    await t3Step();
    const button = page.locator('[data-onb-step] [data-onb-continue]');
    if ((await button.innerText()).includes('Scan')) await button.click();
    await page.waitForTimeout(3000);
    await shot('1-no-t3');
    const state = await page.locator('[data-onb-no-local]').first().getAttribute('data-onb-no-local', { timeout: 5000 }).catch(() => null);
    const said = await words();
    check(state === 'not_installed', `Setup shows "${state}", not that T3 is missing. On the screen:\n${said}`);
    return said;
  }, { needs: ground });

  await report.point("T3 for Mac from its maker's release", async () => {
    const { version, app } = await installT3App(temp);
    t3 = new T3OnMac({ app, home, temp, rig: rigFolder(repo, temp) });
    const signed = spawnSync('spctl', ['--assess', '--type', 'execute', '-v', app], { encoding: 'utf8' });
    return `${version}, in ${app}. macOS says: ${signed.stderr.trim().split('\n').join(', ')}`;
  });
  const installed = "T3 for Mac from its maker's release";

  await report.point('Setup when T3 is there and was never opened', async () => {
    await page.locator('[data-onb-local-retry]').first().click({ timeout: 10_000 });
    await page.waitForTimeout(3000);
    await shot('2-never-opened');
    const state = await page.locator('[data-onb-no-local]').first().getAttribute('data-onb-no-local', { timeout: 5000 }).catch(() => null);
    check(state === 'not_opened', `Setup shows "${state}". On the screen:\n${await words()}`);
    return await words();
  }, { needs: [installed, 'Setup on a Mac without T3'] });

  await report.point('T3 opens and its server answers', async () => {
    const seconds = await t3.start();
    picture('3-t3-opened');
    check(seconds !== null, `T3's server does not answer after two minutes. Its folder: ${fs.existsSync(t3.data) ? fs.readdirSync(t3.data).join(', ') : 'none'}`);
    await sleep(5000);
    picture('4-t3-after-a-moment');
    const { port, serverVersion, host } = t3.runtime();
    return `after ${seconds.toFixed(1)} s, version ${serverVersion}, on ${host ?? '127.0.0.1'}:${port}`;
  }, { needs: installed });
  const open = 'T3 opens and its server answers';

  await report.point('The folders T3 made, against what the README names', async () => {
    const list = (dir, depth = 1) => {
      const { stdout } = spawnSync('/usr/bin/find', [dir, '-maxdepth', String(depth), '-mindepth', '1'], { encoding: 'utf8' });
      return tidy(stdout.trim().split('\n').sort().join(', ')) || 'not there';
    };
    const support = path.join(home, 'Library', 'Application Support');
    const window = await Terminal.open({ log: path.join(out, 'terminal-which-t3.txt'), home });
    const which = await window.run('command -v t3');
    await window.close();
    const lines = [
      `~/.t3: ${list(path.join(home, '.t3'))}`,
      `~/.t3/bin: ${list(path.join(home, '.t3', 'bin'))}`,
      `~/.t3/runtime: ${list(path.join(home, '.t3', 'runtime'), 3)}`,
      `launchers: ${fs.existsSync(path.join(home, '.t3/runtime/launchers')) ? tidy(fs.readFileSync(path.join(home, '.t3/runtime/launchers'), 'utf8').trim()) : 'none'}`,
      `~/Library/Application Support: ${fs.readdirSync(support).filter((name) => /t3/i.test(name)).join(', ') || 'nothing of T3'}`,
      `t3 in a new Terminal window: ${which.status === 0 ? tidy(which.output.trim().split('\n').at(-1)) : 'not found'}`,
      `~/.t3/userdata: ${list(path.join(home, '.t3', 'userdata'))}`,
    ];
    const { resolveT3DataDir, findT3Cli } = await import(pathToFileURL(path.join(folder, 'server', 'dist', 'config.js')).href);
    const data = resolveT3DataDir(home, undefined, { PATH: process.env.PATH });
    // The PATH of a background service, which is what Dusk has when nobody typed its start.
    t3.command = findT3Cli(home, data, { PATH: '/usr/bin:/bin:/usr/sbin:/sbin' });
    lines.push(`Dusk reads ${tidy(data)} and runs ${t3.command ? tidy(t3.command) : 'no t3 command'}`);
    check(data === t3.data, `Dusk reads another folder than T3 uses.\n${lines.join('\n')}`);
    check(t3.command, `Dusk finds no t3 command.\n${lines.join('\n')}`);
    const started = Date.now();
    const version = await t3.run(['--version']);
    lines.push(`t3 --version: ${version} (${((Date.now() - started) / 1000).toFixed(1)} s the first time)`);
    return lines.join('\n');
  }, { needs: open });

  // Made before Dusk pairs, as someone has them who used T3 for a while.
  let threads = {};
  await report.point('Made-up threads that ask for something', async () => {
    await t3.addAgent(execFileSync('/usr/bin/which', ['node'], { encoding: 'utf8' }).trim());
    threads = await t3.content('one-ask', 'done', 'approval', 'failed-run');
    return Object.keys(threads).join(', ');
  }, { needs: [open, 'The folders T3 made, against what the README names'] });

  await report.point('Dusk finds T3 and pairs by itself', async () => {
    if (!(await machine(thisMac))) {
      const again = page.locator('[data-onb-local-retry]').first();
      if ((await again.count()) > 0) await again.click();
      else {
        await t3Step();
        await page.locator('[data-onb-step] [data-onb-continue]').click();
      }
    }
    const from = Date.now();
    let seconds;
    try {
      seconds = await machineIs(thisMac, 'online', 45);
    } catch (err) {
      await shot('5-not-paired');
      throw new Error(`${err.message}\nOn the screen:\n${await words()}`);
    }
    await page.waitForTimeout(1500);
    await shot('5-paired');
    const now = await machine(thisMac);
    return `online after ${(seconds ?? (Date.now() - from) / 1000).toFixed(1)} s, as "${now.name}", over ${now.routes.map((route) => `${route.kind} (${route.mode})`).join(', ')}\n${await words()}`;
  }, { needs: [open, 'The folders T3 made, against what the README names'] });
  const paired = 'Dusk finds T3 and pairs by itself';

  await report.point('The rest of setup, with T3', async () => {
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    const seen = await walkSetup(page, { shot: (name) => shot(`6-${name}`) });
    await page.waitForTimeout(2500);
    await shot('7-inbox');
    fs.writeFileSync(path.join(out, 'setup-words.txt'), seen.map((step) => `=== ${step.step}: ${step.title} ["${step.button}"]\n${step.words}`).join('\n\n'));
    const listed = Object.keys(threads).length;
    check(listed === 0 || seen.some(({ words: said }) => new RegExp(`Threads\\n${listed}\\b`).test(said)), `Setup never says that there are ${listed} threads. Its first step here:\n${seen[0]?.words}`);
    return seen.map((step) => `${step.step}. ${step.title}: "${step.button}"`).join('\n');
  }, { needs: paired });

  /** Throws when a thread has no card, with what T3 says about it. */
  const lacksCard = async (id, name) => {
    const row = (await (await t3.connect()).list()).threads.find((one) => one.id === id);
    const held = ((await api('/api/snapshot')).workstreams ?? []).find((one) => one.threadId?.includes(id));
    throw new Error(`No card for "${name}". T3 lists it as ${row ? `"${row.status}", last changed ${row.updatedAt}` : 'gone'}, Dusk as ${held ? `"${held.status}"` : 'no thread at all'}. The inbox holds: ${(await cards()).map((one) => one.title).join(', ') || 'nothing'}`);
  };
  await report.point('The threads are in the inbox', async () => {
    const lines = [];
    for (const key of ['one-ask', 'approval', 'failed-run']) {
      const card = await cardOf(threads[key]);
      if (!card) await lacksCard(threads[key], key);
      lines.push(`${key}: "${card.title}" (${card.kind})`);
    }
    return lines.join('\n');
  }, { needs: [paired, 'Made-up threads that ask for something'] });

  await report.point('Runs that fail while Dusk watches have a card each', async () => {
    const ids = [];
    for (let i = 1; i <= 8; i++) {
      ids.push(await t3.thread({ title: `Build number ${i}`, project: 'Mobile app', text: `Make build number ${i}.`, steps: [{ say: 'Building now.' }, { fail: 'The build tool stopped with code 137.' }] }));
    }
    const missing = [];
    for (const [i, id] of ids.entries()) if (!(await cardOf(id, 10))) missing.push(i + 1);
    if (missing.length > 0) await lacksCard(ids[missing[0] - 1], `Build number ${missing[0]}`).catch((err) => check(false, `${missing.length} of 8 have none: ${missing.join(', ')}. ${err.message}`));
    return 'all 8';
  }, { needs: 'The threads are in the inbox' });

  await report.point('An answer typed in Dusk reaches the agent in T3', async () => {
    const card = await cardOf(threads['one-ask']);
    const before = await (await t3.connect()).thread(threads['one-ask']);
    t3.script(threads['one-ask'], [{ say: 'Headline 1 is on the page now.\n\nDONE\nNeeds operator: none\nDefault: none' }]);
    await answerCard(page, BASE, card.id, 'Headline 1, please.', { shot: (name) => shot(`8-${name}`) });
    const now = await t3.settled(threads['one-ask'], before.runs.length, 45);
    const got = now.messages.filter((one) => one.role === 'user').at(-1)?.text ?? '';
    check(got.includes('Headline 1, please.'), `T3 shows as the last message of the person: ${got}`);
    return `T3 got "${got.split('\n')[0]}", and the agent answered "${now.messages.at(-1).text.split('\n')[0]}"`;
  }, { needs: ['The threads are in the inbox', 'The rest of setup, with T3'] });

  await report.point('The page met no fault', () => {
    fs.writeFileSync(path.join(out, 'page-faults.txt'), faults.join('\n'));
    check(faults.length === 0, [...new Set(faults)].join('\n'));
  }, { needs: paired });

  // Both programs restarted, in both orders. A new ask afterwards shows that the connection works.
  const newAsk = async (name) => {
    const from = Date.now();
    const id = await t3.thread({ title: name, project: 'Website', text: `${name}, please.`, steps: [{ say: `That is ready.\n\nNEEDS YOU\nNeeds operator: Say yes to ${name}\nDefault: it waits` }] });
    const card = await cardOf(id, 45);
    check(card, `The ask "${name}" did not reach the inbox.`);
    return `a new ask reached the inbox ${((Date.now() - from) / 1000).toFixed(1)} s after it was started`;
  };
  await report.point('T3 quits and opens again while Dusk runs', async () => {
    const port = t3.runtime()?.port;
    const left = await t3.stop();
    const from = Date.now();
    let said;
    for (let i = 0; i < 120 && (said = (await machine(thisMac))?.status) === 'online'; i++) await sleep(250);
    const noticed = (Date.now() - from) / 1000;
    await page.goto(`${BASE}/?view=inbox`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1500);
    await shot('10-t3-gone');
    check(said !== 'online', 'Dusk still shows this Mac as online 30 s after T3 quit.');
    const opened = await t3.start();
    check(opened !== null, 'T3 did not open again.');
    const back = await machineIs(thisMac, 'online', 120);
    return `Dusk showed "${said}" after ${noticed.toFixed(1)} s${left ? `, ${left} processes of T3 had to be ended` : ''}. T3 answered again after ${opened.toFixed(1)} s on port ${t3.runtime().port} (before: ${port}), Dusk was back ${back.toFixed(1)} s later. ${await newAsk('Shorten the welcome mail')}`;
  }, { needs: 'The threads are in the inbox' });
  await report.point('Dusk restarts while T3 runs', async () => {
    await terminal.interrupt();
    const { ready, output } = await terminal.start(START, /http:\/\/127\.0\.0\.1:8470/);
    check(ready, output);
    const back = await machineIs(thisMac, 'online', 60);
    return `online ${back.toFixed(1)} s after Dusk's start. ${await newAsk('Test the search box')}`;
  }, { needs: 'The threads are in the inbox' });
  await report.point('Both stop. Dusk starts first, then T3', async () => {
    await terminal.interrupt();
    await t3.stop();
    const { ready, output } = await terminal.start(START, /http:\/\/127\.0\.0\.1:8470/);
    check(ready, output);
    await sleep(5000);
    const alone = (await machine(thisMac))?.status;
    const opened = await t3.start();
    check(opened !== null, 'T3 did not open again.');
    const back = await machineIs(thisMac, 'online', 180);
    return `Without T3 Dusk shows "${alone}". T3 answered after ${opened.toFixed(1)} s, Dusk was online ${back.toFixed(1)} s later. ${await newAsk('Fix the date on the receipt')}`;
  }, { needs: 'The threads are in the inbox' });
  await report.point('Both stop. T3 starts first, then Dusk', async () => {
    await terminal.interrupt();
    await t3.stop();
    const opened = await t3.start();
    check(opened !== null, 'T3 did not open again.');
    const { ready, output } = await terminal.start(START, /http:\/\/127\.0\.0\.1:8470/);
    check(ready, output);
    const back = await machineIs(thisMac, 'online', 60);
    return `T3 answered after ${opened.toFixed(1)} s, Dusk was online ${back.toFixed(1)} s after its start. ${await newAsk('Compare two map services')}`;
  }, { needs: 'The threads are in the inbox' });

  await report.point('Every main screen, with T3', async () => {
    await walkScreens(page, BASE, { shot: (name) => shot(`11-${name}`) });
  }, { needs: paired });

  await report.point('Dusk as a login service next to T3', async () => {
    await terminal.interrupt();
    const installed = await terminal.run(INSTALL, { timeoutMs: 90_000 });
    check(installed.status === 0, installed.output);
    try {
      const back = await machineIs(thisMac, 'online', 90);
      return `online ${back.toFixed(1)} s after the script ended. ${await newAsk('Write the release notes')}`;
    } finally {
      await terminal.run(UNINSTALL, { timeoutMs: 90_000 });
    }
  }, { needs: 'The threads are in the inbox' });

  await browser?.close();
  await terminal?.close();
  await t3?.stop();
  await waitFor(false, { seconds: 10 });
}
