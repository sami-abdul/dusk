/**
 * The real T3 for Mac. It comes from its maker's own release while the check runs and stays on this
 * machine: it is in no artifact, cache or log.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { check } from './report.mjs';
import { T3Server } from './t3-server.mjs';
import { sleep } from './terminal.mjs';

const RELEASES = 'https://github.com/pingdotgg/t3code/releases';
const get = async (url) => {
  const response = await fetch(url, { headers: { 'user-agent': 'generic-client' } });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response;
};

/**
 * Downloads a release's app for this kind of Mac, checks it and puts it into Applications, as a
 * person drags it there. `release` is a tag, such as `v0.1.17`, or `latest`.
 */
export async function installT3App(temp, release = 'latest') {
  const from = release === 'latest' ? `${RELEASES}/latest/download` : `${RELEASES}/download/${release}`;
  // The file T3 reads before it updates itself: each download with its checksum.
  const list = await (await get(`${from}/${release.includes('nightly') ? 'nightly' : 'latest'}-mac.yml`)).text();
  const version = /^version: '?([^'\s]+)/m.exec(list)?.[1];
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const [, name, sum] = new RegExp(`url: (\\S+-${arch}\\.dmg)\\s+sha512: (\\S+)`).exec(list) ?? [];
  check(name && sum, `The release ${release} has no app for ${arch}. It lists:\n${list}`);
  const folder = path.join(temp, 't3-download');
  const mount = path.join(folder, 'mounted');
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, name);
  const bytes = Buffer.from(await (await get(`${from}/${name}`)).arrayBuffer());
  check(createHash('sha512').update(bytes).digest('base64') === sum, `${name} does not have the checksum its maker published.`);
  fs.writeFileSync(file, bytes);
  execFileSync('hdiutil', ['attach', '-nobrowse', '-readonly', '-mountpoint', mount, file], { stdio: 'pipe' });
  try {
    const app = fs.readdirSync(mount).find((name) => name.endsWith('.app'));
    execFileSync('ditto', [path.join(mount, app), path.join('/Applications', app)]);
    return { version, app: path.join('/Applications', app) };
  } finally {
    spawnSync('hdiutil', ['detach', mount]);
    fs.rmSync(file, { force: true });
  }
}

/** T3 on this Mac, as a person has it: an app that is opened and quit, and the command it brings. */
export class T3OnMac extends T3Server {
  constructor({ app, home, temp }) {
    super({ base: path.join(home, '.t3'), code: path.join(home, 'code'), temp, name: 'laptop' });
    this.app = app;
    this.program = `${app}/Contents/MacOS/${execFileSync('defaults', ['read', `${app}/Contents/Info`, 'CFBundleExecutable'], { encoding: 'utf8' }).trim()}`;
  }

  /**
   * The app's processes, as `[id, command]`. The `t3` command and a second server run the same program:
   * this check started those itself, so its own children are left out.
   */
  processes() {
    const { stdout } = spawnSync('/bin/ps', ['-axww', '-o', 'pid=,ppid=,command='], { encoding: 'utf8', maxBuffer: 32 << 20 });
    const all = new Map([...stdout.matchAll(/^\s*(\d+)\s+(\d+)\s+(.*)$/gm)].map(([, id, parent, command]) => [Number(id), { parent: Number(parent), command }]));
    const mine = (id) => id === process.pid || (id > 1 && all.has(id) && mine(all.get(id).parent));
    return [...all].filter(([id, one]) => one.command.startsWith(`${this.app}/Contents/`) && !mine(id)).map(([id, one]) => [id, one.command]);
  }

  /** Opens the app as Finder does. Returns the seconds until its server answers, or null. */
  async start({ seconds = 120 } = {}) {
    spawnSync('launchctl', ['setenv', 'T3CODE_TELEMETRY_ENABLED', 'false']);
    const from = Date.now();
    execFileSync('open', [this.app]);
    return this.answered(from, seconds);
  }

  /** Quits the app, as Cmd+Q does, and waits until all of it is gone. Returns how many processes stayed. */
  async stop() {
    this.disconnect();
    for (const [id, command] of this.processes()) if (command === this.program) process.kill(id, 'SIGTERM');
    for (let i = 0; i < 100 && this.processes().length > 0; i++) await sleep(200);
    const left = this.processes();
    for (const [id] of left) process.kill(id, 'SIGKILL');
    return left.length;
  }
}

/** The app, put in place and opened for the first time, with the `t3` command it writes then. */
export async function openT3({ home, temp }) {
  const { version, app } = await installT3App(temp);
  const t3 = new T3OnMac({ app, home, temp });
  // An earlier part on this machine may have used it.
  await t3.stop();
  fs.rmSync(path.join(home, '.t3'), { recursive: true, force: true });
  check((await t3.start()) !== null, "T3's server does not answer after two minutes.");
  t3.command = path.join(home, '.t3', 'bin', 't3');
  for (let i = 0; i < 100 && !fs.existsSync(t3.command); i++) await sleep(200);
  return { t3, version };
}
