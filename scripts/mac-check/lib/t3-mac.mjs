/**
 * The real T3 for Mac. It comes from its maker's own release while the check runs and stays on this
 * machine: it is in no artifact, cache or log.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { everyProcess, signal } from './processes.mjs';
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
    this.command = path.join(home, '.t3', 'bin', 't3');
    this.program = `${app}/Contents/MacOS/${execFileSync('defaults', ['read', `${app}/Contents/Info`, 'CFBundleExecutable'], { encoding: 'utf8' }).trim()}`;
  }

  /**
   * The app's processes, as `[id, command]`. The `t3` command and a second server run the same program:
   * this check started those itself, so its own children are left out.
   */
  processes() {
    const all = everyProcess();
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

  /** Opens it for the first time and waits for the `t3` command it writes then. Returns the seconds until its server answers. */
  async firstStart() {
    const seconds = await this.start();
    check(seconds !== null, "T3's server does not answer after two minutes.");
    for (let i = 0; i < 100 && !fs.existsSync(this.command); i++) await sleep(200);
    return seconds;
  }

  /** Quits the app, as Cmd+Q does, and waits until all of it is gone. Returns how many processes stayed. */
  async stop() {
    this.disconnect();
    for (const [id, command] of this.processes()) if (command === this.program) signal(id, 'SIGTERM');
    for (let i = 0; i < 100 && this.processes().length > 0; i++) await sleep(200);
    const left = this.processes();
    for (const [id] of left) signal(id, 'SIGKILL');
    return left.length;
  }
}

/** The app in Applications, never opened: when an earlier part on this machine used it, that is taken away. */
export async function freshT3({ home, temp }) {
  const there = fs.readdirSync('/Applications').find((name) => /^T3 Code.*\.app$/.test(name));
  const t3 = new T3OnMac({ app: there ? path.join('/Applications', there) : (await installT3App(temp)).app, home, temp });
  await t3.stop();
  t3.forget();
  return t3;
}

export async function openT3(places) {
  const t3 = await freshT3(places);
  await t3.firstStart();
  return { t3, version: t3.runtime().serverVersion };
}
