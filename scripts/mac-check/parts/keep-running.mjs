/** The login service under this Mac's launchd, with Node.js from the three places people get it. */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { APP } from '../../lib/product.mjs';
import { ADDRESS, answers, api, askAnew, BASE, buildApp, INSTALL, job, listener, SERVICE, UNINSTALL, waitFor } from '../lib/app.mjs';
import { said, takeAway } from '../lib/commands.mjs';
import { BREW, BREW_PROFILE, installNodeFromItsSite, NVM_VERSION } from '../lib/node.mjs';
import { installWith } from '../lib/outside.mjs';
import { check } from '../lib/report.mjs';
import { tryToLook } from '../lib/screen.mjs';
import { sleep, Terminal } from '../lib/terminal.mjs';

export const title = `Keep ${APP} running`;

const BUILT = `A built copy of ${APP}`;

export default async function run(report, { repo, out, home, temp }) {
  const folder = path.join(home, 'dusk');
  const plist = path.join(home, 'Library', 'LaunchAgents', `${SERVICE}.plist`);
  const log = path.join(home, 'Library', 'Logs', `${SERVICE}.log`);
  const zprofile = path.join(home, '.zprofile');
  const zshrc = path.join(home, '.zshrc');
  let windows = 0;
  const openWindow = async (name, where = folder) => {
    windows += 1;
    const terminal = await Terminal.open({ log: path.join(out, `terminal-${windows}-${name}.txt`), home });
    await terminal.run(`cd ${JSON.stringify(where)}`);
    return terminal;
  };
  const after = (seconds) => (seconds === null ? 'never' : `after ${seconds.toFixed(1)} s`);
  const logText = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '');

  await report.point(BUILT, async () => {
    // A copy that an earlier part left running would answer in place of the service.
    await takeAway(home);
    buildApp({ repo, folder, temp });
  });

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
        await installWith(terminal, `curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/${NVM_VERSION}/install.sh | bash`, { timeoutMs: 180_000 });
        await terminal.close();
        const next = await openWindow('nvm-install');
        await installWith(next, 'nvm install --lts', { timeoutMs: 300_000 });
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
    const isRight = (program) => (typeof source.program === 'string' ? program === source.program : source.program.test(program));
    let terminal;
    await report.point(about('A new window finds Node.js'), async () => {
      await source.prepare();
      terminal = await openWindow(`service-${index + 1}`);
      const node = await terminal.run('command -v node && node --version');
      const found = node.output.split('\n')[0];
      check(node.status === 0 && isRight(found), said(node));
      return node.output;
    }, { needs: BUILT });

    await report.point(about('Install'), async () => {
      const installed = await terminal.run(INSTALL, { timeoutMs: 90_000 });
      check(installed.status === 0, said(installed));
      const seconds = await waitFor(true, { seconds: 60 });
      const now = job();
      check(seconds !== null, `${said(installed)}\nNo answer after a minute. launchd says ${JSON.stringify(now)}\nThe log:\n${logText().slice(-2000) || 'empty'}`);
      check(isRight(now.program), `launchd runs ${now.program}`);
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
      check(seconds !== null, `${said(again)}\nNo answer after a minute.`);
      check(job().pid !== before, 'launchd still runs the old process.');
      return `the script took ${again.seconds.toFixed(1)} s, and the first answer came ${seconds.toFixed(1)} s after it`;
    }, { needs: about('Install') });

    await report.point(about(`Kill ${APP}, and it comes back`), async () => {
      const lines = [];
      for (const signal of ['SIGKILL', 'SIGTERM']) {
        const before = listener();
        check(before, 'Nothing listens on the port.');
        process.kill(before, signal);
        const from = Date.now();
        await waitFor(false, { seconds: 15 });
        const back = await waitFor(true, { seconds: 60 });
        const now = listener();
        check(back !== null, `It did not come back after ${signal}. launchd says ${JSON.stringify(job())}`);
        check(now !== before, `${signal} did not end process ${before}.`);
        lines.push(`${signal}: back after ${((Date.now() - from) / 1000).toFixed(1)} s, process ${before} is now ${now}`);
      }
      return lines.join('\n');
    }, { needs: about('Install') });

    if (source.name === 'nvm') {
      await report.point('nvm brought a newer Node.js and the old one is gone', async () => {
        const old = path.dirname(path.dirname(job().program));
        const next = path.join(path.dirname(old), 'v99.0.0');
        const window = await openWindow('newer-node');
        fs.renameSync(old, next);
        try {
          process.kill(listener(), 'SIGTERM');
          await sleep(12_000);
          const status = await terminal.run('scripts/keep-running.sh status');
          const now = job();
          const again = await window.run(`nvm use 99 >/dev/null; ${INSTALL}`, { timeoutMs: 90_000 });
          const seconds = await waitFor(true, { seconds: 60 });
          const story = `${APP} is gone. launchd: ${JSON.stringify(now)}\nThe script's status says:\n${said(status)}\nInstall again: ${said(again)}\nThe first answer came ${after(seconds)}.`;
          check(seconds !== null, story);
          check(/the Node\.js of the .* is gone from .*install/.test(status.output), story);
          return story;
        } finally {
          await window.run(UNINSTALL, { timeoutMs: 90_000 });
          await window.close();
          fs.renameSync(next, old);
          await terminal.run(INSTALL, { timeoutMs: 90_000 });
          await waitFor(true, { seconds: 60 });
        }
      }, { needs: about(`Kill ${APP}, and it comes back`) });
    }

    await report.point(about('Uninstall'), async () => {
      const removed = await terminal.run(UNINSTALL, { timeoutMs: 90_000 });
      check(removed.status === 0, said(removed));
      check(!(await answers()), 'It still answers.');
      check(!fs.existsSync(plist), `${plist} is still there.`);
      check(job() === null, `launchd still has the job: ${JSON.stringify(job())}`);
      return said(removed);
    }, { needs: about('Install') });
    if (index < sources.length - 1) await terminal?.close();
  }

  // From here on the last window is used, with Node.js from its site, as the README has it.
  let terminal;
  const rest = 'A new Terminal window opens for the rest';
  await report.point(rest, async () => {
    terminal = await openWindow('rest');
  }, { needs: BUILT });
  await report.point('Remove and install right away, ten times', async () => {
    const lines = [];
    let bad = 0;
    for (let i = 1; i <= 10; i++) {
      const both = await terminal.run(`${UNINSTALL} && ${INSTALL}`, { timeoutMs: 120_000 });
      const seconds = both.status === 0 ? await waitFor(true, { seconds: 45 }) : null;
      if (both.status !== 0 || seconds === null) {
        bad += 1;
        lines.push(`${i}: ${said(both)}${both.status === 0 ? '\nIt never answered.' : ''}`);
        await sleep(10_000);
        await terminal.run(INSTALL, { timeoutMs: 120_000 });
        await waitFor(true, { seconds: 45 });
      } else lines.push(`${i}: the script took ${both.seconds.toFixed(1)} s, the first answer came ${seconds.toFixed(1)} s later`);
    }
    check(bad === 0, `${bad} of 10 went wrong.\n${lines.join('\n')}`);
    return lines.join('\n');
  }, { needs: rest });

  const restarts = async () => {
    const before = await api('/api/restart');
    const pid = listener();
    await api('/api/restart', { method: 'POST', body: {} });
    const from = Date.now();
    let after = null;
    while (Date.now() - from < 45_000 && (after === null || after.bootId === before.bootId)) {
      await sleep(200);
      after = await api('/api/restart').catch(() => null);
    }
    const story = `${JSON.stringify(before)}\nthen ${JSON.stringify(after)} after ${((Date.now() - from) / 1000).toFixed(1)} s, process ${pid} is now ${listener()}`;
    check(before.canRestart && after && after.bootId !== before.bootId, story);
    return story;
  };
  await report.point('Restart from its own page, as a service', async () => {
    const story = await restarts();
    check(job()?.pid === listener(), `launchd lost it: ${JSON.stringify(job())}\n${story}`);
    return story;
  }, { needs: 'Remove and install right away, ten times' });

  await report.point('What macOS shows about the new background item', async () => {
    const { missing } = tryToLook(path.join(out, 'desktop-after-install.jpg'), { temp });
    const { stdout } = spawnSync('sudo', ['sfltool', 'dumpbtm'], { encoding: 'utf8', timeout: 30_000 });
    fs.writeFileSync(path.join(out, 'background-items.txt'), stdout ?? '');
    const items = (stdout ?? '').split(/^\s*#\d+:/m).filter((item) => item.includes(SERVICE));
    const lines = items.map((item) => item.split('\n').filter((line) => /Name|Developer|Type|Disposition|Identifier|Executable/.test(line)).map((line) => line.trim()).join('\n'));
    return `${lines.join('\n--\n') || 'macOS lists no item for it'}${missing}`;
  });

  await report.point('The log of the service holds no error', () => {
    const text = fs.readFileSync(log, 'utf8');
    fs.copyFileSync(log, path.join(out, 'service.log'));
    const bad = text.split('\n').filter((line) => /error|exception|ECONN|EADDR|ENOENT|EPERM|EACCES/i.test(line));
    check(bad.length === 0, [...new Set(bad)].slice(0, 20).join('\n'));
    return `${text.split('\n').length} lines`;
  }, { needs: 'Remove and install right away, ten times' });

  await report.point(`In the background ${APP} finds the same tools as in Terminal`, async () => {
    const capabilities = async () => JSON.stringify((await (await askAnew(`${BASE}/api/health`)).json()).capabilities);
    const service = await capabilities();
    await terminal.run(UNINSTALL, { timeoutMs: 90_000 });
    let window;
    let restarted;
    let ended;
    // What `pnpm start` runs. This Mac has no pnpm of its own.
    const started = await terminal.start('node scripts/start.mjs', ADDRESS);
    try {
      check(started.ready, started.output);
      window = await capabilities();
      restarted = await restarts();
    } finally {
      ended = await terminal.interrupt();
    }
    check(ended !== null && !(await answers()), 'Ctrl+C does not end it.');
    check(service === window, `in the background: ${service}\nin Terminal: ${window}`);
    return `${service}\nRestart from its own page, in Terminal: ${restarted}`;
  }, { needs: 'Remove and install right away, ten times' });

  await report.point(`Closing the Terminal window stops ${APP}`, async () => {
    const window = await openWindow('closed');
    const started = await window.start('node scripts/start.mjs', ADDRESS);
    await window.close();
    check(started.ready, started.output);
    const seconds = await waitFor(false, { seconds: 15 });
    check(seconds !== null, 'It still answers 15 seconds after the window was closed.');
    return `it stopped ${after(seconds)}`;
  }, { needs: BUILT });

  await report.point('A folder with a space in its name', async () => {
    await terminal.run(UNINSTALL, { timeoutMs: 90_000 });
    const spaced = path.join(home, 'My Apps', `${APP} & inbox`);
    fs.mkdirSync(path.dirname(spaced), { recursive: true });
    fs.renameSync(folder, spaced);
    let window;
    try {
      window = await openWindow('space', spaced);
      const installed = await window.run(INSTALL, { timeoutMs: 90_000 });
      check(installed.status === 0, said(installed));
      const seconds = await waitFor(true, { seconds: 60 });
      check(seconds !== null, `${said(installed)}\nNo answer. launchd says ${JSON.stringify(job())}\n${logText().slice(-1500)}`);
      const page = await askAnew(`${BASE}/`);
      check(page.ok && (await page.text()).includes('<div id="root"'), 'The page is not served from that folder.');
      // What an open page shows once nobody answers, typed where a new window opens.
      const { command } = await api('/api/restart');
      const removed = await window.run(UNINSTALL, { timeoutMs: 90_000 });
      check(removed.status === 0 && job() === null, said(removed));
      const again = await window.run(`(cd && ${command})`, { timeoutMs: 90_000 });
      const back = await waitFor(true, { seconds: 60 });
      check(again.status === 0 && back !== null && job(), `The page says: ${command}\n${said(again)}`);
      return `It answers after ${seconds.toFixed(1)} s. Once it is stopped and out of the login, the page's own command brings it back: ${command}`;
    } finally {
      if (job()) await (window ?? terminal).run(UNINSTALL, { timeoutMs: 90_000 });
      await window?.close();
      fs.renameSync(spaced, folder);
    }
  }, { needs: rest });

  await report.point(`Install while ${APP} still runs in a Terminal window`, async () => {
    const window = await openWindow('still-runs');
    const started = await window.start('node server/dist/start.js', ADDRESS);
    try {
      check(started.ready, started.output);
      const before = logText().length;
      const installed = await terminal.run(INSTALL, { timeoutMs: 90_000 });
      await sleep(12_000);
      const now = job();
      const lines = [...new Set(logText().slice(before).trim().split('\n'))].join('\n');
      await window.interrupt();
      const seconds = await waitFor(true, { seconds: 45 });
      const story = `The script said:\n${said(installed)}\nlaunchd then: ${JSON.stringify(now)}\nNew in the log:\n${lines}\nOnce the copy in the window was stopped, the service answered ${after(seconds)}.`;
      check(seconds !== null, story);
      // The person must hear that the port is taken, from the script or in one line of the log.
      check(/already runs|already running/i.test(`${installed.output}\n${lines}`), story);
      return story;
    } finally {
      await window.close();
      await terminal.run(UNINSTALL, { timeoutMs: 90_000 });
    }
  }, { needs: rest });

  await report.point('Install while a copy in another folder has the port', async () => {
    const other = path.join(home, 'Other copy');
    // The same files once more, which take no room on this disk.
    const copied = spawnSync('cp', ['-cR', folder, other], { encoding: 'utf8' });
    check(copied.status === 0, copied.stderr);
    let window;
    try {
      window = await openWindow('other-copy', other);
      // The way a person starts it, which also names the folder in the list of what runs.
      const started = await window.start('sh scripts/start.sh', ADDRESS);
      check(started.ready, started.output);
      const installed = await terminal.run(INSTALL, { timeoutMs: 90_000 });
      check(installed.status === 1 && installed.output.includes(`already runs from ${other}`), said(installed));
      check(!fs.existsSync(plist) && job() === null, `It made the service all the same.\n${said(installed)}`);
      return said(installed);
    } finally {
      await window?.interrupt();
      await window?.close();
      fs.rmSync(other, { recursive: true, force: true });
    }
  }, { needs: rest });
  await terminal?.close();
}
