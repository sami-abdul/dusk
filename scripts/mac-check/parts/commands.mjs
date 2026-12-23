/**
 * Install, update and go back with the commands a person types, while launchd runs the product. First the
 * trial that also runs on Linux for each change to a command, then what only a Mac and a Terminal show.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { APP } from '../../lib/product.mjs';
import { ADDRESS, answers, api, job, listener, SERVICE, waitFor } from '../lib/app.mjs';
import { installNodeFromItsSite } from '../lib/node.mjs';
import { check } from '../lib/report.mjs';
import { lookAtScreen } from '../lib/screen.mjs';
import { sleep, Terminal } from '../lib/terminal.mjs';

export const title = `Install and update ${APP}`;

/** A build here takes three to five minutes with its packages. */
const BUILD_MS = 15 * 60_000;
const ASKS = /Go on\? \[Y\/n\]/;
const NODE = 'Node.js from the installer on its site';

export default async function run(report, { repo, out, home, temp }) {
  const downloads = path.join(home, 'Downloads');
  const plist = path.join(home, 'Library', 'LaunchAgents', `${SERVICE}.plist`);
  const said = ({ status, output }) => `${output}\nended with ${status}`;
  let windows = 0;
  const openWindow = async (name, folder) => {
    windows += 1;
    const terminal = await Terminal.open({ log: path.join(out, `terminal-${windows}-${name}.txt`), home });
    if (folder) await terminal.run(`cd ${JSON.stringify(folder)}`);
    return terminal;
  };
  /** Types a command that asks before it changes anything, and answers with Return. */
  const agree = async (terminal, command) => {
    const asked = await terminal.start(command, ASKS, { timeoutMs: 180_000 });
    check(asked.ready, `It did not ask.\n${said(asked)}`);
    const done = await terminal.answer('', { timeoutMs: BUILD_MS });
    return { ...done, output: `${asked.output}\n${done.output}` };
  };
  /** Leaves nothing behind that would answer in place of the next copy. */
  const clear = async () => {
    spawnSync('launchctl', ['bootout', `gui/${process.getuid()}/${SERVICE}`]);
    fs.rmSync(plist, { force: true });
    for (let pid = listener(); pid; pid = listener()) {
      process.kill(pid, 'SIGKILL');
      await sleep(500);
    }
  };

  await clear();
  await report.point(NODE, () => installNodeFromItsSite(temp));

  // ---- The trial of the repository, next to this Mac's launchd ----

  const trial = path.join(repo, 'scripts', 'ci', 'try-commands.mjs');
  const results = path.join(out, 'trial');
  const child = spawn('/usr/local/bin/node', [trial, results], {
    cwd: repo, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PATH: '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin' },
  });
  let text = '';
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', (part) => (text += part));
  await new Promise((resolve) => child.once('close', resolve));
  fs.mkdirSync(results, { recursive: true });
  fs.writeFileSync(path.join(results, 'said.txt'), text);
  const passed = [...text.matchAll(/^✓ (.*) \((\d+) s\)$/gm)];
  for (const [, name, seconds] of passed) await report.point(`The trial: ${name}`, () => `${seconds} s`);
  const file = path.join(results, 'commands.json');
  const failed = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).failed : [{ name: 'it runs to its end', message: text.slice(-3000) }];
  for (const { name, message } of failed) {
    await report.point(`The trial: ${name}`, () => {
      const log = path.join(home, 'Library', 'Logs', `${SERVICE}.log`);
      throw new Error(`${message}\nlaunchd: ${JSON.stringify(job())}\nThe log:\n${fs.existsSync(log) ? fs.readFileSync(log, 'utf8').slice(-2500) : 'none'}`);
    });
  }
  await clear();

  // ---- Two versions, offered the way the page of the repository offers them ----

  const files = path.join(temp, 'offered');
  const page = http.createServer((request, response) => {
    const name = path.basename(request.url);
    const at = path.join(files, request.url.includes('/archive/refs/') ? 'newest.tar.gz' : name);
    if (!fs.existsSync(at)) return response.writeHead(404).end();
    response.writeHead(200, { 'content-type': name.endsWith('.zip') ? 'application/zip' : 'application/x-gzip', 'content-disposition': `attachment; filename=${name}` });
    fs.createReadStream(at).pipe(response);
  });
  await new Promise((resolve) => page.listen(0, '127.0.0.1', resolve));
  const offered = `http://127.0.0.1:${page.address().port}`;
  const versions = 'Two versions to install';
  await report.point(versions, () => {
    fs.mkdirSync(files, { recursive: true });
    const source = path.join(temp, 'versions');
    execFileSync('git', ['clone', '--quiet', repo, source], { stdio: 'pipe' });
    const git = (...args) => execFileSync('git', ['-C', source, '-c', 'user.name=Dana Reyes', '-c', 'user.email=dana@example.test', ...args], { stdio: 'pipe' });
    const pack = (name, format, prefix) => git('archive', `--format=${format}`, `--prefix=${prefix}`, '-o', path.join(files, name), 'HEAD');
    const about = path.join(source, 'package.json');
    const before = fs.readFileSync(about, 'utf8');
    const after = before.replace(/"repository": "[^"]*"/, `"repository": "${offered}"`);
    check(after !== before, 'package.json names no repository.');
    fs.writeFileSync(about, after);
    git('commit', '--quiet', '--all', '--message', 'The first version');
    pack('dusk-main.zip', 'zip', 'dusk-main/');
    pack('dusk.tar.gz', 'tar.gz', 'dusk-main/');
    fs.appendFileSync(path.join(source, 'README.md'), '\nThe second version.\n');
    git('commit', '--quiet', '--all', '--message', 'The second version');
    pack('dusk-new.tar.gz', 'tar.gz', 'dusk-main/');
    fs.copyFileSync(path.join(files, 'dusk-new.tar.gz'), path.join(files, 'newest.tar.gz'));
  });

  // ---- The way it reaches a Mac ----

  const listed = () => execFileSync('/bin/ls', ['-lA@', downloads], { encoding: 'utf8' }).trim();
  for (const name of ['dusk.tar.gz', 'dusk-main.zip']) {
    await report.point(`Safari saves ${name}`, async () => {
      const before = new Set(fs.readdirSync(downloads));
      execFileSync('open', ['-a', 'Safari', `${offered}/${name}`], { stdio: 'pipe', timeout: 60_000 });
      const seen = [];
      for (let i = 0; i < 12; i++) {
        await sleep(5000);
        const now = lookAtScreen(path.join(out, `safari-${name}-${i + 1}.jpg`), { temp });
        seen.push(now.text);
        const came = fs.readdirSync(downloads).filter((one) => !before.has(one) && !/\.download$|^\.DS_Store$/.test(one));
        if (came.length > 0) return `In Downloads: ${came.join(', ')}\n${listed()}`;
        // Safari asks once for each site whether it may save files. Return presses its blue button.
        if (/allow downloads/i.test(now.text)) spawnSync('osascript', ['-e', 'tell application "System Events" to key code 36'], { timeout: 20_000 });
      }
      throw new Error(`Nothing came.\n${listed()}\nThe screen at the end:\n${seen.at(-1)}`);
    }, { needs: versions });
  }
  spawnSync('osascript', ['-e', 'tell application "Safari" to quit'], { timeout: 20_000 });

  // ---- What a person types ----

  let terminal;
  let line;
  let folder;
  const refused = 'Install says why it cannot run from Downloads, and what to type';
  await report.point(refused, async () => {
    const there = path.join(downloads, 'dusk-main');
    if (!fs.existsSync(path.join(there, 'scripts', 'install.sh'))) execFileSync('tar', ['-xzf', path.join(files, 'dusk.tar.gz'), '-C', downloads]);
    terminal = await openWindow('install', there);
    const answer = await terminal.run('sh scripts/install.sh');
    line = answer.output.split('\n').map((one) => one.trim()).find((one) => one.startsWith('mv '));
    check(answer.status === 1 && line, said(answer));
    return said(answer);
  }, { needs: [NODE, versions] });

  const installed = 'The line it gives moves the folder and installs it';
  await report.point(installed, async () => {
    const answer = await agree(terminal, line);
    folder = path.join(home, 'dusk-main');
    check(answer.status === 0 && /runs at http:\/\/127\.0\.0\.1:8470 and starts by itself/.test(answer.output), said(answer));
    check(await answers(), `It does not answer.\n${said(answer)}`);
    check(job()?.pid === listener(), `launchd does not run it: ${JSON.stringify(job())}`);
    return `${said(answer)}\nafter ${answer.seconds.toFixed(0)} s. launchd: ${JSON.stringify(job())}`;
  }, { needs: refused });

  const build = async () => (await api('/api/health')).build;
  const addRule = (matchValue) => api('/api/rules', { method: 'POST', body: { ruleType: 'boost', matchField: 'keyword', matchValue, reason: 'It must survive.' } });
  const rules = async () => (await api('/api/snapshot')).rules.map((rule) => rule.matchValue).sort().join(', ');
  let first;
  const updated = `Update with a file from Downloads, while launchd runs ${APP}`;
  await report.point(updated, async () => {
    first = await build();
    await addRule('from before');
    // What Finder leaves in a folder that a person looked into. It is no change of theirs.
    for (const at of ['', 'scripts', 'server/src']) fs.writeFileSync(path.join(folder, at, '.DS_Store'), 'made up');
    fs.copyFileSync(path.join(files, 'dusk-new.tar.gz'), path.join(downloads, 'dusk-new.tar.gz'));
    let away = 0;
    let watching = true;
    const watch = (async () => {
      while (watching) {
        const from = Date.now();
        const there = await answers();
        await sleep(100);
        if (!there) away += Date.now() - from;
      }
    })();
    const answer = await agree(terminal, 'sh scripts/update.sh ~/Downloads/dusk-new.tar.gz');
    watching = false;
    await watch;
    check(answer.status === 0, said(answer));
    check((await build()) !== first, `The same version still runs.\n${said(answer)}`);
    check((await rules()) === 'from before', `In the inbox: ${await rules()}`);
    check(job()?.pid === listener(), `launchd does not run it: ${JSON.stringify(job())}`);
    check(fs.readFileSync(path.join(folder, 'README.md'), 'utf8').endsWith('The second version.\n'), 'The files in the folder are still the old ones.');
    return `${said(answer)}\nafter ${answer.seconds.toFixed(0)} s, of which ${APP} did not answer for ${(away / 1000).toFixed(1)} s`;
  }, { needs: installed });

  const back = 'Go back to the version before';
  await report.point(back, async () => {
    await addRule('from after');
    const answer = await agree(terminal, 'sh scripts/update.sh --back');
    check(answer.status === 0, said(answer));
    check((await build()) === first, `Another version runs.\n${said(answer)}`);
    check((await rules()) === 'from before', `In the inbox: ${await rules()}`);
    return said(answer);
  }, { needs: updated });

  await report.point(`${APP} runs in one window, and goes on there after an update in another`, async () => {
    const removed = await terminal.run('scripts/keep-running.sh uninstall', { timeoutMs: 90_000 });
    check(removed.status === 0 && !(await answers()), said(removed));
    const window = await openWindow('it-runs-here', folder);
    try {
      const started = await window.start('sh scripts/start.sh', ADDRESS);
      check(started.ready, said(started));
      // Without a file it fetches the newest version from the address in package.json.
      const answer = await agree(terminal, 'sh scripts/update.sh');
      check(answer.status === 0, said(answer));
      check((await waitFor(true, { seconds: 30 })) !== null && (await build()) !== first, `The new version does not run.\n${said(answer)}\nThe other window:\n${window.text()}`);
      const shown = window.text();
      check(/goes on here by itself/.test(shown), shown);
      check((await window.interrupt()) !== null && !(await answers()), 'Ctrl+C does not end it.');
      return `${said(answer)}\nThe other window:\n${shown.split('\n').slice(-12).join('\n')}`;
    } finally {
      await window.close();
    }
  }, { needs: back });

  await terminal?.close();
  await clear();
  page.close();
}
