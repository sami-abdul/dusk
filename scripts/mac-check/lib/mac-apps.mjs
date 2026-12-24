/** Mac apps from Homebrew, opened as a person opens them. They stay on this machine. */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { BREW } from './node.mjs';
import { insist } from './outside.mjs';
import { check } from './report.mjs';

/**
 * Installs one app. macOS asks once whether to open an app from the internet, and `open` waits for the
 * answer. Taking away the mark it goes by is the same as pressing Open.
 */
export function installApp(cask, app) {
  insist(() => {
    const { status, stdout, stderr } = spawnSync(`${BREW}/bin/brew`, ['install', '--cask', cask], {
      encoding: 'utf8', timeout: 900_000, env: { ...process.env, HOMEBREW_NO_AUTO_UPDATE: '1', HOMEBREW_NO_ANALYTICS: '1' },
    });
    check(fs.existsSync(app), `brew ended with ${status}\n${`${stdout}${stderr}`.trim().split('\n').slice(-15).join('\n')}`);
  });
  spawnSync('sudo', ['xattr', '-dr', 'com.apple.quarantine', app]);
}

export function openApp(app) {
  try {
    execFileSync('open', [app], { stdio: 'pipe', timeout: 60_000 });
  } catch (err) {
    throw new Error(`${app} did not open within a minute: ${String(err.stderr ?? '').trim() || err.message}`);
  }
}
