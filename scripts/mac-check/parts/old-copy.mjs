/**
 * Someone who has had it for a while: a git checkout from before the update command, set up with this
 * Mac's T3. That T3 is linked to a second machine, at an address like those of T3 Connect, which the old
 * version never connected. They update as the guide says and then connect that machine in Settings. Last,
 * the same old version in a Terminal window, without a login service.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { APP } from '../../lib/product.mjs';
import { ADDRESS, api, BASE, job, listener, waitFor } from '../lib/app.mjs';
import { answerCard, installBrowsers, openPage, realFaults, walkSetup } from '../lib/browsers.mjs';
import { agree, build, said, takeAway, watchSilence } from '../lib/commands.mjs';
import { cardOf, holds, machine, machineIs, thisMac } from '../lib/inbox.mjs';
import { installNodeFromItsSite } from '../lib/node.mjs';
import { insist } from '../lib/outside.mjs';
import { readme } from '../lib/readme.mjs';
import { check } from '../lib/report.mjs';
import { closeBothT3, linkT3, openBothT3 } from '../lib/second-t3.mjs';
import { sleep, Terminal } from '../lib/terminal.mjs';

export const title = 'An old copy is updated, and then connects a machine it never used';

/** What copies that people installed in the last days before the update command have. */
const OLD = '01e999566c4a22775159195d0416ef1dd4878dea';
const RUNS = /runs at http:\/\/127\.0\.0\.1:8470/;

