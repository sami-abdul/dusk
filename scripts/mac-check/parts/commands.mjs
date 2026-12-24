/**
 * The commands that install and update, where the newcomer's part does not go: first the trial that also
 * runs on Linux for each change to a command, then what Safari leaves in Downloads, an install from there,
 * and an update while the product runs in a Terminal window.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { APP } from '../../lib/product.mjs';
import { ADDRESS, answers, job, listener, SERVICE, UNINSTALL, waitFor } from '../lib/app.mjs';
import { agree, build, said, takeAway } from '../lib/commands.mjs';
import { installNodeFromItsSite } from '../lib/node.mjs';
import { readme } from '../lib/readme.mjs';
import { check } from '../lib/report.mjs';
import { lookAtScreen } from '../lib/screen.mjs';
import { sleep, Terminal } from '../lib/terminal.mjs';

export const title = `More ways to install and update ${APP}`;

const NODE = 'Node.js from the installer on its site';

export default async function run(report, { repo, out, home, temp }) {
  const downloads = path.join(home, 'Downloads');
  let windows = 0;
  const openWindow = async (name, folder) => {
    windows += 1;
    const terminal = await Terminal.open({ log: path.join(out, `terminal-${windows}-${name}.txt`), home });
    if (folder) await terminal.run(`cd ${JSON.stringify(folder)}`);
    return terminal;
  };
  await takeAway(home);
  await report.point(NODE, () => installNodeFromItsSite(temp));

  // ---- The trial of the repository, next to this Mac's launchd ----

  const trial = path.join(repo, 'scripts', 'ci', 'try-commands.mjs');
  const results = path.join(out, 'trial');
  fs.mkdirSync(results, { recursive: true });
  const child = spawn('/usr/local/bin/node', [trial, results], {
    cwd: repo, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PATH: '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin' },
  });
  let text = '';
  const keep = (part) => {
    text += part;
    fs.writeFileSync(path.join(results, 'said.txt'), text);
  };
  child.once('error', (err) => keep(err.message));
  child.stderr.setEncoding('utf8').on('data', keep);
  const ended = new Promise((resolve) => child.once('close', resolve));
  for await (const line of createInterface({ input: child.stdout })) {
    keep(`${line}\n`);
    const [, name, seconds] = /^✓ (.*) \((\d+) s\)$/.exec(line) ?? [];
    if (name) await report.point(`The trial: ${name}`, () => `${seconds} s`);
  }
  await ended;
  const file = path.join(results, 'commands.json');
  const failed = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).failed : [{ name: 'it runs to its end', message: text.slice(-3000) }];
  for (const { name, message } of failed) {
    await report.point(`The trial: ${name}`, () => {
      const log = path.join(home, 'Library', 'Logs', `${SERVICE}.log`);
      throw new Error(`${message}\nlaunchd: ${JSON.stringify(job())}\nThe log:\n${fs.existsSync(log) ? fs.readFileSync(log, 'utf8').slice(-2500) : 'none'}`);
    });
  }
  await takeAway(home);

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
    const pack = (name, format, ...folder) => git('archive', `--format=${format}`, ...folder, '-o', path.join(files, name), 'HEAD');
    const about = path.join(source, 'package.json');
    const before = fs.readFileSync(about, 'utf8');
    const after = before.replace(/"repository": "[^"]*"/, `"repository": "${offered}"`);
    check(after !== before, 'package.json names no repository.');
    fs.writeFileSync(about, after);
    git('commit', '--quiet', '--all', '--message', 'The first version');
    // The page of the repository puts a folder around the files, and whoever sends a file does not.
    pack('dusk-main.zip', 'zip', '--prefix=dusk-main/');
    pack('dusk.tar.gz', 'tar.gz');
    fs.appendFileSync(path.join(source, 'README.md'), '\nThe second version.\n');
    git('commit', '--quiet', '--all', '--message', 'The second version');
    pack('newest.tar.gz', 'tar.gz', '--prefix=dusk-main/');
  });

  // ---- The way it reaches a Mac ----

  const listed = () => execFileSync('/bin/ls', ['-lA@', downloads], { encoding: 'utf8' }).trim();
  for (const name of ['dusk.tar.gz', 'dusk-main.zip']) {
    await report.point(`Safari saves ${name}`, async () => {
      const before = new Set(fs.readdirSync(downloads));
      const came = () => fs.readdirSync(downloads).filter((one) => !before.has(one) && !/\.download$|^\.DS_Store$/.test(one));
      execFileSync('open', ['-a', 'Safari', `${offered}/${name}`], { stdio: 'pipe', timeout: 60_000 });
      const seen = [];
      for (let i = 0; i < 12; i++) {
        await sleep(5000);
        const now = lookAtScreen(path.join(out, `safari-${name}-${i + 1}.jpg`), { temp });
        seen.push(now.text);
        if (came().length > 0) {
          // Safari unpacks a file after it has saved it, and what is left has another name.
          await sleep(3000);
          return `In Downloads: ${came().join(', ')}\n${listed()}`;
        }
        // Safari asks once for each site whether it may save files. Return presses its blue button.
        if (/allow downloads/i.test(now.text)) spawnSync('osascript', ['-e', 'tell application "System Events" to key code 36'], { timeout: 20_000 });
      }
      throw new Error(`Nothing came.\n${listed()}\nThe screen at the end:\n${seen.at(-1)}`);
    }, { needs: versions });
  }
  spawnSync('osascript', ['-e', 'tell application "Safari" to quit'], { timeout: 20_000 });

  // ---- What a person types ----

  await report.point("The README's line for a file unpacks what Safari left", async () => {
    const there = path.join(home, 'dusk');
    fs.rmSync(there, { recursive: true, force: true });
    fs.mkdirSync(there);
    const window = await openWindow('unpack');
    const command = readme(path.join(repo, 'README.md')).unpackFile();
    const answer = await window.run(command);
    await window.close();
    check(answer.status === 0 && fs.existsSync(path.join(there, 'scripts', 'install.sh')), `$ ${command}\n${said(answer)}\n${listed()}`);
    fs.rmSync(there, { recursive: true });
    return `$ ${command}\n${said(answer)}`;
  }, { needs: 'Safari saves dusk.tar.gz' });

  let terminal;
  let line;
  let folder;
  const refused = 'Install says why it cannot run from Downloads, and what to type';
  await report.point(refused, async () => {
    const there = path.join(downloads, 'dusk-main');
    if (!fs.existsSync(path.join(there, 'scripts', 'install.sh'))) execFileSync('unzip', ['-q', path.join(files, 'dusk-main.zip'), '-d', downloads]);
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

  await report.point(`${APP} runs in one window, and goes on there after an update in another`, async () => {
    const first = await build();
    const removed = await terminal.run(UNINSTALL, { timeoutMs: 90_000 });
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
  }, { needs: installed });

  await terminal?.close();
  await takeAway(home);
  page.close();
}
