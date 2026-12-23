/** Two machines: this Mac's T3 is linked to a second one, and Dusk shows the threads of both. */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { APP } from '../../lib/product.mjs';
import { ADDRESS, api, BASE, buildApp, waitFor } from '../lib/app.mjs';
import { answerCard, installBrowsers, openPage, walkScreens, walkSetup } from '../lib/browsers.mjs';
import { cardOf, holds, machine, machineIs, thisMac } from '../lib/inbox.mjs';
import { check } from '../lib/report.mjs';
import { SecondT3, STUDIO } from '../lib/second-t3.mjs';
import { installT3App, T3OnMac } from '../lib/t3-mac.mjs';
import { sleep, Terminal } from '../lib/terminal.mjs';

export const title = `${APP} with a second T3 that this Mac is linked to`;

export default async function run(report, { repo, out, home, temp }) {
  const folder = path.join(home, 'dusk');
  const START = 'node server/dist/start.js';
  let laptop;
  let studio;
  let studioId;
  let terminal;
  let browser;
  let page;
  let faults;
  const isStudio = (one) => one.id === studioId;
  const shot = (name) => page.screenshot({ quality: 80, path: path.join(out, `${name}.jpg`) });
  const words = async () => (await page.locator('body').innerText()).replace(/\n{2,}/g, '\n').trim();

  await report.point('T3 for Mac and a second T3 on a name of its own', async () => {
    const there = fs.readdirSync('/Applications').find((name) => /^T3 Code.*\.app$/.test(name));
    const app = there ? path.join('/Applications', there) : (await installT3App(temp)).app;
    laptop = new T3OnMac({ app, home, temp });
    laptop.command = path.join(home, '.t3', 'bin', 't3');
    studio = new SecondT3({ home, temp, command: laptop.command });
    studio.prepare();
    // T3's app and Dusk read this when they start. A real second machine has a certificate everyone knows.
    spawnSync('launchctl', ['setenv', 'NODE_EXTRA_CA_CERTS', studio.authority]);
    const first = await laptop.start();
    check(first !== null, "T3's server does not answer after two minutes.");
    const second = await studio.start();
    await laptop.run(['environment', 'name', 'Laptop']);
    await studio.run(['environment', 'name', 'Studio']);
    studioId = (await studio.identity()).environmentId;
    check(studioId !== (await laptop.identity()).environmentId, 'Both are the same T3.');
    return `This Mac's T3 answered after ${first.toFixed(1)} s, the second one after ${second.toFixed(1)} s, at ${STUDIO}.`;
  });
  const both = 'T3 for Mac and a second T3 on a name of its own';

  await report.point("This Mac's T3 is linked to the second one", async () => {
    const { credential } = JSON.parse(await studio.run(['auth', 'pairing', 'create', '--ttl', '5m', '--label', 'Laptop', '--base-url', STUDIO, '--json']));
    const said = await laptop.run(['environment', 'link', STUDIO, '--pairing-code', credential, '--access', 'full-access']);
    const links = JSON.parse(await laptop.run(['environment', 'list', '--json']));
    check(JSON.stringify(links).includes(studioId), `T3 lists ${JSON.stringify(links)}`);
    return said.replaceAll(credential, '…');
  }, { needs: both });
  const linked = "This Mac's T3 is linked to the second one";

  let threads = {};
  await report.point('Made-up threads on both', async () => {
    const node = execFileSync('/usr/bin/which', ['node'], { encoding: 'utf8' }).trim();
    await laptop.addAgent(node);
    await studio.addAgent(node);
    threads = { ...(await laptop.content('one-ask', 'done')), ...(await studio.content('three-asks', 'failed-block', 'question')) };
    return Object.keys(threads).join(', ');
  }, { needs: linked });
  const made = 'Made-up threads on both';
  const WAITING = ['one-ask', 'three-asks', 'question'];

  const startDusk = async () => {
    const { ready, output } = await terminal.start(START, ADDRESS);
    check(ready, output);
  };
  await report.point(`A fresh ${APP}, and Chrome`, async () => {
    buildApp({ repo, folder, temp });
    fs.rmSync(path.join(folder, 'data'), { recursive: true, force: true });
    const browsers = installBrowsers(temp);
    terminal = await Terminal.open({ log: path.join(out, 'terminal.txt'), home });
    await terminal.run(`cd ${JSON.stringify(folder)}`);
    await terminal.run(`export NODE_EXTRA_CA_CERTS=${JSON.stringify(studio.authority)}`);
    await startDusk();
    browser = await browsers.chrome.launch();
    ({ page, faults } = await openPage(browser));
  }, { needs: made });
  const ground = `A fresh ${APP}, and Chrome`;

  await report.point('Setup shows the second machine and connects it', async () => {
    const pressed = [];
    const press = async (button, name) => {
      const label = (await button.innerText()).replace(/\s+/g, ' ').replace(/↵/g, '').trim();
      await shot(`1-setup-${pressed.length + 1}`);
      await button.click({ timeout: 10_000 });
      pressed.push(name ? `"${label}" at ${name}` : `"${label}"`);
    };
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    await page.locator('[data-onb-step]').waitFor({ timeout: 20_000 });
    const until = Date.now() + 90_000;
    while (Date.now() < until && !['online', 'degraded'].includes((await machine(isStudio))?.status)) {
      await page.waitForTimeout(900);
      const step = Number(await page.locator('[data-onb-step]').getAttribute('data-onb-step'));
      const main = page.locator('[data-onb-step] [data-onb-continue]');
      const own = page.locator(`[data-onb-machine="${studioId}"] button`).first();
      if (step > 2) {
        // Setup went on without the second machine. A person who wants it goes back.
        if (!(await machine(isStudio))) await press(page.getByRole('button', { name: 'Back', exact: true }));
      } else if (step === 2 && (await own.count()) > 0 && (await own.isEnabled())) await press(own, 'Studio');
      else if (step === 1 || !(await machine(thisMac))) {
        if ((await main.getAttribute('aria-disabled')) !== 'true' && (await main.isEnabled())) await press(main);
      }
    }
    const seconds = await machineIs(isStudio, 'online', 20).catch(async (err) => {
      await shot('1-not-connected');
      throw new Error(`${err.message}\nPressed: ${pressed.join(', ')}. On the screen:\n${await words()}`);
    });
    await page.waitForTimeout(1500);
    await shot('2-connected');
    const now = await machine(isStudio);
    return `Pressed ${pressed.join(', ')}. "${now.name}" was online ${seconds.toFixed(1)} s later, over ${now.routes.map((route) => `${route.kind} (${route.mode})`).join(', ')}.\n${await words()}`;
  }, { needs: ground });
  const connected = 'Setup shows the second machine and connects it';

  await report.point('The rest of setup, with both machines', async () => {
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    const seen = await walkSetup(page, { shot: (name) => shot(`3-${name}`) });
    await page.waitForTimeout(2500);
    await shot('4-inbox');
    fs.writeFileSync(path.join(out, 'setup-words.txt'), seen.map((step) => `=== ${step.step}: ${step.title} ["${step.button}"]\n${step.words}`).join('\n\n'));
    return seen.map((step) => `${step.step}. ${step.title}: "${step.button}"`).join('\n');
  }, { needs: connected });

  /** Waits until Dusk holds every thread and every card, and throws with what it lacks. */
  const complete = async (seconds = 45) => {
    const from = Date.now();
    let lacks;
    do {
      const { listed, carded } = await holds(threads);
      lacks = [...Object.keys(threads).filter((name) => !listed.includes(name)), ...WAITING.filter((name) => !carded.includes(name)).map((name) => `the card of ${name}`)];
      if (lacks.length === 0) return (Date.now() - from) / 1000;
      await sleep(500);
    } while (Date.now() - from < seconds * 1000);
    throw new Error(`After ${seconds} s ${APP} lacks: ${lacks.join(', ')}.`);
  };
  /** Looks for `seconds` that nothing goes away. */
  const staysFor = async (seconds) => {
    const from = Date.now();
    while (Date.now() - from < seconds * 1000) {
      await complete(0).catch((err) => {
        throw new Error(`${((Date.now() - from) / 1000).toFixed(1)} s later: ${err.message}`);
      });
      await sleep(500);
    }
  };
  await report.point(`The threads and cards of both machines are in ${APP}`, async () => {
    const seconds = await complete();
    await page.goto(`${BASE}/?view=inbox`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1500);
    await shot('5-both');
    return `complete after ${seconds.toFixed(1)} s`;
  }, { needs: connected });
  const there = `The threads and cards of both machines are in ${APP}`;

  await report.point('An agent on the second machine that reports a failure has a card', async () => {
    const card = await cardOf(threads['failed-block'], 5);
    check(card, 'It has none. An agent on this Mac that ends with FAILED and an ask has one.');
    WAITING.push('failed-block');
    return `"${card.title}" (${card.kind})`;
  }, { needs: there });

  await report.point('They stay when a project is added on the second machine', async () => {
    await studio.project('Price list');
    await staysFor(40);
    return 'nothing went away in 40 s';
  }, { needs: there });

  await report.point(`An answer typed in ${APP} reaches the agent on the second machine`, async () => {
    const card = await cardOf(threads['three-asks']);
    const before = await (await studio.connect()).thread(threads['three-asks']);
    studio.script(threads['three-asks'], [{ say: 'All three are set.\n\nDONE\nNeeds operator: none\nDefault: none' }]);
    await answerCard(page, BASE, card.id, '30 days, Dana Reyes, 02:00.', { shot: (name) => shot(`6-${name}`) });
    const now = await studio.settled(threads['three-asks'], before.runs.length, 30).catch(async (err) => {
      throw new Error(`${err.message}\nOn the screen:\n${await words()}`);
    });
    const got = now.messages.filter((one) => one.role === 'user').at(-1)?.text ?? '';
    check(got.includes('30 days, Dana Reyes, 02:00.'), `T3 shows as the last message of the person: ${got}`);
    WAITING.splice(WAITING.indexOf('three-asks'), 1);
    return `T3 there got "${got.split('\n')[0]}", and the agent answered "${now.messages.at(-1).text.split('\n')[0]}"`;
  }, { needs: there });

  /** A new thread that asks for something shows that the live connection works. */
  const newAsk = async (server, name) => {
    const from = Date.now();
    threads[name] = await server.thread({ title: name, project: 'Docs', text: `${name}, please.`, steps: [{ say: `That is ready.\n\nNEEDS YOU\nNeeds operator: Say yes to ${name}\nDefault: it waits` }] });
    WAITING.push(name);
    check(await cardOf(threads[name], 45), `The ask "${name}" did not reach the inbox.`);
    return `a new ask reached the inbox ${((Date.now() - from) / 1000).toFixed(1)} s after it was started`;
  };
  await report.point('The second T3 stops and starts again', async () => {
    await studio.stop();
    const from = Date.now();
    let said;
    for (let i = 0; i < 240 && (said = (await machine(isStudio))?.status) === 'online'; i++) await sleep(250);
    const noticed = (Date.now() - from) / 1000;
    await page.goto(`${BASE}/?view=inbox`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1500);
    await shot('7-second-gone');
    check(said !== 'online', `${APP} still shows it as online a minute after it stopped.`);
    await staysFor(5);
    const answered = await studio.start();
    const back = await machineIs(isStudio, 'online', 180);
    await staysFor(15);
    return `${APP} showed "${said}" after ${noticed.toFixed(1)} s and kept every thread and card. T3 answered after ${answered.toFixed(1)} s, ${APP} was back ${back.toFixed(1)} s later. ${await newAsk(studio, 'Shorten the welcome mail')}`;
  }, { needs: there });

  await report.point("This Mac's T3 quits, and the second machine stays", async () => {
    await laptop.stop();
    await sleep(5000);
    const alone = (await machine(isStudio))?.status;
    check(alone === 'online', `The second machine shows as "${alone}" while only this Mac's T3 is closed.`);
    const said = await newAsk(studio, 'Test the search box');
    check((await laptop.start()) !== null, 'T3 did not open again.');
    const back = await machineIs(thisMac, 'online', 120);
    return `While T3 was closed on this Mac, ${said}. This Mac was back after ${back.toFixed(1)} s.`;
  }, { needs: there });

  await report.point(`${APP} restarts, and both machines come back`, async () => {
    await terminal.interrupt();
    await startDusk();
    const first = await machineIs(thisMac, 'online', 60);
    const second = await machineIs(isStudio, 'online', 60);
    const seconds = await complete();
    await staysFor(15);
    return `This Mac after ${first.toFixed(1)} s, the second one ${second.toFixed(1)} s later, all threads and cards ${seconds.toFixed(1)} s after that. ${await newAsk(studio, 'Fix the date on the receipt')}`;
  }, { needs: there });

  await report.point('Every main screen, with both machines', async () => {
    await walkScreens(page, BASE, { shot: (name) => shot(`8-${name}`) });
    await page.goto(`${BASE}/?view=settings&tab=connections`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2000);
    await shot('8-connections');
    fs.writeFileSync(path.join(out, 'machines.json'), `${JSON.stringify((await api('/api/environments')).environments.map(({ name, status, routes }) => ({ name, status, routes: routes.map(({ kind, mode, health }) => ({ kind, mode, health })) })), null, 2)}\n`);
  }, { needs: connected });

  await report.point('The page met no fault', () => {
    fs.writeFileSync(path.join(out, 'page-faults.txt'), faults.join('\n'));
    check(faults.length === 0, [...new Set(faults)].join('\n'));
  }, { needs: connected });

  await browser?.close();
  await terminal?.close();
  if (studio?.server) fs.writeFileSync(path.join(out, 'second-t3.log'), studio.log());
  await laptop?.stop();
  studio?.end();
  spawnSync('launchctl', ['unsetenv', 'NODE_EXTRA_CA_CERTS']);
  await waitFor(false, { seconds: 10 });
}
