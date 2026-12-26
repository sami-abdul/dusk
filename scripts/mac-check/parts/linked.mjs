/** Two machines: this Mac's T3 is linked to a second one, and Dusk shows the threads of both. */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { APP } from '../../lib/product.mjs';
import { ADDRESS, api, BASE, buildApp, waitFor } from '../lib/app.mjs';
import { answerCard, goToStep, installBrowsers, openPage, realFaults, walkScreens, walkSetup } from '../lib/browsers.mjs';
import { takeAway } from '../lib/commands.mjs';
import { cardOf, cards, holds, machine, machineIs, thisMac } from '../lib/inbox.mjs';
import { everyProcess, holdStill } from '../lib/processes.mjs';
import { allBack, check, closes } from '../lib/report.mjs';
import { closeBothT3, linkT3, openBothT3 } from '../lib/second-t3.mjs';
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
    let opened;
    ({ laptop, studio, words: opened } = await openBothT3({ home, temp, out }));
    studioId = studio.id;
    return opened;
  });
  const both = 'T3 for Mac and a second T3 on a name of its own';

  await report.point("This Mac's T3 is linked to the second one", () => linkT3(laptop, studio), { needs: both });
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
    await takeAway(home);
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
    const lost = (name) => async (err) => {
      await shot(name);
      throw new Error(`${err.message}\nOn the screen:\n${await words()}`);
    };
    const from = Date.now();
    await goToStep(page, BASE, `[data-onb-machine="${studioId}"]`).catch(lost('1-not-listed'));
    const listed = ((Date.now() - from) / 1000).toFixed(1);
    await shot('1-listed');
    const main = page.locator('[data-onb-step] [data-onb-continue]');
    const label = (await main.innerText()).replace(/\s+/g, ' ').replace(/↵/g, '').trim();
    await main.click({ timeout: 10_000 });
    const first = await machineIs(thisMac, 'online', 60).catch(lost('1-not-connected'));
    const second = await machineIs(isStudio, 'online', 60).catch(lost('1-not-connected'));
    await page.locator('[data-onb-step="3"]').waitFor({ timeout: 20_000 }).catch(lost('2-stays-on-step-2'));
    await page.waitForTimeout(1500);
    await shot('2-connected');
    const now = await machine(isStudio);
    return `Both were listed ${listed} s after the page was opened. One press on "${label}" connected this Mac after ${first.toFixed(1)} s and "${now.name}" ${second.toFixed(1)} s later, over ${now.routes.map((route) => `${route.kind} (${route.mode})`).join(', ')}, and setup went on.\n${await words()}`;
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

  /** Starts a thread that asks for something. */
  const ask = async (server, name) => {
    threads[name] = await server.thread({ title: name, project: 'Docs', text: `${name}, please.`, steps: [{ say: `That is ready.\n\nNEEDS YOU\nNeeds operator: Say yes to ${name}\nDefault: it waits` }] });
    WAITING.push(name);
  };
  /** A new thread that asks for something shows that the live connection works. */
  const newAsk = async (server, name) => {
    const from = Date.now();
    await ask(server, name);
    check(await cardOf(threads[name], 45), `The ask "${name}" did not reach the inbox.`);
    return `a new ask reached the inbox ${((Date.now() - from) / 1000).toFixed(1)} s after it was started`;
  };
  /** Opens the question of the second machine. The page then asks that machine for the conversation. */
  const openQuestion = async () => {
    const card = await cardOf(threads.question);
    check(card, 'The question of the second machine has no card.');
    await page.goto(`${BASE}/?view=inbox&card=${encodeURIComponent(card.id)}`, { waitUntil: 'domcontentloaded' });
  };
  /** A question says right beside its choices why its answer cannot go out yet. */
  const note = () => page.locator('[data-question-form] [data-answer-blocked]');
  /** Waits until the open page has that conversation. From then on it has to have every one it asks for. */
  const isRead = async () => {
    const from = Date.now();
    await page.waitForFunction(() => !document.querySelector('[data-thread-state="error"], [data-answer-blocked], [data-machine-away]')
      && [...document.querySelectorAll('[data-chat-side="out"]')].some((one) => one.textContent.includes('Add a report for March.')), null, { timeout: 40_000 }).catch(async () => {
      await shot('conversation-missing');
      throw new Error(`The page does not have the conversation of the second machine. On the screen:\n${await words()}`);
    });
    allBack();
    return (Date.now() - from) / 1000;
  };
  /** Does `work` while one T3 is closed, and opens it again whatever comes of it, since the later points need it. */
  const whileClosed = async (server, work) => {
    closes(server.id);
    await server.stop();
    const [looked] = await Promise.allSettled([work()]);
    const [opened] = await Promise.allSettled([server.start()]);
    const wrong = [looked.reason?.message, opened.reason?.message, opened.value === null && 'T3 did not open again.'].filter(Boolean);
    check(wrong.length === 0, wrong.join('\n'));
    return opened.value;
  };

  await report.point('The second T3 stops and starts again', async () => {
    await openQuestion();
    await isRead();
    let said;
    let noticed;
    let told;
    const answered = await whileClosed(studio, async () => {
      const from = Date.now();
      for (let i = 0; i < 240 && (said = (await machine(isStudio))?.status) === 'online'; i++) await sleep(250);
      noticed = (Date.now() - from) / 1000;
      check(said !== 'online', `${APP} still shows it as online a minute after it stopped.`);
      await openQuestion();
      told = await note().innerText({ timeout: 20_000 }).catch(() => '');
      await shot('7-second-gone');
      check(told.includes('Studio cannot be reached right now.'), `The open card does not say that its machine is away, but "${told}". On the screen:\n${await words()}`);
      await staysFor(5);
    });
    const back = await machineIs(isStudio, 'online', 180);
    const read = await isRead();
    await shot('7-second-back');
    await staysFor(15);
    return `${APP} showed "${said}" after ${noticed.toFixed(1)} s and kept every thread and card. T3 answered after ${answered.toFixed(1)} s, ${APP} was back ${back.toFixed(1)} s later. The open card said "${told.split('\n')[0]}" and had its conversation ${read.toFixed(1)} s after that. ${await newAsk(studio, 'Shorten the welcome mail')}`;
  }, { needs: there });

  await report.point("This Mac's T3 quits, and the second machine stays", async () => {
    await openQuestion();
    await isRead();
    let said;
    await whileClosed(laptop, async () => {
      await sleep(5000);
      const alone = (await machine(isStudio))?.status;
      check(alone === 'online', `The second machine shows as "${alone}" while only this Mac's T3 is closed.`);
      said = await newAsk(studio, 'Test the search box');
      const errors = page.locator('[data-thread-state="error"], [data-answer-blocked], [data-machine-away]');
      check((await errors.count()) === 0, `The open card is of the second machine and says: ${(await errors.allInnerTexts()).join(' ')}`);
    });
    const back = await machineIs(thisMac, 'online', 120);
    return `While T3 was closed on this Mac, ${said}. This Mac was back after ${back.toFixed(1)} s.`;
  }, { needs: there });

  await report.point(`${APP} restarts, and both machines come back`, async () => {
    await openQuestion();
    await isRead();
    closes();
    await terminal.interrupt();
    await startDusk();
    const first = await machineIs(thisMac, 'online', 60);
    const second = await machineIs(isStudio, 'online', 60);
    const seconds = await complete();
    await isRead();
    await staysFor(15);
    return `This Mac after ${first.toFixed(1)} s, the second one ${second.toFixed(1)} s later, all threads and cards ${seconds.toFixed(1)} s after that. ${await newAsk(studio, 'Fix the date on the receipt')}`;
  }, { needs: there });

  await report.point('This Mac sleeps for three minutes and wakes', async () => {
    await openQuestion();
    await isRead();
    await page.waitForTimeout(2500);
    // What the page says on top of everything while it gets no answer, and when.
    await page.evaluate(() => {
      const said = () => document.querySelector('[data-away-strip]')?.innerText.split('\n')[0] ?? '';
      let last = said();
      window.saidOnTop = [];
      setInterval(() => {
        if (said() !== last) window.saidOnTop.push([Date.now(), (last = said())]);
      }, 100);
    });
    const known = new Set((await cards()).map((card) => card.id));
    const chrome = [...everyProcess()].filter(([, one]) => one.parent === process.pid && one.command.includes('/Google Chrome')).map(([id]) => id);
    check(chrome.length > 0, 'Chrome is not among the programs this check started.');
    const from = Date.now();
    closes();
    const wake = holdStill([terminal.child.pid, ...laptop.processes().map(([id]) => id), ...chrome]);
    try {
      await sleep(5000);
      await studio.hangUp();
      await ask(studio, 'Choose the new sign for the door');
      await sleep(from + 180_000 - Date.now());
    } finally {
      wake();
    }
    const woke = Date.now();
    const since = () => (Date.now() - woke) / 1000;
    const card = await cardOf(threads['Choose the new sign for the door'], 60);
    check(card, 'What the second machine asked meanwhile did not reach the inbox within a minute.');
    const arrived = since();
    await page.locator(`[data-card-id="${card.id}"]`).first().waitFor({ timeout: 15_000 }).catch(async () => {
      await shot('9-page-lacks-it');
      throw new Error(`The page does not show what the second machine asked meanwhile. On the screen:\n${await words()}`);
    });
    const shown = since();
    // The server slept as well, so what it says of this Mac may be from before. A new ask shows that it is back.
    laptop.disconnect();
    const here = await newAsk(laptop, 'Rename the export file');
    const back = since();
    await isRead();
    await staysFor(20);
    await shot('9-after-sleep');
    const said = (await page.evaluate(() => window.saidOnTop)).map(([at, text]) => `${((at - woke) / 1000).toFixed(1)} s: ${text || 'nothing more'}`);
    const now = await cards();
    const wanted = ['Choose the new sign for the door', 'Rename the export file'].map((name) => now.find((one) => JSON.stringify(one).includes(threads[name]))?.id);
    const more = now.filter((one) => !known.has(one.id) && !wanted.includes(one.id));
    const states = [(await machine(thisMac))?.status, (await machine(isStudio))?.status];
    const story = `What the second machine asked meanwhile was in ${APP} ${arrived.toFixed(1)} s after waking and on the open page after ${shown.toFixed(1)} s. On this Mac ${here} and ${back.toFixed(1)} s after waking. The line on top of the page said: ${said.join(', ') || 'nothing'}.`;
    check(back < 60, `${story}\nThis Mac should be back within a minute.`);
    check(states.every((one) => one === 'online'), `${story}\nAt the end this Mac is ${states[0]} and the second machine ${states[1]}.`);
    check(more.length === 0, `${story}\nCards that came with waking: ${more.map((one) => `"${one.title}" (${one.kind})`).join(', ')}`);
    check((await page.locator('[data-away-strip]').count()) === 0, `${story}\nThat line is still there.`);
    return story;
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
    const real = realFaults(faults);
    check(real.length === 0, real.join('\n'));
  }, { needs: connected });

  await browser?.close();
  await terminal?.close();
  await closeBothT3({ laptop, studio, out });
  await waitFor(false, { seconds: 10 });
}
