/** Dusk as a login service under this Mac's launchd, with Node.js from the three places people get it. */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { answers, buildDusk, listener, waitFor } from '../lib/dusk.mjs';
import { BREW, BREW_PROFILE, installNodeFromItsSite, NVM_VERSION } from '../lib/node.mjs';
import { check } from '../lib/report.mjs';
import { sleep, Terminal } from '../lib/terminal.mjs';

export const title = 'Keep Dusk running';

const NAME = 'command-inbox';
const INSTALL = 'scripts/keep-running.sh install';
const UNINSTALL = 'scripts/keep-running.sh uninstall';

/** What launchd says about the job, or null when it has none by that name. */
function job(name = NAME) {
  const { status, stdout } = spawnSync('launchctl', ['print', `gui/${process.getuid()}/${name}`], { encoding: 'utf8' });
  if (status !== 0) return null;
  const read = (key) => new RegExp(`^\\s*${key} = (.*)$`, 'm').exec(stdout)?.[1] ?? null;
  return { state: read('state'), pid: Number(read('pid')) || null, program: read('program'), path: read('path'), runs: read('runs'), lastExit: read('last exit code') };
}

export default async function run(report, { repo, out, home, temp }) {
  const folder = path.join(home, 'dusk');
  const plist = path.join(home, 'Library', 'LaunchAgents', `${NAME}.plist`);
  const log = path.join(home, 'Library', 'Logs', `${NAME}.log`);
  const zprofile = path.join(home, '.zprofile');
  const zshrc = path.join(home, '.zshrc');
  let windows = 0;
  const openWindow = async (name, where = folder) => {
    windows += 1;
    const terminal = await Terminal.open({ log: path.join(out, `terminal-${windows}-${name}.txt`), home });
    await terminal.run(`cd ${JSON.stringify(where)}`);
    return terminal;
  };
  const said = ({ status, output }) => `${output.trim().split('\n').slice(1).join('\n').trim()}\nended with ${status}`;

  // A copy an earlier part left running would answer in place of the service.
  const left = listener();
  if (left) process.kill(left, 'SIGKILL');
  await report.point('A built copy of Dusk', () => buildDusk({ repo, folder, temp }));

  const sources = [
    {
      name: 'Homebrew',
      prepare: () => fs.writeFileSync(zprofile, `${BREW_PROFILE}\n`),
      program: `${BREW}/bin/node`,
    },
    {
      name: 'nvm',
      prepare: async () => {
        fs.rmSync(zprofile, { force: true });
        fs.writeFileSync(zshrc, '');
        const terminal = await openWindow('get-nvm');
        const got = await terminal.run(`curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/${NVM_VERSION}/install.sh | bash`, { timeoutMs: 180_000 });
        check(got.status === 0, said(got));
        await terminal.close();
        const next = await openWindow('nvm-install');
        const node = await next.run('nvm install --lts', { timeoutMs: 300_000 });
        check(node.status === 0, said(node));
        await next.close();
      },
      program: /\/\.nvm\/versions\/node\/v\d+\.\d+\.\d+\/bin\/node$/,
    },
    {
      name: 'the installer on its site',
      prepare: async () => {
        fs.rmSync(zprofile, { force: true });
        fs.rmSync(zshrc, { force: true });
        await installNodeFromItsSite(temp);
      },
      program: '/usr/local/bin/node',
    },
  ];

  for (const [index, source] of sources.entries()) {
    const about = (text) => `${text}, with Node.js from ${source.name}`;
    let terminal;
    await report.point(about('A new window finds Node.js'), async () => {
      await source.prepare();
      terminal = await openWindow(`service-${index + 1}`);
      const { output } = await terminal.run('command -v node; node --version');
      return output.trim().split('\n').slice(1).join('\n');
    }, { needs: 'A built copy of Dusk' });

    await report.point(about('Install'), async () => {
      const installed = await terminal.run(INSTALL, { timeoutMs: 90_000 });
      check(installed.status === 0, said(installed));
      const seconds = await waitFor(true, { seconds: 60 });
      const now = job();
      check(seconds !== null, `${said(installed)}\nDusk does not answer after a minute. launchd says ${JSON.stringify(now)}\nThe log:\n${fs.existsSync(log) ? fs.readFileSync(log, 'utf8').slice(-2000) : 'none'}`);
      const wanted = source.program;
      check(typeof wanted === 'string' ? now.program === wanted : wanted.test(now.program), `launchd runs ${now.program}`);
      return `${said(installed)}\nIt answers after ${seconds.toFixed(1)} s. launchd runs ${now.program}.`;
    }, { needs: about('A new window finds Node.js') });

    await report.point(about('Status'), async () => {
      const status = await terminal.run('scripts/keep-running.sh status');
      check(status.status === 0 && /is loaded/.test(status.output), said(status));
      return said(status);
    }, { needs: about('Install') });

    await report.point(about('Install a second time'), async () => {
      const before = job().pid;
      const again = await terminal.run(INSTALL, { timeoutMs: 90_000 });
      check(again.status === 0, said(again));
      const seconds = await waitFor(true, { seconds: 60 });
      check(seconds !== null, `${said(again)}\nDusk does not answer after a minute.`);
      check(job().pid !== before, 'launchd still runs the old process.');
      return `the script took ${again.seconds.toFixed(1)} s, and Dusk answered ${seconds.toFixed(1)} s after it`;
    }, { needs: about('Install') });

    await report.point(about('Kill Dusk, and it comes back'), async () => {
      const lines = [];
      for (const signal of ['SIGKILL', 'SIGTERM']) {
        const before = listener();
        check(before, 'Nothing listens on the port.');
        process.kill(before, signal);
        await waitFor(false, { seconds: 15 });
        const seconds = await waitFor(true, { seconds: 60 });
        check(seconds !== null, `Dusk did not come back after ${signal}. launchd says ${JSON.stringify(job())}`);
        lines.push(`${signal}: back after ${seconds.toFixed(1)} s, process ${before} is now ${listener()}`);
      }
      return lines.join('\n');
    }, { needs: about('Install') });

    await report.point(about('Uninstall'), async () => {
      const removed = await terminal.run(UNINSTALL, { timeoutMs: 90_000 });
      check(removed.status === 0, said(removed));
      check(!(await answers()), 'Dusk still answers.');
      check(!fs.existsSync(plist), `${plist} is still there.`);
      check(job() === null, `launchd still has the job: ${JSON.stringify(job())}`);
      return said(removed);
    }, { needs: about('Install') });
    if (index < sources.length - 1) await terminal?.close();
  }

  // From here on the last window is used, with Node.js from its site, as the README has it.
  const terminal = await openWindow('rest');
  await report.point('Remove and install right away, ten times', async () => {
    const lines = [];
    let bad = 0;
    for (let i = 1; i <= 10; i++) {
      const both = await terminal.run(`${UNINSTALL} && ${INSTALL}`, { timeoutMs: 120_000 });
      const seconds = both.status === 0 ? await waitFor(true, { seconds: 45 }) : null;
      if (both.status !== 0 || seconds === null) {
        bad += 1;
        lines.push(`${i}: ${said(both)}${both.status === 0 ? '\nDusk never answered.' : ''}`);
        await sleep(10_000);
        await terminal.run(INSTALL, { timeoutMs: 120_000 });
        await waitFor(true, { seconds: 45 });
      } else lines.push(`${i}: the script took ${both.seconds.toFixed(1)} s, Dusk answered ${seconds.toFixed(1)} s later`);
    }
    check(bad === 0, `${bad} of 10 went wrong.\n${lines.join('\n')}`);
    return lines.join('\n');
  }, { needs: 'A built copy of Dusk' });

  await report.point('What macOS shows about the new background item', async () => {
    spawnSync('screencapture', ['-x', path.join(out, 'desktop-after-install.png')]);
    const { stdout } = spawnSync('sudo', ['sfltool', 'dumpbtm'], { encoding: 'utf8', timeout: 30_000 });
    fs.writeFileSync(path.join(out, 'background-items.txt'), stdout ?? '');
    const items = (stdout ?? '').split(/^\s*#\d+:/m).filter((item) => item.includes(NAME));
    return items.map((item) => item.split('\n').filter((line) => /Name|Developer|Type|Disposition|Identifier|Executable/.test(line)).map((line) => line.trim()).join('\n')).join('\n--\n') || 'macOS lists no item for it';
  });

  await report.point('The log of the service holds no error', () => {
    const text = fs.readFileSync(log, 'utf8');
    fs.copyFileSync(log, path.join(out, 'service.log'));
    const bad = text.split('\n').filter((line) => /error|exception|ECONN|EADDR|ENOENT|EPERM|EACCES/i.test(line));
    check(bad.length === 0, [...new Set(bad)].slice(0, 20).join('\n'));
    return `${text.split('\n').length} lines`;
  }, { needs: 'Remove and install right away, ten times' });

  await report.point('Dusk in the background finds the same tools as in Terminal', async () => {
    const capabilities = async () => JSON.stringify((await (await fetch('http://127.0.0.1:8470/api/health')).json()).capabilities);
    const service = await capabilities();
    await terminal.run(UNINSTALL, { timeoutMs: 90_000 });
    const started = await terminal.start('pnpm start', /http:\/\/127\.0\.0\.1:8470/);
    if (!started.ready) await terminal.start('node server/dist/start.js', /http:\/\/127\.0\.0\.1:8470/);
    const window = await capabilities();
    await terminal.interrupt();
    check(service === window, `in the background: ${service}\nin Terminal: ${window}`);
    return service;
  }, { needs: 'Remove and install right away, ten times' });

  await report.point('A folder with a space in its name', async () => {
    await terminal.run(UNINSTALL, { timeoutMs: 90_000 });
    const spaced = path.join(home, 'My Apps', 'Dusk & inbox');
    fs.mkdirSync(path.dirname(spaced), { recursive: true });
    fs.renameSync(folder, spaced);
    const window = await openWindow('space', spaced);
    const installed = await window.run(INSTALL, { timeoutMs: 90_000 });
    check(installed.status === 0, said(installed));
    const seconds = await waitFor(true, { seconds: 60 });
    check(seconds !== null, `${said(installed)}\nDusk does not answer. launchd says ${JSON.stringify(job())}\n${fs.readFileSync(log, 'utf8').slice(-1500)}`);
    const page = await fetch('http://127.0.0.1:8470/');
    check(page.ok && (await page.text()).includes('<div id="root"'), 'The page is not served from that folder.');
    const removed = await window.run(UNINSTALL, { timeoutMs: 90_000 });
    check(removed.status === 0 && job() === null, said(removed));
    fs.renameSync(spaced, folder);
    return `It answers after ${seconds.toFixed(1)} s, and it can be removed again.`;
  }, { needs: 'A built copy of Dusk' });

  await report.point('Install while Dusk still runs in a Terminal window', async () => {
    const window = await openWindow('still-runs');
    const started = await window.start('node server/dist/start.js', /http:\/\/127\.0\.0\.1:8470/);
    check(started.ready, started.output);
    const installed = await terminal.run(INSTALL, { timeoutMs: 90_000 });
    await sleep(12_000);
    const now = job();
    const tail = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').slice(-900) : '';
    await window.interrupt();
    const seconds = await waitFor(true, { seconds: 45 });
    await terminal.run(UNINSTALL, { timeoutMs: 90_000 });
    await window.close();
    const story = `The script said:\n${said(installed)}\nlaunchd then: ${JSON.stringify(now)}\nThe log ends with:\n${tail}\nAfter the window's copy was stopped, the service answered after ${seconds === null ? 'never' : `${seconds.toFixed(1)} s`}.`;
    // The person must hear that the port is taken, from the script or in one line of the log.
    check(installed.status !== 0 || /already|in use|taken|stop/i.test(installed.output), story);
    return story;
  }, { needs: 'A built copy of Dusk' });
  await terminal.close();
}
