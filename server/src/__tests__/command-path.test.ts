import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { commandPath } from '../adapters/files.js';
import { runGh } from '../adapters/gh-cli.js';
import { tailnetPeers, tailscaleBin } from '../adapters/tailscale.js';

/* A login service keeps the PATH of the day it was installed, and launchd gives it nothing of a terminal. */

const searchPath = process.env.PATH;
const made: string[] = [];
afterEach(() => {
  process.env.PATH = searchPath;
  for (const file of made.splice(0)) fs.rmSync(file, { recursive: true, force: true });
});

function program(file: string, lines: string[]) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, ['#!/bin/sh', ...lines, ''].join('\n'), { mode: 0o755 });
  made.push(file);
}

describe('A tool that came after the login service', () => {
  it('is looked for in the usual folders, after the ones on PATH', () => {
    const homebrew = process.platform === 'darwin' ? '/opt/homebrew/bin' : '/home/linuxbrew/.linuxbrew/bin';
    expect(commandPath({ HOME: '/Users/dana', PATH: '.:/Users/dana/tools::/usr/local/bin:node_modules/.bin:/usr/bin' }).split(':')).toEqual([
      '/Users/dana/tools', '/usr/local/bin', '/usr/bin', '/Users/dana/.local/bin', homebrew,
    ]);
    expect(commandPath({ HOME: '/Users/dana' }).split(':').slice(0, 3)).toEqual(['/usr/bin', '/bin', '/Users/dana/.local/bin']);
  });

  it('is found there, such as the GitHub CLI', async () => {
    program(path.join(os.homedir(), '.local', 'bin', 'gh'), ['echo "the one in the home folder: $*"']);
    process.env.PATH = path.join(os.homedir(), 'nothing-here');
    expect(await runGh(['auth', 'status'])).toMatchObject({ code: 0, stdout: 'the one in the home folder: auth status\n' });
  });
});

describe('The Tailscale command', () => {
  it('never comes from a folder on PATH without its full path, which would be one of the server', () => {
    const file = path.join(os.homedir(), 'tools', 'tailscale');
    program(file, ['exit 0']);
    expect(tailscaleBin({ PATH: path.dirname(file) })).toBe(file);
    const near = path.relative(process.cwd(), path.dirname(file));
    expect(tailscaleBin({ PATH: near })).not.toBe(path.join(near, 'tailscale'));
  });
});

describe('The Tailscale app of a Mac', () => {
  it('answers as a command, also when no terminal started Dusk', async () => {
    const app = path.join(os.homedir(), 'Tailscale');
    program(app, [
      '[ "$TAILSCALE_BE_CLI" = 1 ] || { echo "The Tailscale GUI failed to start"; exit 0; }',
      `echo '{"Peer":{"a":{"HostName":"studio","DNSName":"studio.example.ts.net.","TailscaleIPs":["100.64.0.7"],"Online":true}}}'`,
    ]);
    expect(await tailnetPeers(AbortSignal.timeout(5000), { TAILSCALE_BIN: app })).toEqual([
      { dnsName: 'studio.example.ts.net', ip: '100.64.0.7', hostName: 'studio' },
    ]);
  });
});
