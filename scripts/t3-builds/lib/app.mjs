/**
 * T3's real desktop app on a machine of GitHub's, with a home of its own and a window that a script can use.
 * The app is its maker's. It is downloaded here and goes away with the machine: it is in no artifact and no cache.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { download } from '../../mac-check/lib/outside.mjs';
import { installT3App, T3OnMac } from '../../mac-check/lib/t3-mac.mjs';
import { T3Server } from '../../mac-check/lib/t3-server.mjs';
import { sleep } from '../../mac-check/lib/terminal.mjs';
import { T3 } from './names.mjs';
import { isNightly } from './rules.mjs';

const PORT = 9333;
const WINDOW = 't3code://app';
const DISPLAY = ':77';

async function appForLinux(version, temp) {
  const from = `https://github.com/${T3}/releases/download/v${version}`;
  const sums = String(await download(`${from}/${isNightly(version) ? 'nightly' : 'latest'}-linux.yml`));
  const [, name, sum] = /url: (\S+-x86_64\.AppImage)\s+sha512: (\S+)/.exec(sums) ?? [];
  if (!sum) throw new Error(`T3 Code ${version} has no app for Linux.`);
  const bytes = await download(`${from}/${name}`);
  if (crypto.createHash('sha512').update(bytes).digest('base64') !== sum) throw new Error(`${name} does not have the checksum its maker published.`);
  const file = path.join(temp, 't3.AppImage');
  fs.writeFileSync(file, bytes, { mode: 0o755 });
  execFileSync(file, ['--appimage-extract'], { cwd: temp, stdio: 'ignore' });
  fs.rmSync(file);
  const folder = path.join(temp, 'squashfs-root');
  const program = fs.readdirSync(folder).find((one) => /^t3/i.test(one) && !/\.\w+$/.test(one) && fs.statSync(path.join(folder, one)).isFile());
  return path.join(folder, program);
}

class T3OnLinux extends T3Server {
  constructor({ program, home, temp }) {
    super({ base: path.join(home, '.t3'), code: path.join(home, 'code'), temp, name: 'laptop' });
    this.home = home;
    this.program = program;
    this.command = path.join(home, '.t3', 'bin', 't3');
  }

  async open(args) {
    const run = path.join(this.temp, 'run');
    fs.mkdirSync(run, { recursive: true, mode: 0o700 });
    if (!this.screen) {
      this.screen = spawn('Xvfb', [DISPLAY, '-screen', '0', '2880x1800x24'], { stdio: 'ignore' });
      // The app ends at once when no screen is there yet.
      const door = `/tmp/.X11-unix/X${DISPLAY.slice(1)}`;
      for (const until = Date.now() + 30_000; !fs.existsSync(door); await sleep(100)) if (Date.now() > until) throw new Error('The machine gave no screen.');
    }
    const log = fs.openSync(path.join(this.temp, 't3.log'), 'a');
    this.app = spawn(this.program, ['--no-sandbox', ...args], {
      detached: true, stdio: ['ignore', log, log],
      env: { PATH: process.env.PATH, TZ: process.env.TZ, HOME: this.home, DISPLAY, XDG_CONFIG_HOME: path.join(this.home, '.config'), XDG_RUNTIME_DIR: run, T3CODE_TELEMETRY_ENABLED: 'false' },
    });
  }

  async stop() {
    this.disconnect();
    const ended = new Promise((resolve) => this.app.once('exit', resolve));
    this.app.kill('SIGTERM');
    await Promise.race([ended, sleep(15_000)]);
    try {
      process.kill(-this.app.pid, 'SIGKILL');
    } catch {
      // All of it ended by itself.
    }
  }

  end() {
    this.screen?.kill();
  }
}

class T3InAWindow extends T3OnMac {
  open(args) {
    spawnSync('launchctl', ['setenv', 'T3CODE_TELEMETRY_ENABLED', 'false']);
    execFileSync('open', [this.app, '--args', ...args]);
  }

  end() {}
}

/** The app of a version, not started yet. */
export async function getApp(version, temp) {
  if (process.platform === 'darwin') return new T3InAWindow({ app: (await installT3App(temp, `v${version}`)).app, home: os.homedir(), temp });
  const home = path.join(temp, 'home');
  fs.mkdirSync(home, { recursive: true });
  return new T3OnLinux({ program: await appForLinux(version, temp), home, temp });
}

/** What T3's desktop app writes itself when a person chose a folder under View > Use Custom Frontend. */
export function useInterface(t3, folder) {
  const file = path.join(t3.data, 'desktop-settings.json');
  const settings = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  fs.mkdirSync(t3.data, { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ ...settings, customFrontend: { directory: fs.realpathSync(folder) } }));
}

/** An error as one line without what differs each time, so that two starts can be compared. */
export const sameEachTime = (text) => String(text).split('\n')[0].replace(/\b[\w-]*\d[\w-]*\b/g, '#').replace(/\s+/g, ' ').slice(0, 300);

/** Starts the app and gives back its window, past T3's welcome. `red` fills with every error the window reports from its start on. */
export async function openWindow(t3, { tools, width = 1440, height = 900, scale = 1 }) {
  const { chromium } = createRequire(path.join(tools, 'package.json'))('playwright-core');
  // The frame of the page is a program of its own, which takes its sharpness from the app alone.
  await t3.open([`--remote-debugging-port=${PORT}`, ...(scale === 1 ? [] : [`--force-device-scale-factor=${scale}`])]);
  let browser;
  let page;
  for (const until = Date.now() + 120_000; !page;) {
    if (Date.now() > until) throw new Error('T3 opened no window within two minutes.');
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`).catch(() => null);
    page = browser?.contexts().flatMap((one) => one.pages()).find((one) => one.url().startsWith(WINDOW));
    if (!page) {
      await browser?.close().catch(() => {});
      await sleep(500);
    }
  }
  const red = [];
  const session = await page.context().newCDPSession(page);
  session.on('Runtime.consoleAPICalled', ({ type, args }) => type === 'error' && red.push(args.map((one) => one.value ?? one.description ?? '').join(' ')));
  session.on('Runtime.exceptionThrown', ({ exceptionDetails }) => red.push(exceptionDetails.exception?.description ?? exceptionDetails.text));
  session.on('Log.entryAdded', ({ entry }) => entry.level === 'error' && red.push(`${entry.text} ${entry.url ?? ''}`));
  // Both tell again what happened before somebody listened.
  await session.send('Runtime.enable');
  await session.send('Log.enable');
  if (await t3.answered(Date.now(), 120) === null) throw new Error("T3's server does not answer after two minutes.");
  await page.waitForFunction(() => document.querySelector('#root')?.childElementCount > 0, null, { timeout: 60_000 });
  await sleep(3_000);
  for (let i = 0; i < 6 && page.url().includes('/welcome'); i++) {
    await page.getByRole('button', { name: /skip|not now|continue|start|done/i }).last().click({ timeout: 4_000 }).catch(() => page.evaluate(() => { location.hash = '#/'; }));
    await sleep(1_500);
  }
  if (process.platform === 'linux') await session.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false }).catch(() => {});
  return { page, red, session, close: async () => { await browser.close().catch(() => {}); await t3.stop(); } };
}
