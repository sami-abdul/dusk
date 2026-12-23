/**
 * Where Claude Code and Codex keep a sign-in on a Mac, and whether Dusk's tidying finds it. Every
 * sign-in here is made up, and the programs are started without a way to the network.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildDusk } from '../lib/dusk.mjs';
import { check } from '../lib/report.mjs';
import { sleep, Terminal } from '../lib/terminal.mjs';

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

  /** What a program that Dusk starts gets, and no way out to the network. */
  const env = (extra = {}) => ({
    HOME: home, USER: user, LANG: 'en_US.UTF-8', TMPDIR: process.env.TMPDIR,
    PATH: `${shim}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`,
    HTTPS_PROXY: 'http://127.0.0.1:9', HTTP_PROXY: 'http://127.0.0.1:9', ALL_PROXY: 'http://127.0.0.1:9',
    ...extra,
  });
  const status = (extra) => {
    fs.writeFileSync(asked, '');
    const { stdout, status: code } = spawnSync(claude, ['auth', 'status'], { env: env(extra), encoding: 'utf8', timeout: 60_000 });
    let answer = {};
    try {
      answer = JSON.parse(stdout.slice(stdout.indexOf('{')));
    } catch {
      answer = { loggedIn: `no answer, ended with ${code}` };
    }
    const names = [...new Set(fs.readFileSync(asked, 'utf8').split('\n').filter(Boolean))];
    return { read: answer.loggedIn === true ? answer.subscriptionType : `signed in: ${answer.loggedIn}`, asked: names };
  };
  const cases = {
    'CLAUDE_CONFIG_DIR not set': {},
    'set to ~/.claude': { CLAUDE_CONFIG_DIR: folders.default },
    'set to ~/.claude with a slash at the end': { CLAUDE_CONFIG_DIR: `${folders.default}/` },
    'set to ~/.claude-work': { CLAUDE_CONFIG_DIR: folders.other },
  };
  const table = () => Object.entries(cases).map(([name, extra]) => {
    const { read, asked: names } = status(extra);
    return { name, read, names };
  });
  const words = (rows) => rows.map(({ name, read, names }) => `${name}: ${read}${names.length > 0 ? `; asked the Keychain for ${names.join(', ')}` : ''}`).join('\n');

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
    fs.writeFileSync(asked, '');
    fs.writeFileSync(path.join(shim, 'security'), `#!/bin/bash
name=""; prev=""
for a in "$@"; do [ "$prev" = "-s" ] && name=$a; prev=$a; done
[ -n "$name" ] && printf '%s "%s"\\n' "$1" "$name" >> '${asked}'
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
  const names = {
    plain: SERVICE,
    default: `${SERVICE}-${short(folders.default)}`,
    slash: `${SERVICE}-${short(`${folders.default}/`)}`,
    other: `${SERVICE}-${short(folders.other)}`,
  };
  const forget = () => {
    for (const name of Object.values(names)) while (security('delete-generic-password', '-s', name).status === 0);
  };
  const remember = (name, plan) => {
    const { status: code, stderr } = security('add-generic-password', '-U', '-a', user, '-s', name, '-w', madeUp(plan));
    check(code === 0, stderr);
  };
  await report.point('Which entry Claude Code asks the Keychain for', () => {
    fs.mkdirSync(folders.default, { recursive: true });
    fs.mkdirSync(folders.other, { recursive: true });
    forget();
    const rows = table();
    return `${words(rows)}\nThe names this check expects: ${JSON.stringify(names)}`;
  }, { needs });
  await report.point('Signed in without the variable: who finds it', () => {
    forget();
    remember(names.plain, 'pro');
    return words(table());
  }, { needs });
  await report.point('An entry under every name: which one is read', () => {
    forget();
    remember(names.plain, 'pro');
    remember(names.default, 'max');
    remember(names.slash, 'enterprise');
    remember(names.other, 'team');
    return `plain=pro, ~/.claude=max, ~/.claude/=enterprise, ~/.claude-work=team\n${words(table())}`;
  }, { needs });
  await report.point('A file in the folder, and nothing in the Keychain', () => {
    forget();
    fs.writeFileSync(path.join(folders.default, '.credentials.json'), madeUp('pro'), { mode: 0o600 });
    fs.writeFileSync(path.join(folders.other, '.credentials.json'), madeUp('team'), { mode: 0o600 });
    const rows = table();
    for (const folder of Object.values(folders)) fs.rmSync(path.join(folder, '.credentials.json'));
    return `~/.claude/.credentials.json=pro, ~/.claude-work/.credentials.json=team\n${words(rows)}`;
  }, { needs });
  await report.point('The same Keychain from a program launchd started', async () => {
    forget();
    remember(names.plain, 'pro');
    const label = 'dusk-mac-check-sign-in';
    const file = path.join(temp, `${label}.plist`);
    const answer = path.join(temp, `${label}.txt`);
    const entries = Object.entries(env()).map(([key, value]) => `<key>${key}</key><string>${value}</string>`).join('');
    fs.writeFileSync(file, `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array><string>${claude}</string><string>auth</string><string>status</string></array>
<key>EnvironmentVariables</key><dict>${entries}</dict>
<key>RunAtLoad</key><true/><key>StandardOutPath</key><string>${answer}</string></dict></plist>`);
    const domain = `gui/${process.getuid()}`;
    execFileSync('launchctl', ['bootstrap', domain, file]);
    for (let i = 0; i < 100 && !(fs.existsSync(answer) && fs.readFileSync(answer, 'utf8').includes('}')); i++) await sleep(200);
    spawnSync('launchctl', ['bootout', `${domain}/${label}`]);
    const text = fs.existsSync(answer) ? fs.readFileSync(answer, 'utf8') : '';
    check(/"subscriptionType": "pro"/.test(text), `It did not find the sign-in: ${text || 'no answer'}`);
    return 'It finds the sign-in too.';
  }, { needs });

  await report.point('Tidying finds the sign-in a person made in Terminal', async () => {
    const folder = buildDusk({ repo, folder: path.join(home, 'dusk'), temp });
    forget();
    remember(names.plain, 'pro');
    const t3 = path.join(home, 'made-up-t3');
    const seen = path.join(temp, 'tidying.json');
    const wrapper = path.join(temp, 'claude-status');
    // Stands where Dusk expects Claude Code. It asks the real one, with the environment Dusk gave it.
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
    const text = fs.existsSync(seen) ? fs.readFileSync(seen, 'utf8') : `Dusk did not start it: ${JSON.stringify(answer)}`;
    const said = `${text.split('\n')[0]}, ${/"loggedIn": \w+/.exec(text)?.[0] ?? 'no answer'}`.replaceAll(home, '~');
    check(/"subscriptionType": "pro"/.test(text), `Dusk starts Claude Code with ${said}. The person is signed in, and tidying is not.`);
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
  const codexEntries = () => security('dump-keychain').stdout.split(/^keychain: /m).filter((item) => /codex/i.test(item))
    .map((item) => ['svce', 'acct'].map((key) => new RegExp(`"${key}"<blob>="(.*)"`).exec(item)?.[1]).join(' / '));
  const codexCases = { 'CODEX_HOME not set': {}, 'set to ~/.codex': { CODEX_HOME: codexHomes.default }, 'set to ~/.codex-work': { CODEX_HOME: codexHomes.other } };
  const codexTable = () => Object.entries(codexCases).map(([name, extra]) => `${name}: ${codexRun(['login', 'status'], extra)}`).join('\n');
  for (const store of ['', 'keyring']) {
    await report.point(`Codex, with ${store ? 'its sign-in in the Keychain' : 'its own default'}: which one is read`, () => {
      const lines = [];
      for (const folder of Object.values(codexHomes)) {
        fs.rmSync(folder, { recursive: true, force: true });
        fs.mkdirSync(folder, { recursive: true });
        if (store) fs.writeFileSync(path.join(folder, 'config.toml'), `cli_auth_credentials_store = "${store}"\n`);
      }
      lines.push(`Kept without CODEX_HOME: ${codexRun(['login', '--with-api-key'], {}, 'made-up-key-without-0001')}`, codexTable());
      lines.push(`Kept in ~/.codex-work: ${codexRun(['login', '--with-api-key'], codexCases['set to ~/.codex-work'], 'made-up-key-other-0002')}`, codexTable());
      lines.push(`Files: ${Object.values(codexHomes).map((folder) => fs.readdirSync(folder).filter((name) => /auth/.test(name)).join(',') || 'none').join(' and ')}. In the Keychain: ${codexEntries().join('; ') || 'none'}`);
      return lines.join('\n').replaceAll(home, '~');
    }, { needs: ['Codex from npm', 'A Keychain this check may write to'] });
  }
  forget();
}
