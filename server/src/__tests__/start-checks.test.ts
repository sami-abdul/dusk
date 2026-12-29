import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BRAND } from '@dusk/shared/brand';
import { t3StartLine } from '../adapters/t3-install.js';
import { loadConfig } from '../config.js';
import { Store } from '../db.js';
import { createApp } from '../index.js';
import {
  explainStartError, forgetRunning, localUrl, noteRunning, readRunning, startProblem, StartProblem,
} from '../start-checks.js';

let dataDir: string;
const closers: (() => void)[] = [];

beforeEach(() => {
  dataDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'start-checks-')), 'da ta');
});
afterEach(() => {
  for (const close of closers.splice(0)) close();
  fs.rmSync(path.dirname(dataDir), { recursive: true, force: true });
});

/** A server on a free port of 127.0.0.1, and that port. */
async function listening(server: net.Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  closers.push(() => server.close());
  return (server.address() as AddressInfo).port;
}

const health = (body: unknown) => http.createServer((_req, res) => res.end(JSON.stringify(body)));
const HEALTHY = { ok: true, syncedAt: '2030-01-01T00:00:00.000Z', authRequired: false };
const at = (port: number) => ({ host: '127.0.0.1', port });

describe('what stands in the way of a start', () => {
  it('finds nothing on a free port with a folder it can make', async () => {
    const port = await listening(net.createServer());
    closers.pop()!();
    expect(await startProblem(at(port), dataDir)).toBeNull();
    expect(fs.existsSync(dataDir)).toBe(true);
  });

  it('names a free port when another program holds the one in the settings', async () => {
    const port = await listening(health({ ok: true }));
    const line = await startProblem(at(port), dataDir);
    // The path is in double quotes when a folder has a space in its name, and in single quotes when one has a !.
    const free = Number(/ sh (["']?)\/.+\/scripts\/install\.sh\1 --port (\d+)$/.exec(line!)?.[2]);
    expect(line).toMatch(new RegExp(`^Another program already uses port ${port}\\. `));
    expect(await startProblem(at(free), dataDir)).toBeNull();
    // In a terminal it is about this one start.
    vi.stubEnv('COMMAND_INBOX_PARENT', String(process.ppid));
    expect(await startProblem(at(port), dataDir)).toMatch(new RegExp(`: env COMMAND_INBOX_PORT=${free} sh (["']?)/.+/scripts/start\\.sh\\1$`));
    vi.unstubAllEnvs();
  });

  it.each([80, 65_535])('names a port anyone can use when port %i is taken', async (port) => {
    const taken = Object.assign(new Error('taken'), { code: 'EADDRINUSE', syscall: 'listen' });
    const free = Number(/ --port (\d+)$/.exec((await explainStartError(taken, at(port), dataDir))!)?.[1]);
    expect(free).toBeGreaterThan(1023);
    expect(free).toBeLessThan(65_536);
  });

  it('says it is another copy of itself when that copy holds the port', async () => {
    const port = await listening(health(HEALTHY));
    expect(await startProblem(at(port), dataDir)).toBe(
      `Another copy of ${BRAND.name} already uses port ${port}. Open http://127.0.0.1:${port}, or stop that copy first.`,
    );
  });

  it('does not start a second copy on the same inbox, whatever port it is asked for', async () => {
    const port = await listening(health(HEALTHY));
    fs.mkdirSync(dataDir);
    const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
    closers.push(() => other.kill());
    await noteRunning(dataDir, { pid: other.pid!, url: `http://127.0.0.1:${port}`, build: 'b1' });
    expect(await startProblem(at(0), dataDir)).toBe(`${BRAND.name} is already running. Open http://127.0.0.1:${port} in your browser.`);
    // One that a developer starts next to it leaves its note alone.
    await noteRunning(dataDir, { pid: process.pid, url: 'http://127.0.0.1:8480', build: null });
    expect(readRunning(dataDir)?.pid).toBe(other.pid);

    // The note of a copy that crashed names a process that is gone.
    const gone = new Promise((resolve) => other.once('exit', resolve));
    other.kill();
    await gone;
    expect(await startProblem(at(0), dataDir)).toBeNull();
  });

  it('takes a note left by a crash for what it is when other programs have its process number and port', async () => {
    const port = await listening(health({ ok: true }));
    fs.mkdirSync(dataDir);
    await noteRunning(dataDir, { pid: process.ppid, url: `http://127.0.0.1:${port}`, build: null });
    expect(await startProblem(at(0), dataDir)).toBeNull();
    expect(await startProblem(at(port), dataDir)).toMatch(/^Another program already uses port /);
  });

  it('does not fall over a note with an address that no browser can open', async () => {
    fs.mkdirSync(dataDir);
    await noteRunning(dataDir, { pid: process.ppid, url: localUrl({ host: 'fe80::1%eth0', port: 8480 }), build: null });
    expect(await startProblem(at(0), dataDir)).toBeNull();
    const taken = Object.assign(new Error('taken'), { code: 'EADDRINUSE', syscall: 'listen' });
    expect(await explainStartError(taken, { host: 'fe80::1%eth0', port: 8480 }, dataDir)).toMatch(/^Another program already uses port 8480\. /);
  });

  it('still counts a noted copy that is too busy to answer', async () => {
    const port = await listening(net.createServer());
    fs.mkdirSync(dataDir);
    await noteRunning(dataDir, { pid: process.ppid, url: `http://127.0.0.1:${port}`, build: null });
    expect(await startProblem(at(0), dataDir)).toMatch(/ is already running\. /);
  });

  it('says so when the address or the port cannot be used', async () => {
    expect(await startProblem({ host: '203.0.113.9', port: 0 }, dataDir)).toMatch(/^This computer has no address 203\.0\.113\.9\. /);
    expect(await startProblem(at(Number.NaN), dataDir)).toMatch(/^The port is not a number/);
    const denied = Object.assign(new Error('denied'), { code: 'EACCES', syscall: 'listen' });
    expect(await explainStartError(denied, at(80), dataDir)).toMatch(/^Port 80 needs administrator rights\. /);
  });

  it.skipIf(process.getuid?.() === 0)('gives the command that makes the data folder writable again', async () => {
    fs.mkdirSync(dataDir, { mode: 0o500 });
    expect(await startProblem(at(0), dataDir)).toContain(`sudo chown -R "$(id -un)" "${dataDir}"`);
  });

  it.skipIf(process.getuid?.() === 0)('names the folder around it when there is no data folder to make writable', async () => {
    const around = path.dirname(dataDir);
    fs.chmodSync(around, 0o500);
    try {
      expect(await startProblem(at(0), dataDir)).toContain(`sudo chown -R "$(id -un)" "${around}"`);
    } finally {
      fs.chmodSync(around, 0o700);
    }
  });

  it('names the command that puts another inbox in the place of a damaged one', async () => {
    fs.mkdirSync(dataDir);
    const file = path.join(dataDir, 'command-inbox.sqlite');
    fs.writeFileSync(file, 'not a database, only words'.repeat(100));
    const error = (() => {
      try {
        new Store(file);
      } catch (err) {
        return err;
      }
    })();
    expect(await explainStartError(error, at(0), dataDir)).toMatch(/^The inbox in .+ is damaged and cannot be opened\. .+ run: sh (["']?)\/.+\/scripts\/start-over\.sh\1$/);
  });

  it('keeps the words of a refusal, and leaves an unknown error to its stack trace', async () => {
    const refusal = await createApp({ dbPath: ':memory:', disableTimer: true, configOverride: { host: '0.0.0.0', apiToken: null } })
      .catch((err: unknown) => err);
    expect(refusal).toBeInstanceOf(StartProblem);
    expect(await explainStartError(refusal, at(0), dataDir)).toMatch(/^Refusing to listen on 0\.0\.0\.0 without an access token\. /);
    expect(await explainStartError(new Error('something else'), at(0), dataDir)).toBeNull();
    const elsewhere = Object.assign(new Error('denied'), { code: 'EACCES', syscall: 'open', path: '/etc/shadow' });
    expect(await explainStartError(elsewhere, at(0), dataDir)).toBeNull();
  });
});

describe('the note of where the server runs', () => {
  it('is there while it runs, for its owner only, and gone after a clean stop', async () => {
    fs.mkdirSync(dataDir);
    const mine = { pid: process.pid, url: localUrl(at(8480)), build: null };
    await noteRunning(dataDir, mine);
    expect(readRunning(dataDir)).toEqual(mine);
    expect(fs.statSync(path.join(dataDir, 'running.json')).mode & 0o777).toBe(0o600);
    forgetRunning(dataDir);
    expect(fs.readdirSync(dataDir)).toEqual([]);
  });

  it('is left alone when another copy wrote it', async () => {
    fs.mkdirSync(dataDir);
    await noteRunning(dataDir, { pid: process.ppid, url: localUrl(at(8480)), build: null });
    forgetRunning(dataDir);
    expect(readRunning(dataDir)?.pid).toBe(process.ppid);
  });

  it('names an address a browser on this computer can open', () => {
    expect(localUrl({ host: '0.0.0.0', port: 8480 })).toBe('http://127.0.0.1:8480');
    expect(localUrl({ host: '[::1]', port: 8480 })).toBe('http://[::1]:8480');
    expect(localUrl({ host: '::', port: 8480 })).toBe('http://127.0.0.1:8480');
    expect(localUrl({ host: '', port: 8480 })).toBe('http://127.0.0.1:8480');
  });

  it('takes changes from a page at the address it names when it listens on ::1', () => {
    const config = loadConfig(dataDir, { COMMAND_INBOX_HOST: '::1', COMMAND_INBOX_PORT: '8480' });
    expect(new URL(config.tailscaleUrl).origin).toBe(localUrl(config));
  });
});

it('tells a person without T3 what to do, in the words of the terminal', () => {
  expect(t3StartLine('not_installed')).toMatch(/not installed on this computer\. Install it and open it once/);
  expect(t3StartLine('not_opened')).toMatch(/not been opened on this computer yet\. Open it once/);
});
