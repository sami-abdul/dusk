/** Claude Code as its maker ships it, with sign-ins that are made up. */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { installWith } from './outside.mjs';
import { check } from './report.mjs';
import { Terminal } from './terminal.mjs';

/** The name of its entry in the Keychain when nothing says where its folder is. */
export const CLAUDE_ENTRY = 'Claude Code-credentials';

/** Installs it with the line from its guide, typed into a Terminal window. Returns the program. */
export async function installClaude({ log, home }) {
  const window = await Terminal.open({ log, home });
  try {
    const got = await installWith(window, 'curl -fsSL https://claude.ai/install.sh | bash', { timeoutMs: 300_000 });
    const program = path.join(home, '.local', 'bin', 'claude');
    check(fs.existsSync(program), got.output);
    return program;
  } finally {
    await window.close();
  }
}

/** A made-up sign-in. The plan's name tells afterwards which one was read. */
export const madeUpSignIn = (plan) => JSON.stringify({
  claudeAiOauth: {
    accessToken: `made-up-access-${plan}`,
    refreshToken: `made-up-refresh-${plan}`,
    expiresAt: 4102444800000,
    scopes: ['user:inference', 'user:profile'],
    subscriptionType: plan,
  },
});

export const security = (...args) => spawnSync('/usr/bin/security', args, { encoding: 'utf8' });

export function remember(entry, secret) {
  const { status, stderr } = security('add-generic-password', '-U', '-a', process.env.USER, '-s', entry, '-w', secret);
  check(status === 0, stderr);
}
export function forget(entry) {
  while (security('delete-generic-password', '-s', entry).status === 0);
}

/** Makes sure this check may write to the Keychain, and says which one it is. */
export function openKeychain(home) {
  const entry = ['add-generic-password', '-U', '-a', process.env.USER, '-s', 'mac-check', '-w', 'made-up'];
  const first = security(...entry);
  if (first.status === 0) return `the login keychain: ${security('default-keychain').stdout.trim()}`;
  const file = path.join(home, 'Library', 'Keychains', 'mac-check.keychain-db');
  for (const args of [
    ['create-keychain', '-p', 'made-up', file], ['unlock-keychain', '-p', 'made-up', file], ['set-keychain-settings', file],
    ['list-keychains', '-d', 'user', '-s', file], ['default-keychain', '-d', 'user', '-s', file], entry,
  ]) {
    const { status, stderr } = security(...args);
    check(status === 0, `security ${args[0]}: ${stderr.trim()}`);
  }
  return `a new one, since the login keychain answered: ${first.stderr.trim()}`;
}