export default async function run(report, { repo, out, home, temp }) {
  const place = path.join(home, 'Projects', 'dusk');
  const source = path.join(temp, 'old-copy-versions');
  const origin = path.join(temp, 'old-copy-origin.git');
  const oldGuide = path.join(temp, 'old-copy-README.md');
  const git = (...args) => execFileSync('git', ['-C', source, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  /** What the guide of today tells the owner of a git checkout without the update command. */
  const command = () => {
    const pages = ['docs/running.md', 'README.md'].map((file) => path.join(repo, file)).filter((file) => fs.existsSync(file));
    const line = pages.map((file) => /`(git pull[^`]+)`/.exec(fs.readFileSync(file, 'utf8'))?.[1]).find(Boolean);
    check(line, `No guide names the command for a git checkout: ${pages.join(', ')}`);
    return line;
  };

  const windows = [];
  const openWindow = async (name) => {
    const window = await Terminal.open({ log: path.join(out, `terminal-${name}.txt`), home });
    windows.push(window);
    return window;
  };
  /** Types a command that has to work. */
  const type = async (window, line) => {
    const answer = await window.run(line, { timeoutMs: 10 * 60_000 });
    check(answer.status === 0, `$ ${line}\n${answer.output.split('\n').slice(-30).join('\n')}\nended with ${answer.status}`);
    return answer.output;
  };

  await takeAway(home);
  const node = 'Node.js from the installer on its site';
  await report.point(node, () => installNodeFromItsSite(temp));

  let head;
  const versions = 'The old version, and this one';
  await report.point(versions, () => {
    // The job fetched one commit, and the old version is an older one.
    const at = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
    head = at('rev-parse', 'HEAD');
    if (at('rev-parse', '--is-shallow-repository') === 'true') insist(() => at('fetch', '--quiet', '--unshallow', '--no-tags', 'origin', head));
    execFileSync('git', ['clone', '--quiet', repo, source], { stdio: 'pipe' });
    execFileSync('git', ['init', '--quiet', '--bare', '--initial-branch=main', origin]);
    fs.writeFileSync(oldGuide, git('show', `${OLD}:README.md`));
    return `${git('log', '-1', '--format=%h of %cs', OLD)}, and ${git('log', '-1', '--format=%h of %cs', head)}`;
  });

  let laptop;
  let studio;
  let mine = {};
  let theirs = {};
  const isStudio = (one) => one.id === studio.id;
  const t3s = "T3 for Mac, linked to a second T3 at an address like T3 Connect's";
  await report.point(t3s, async () => {
    let words;
    ({ laptop, studio, words } = await openBothT3({ home, temp, out, route: 'connect' }));
    const linked = await linkT3(laptop, studio);
    for (const one of [laptop, studio]) await one.addAgent('/usr/local/bin/node');
    mine = await laptop.content('one-ask', 'done');
    theirs = await studio.content('three-asks', 'question');
    return `${words}\n${linked}\nOn this Mac: ${Object.keys(mine).join(', ')}. On the second one: ${Object.keys(theirs).join(', ')}.`;
  }, { needs: node });

  let browser;
  let page;
  let faults;
  const shot = (name) => page.screenshot({ quality: 80, path: path.join(out, `${name}.jpg`) });
  const words = async () => (await page.locator('body').innerText()).replace(/\n{2,}/g, '\n').trim();
  await report.point('Chrome is there', async () => {
    browser = await installBrowsers(temp).chrome.launch();
    ({ page, faults } = await openPage(browser));
  });
  /** Opens the page anew: it has to be the inbox and not setup. */
  const opens = async (name) => {
    await page.goto(`${BASE}/?view=inbox`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2500);
    await shot(name);
    check((await page.locator('[data-onboarding]').count()) === 0, 'The page starts setup again.');
  };

  /** The old version in its folder, by its own README, up to the line that builds it. */
  const oldVersion = async (window) => {
    await takeAway(home);
    fs.rmSync(place, { recursive: true, force: true });
    git('push', '--quiet', '--force', origin, `${OLD}:refs/heads/main`);
    const its = readme(oldGuide);
    const lines = [
      `git clone ${JSON.stringify(origin)} ${JSON.stringify(place)}`,
      `cd ${JSON.stringify(place)}`,
      ...its.commandsOf('On a Mac')[1],
      ...its.commandsOf('Build and run on either system')[0].slice(0, 2),
    ];
    for (const line of lines) await type(window, line);
    // `git pull` would name each of 1,500 files that changed since, and the result would show nothing else.
    execFileSync('git', ['-C', place, 'config', 'merge.stat', 'false']);
    return { its, lines };
  };

  // ---- As a login service ----

  /** What a person has in it: the pairing and a rule of their own. */
  const holding = async () => {
    await machineIs(thisMac, 'online', 90);
    const { rules } = await api('/api/snapshot');
    const { state } = await api('/api/onboarding/state');
    return `this Mac is ${(await machine(thisMac)).id}\nrules: ${rules.map((rule) => rule.matchValue).sort().join(', ')}\nsetup ${state.status}`;
  };
  const old = `${APP} from before the update command, set up with this Mac alone`;
  let was;
  let held;
  await report.point(old, async () => {
    const window = await openWindow('1-old');
    const { its, lines } = await oldVersion(window);
    lines.push(its.commandsOf(`Keep ${APP} running`)[0][0]);
    await type(window, lines.at(-1));
    check((await waitFor(true)) !== null, `It does not answer half a minute after its install. launchd says ${JSON.stringify(job())}.`);
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    const seen = await walkSetup(page, { shot: (name) => shot(`1-old-${name}`) });
    await machineIs(thisMac, 'online', 60);
    const { environments } = await api('/api/environments');
    check(environments.length === 1, `It is connected to ${environments.map((one) => one.name).join(', ')}.`);
    await api('/api/rules', { method: 'POST', body: { ruleType: 'boost', matchField: 'keyword', matchValue: 'from before', reason: 'It must survive.' } });
    await opens('2-old-inbox');
    was = await build();
    held = await holding();
    // That version lost the threads of a T3 it was paired with a moment after it got them.
    const { listed, carded } = await holds(mine);
    return `${lines.map((line) => `$ ${line}`).join('\n')}\n${seen.map((step) => `${step.step}. ${step.title}: "${step.button}"`).join('\n')}\nIt holds:\n${held}\nOf this Mac's threads it shows ${listed.length}, with ${carded.length} cards.`;
  }, { needs: [versions, t3s, 'Chrome is there'] });

  const updated = 'Update it as the guide says';
  await report.point(updated, async () => {
    git('push', '--quiet', origin, `${head}:refs/heads/main`);
    const window = await openWindow('2-update');
    await type(window, `cd ${JSON.stringify(place)}`);
    const silence = watchSilence();
    const answer = await agree(window, command());
    const away = await silence();
    check(answer.status === 0 && RUNS.test(answer.output), `$ ${command()}\n${said(answer)}`);
    check((await build()) !== was, `The old version still runs.\n${said(answer)}`);
    const now = await holding();
    check(now === held, `It held:\n${held}\nNow it holds:\n${now}\n${said(answer)}`);
    check(job()?.pid === listener(), `launchd does not run what answers: ${JSON.stringify(job())}`);
    const card = await cardOf(mine['one-ask'], 60);
    await opens('3-updated');
    check(card && (await page.locator(`[data-card-id="${card.id}"]`).count()) > 0, `The thread on this Mac that asks for something has no card.\n${await words()}`);
    return `$ ${command()}\n${said(answer)}\nafter ${answer.seconds.toFixed(0)} s, of which ${APP} did not answer for ${away} s. It holds what it held, and shows what this Mac's T3 asks.`;
  }, { needs: old });

  const listed = 'Settings, Connections shows the linked machine with a Connect button';
  const connect = () => page.locator(`[data-env-connect="${studio.id}"]`);
  /** What the page says of that machine on the map it opens with. */
  const row = async () => (await page.locator('[data-environments-map] .env-machine', { hasText: 'Studio' }).innerText({ timeout: 10_000 })).trim().replace(/\s*\n\s*/g, ', ');
  await report.point(listed, async () => {
    await page.goto(`${BASE}/?view=settings&tab=connections`, { waitUntil: 'domcontentloaded' });
    const from = Date.now();
    await connect().waitFor({ timeout: 30_000 }).catch(async () => {
      await shot('4-connections-without-it');
      throw new Error(`After half a minute the page has no button for it. On the screen:\n${await words()}`);
    });
    const seconds = ((Date.now() - from) / 1000).toFixed(1);
    await shot('4-connections');
    const label = (await connect().innerText()).trim();
    check(label === 'Connect', `Its button says "${label}".\n${await words()}`);
    return `after ${seconds} s: ${await row()}`;
  }, { needs: updated });

  const brought = 'One press brings its threads';
  await report.point(brought, async () => {
    await connect().click();
    const from = Date.now();
    const online = await machineIs(isStudio, 'online', 60).catch(async (err) => {
      await shot('5-not-connected');
      throw new Error(`${err.message}\nOn the screen:\n${await words()}`);
    });
    let lacks;
    do {
      const now = await holds(theirs);
      lacks = Object.keys(theirs).filter((name) => !now.listed.includes(name) || !now.carded.includes(name));
      if (lacks.length > 0) await sleep(300);
    } while (lacks.length > 0 && Date.now() - from < 60_000);
    const there = ((Date.now() - from) / 1000).toFixed(1);
    await page.waitForTimeout(1000);
    await shot('5-connected');
    check(lacks.length === 0, `After a minute ${APP} lacks: ${lacks.join(', ')}.\nOn the screen:\n${await words()}`);
    const { name, routes } = await machine(isStudio);
    const says = await row();
    const card = await cardOf(theirs['three-asks']);
    await opens('6-inbox-with-both');
    check((await page.locator(`[data-card-id="${card.id}"]`).count()) > 0, `The inbox does not show "${card.title}".\n${await words()}`);
    return `"${name}" was online after ${online.toFixed(1)} s, over ${routes.map((route) => `${route.kind} (${route.mode})`).join(', ')}, and its threads and cards were there after ${there} s. The page says: ${says}`;
  }, { needs: listed });

  await report.point('An answer reaches the agent there', async () => {
    const card = await cardOf(theirs['three-asks']);
    const before = await (await studio.connect()).thread(theirs['three-asks']);
    studio.script(theirs['three-asks'], [{ say: 'All three are set.\n\nDONE\nNeeds operator: none\nDefault: none' }]);
    await answerCard(page, BASE, card.id, '30 days, Dana Reyes, 02:00.', { shot: (name) => shot(`7-${name}`) });
    const now = await studio.settled(theirs['three-asks'], before.runs.length, 30).catch(async (err) => {
      throw new Error(`${err.message}\nOn the screen:\n${await words()}`);
    });
    const got = now.messages.filter((one) => one.role === 'user').at(-1)?.text ?? '';
    check(got.includes('30 days, Dana Reyes, 02:00.'), `T3 shows as the last message of the person: ${got}`);
    return `T3 there got "${got.split('\n')[0]}"`;
  }, { needs: brought });

  await report.point('The page met no fault', () => {
    fs.writeFileSync(path.join(out, 'page-faults.txt'), faults.join('\n'));
    const real = realFaults(faults);
    check(real.length === 0, real.join('\n'));
  }, { needs: updated });

  // ---- In a Terminal window ----

  await report.point('The same old version, open in a Terminal window', async () => {
    const window = await openWindow('3-old-in-a-window');
    await oldVersion(window);
    const first = await window.start('pnpm start', ADDRESS);
    check(first.ready, `$ pnpm start\n${said(first)}`);
    const before = await build();
    git('push', '--quiet', origin, `${head}:refs/heads/main`);
    const other = await openWindow('4-update-beside-it');
    await type(other, `cd ${JSON.stringify(place)}`);
    const refused = await other.run(command(), { timeoutMs: 180_000 });
    check(refused.status !== 0 && /Stop it first, with Ctrl\+C in its terminal/.test(refused.output.replace(/\s+/g, ' ')), `$ ${command()}\n${said(refused)}`);
    await window.interrupt();
    const answer = await agree(other, command());
    const start = /Start it with: (sh \S+\/start\.sh)/.exec(answer.output)?.[1];
    check(answer.status === 0 && start, `$ ${command()}\n${said(answer)}`);
    const again = await window.start(start, ADDRESS);
    check(again.ready, `$ ${start}\n${said(again)}`);
    check((await build()) !== before, `The old version runs again.\n${said(answer)}`);
    await window.interrupt();
    return `$ pnpm start\n$ ${command()}\n${said(refused)}\nCtrl+C in the first window\n$ ${command()}\n${said(answer)}\nafter ${answer.seconds.toFixed(0)} s\n$ ${start}`;
  }, { needs: [versions, node] });

  await browser?.close();
  for (const window of windows) await window.close();
  await closeBothT3({ laptop, studio, out });
  await takeAway(home);
}
