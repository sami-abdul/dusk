/** Mac apps from Homebrew, opened as a person opens them. They stay on this machine. */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { BREW } from './node.mjs';
import { check } from './report.mjs';

/**
 * Installs one app. macOS asks once whether to open an app from the internet, and `open` waits for the
 * answer. Taking away the mark it goes by is the same as pressing Open.
 */
export function installApp(cask, app) {
  const { status, stdout, stderr } = spawnSync(`${BREW}/bin/brew`, ['install', '--cask', cask], {
    encoding: 'utf8', timeout: 900_000, env: { ...process.env, HOMEBREW_NO_AUTO_UPDATE: '1', HOMEBREW_NO_ANALYTICS: '1' },
  });
  check(fs.existsSync(app), `brew ended with ${status}\n${`${stdout}${stderr}`.trim().split('\n').slice(-15).join('\n')}`);
  spawnSync('sudo', ['xattr', '-dr', 'com.apple.quarantine', app]);
}

export function openApp(app) {
  try {
    execFileSync('open', [app], { stdio: 'pipe', timeout: 60_000 });
  } catch (err) {
    throw new Error(`${app} did not open within a minute: ${String(err.stderr ?? '').trim() || err.message}`);
  }
}

/**
 * Lets a program read every file, as the switch under Full Disk Access in System Settings does. macOS
 * keeps the list in this file, and it is the only step here that needs a password.
 */
export function giveFullDiskAccess(program) {
  const row = `INSERT OR REPLACE INTO access (service, client, client_type, auth_value, auth_reason, auth_version, indirect_object_identifier_type, indirect_object_identifier, flags, last_modified) VALUES ('kTCCServiceSystemPolicyAllFiles', '${program}', 1, 2, 4, 1, 0, 'UNUSED', 0, CAST(strftime('%s','now') AS INTEGER));`;
  execFileSync('sudo', ['sqlite3', '/Library/Application Support/com.apple.TCC/TCC.db', row], { stdio: 'pipe' });
}
