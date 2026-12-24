#!/usr/bin/env node
/*
 * Installs, updates, moves and removes the real program with the commands a person types, next to the
 * real login service of this computer, and looks after each step whether it answers and what is in its
 * inbox. The tests of these commands use small stand-ins for the program, for systemd and for launchd.
 *
 *   node scripts/ci/try-commands.mjs <results folder>
 *
 * It takes the place of an installed copy, so it runs only on GitHub's machines, which are thrown away.
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import '../mac-check/lib/steady-fetch.mjs';

const [results] = process.argv.slice(2);
if (process.env.GITHUB_ACTIONS !== 'true' || !results) {
  console.error('This is only for a machine of GitHub\'s: node scripts/ci/try-commands.mjs <results folder>');
  process.exit(2);
}

const repo = path.resolve(import.meta.dirname, '../..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'commands-'));
const home = os.homedir();
let folder = path.join(home, 'my inbox');
const url = 'http://127.0.0.1:8470';

// ---- Three versions, offered at an address like the one of the repository ----

const newest = path.join(temp, 'newest.tar.gz');
const page = http.createServer((_request, response) => fs.createReadStream(newest).pipe(response));
await new Promise((resolve) => page.listen(0, '127.0.0.1', resolve));

const source = path.join(temp, 'source');
execFileSync('git', ['clone', '--quiet', repo, source]);
const git = (...args) => execFileSync('git', ['-C', source, '-c', 'user.name=Dana Reyes', '-c', 'user.email=dana@example.test', ...args]);

/** Makes the next version by changing one file. */
function make(name, file, change) {
  const text = fs.readFileSync(path.join(source, file), 'utf8');
  const changed = change(text);
  if (changed === text) throw new Error(`${file} is not as it was, so it does not make the ${name} version any more.`);
  fs.writeFileSync(path.join(source, file), changed);
  git('commit', '--quiet', '--all', '--message', name);
  git('archive', '--format=tar.gz', '--prefix=unpacked/', '-o', path.join(temp, `${name}.tar.gz`), 'HEAD');
}
make('first', 'package.json', (text) => text.replace(/"repository": "[^"]*"/, `"repository": "http://127.0.0.1:${page.address().port}"`));
make('second', 'README.md', (text) => `${text}\nThe second version.\n`);
// It passes the trial on a copy of the inbox, and ends with an error when it is started.
make('broken', 'server/src/index.ts', (text) => text.replace(/^export async function startServer\([^]*?\{$/m, "$&\n  if (process.pid) throw new Error('This version is broken on purpose.');"));
const offer = (name) => fs.copyFileSync(path.join(temp, `${name}.tar.gz`), newest);

// ---- What a person does and sees ----

/** Runs a command in the folder a person is in, and gives what it says. */
function type(command, { ends = 0, cwd = folder } = {}) {
  const child = spawn('sh', ['-c', command], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
  let said = '';
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', (text) => (said += text));
  return new Promise((resolve, reject) => {
    child.on('close', (code) => (code === ends ? resolve(said) : reject(new Error(`${command} ended with ${code}\n${said}`))));
  });
}

async function ask(route, options) {
  const response = await fetch(url + route, { signal: AbortSignal.timeout(10_000), ...options });
  if (!response.ok) throw new Error(`${route} answered ${response.status}`);
  return response.json();
}
const build = () => ask('/api/health').then((health) => health.build, () => null);
const addRule = (matchValue) => ask('/api/rules', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ ruleType: 'boost', matchField: 'keyword', matchValue, reason: 'It must survive.' }),
});
const rules = async () => (await ask('/api/snapshot')).rules.map((rule) => rule.matchValue).sort().join(' ');

/** Unpacks the newest version in a new folder and installs it there. */
async function install() {
  fs.mkdirSync(folder);
  await type(`tar -xzf "${newest}" --strip-components=1`);
  expect(await type('sh scripts/install.sh --yes'), /runs at http:\/\/127\.0\.0\.1:8470 and starts by itself whenever you log in/, 'The end');
}

/** What is in the home folder, without what pnpm and npm keep for every project and without the system's own folders. */
const atHome = (but) => ['', '.config', '.config/systemd/user', '.local/share', 'Library/LaunchAgents', 'Library/Logs']
  .flatMap((name) => (fs.existsSync(path.join(home, name)) ? fs.readdirSync(path.join(home, name)).map((one) => path.join(name, one)) : []))
  .filter((name) => name !== but && !/^(\.cache|\.npm|\.config(\/(pnpm|systemd))?|\.local(\/share(\/pnpm)?)?)$/.test(name)).join('\n');

function expect(seen, wanted, what) {
  if (wanted instanceof RegExp ? !wanted.test(seen) : seen !== wanted) throw new Error(`${what} should be ${wanted}, and is: ${seen}`);
}

/** Does something that ends the program, and waits until another start of it answers. */
async function startsAgain(after) {
  const start = () => ask('/api/restart').then((status) => status.bootId);
  const before = await start();
  await after();
  for (const end = Date.now() + 60_000; Date.now() < end; await pause(250)) if ((await start().catch(() => before)) !== before) return;
  throw new Error('It did not start again within a minute.');
}
const restartFromPage = () => fetch(`${url}/api/restart`, { method: 'POST' });

/** An open page listens until the program ends it. Gives whether the last thing it heard was that an update does that. */
async function heardOfUpdate() {
  const { body } = await fetch(`${url}/api/events`);
  let heard = '';
  try {
    for await (const part of body.pipeThrough(new TextDecoderStream())) heard = (heard + part).slice(-1_000);
  } catch {
    // It was cut off.
  }
  return heard.endsWith('event: updating\ndata: {}\n\n');
}

// ---- Step by step. Each one needs the ones before it, so the first fault ends it. ----

const started = Date.now();
const before = atHome();
let tests = 0;
async function step(name, work) {
  const began = Date.now();
  try {
    await work();
  } catch (err) {
    err.step = name;
    throw err;
  }
  tests += 1;
  console.log(`✓ ${name} (${Math.round((Date.now() - began) / 1000)} s)`);
}

const failed = [];
try {
  let first, second, kept;
  offer('first');
  await step('installs from an archive, starts, and runs under the login service', async () => {
    await install();
    first = await build();
    expect(await type('sh scripts/keep-running.sh status'), /active \(running\)|is loaded/, 'The status');
    expect(await type('sh scripts/install.sh --yes'), /already installed here and runs/, 'A second install');
    expect(await type('sh scripts/update.sh --yes'), /already the newest version/, 'An update without a new version');
  });
  await step('comes back after a crash, and after a restart from the page', async () => {
    const { pid } = JSON.parse(fs.readFileSync(path.join(folder, 'data/running.json'), 'utf8'));
    await startsAgain(() => process.kill(pid, 'SIGKILL'));
    await startsAgain(restartFromPage);
  });
  await step('stays off after a stop, until the command from the open page starts it', async () => {
    const { command } = await ask('/api/restart');
    await startsAgain(async () => {
      const update = heardOfUpdate();
      expect(await type('sh scripts/keep-running.sh stop'), /is stopped, and stays off when you log in/, 'The answer');
      expect(await update, false, 'Whether an open page hears of an update');
      expect(await build(), null, 'The build that answers');
      // A new terminal opens in the home folder.
      await type(command, { cwd: home });
    });
    expect(await type('sh scripts/keep-running.sh status'), /active \(running\)|is loaded/, 'The status');
  });
  await step('updates, and keeps what is in the inbox', async () => {
    await addRule('before');
    offer('second');
    const update = heardOfUpdate();
    expect(await type('sh scripts/update.sh --yes'), /runs at http:\/\/127\.0\.0\.1:8470/, 'The end');
    expect(await update, true, 'Whether an open page hears of the update');
    second = await build();
    expect(second === first, false, 'The same build as before');
    expect(await rules(), 'before', 'What is in the inbox');
    expect(fs.readFileSync(path.join(folder, 'README.md'), 'utf8'), /The second version\.\n$/, 'The README');
  });
  await step('is still the new version after a restart from the page', async () => {
    await startsAgain(restartFromPage);
    expect(await build(), second, 'The build');
  });
  await step('returns to the version that worked when a new one falls over', async () => {
    await addRule('after');
    offer('broken');
    expect(await type('sh scripts/update.sh --yes', { ends: 1 }), /the old one runs again[^]*broken on purpose/, 'The end');
    expect(await build(), second, 'The build');
    expect(await rules(), 'after before', 'What is in the inbox');
  });
  await step('goes back to the version before, with the inbox of that time', async () => {
    await type('sh scripts/update.sh --back --yes');
    expect(await build(), first, 'The build');
    expect(await rules(), 'before', 'What is in the inbox');
  });
  await step('opens at the address for other devices, and keeps the rest of the settings', async () => {
    const file = path.join(home, '.config/command-inbox/workspaces.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ port: 8470 }));
    const knowsIt = async () => !(await type(`curl -s -H 'Host: laptop.example.ts.net' ${url}/api/health`)).includes('Host not allowed');
    expect(await knowsIt(), false, 'Whether it knows the address before');
    expect(await type('sh scripts/address.sh https://laptop.example.ts.net/'), /opens at https:\/\/laptop\.example\.ts\.net now/, 'The end');
    expect(await knowsIt(), true, 'Whether it knows the address after');
    expect(JSON.stringify(JSON.parse(fs.readFileSync(file, 'utf8'))), '{"port":8470,"tailscaleUrl":"https://laptop.example.ts.net"}', 'The settings');
  });
  await step('begins with an empty inbox, and takes the old one back', async () => {
    const said = await type('sh scripts/start-over.sh --yes');
    expect(said, /has an empty inbox now\. Open http:\/\/127\.0\.0\.1:8470/, 'The end');
    expect(await rules(), '', 'What is in the inbox');
    await type(`sh scripts/start-over.sh --yes --with ${/--with (\S+)/.exec(said)[1]}`);
    expect(await rules(), 'before', 'What is in the inbox');
  });
  await step('moves to another folder, and to another disk', async () => {
    for (const to of [path.join(home, 'another folder'), path.join(fs.existsSync('/dev/shm') ? '/dev/shm' : temp, 'inbox')]) {
      expect(await type(`sh scripts/move.sh "${to}" --yes`), /now and runs at http:\/\/127\.0\.0\.1:8470/, 'The end');
      expect(fs.existsSync(folder), false, 'Whether the old folder is there');
      folder = to;
      expect(await build(), first, 'The build');
      expect(await rules(), 'before', 'What is in the inbox');
    }
  });
  await step('is removed whole, but for a copy of the inbox', async () => {
    kept = /What is yours is in (.*)/.exec(await type('sh scripts/remove.sh --yes'))?.[1];
    expect(await build(), null, 'The build that answers');
    expect(fs.existsSync(folder), false, 'Whether the folder is there');
    expect(atHome(path.basename(kept)), before, 'What is in the home folder');
  });
  await step('takes that copy back in a new install, and is removed with it', async () => {
    folder = path.join(home, 'my inbox');
    offer('first');
    await install();
    await type(`sh scripts/start-over.sh --yes --with "${kept}"`);
    expect(await rules(), 'before', 'What is in the inbox');
    await type('sh scripts/remove.sh --yes --keep-nothing');
    fs.rmSync(kept, { recursive: true });
    expect(atHome(), before, 'What is in the home folder');
  });
} catch (err) {
  console.log(`✗ ${err.step ?? 'a step'}\n${err.stack}`);
  failed.push({ file: 'scripts/ci/try-commands.mjs', where: 'scripts/ci/try-commands.mjs', name: err.step ?? '(before the first step)', message: err.message });
}

page.close();
fs.mkdirSync(results, { recursive: true });
fs.writeFileSync(path.join(results, 'commands.json'), JSON.stringify({
  part: 'commands', ok: failed.length === 0, tests: tests + failed.length, failed, seconds: Math.round((Date.now() - started) / 1000),
}));
process.exitCode = failed.length ? 1 : 0;
