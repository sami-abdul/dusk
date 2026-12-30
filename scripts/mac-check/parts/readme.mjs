/** A stranger's first hour: the README word for word, with setup in Chrome and in Safari's engine on the way. */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { APP } from '../../lib/product.mjs';
import { installBrowsers, openPage, walkScreens, walkSetup } from '../lib/browsers.mjs';
import { ADDRESS, answers, api, BASE, job, listener } from '../lib/app.mjs';
import { installNodeFromItsSite } from '../lib/node.mjs';
import { typeLines } from '../lib/outside.mjs';
import { readme } from '../lib/readme.mjs';
import { check } from '../lib/report.mjs';
import { sleep, Terminal } from '../lib/terminal.mjs';

export const title = 'The README, word for word';

export default async function run(report, { repo, out, home, temp }) {
  const text = readme(path.join(repo, 'README.md'));
  // The README fetches the newest version of main. This is about the pushed commit.
  const commit = execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const list = (folder) => (fs.existsSync(folder) ? fs.readdirSync(folder) : []);
  // Where pnpm puts what it fetches unless it is told another folder.
  const packages = ['Library/pnpm', 'Library/Caches/pnpm'].filter((name) => !fs.existsSync(path.join(home, name)));
  let terminal;
  let windows = 0;

  const openWindow = async () => {
    windows += 1;
    terminal = await Terminal.open({ log: path.join(out, `terminal-${windows}.txt`), home });
    return (await terminal.run('sw_vers -productVersion; which node; print -r -- $PATH')).output;
  };

  /** Types a command. When it asks whether to go on, the answer is yes. */
  const type = async (command) => {
    const started = Date.now();
    const asked = await terminal.start(command, /\[(Y\/n|y\/N)\]$/, { timeoutMs: 10 * 60_000 });
    const answered = asked.ready ? await terminal.run('y', { timeoutMs: 10 * 60_000 }) : { status: asked.status, output: '' };
    const said = `$ ${command}\n${[asked.output, answered.output].filter(Boolean).join('\n')}`;
    check(answered.status === 0, `${said}\nended with ${answered.status}`);
    return `${said}\n(${Math.round((Date.now() - started) / 1000)} s)`;
  };
  const typeBlock = async (section, index = 0) => {
    const block = text.commandsOf(section)[index];
    check(block, `The README's section "${section}" has no block ${index + 1}.`);
    return (await typeLines(type, block.map((command) => command.replace('refs/heads/main', commit)))).join('\n');
  };

  await report.point('Node.js from the installer on its site', () => installNodeFromItsSite(temp));
  const window = 'A new Terminal window opens';
  await report.point(window, openWindow);
  const installed = 'Install';
  await report.point(installed, async () => {
    const said = await typeBlock('Install');
    check(ADDRESS.test(said), `It does not end with the address.\n${said}`);
    return said;
  }, { needs: window });
  await report.point(`${APP} answers on the address it ended with`, async () => {
    const health = await api('/api/health');
    fs.writeFileSync(path.join(out, 'health.json'), JSON.stringify(health, null, 2));
    check(health.ok === true, JSON.stringify(health));
    return `It finds ${JSON.stringify(health.capabilities ?? {})}`;
  }, { needs: installed });
  const goesOn = `${APP} goes on when the Terminal window is closed`;
  await report.point(goesOn, async () => {
    await terminal.close();
    await sleep(3000);
    check(await answers(), 'It does not answer three seconds after the window was closed.');
    check(job()?.pid === listener(), `launchd says ${JSON.stringify(job())}, and ${listener()} listens.`);
    return `launchd runs it as process ${job().pid}`;
  }, { needs: installed });

  let browsers;
  const engines = 'Chrome and WebKit are there';
  await report.point(engines, () => {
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
  await report.point('Setup from start to end in Chrome', () => walk('chrome'), { needs: [engines, installed] });

  const read = (command, ...args) => execFileSync(command, args, { encoding: 'utf8' }).trim();
  const host = (snapshot) => snapshot.health.find((one) => one.id === 'host:local-resources');
  const refresh = async () => host(await api('/api/sync', { method: 'POST', body: { everything: true } }));

  await report.point('Health says how full the memory is, as macOS does', async () => {
    const { state, summary } = host(await api('/api/snapshot'));
    const [, used, all] = /^(?:\d+ of \d+ processors busy\. )?(\d+) of (\d+) GB of memory in use\.(?: [\d,]+(?:\.\d)? GB of disk free\.)?$/.exec(summary) ?? [];
    check(used, `Health says of the memory: ${summary}`);
    const stat = read('/usr/bin/vm_stat');
    const pages = (name) => Number(new RegExp(`^${name}: +(\\d+)\\.$`, 'm').exec(stat)[1]) * Number(/page size of (\d+)/.exec(stat)[1]) / 1024 ** 3;
    // Counted from the other end: all of it, without what is free and what macOS only keeps at hand.
    const taken = all - ['Pages free', 'File-backed pages', 'Pages purgeable'].reduce((sum, name) => sum + pages(name), 0);
    const level = Number(read('/usr/sbin/sysctl', '-n', 'kern.memorystatus_vm_pressure_level'));
    const lines = `${APP}: ${summary} It is ${state}. macOS: about ${taken.toFixed(1)} of ${all} GB are taken, and its level of pressure is ${level}.`;
    fs.writeFileSync(path.join(out, 'memory.txt'), [lines, stat, read('/usr/bin/memory_pressure', '-Q')].join('\n\n'));
    // Health rounds, and looked up to a minute earlier.
    check(Math.abs(used - taken) < 2 && (state === 'ok') === (level < 4), lines);
    return lines;
  }, { needs: installed });

  await report.point('Health counts busy processors as top does', async () => {
    // top and Health start and finish at different times. Keep every processor busy across both spans.
    const count = Number(read('/usr/sbin/sysctl', '-n', 'hw.logicalcpu'));
    const load = Array.from({ length: count }, () => spawn('/usr/bin/yes', [], { stdio: 'ignore' }));
    try {
      await sleep(1100); // Let the previous Health sample expire before taking the baseline.
      const before = await refresh();
      const top = read('/usr/bin/top', '-l', '2', '-n', '0');
      const { summary, lastCheckedAt } = await refresh();
      const [, busy, total] = /^(\d+) of (\d+) processors busy\./.exec(summary) ?? [];
      // Only the second sample covers the interval between the two top readings.
      const idle = [...top.matchAll(/CPU usage:.*?([\d.]+)% idle/g)];
      const working = count * (1 - Number(idle[1]?.[1]) / 100);
      const lines = `${APP}: ${summary} top: ${working.toFixed(2)} of ${count} processors busy.`;
      check(lastCheckedAt !== before.lastCheckedAt && Number(total) === count && Math.abs(busy - working) <= 1, lines);
      return lines;
    } finally {
      for (const child of load) child.kill();
    }
  }, { needs: installed });

  await report.point('Health shows the space df says is available for the inbox', async () => {
    const available = () => {
      const df = read('/bin/df', '-k', path.join(home, 'dusk', 'data'));
      return Number(df.split('\n').at(-1).split(/\s+/)[3]) * 1024 / 1e9;
    };
    const before = available();
    const { summary } = await refresh();
    const after = available();
    const [, free] = / ([\d,]+(?:\.\d)?) GB of disk free\.$/.exec(summary) ?? [];
    const shown = Number(free?.replaceAll(',', ''));
    const rounded = (gb) => gb < 10 ? Number(gb.toFixed(1)) : Math.round(gb);
    const lines = `${APP}: ${summary} df: ${before.toFixed(2)} GB before, ${after.toFixed(2)} GB after.`;
    check(shown >= rounded(Math.min(before, after)) && shown <= rounded(Math.max(before, after)), lines);
    return lines;
  }, { needs: installed });

  const again = 'A new Terminal window opens for the other commands';
  await report.point(again, openWindow, { needs: goesOn });
  const others = `Stop, start over, move or remove ${APP}`;
  const fresh = 'Start over, and setup begins again';
  await report.point(fresh, async () => {
    const said = await typeBlock(others, 0);
    check(list(path.join(home, 'dusk', 'backups')).length === 1, `The old inbox is not in backups.\n${said}`);
    return said;
  }, { needs: again });
  await report.point("Setup from start to end in Safari's engine", () => walk('safari'), { needs: [engines, fresh] });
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
  }, { needs: [engines, fresh] });

  const told = 'Tell it an address of your own';
  await report.point(told, async () => {
    const [[tell]] = readme(path.join(repo, 'docs', 'access.md')).commandsOf('An address of your own');
    const said = await type(tell);
    check(await answers(), `It does not answer.\n${said}`);
    return said;
  }, { needs: again });
  await report.point('Every file is where the README says', () => {
    const places = ['dusk/data', 'dusk/backups', '.config/command-inbox', 'Library/LaunchAgents/command-inbox.plist', 'Library/Logs/command-inbox.log'];
    const { text: table } = text.all.find((section) => section.title === 'Where your data is') ?? { text: '' };
    for (const place of places) {
      check(fs.existsSync(path.join(home, place)), `There is no ~/${place}.`);
      check(table.includes(`\`~/${place}\``) || /^dusk\//.test(place), `The README does not name ~/${place}.`);
    }
    return places.map((place) => `~/${place}`).join('\n');
  }, { needs: [fresh, told] });
  const moved = 'Move it, and back';
  await report.point(moved, async () => {
    const [there] = text.commandsOf(others)[1];
    const to = path.join(home, 'dusk-moved');
    const said = await type(there);
    check(await answers() && fs.existsSync(to) && !fs.existsSync(path.join(home, 'dusk')), `It is not in ${to}.\n${said}`);
    const back = await type(`sh ${to}/scripts/move.sh ~/dusk`);
    check(await answers() && !fs.existsSync(to), `It is still in ${to}.\n${back}`);
    return `${said}\n${back}`;
  }, { needs: again });
  await report.point('Remove it, and only the copy is left', async () => {
    const said = await typeBlock(others, 2);
    check(!(await answers()) && job() === null, `It still runs.\n${said}`);
    const left = [
      ...['dusk', '.config/command-inbox', ...packages].filter((name) => fs.existsSync(path.join(home, name))),
      ...list(path.join(home, '.npm/_npx')).map((name) => `.npm/_npx/${name}/node_modules/pnpm`).filter((name) => fs.existsSync(path.join(home, name))),
      ...['Library/LaunchAgents', 'Library/Logs'].flatMap((folder) => list(path.join(home, folder)).filter((name) => name.includes('command-inbox'))),
    ];
    check(left.length === 0, `This is still there: ${left.join(', ')}\n${said}`);
    check(list(home).filter((name) => name.startsWith(`${APP.toLowerCase()}-copy-`)).length === 1, `There is no copy.\n${said}`);
    return said;
  }, { needs: moved });
}
