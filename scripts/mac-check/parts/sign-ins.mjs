/**
 * Where Claude Code and Codex keep a sign-in on a Mac, and whether the background tidying finds it.
 * Every sign-in here is made up, and the programs are started without a way to the network.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { APP } from '../../lib/product.mjs';
import { buildApp } from '../lib/app.mjs';
import { fromLaunchd } from '../lib/launchd.mjs';
import { check } from '../lib/report.mjs';
import { Terminal } from '../lib/terminal.mjs';

export const title = 'Where the agents keep their sign-in';

const SERVICE = 'Claude Code-credentials';
/** A made-up sign-in. The plan's name tells afterwards which one was read. */
const madeUp = (plan) => JSON.stringify({
  claudeAiOauth: {
    accessToken: `made-up-access-${plan}`,
    refreshToken: `made-up-refresh-${plan}`,
    expiresAt: 4102444800000,
    scopes: ['user:inference', 'user:profile'],
    subscriptionType: plan,
  },
});
const short = (text) => createHash('sha256').update(text).digest('hex').slice(0, 8);

export default async function run(report, { repo, out, home, temp }) {
  const user = process.env.USER;
  const shim = path.join(temp, 'shim');
  const asked = path.join(temp, 'asked.txt');
  const security = (...args) => spawnSync('/usr/bin/security', args, { encoding: 'utf8' });
  const folders = { default: path.join(home, '.claude'), other: path.join(home, '.claude-work') };
  let claude;
  let codex;

  /** What a program gets that is started in the background, and no way out to the network. */
  const env = (extra = {}) => ({
    HOME: home, USER: user, LANG: 'en_US.UTF-8', TMPDIR: process.env.TMPDIR,
    PATH: `${shim}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`,
    HTTPS_PROXY: 'http://127.0.0.1:9', HTTP_PROXY: 'http://127.0.0.1:9', ALL_PROXY: 'http://127.0.0.1:9',
    ...extra,
  });
  /** The ways Claude Code can be told where its folder is, each with the entry it then reads. */
  const cases = [
    { name: 'CLAUDE_CONFIG_DIR not set', extra: {}, entry: SERVICE },
    { name: 'set to ~/.claude', extra: { CLAUDE_CONFIG_DIR: folders.default }, entry: `${SERVICE}-${short(folders.default)}` },
    { name: 'set to ~/.claude/', extra: { CLAUDE_CONFIG_DIR: `${folders.default}/` }, entry: `${SERVICE}-${short(`${folders.default}/`)}` },
    { name: 'set to ~/.claude-work', extra: { CLAUDE_CONFIG_DIR: folders.other }, entry: `${SERVICE}-${short(folders.other)}` },
  ];
  /** Asks Claude Code in each of these ways who is signed in. Fails unless it finds these plans and asked for its entry. */
  const finds = (...plans) => {
    const rows = cases.map(({ name, extra, entry }, index) => {
      fs.writeFileSync(asked, '');
      const { stdout, status } = spawnSync(claude, ['auth', 'status'], { env: env(extra), encoding: 'utf8', timeout: 60_000 });
      const signedIn = /"loggedIn": (true|false)/.exec(stdout)?.[1];
      const read = signedIn === 'true' ? /"subscriptionType": "(.*?)"/.exec(stdout)?.[1] : signedIn === 'false' ? 'nobody' : `no answer, ended with ${status}`;
      const names = [...new Set(fs.readFileSync(asked, 'utf8').split('\n').filter(Boolean))];
      return { line: `${name}: ${read}; asked the Keychain for ${names.join(', ') || 'nothing'}`, right: read === (plans[index] ?? 'nobody') && names.includes(entry) };
    });
    const seen = rows.map((row) => row.line).join('\n');
    check(rows.every((row) => row.right), `${seen}\nExpected: ${cases.map(({ name, entry }, index) => `${name}: ${plans[index] ?? 'nobody'}, from ${entry}`).join('; ')}`);
    return seen;
  };

  await report.point("Claude Code from its maker's installer", async () => {
    const window = await Terminal.open({ log: path.join(out, 'terminal-claude.txt'), home });
    const got = await window.run('curl -fsSL https://claude.ai/install.sh | bash', { timeoutMs: 300_000 });
    await window.close();
    claude = path.join(home, '.local', 'bin', 'claude');
    check(fs.existsSync(claude), got.output);
    return execFileSync(claude, ['--version'], { encoding: 'utf8', env: env() }).trim();
  });
  await report.point('Codex from npm', () => {
    const prefix = path.join(temp, 'codex');
    execFileSync('npm', ['install', '-g', '--prefix', prefix, '@openai/codex'], { stdio: 'pipe' });
    codex = path.join(prefix, 'bin', 'codex');
    return execFileSync(codex, ['--version'], { encoding: 'utf8', env: env({ PATH: process.env.PATH }) }).trim();
  });

  await report.point('A Keychain this check may write to', () => {
    // Notes which entry is asked for, and passes the question on to the real program.
    fs.mkdirSync(shim, { recursive: true });
    fs.writeFileSync(path.join(shim, 'security'), `#!/bin/bash
name=""; prev=""
for a in "$@"; do [ "$prev" = "-s" ] && name=$a; prev=$a; done
[ -n "$name" ] && printf '%s\\n' "$name" >> '${asked}'
exec /usr/bin/security "$@"
`, { mode: 0o755 });
    const first = security('add-generic-password', '-U', '-a', user, '-s', 'dusk-mac-check', '-w', 'made-up');
    if (first.status === 0) return `the login keychain: ${security('default-keychain').stdout.trim()}`;
    const file = path.join(home, 'Library', 'Keychains', 'dusk-check.keychain-db');
    for (const args of [
      ['create-keychain', '-p', 'made-up', file], ['unlock-keychain', '-p', 'made-up', file], ['set-keychain-settings', file],
      ['list-keychains', '-d', 'user', '-s', file], ['default-keychain', '-d', 'user', '-s', file],
      ['add-generic-password', '-U', '-a', user, '-s', 'dusk-mac-check', '-w', 'made-up'],
    ]) {
      const { status: code, stderr } = security(...args);
      check(code === 0, `security ${args[0]}: ${stderr.trim()}`);
    }
    return `a new one, since the login keychain answered: ${first.stderr.trim()}`;
  });

  const needs = ["Claude Code from its maker's installer", 'A Keychain this check may write to'];
  const forget = () => {
    for (const { entry } of cases) while (security('delete-generic-password', '-s', entry).status === 0);
  };
  const remember = (entry, plan) => {
    const { status: code, stderr } = security('add-generic-password', '-U', '-a', user, '-s', entry, '-w', madeUp(plan));
    check(code === 0, stderr);
  };
  await report.point('Which entry Claude Code asks the Keychain for', () => {
    for (const folder of Object.values(folders)) fs.mkdirSync(folder, { recursive: true });
    forget();
    return finds();
  }, { needs });
  await report.point('A sign-in made without the variable is found only without it', () => {
    forget();
    remember(SERVICE, 'pro');
    return finds('pro');
  }, { needs });
  await report.point('With an entry under every name, each one reads its own', () => {
    forget();
    const plans = ['pro', 'max', 'enterprise', 'team'];
    for (const [index, { entry }] of cases.entries()) remember(entry, plans[index]);
    return finds(...plans);
  }, { needs });
  await report.point("With nothing in the Keychain, the folder's own file is read", () => {
    forget();
    fs.writeFileSync(path.join(folders.default, '.credentials.json'), madeUp('pro'), { mode: 0o600 });
    fs.writeFileSync(path.join(folders.other, '.credentials.json'), madeUp('team'), { mode: 0o600 });
    try {
      return finds('pro', 'pro', 'pro', 'team');
    } finally {
      for (const folder of Object.values(folders)) fs.rmSync(path.join(folder, '.credentials.json'));
    }
  }, { needs });
  await report.point('A program that launchd started reads the same Keychain', async () => {
    forget();
    remember(SERVICE, 'pro');
    const { output: text } = await fromLaunchd([claude, 'auth', 'status'], { temp, env: env() });
    check(/"subscriptionType": "pro"/.test(text), `It did not find the sign-in: ${text || 'no answer'}`);
    return 'It finds the sign-in too.';
  }, { needs });

  await report.point('Tidying finds the sign-in a person made in Terminal', async () => {
    const folder = buildApp({ repo, folder: path.join(home, 'dusk'), temp });
    forget();
    remember(SERVICE, 'pro');
    const t3 = path.join(home, 'made-up-t3');
    const seen = path.join(temp, 'tidying.json');
    const wrapper = path.join(temp, 'claude-status');
    // Stands where the server expects Claude Code. It asks the real one, with the environment it was given.
    fs.writeFileSync(wrapper, `#!/bin/bash
export HTTPS_PROXY=http://127.0.0.1:9 HTTP_PROXY=http://127.0.0.1:9 ALL_PROXY=http://127.0.0.1:9
{ printf 'CLAUDE_CONFIG_DIR=%s\\n' "\${CLAUDE_CONFIG_DIR-not set}"; '${claude}' auth status; } > '${seen}' 2>/dev/null
echo '{"structured_output":{}}'
`, { mode: 0o755 });
    fs.mkdirSync(t3, { recursive: true });
    fs.writeFileSync(path.join(t3, 'settings.json'), JSON.stringify({
      providerInstances: { claudeAgent: { driver: 'claudeAgent', enabled: true, config: { binaryPath: wrapper } } },
    }));
    const { runStructuredLlm } = await import(pathToFileURL(path.join(folder, 'server', 'dist', 'services', 'automation-llm.js')).href);
    const answer = await runStructuredLlm({ t3DataDir: t3 }, { provider: 'claudeAgent', model: 'made-up', effort: null }, 'made-up', { type: 'object' }, { safeParse: (data) => ({ success: true, data }) });
    const text = fs.existsSync(seen) ? fs.readFileSync(seen, 'utf8') : `It was not started: ${JSON.stringify(answer)}`;
    const said = `${text.split('\n')[0]}, ${/"loggedIn": \w+/.exec(text)?.[0] ?? 'no answer'}`.replaceAll(home, '~');
    check(/"subscriptionType": "pro"/.test(text), `${APP} starts Claude Code with ${said}. The person is signed in, and tidying is not.`);
    return said;
  }, { needs });

  // Codex. A made-up key, put away by Codex itself, shows where it keeps one.
  const codexHomes = { default: path.join(home, '.codex'), other: path.join(home, '.codex-work') };
  const codexRun = (args, extra, input) => {
    const { stdout, stderr, status: code } = spawnSync(codex, args, {
      env: env({ PATH: process.env.PATH, ...extra }), encoding: 'utf8', timeout: 60_000, input: input ?? '',
    });
    return `${stdout}${stderr}`.split('\n').filter((line) => line.trim() && !/^WARNING|Authentication is checked/.test(line)).join(' ').trim() || `ended with ${code}`;
  };
  const codexEntries = () => security('dump-keychain').stdout.split(/^keychain: /m).filter((item) => /"svce"<blob>="Codex Auth"/.test(item))
    .map((item) => /"acct"<blob>="(.*)"/.exec(item)?.[1]);
  const codexCases = { 'CODEX_HOME not set': {}, 'set to ~/.codex': { CODEX_HOME: codexHomes.default }, 'set to ~/.codex-work': { CODEX_HOME: codexHomes.other } };
  /** Asks Codex in each of these ways who is signed in. Fails unless it finds the keys that end like this. */
  const codexFinds = (...keys) => {
    const rows = Object.entries(codexCases).map(([name, extra]) => ({ name, said: codexRun(['login', 'status'], extra) }));
    const seen = rows.map(({ name, said }) => `${name}: ${said}`).join('\n');
    check(rows.every(({ said }, index) => (keys[index] ? said.endsWith(keys[index]) : said === 'Not logged in')), `${seen}\nExpected: ${keys.map((key) => key ?? 'nobody').join(', ')}`);
    return seen;
  };
  for (const store of ['', 'keyring']) {
    await report.point(`Codex, with ${store ? 'its sign-in in the Keychain' : 'its own default'}: ~/.codex named or not is the same`, () => {
      for (const folder of Object.values(codexHomes)) {
        fs.rmSync(folder, { recursive: true, force: true });
        fs.mkdirSync(folder, { recursive: true });
        if (store) fs.writeFileSync(path.join(folder, 'config.toml'), `cli_auth_credentials_store = "${store}"\n`);
      }
      codexRun(['login', '--with-api-key'], {}, 'made-up-key-without-0001');
      const lines = ['Signed in without CODEX_HOME:', codexFinds('0001', '0001', null)];
      codexRun(['login', '--with-api-key'], codexCases['set to ~/.codex-work'], 'made-up-key-other-0002');
      lines.push('Then signed in for ~/.codex-work:', codexFinds('0001', '0001', '0002'));
      const files = Object.values(codexHomes).filter((folder) => fs.existsSync(path.join(folder, 'auth.json'))).length;
      const entries = codexEntries().length;
      lines.push(`Kept in ${files} files and ${entries} entries of the Keychain.`);
      check(store ? files === 0 && entries === 2 : files === 2 && entries === 0, lines.join('\n'));
      return lines.join('\n').replaceAll(home, '~');
    }, { needs: ['Codex from npm', 'A Keychain this check may write to'] });
  }
  forget();
}
