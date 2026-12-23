/** A stranger's first hour: the README word for word, then setup in Chrome and in Safari's engine. */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { APP } from '../../lib/product.mjs';
import { installBrowsers, openPage, walkScreens, walkSetup } from '../lib/browsers.mjs';
import { ADDRESS, answers, api, BASE } from '../lib/app.mjs';
import { installNodeFromItsSite } from '../lib/node.mjs';
import { readme } from '../lib/readme.mjs';
import { check } from '../lib/report.mjs';
import { sleep, Terminal } from '../lib/terminal.mjs';

export const title = 'The README, word for word';

export default async function run(report, { repo, out, home, temp }) {
  const text = readme(path.join(repo, 'README.md'));
  let terminal;

  await report.point('An archive of the code, saved in Downloads', () => {
    fs.mkdirSync(path.join(home, 'Downloads'), { recursive: true });
    const file = path.join(home, 'Downloads', 'dusk.tar.gz');
    execFileSync('git', ['-C', repo, 'archive', '--format=tar.gz', '-o', file, 'HEAD']);
    return `${Math.round(fs.statSync(file).size / 1024)} KB`;
  });

  await report.point('Node.js from the installer on its site', () => installNodeFromItsSite(temp));

  const step = async (section, index, expect = {}) => {
    const block = text.commandsOf(section)[index];
    check(block, `The README's section "${section}" has no block ${index + 1}.`);
    const seen = [];
    for (const command of block) {
      const { status, seconds, output } = await terminal.run(command, { timeoutMs: 10 * 60_000 });
      const wanted = expect[command];
      const result = `$ ${command}\n${output.split('\n').slice(-12).join('\n')}\nended with ${status} after ${seconds.toFixed(1)} s`;
      if (wanted === 'missing' ? status !== 127 : status !== 0) throw new Error(result);
      seen.push(`$ ${command.split('\n')[0]} (${seconds.toFixed(1)} s)`);
    }
    return seen.join('\n');
  };

  await report.point('A new Terminal window opens', async () => {
    terminal = await Terminal.open({ log: path.join(out, 'terminal.txt'), home });
    return (await terminal.run('sw_vers -productVersion; which node; print -r -- $PATH')).output;
  });
  // pnpm is not there yet. The README checks for it and then says how to get it.
  await report.point('On a Mac, block 1: check the tools', () => step('On a Mac', 0, { 'pnpm --version': 'missing' }), { needs: 'A new Terminal window opens' });
  await report.point('On a Mac, block 2: get pnpm', () => step('On a Mac', 1), { needs: 'A new Terminal window opens' });
  await report.point('On a Mac, block 3: unpack the archive', () => step('On a Mac', 2), {
    needs: ['A new Terminal window opens', 'An archive of the code, saved in Downloads'],
  });

  const build = 'Build and run on either system';
  await report.point('pnpm install', async () => {
    const [install] = text.commandsOf(build)[0];
    const { status, seconds, output } = await terminal.run(install, { timeoutMs: 10 * 60_000 });
    check(status === 0, `ended with ${status}\n${output.split('\n').slice(-30).join('\n')}`);
    const warnings = output.split('\n').filter((line) => /warn|ignored|approve|deprecated/i.test(line));
    return [`${seconds.toFixed(0)} s`, ...warnings].join('\n');
  }, { needs: ['On a Mac, block 2: get pnpm', 'On a Mac, block 3: unpack the archive'] });
  await report.point('pnpm build', async () => {
    const [, command] = text.commandsOf(build)[0];
    const { status, seconds, output } = await terminal.run(command, { timeoutMs: 10 * 60_000 });
    check(status === 0, `ended with ${status}\n${output.split('\n').slice(-30).join('\n')}`);
    return `${seconds.toFixed(0)} s`;
  }, { needs: 'pnpm install' });
  await report.point('pnpm start prints its address', async () => {
    const [, , command] = text.commandsOf(build)[0];
    const { ready, output } = await terminal.start(command, ADDRESS, { timeoutMs: 60_000 });
    check(ready, output);
    return output;
  }, { needs: 'pnpm build' });
  await report.point(`${APP} answers on that address`, async () => {
    const health = await (await fetch(`${BASE}/api/health`)).json();
    fs.writeFileSync(path.join(out, 'health.json'), JSON.stringify(health, null, 2));
    check(health.ok === true, JSON.stringify(health));
    return `It finds ${JSON.stringify(health.capabilities ?? {})}`;
  }, { needs: 'pnpm start prints its address' });

  let browsers;
  await report.point('Chrome and WebKit are there', () => {
    browsers = installBrowsers(temp);
  });
  const walk = async (kind, options) => {
    const browser = await browsers[kind].launch();
    try {
      const { page, faults, notes } = await openPage(browser, options);
      const shot = (name) => page.screenshot({ quality: 80, path: path.join(out, `${kind}-${name}.jpg`) });
      await page.goto(BASE, { waitUntil: 'domcontentloaded' });
      const seen = await walkSetup(page, { shot });
      await page.waitForTimeout(1500);
      await shot('inbox-after-setup');
      const words = await walkScreens(page, BASE, { shot });
      fs.writeFileSync(path.join(out, `${kind}-words.txt`), [
        ...seen.map((s) => `=== setup step ${s.step}: ${s.title}\n${s.words}`),
        ...Object.entries(words).map(([view, value]) => `=== ${view}\n${value}`),
        `=== faults the page met\n${faults.join('\n') || 'none'}`,
      ].join('\n\n'));
      const route = [...seen.map((s) => `${s.step}. ${s.title}: "${s.button}"`), ...notes].join('\n');
      check(faults.length === 0, `${route}\nThe page met these faults:\n${[...new Set(faults)].join('\n')}`);
      return route;
    } finally {
      await browser.close();
    }
  };
  await report.point('Setup from start to end in Chrome', () => walk('chrome'), {
    needs: ['Chrome and WebKit are there', `${APP} answers on that address`],
  });

  await report.point('Health says how full the memory is, as macOS does', async () => {
    const { state, summary } = (await api('/api/snapshot')).health.find((one) => one.id === 'host:local-resources');
    const [, used, all] = /RAM ([\d.]+)\/(\d+) GiB/.exec(summary);
    const read = (command, ...args) => execFileSync(command, args, { encoding: 'utf8' }).trim();
    const free = Number(read('/usr/sbin/sysctl', '-n', 'kern.memorystatus_level'));
    const lines = `${APP}: ${summary}, ${state}. macOS: ${free}% free.`;
    fs.writeFileSync(path.join(out, 'memory.txt'), [
      lines, read('/usr/bin/vm_stat'), read('/usr/bin/memory_pressure', '-Q'),
      `Node.js: ${read('/usr/local/bin/node', '-p', "[process.version, os.totalmem(), os.freemem(), process.availableMemory()].join(' ')")}`,
    ].join('\n\n'));
    check(Math.abs((1 - used / all) * 100 - free) < 15 && (state === 'ok') === (free > 8), lines);
    return lines;
  }, { needs: `${APP} answers on that address` });

  await report.point(`Ctrl+C in Terminal stops ${APP}`, async () => {
    const status = await terminal.interrupt();
    check(status !== null, 'The command still runs 20 seconds after Ctrl+C.');
    check(!(await answers()), 'It still answers.');
    return `the command ended with ${status}`;
  }, { needs: 'pnpm start prints its address' });
  await report.point('A fresh data folder starts setup again', async () => {
    check((await terminal.run('mv data data-first')).status === 0, 'data could not be moved');
    const [, , command] = text.commandsOf(build)[0];
    const { ready, output } = await terminal.start(command, ADDRESS);
    check(ready, output);
  }, { needs: `Ctrl+C in Terminal stops ${APP}` });
  await report.point("Setup from start to end in Safari's engine", () => walk('safari'), {
    needs: ['Chrome and WebKit are there', 'A fresh data folder starts setup again'],
  });
  await report.point("The inbox at a phone's size in Safari's engine", async () => {
    const browser = await browsers.safari.launch();
    try {
      const { page, faults } = await openPage(browser, { width: 390, height: 844, phone: true });
      const shot = (name) => page.screenshot({ quality: 80, path: path.join(out, `phone-${name}.jpg`) });
      await page.goto(BASE, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(2000);
      // Setup was finished in the walk before this one, unless that walk got stuck.
      if ((await page.locator('[data-onboarding]').count()) > 0) await walkSetup(page, { shot });
      await walkScreens(page, BASE, { shot });
      check(faults.length === 0, [...new Set(faults)].join('\n'));
    } finally {
      await browser.close();
    }
  }, { needs: ['Chrome and WebKit are there', 'A fresh data folder starts setup again'] });
  await report.point(`Closing the Terminal window stops ${APP}`, async () => {
    await terminal.close();
    for (let i = 0; i < 50 && (await answers()); i++) await sleep(200);
    check(!(await answers()), 'It still answers ten seconds after the window was closed.');
  }, { needs: 'A fresh data folder starts setup again' });
}
