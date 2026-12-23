/**
 * The tools Dusk finds by itself on a Mac: the GitHub CLI, and the tool lists of the agent apps, each
 * written by the real program. Nothing here is signed in to, and no tool is ever called.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { goToStep, installBrowsers, openPage } from '../lib/browsers.mjs';
import { api, BASE, buildDusk, INSTALL, job, listener, UNINSTALL, waitFor } from '../lib/dusk.mjs';
import { fromLaunchd } from '../lib/launchd.mjs';
import { BREW, BREW_PROFILE, installNodeFromItsSite } from '../lib/node.mjs';
import { check } from '../lib/report.mjs';
import { lookAtScreen } from '../lib/screen.mjs';
import { sleep, Terminal } from '../lib/terminal.mjs';

export const title = 'The tools Dusk finds on a Mac';

export default async function run(report, { repo, out, home, temp }) {
  const folder = path.join(home, 'dusk');
  const support = path.join(home, 'Library', 'Application Support');
  const zprofile = path.join(home, '.zprofile');
  let windows = 0;
  const openWindow = async (name) => {
    windows += 1;
    const terminal = await Terminal.open({ log: path.join(out, `terminal-${windows}-${name}.txt`), home });
    await terminal.run(`cd ${JSON.stringify(folder)}`);
    return terminal;
  };
  const said = ({ status, output }) => `${output}\nended with ${status}`;
  const tidy = (text) => text.replaceAll(home, '~');
  /** What the check in setup finds, as Dusk's own page shows it. */
  const found = async () => {
    const { lastCheck } = await api('/api/connectors/machine-check', { method: 'POST', body: { consent: true }, seconds: 60 });
    return [
      ...lastCheck.sources.map((source) => `${source.label}: ${source.state}. ${source.summary}`),
      `tools: ${lastCheck.mcpServers.map((one) => `${one.name}${one.serviceId ? ` = ${one.serviceId}` : ''} (${one.usedBy.join(', ')})`).join('; ') || 'none'}`,
    ].join('\n');
  };

  await report.point('A built copy of Dusk', async () => {
    await installNodeFromItsSite(temp);
    const left = listener();
    if (left) process.kill(left, 'SIGKILL');
    buildDusk({ repo, folder, temp });
    fs.rmSync(path.join(folder, 'data'), { recursive: true, force: true });
  });

  await report.point('The GitHub CLI from Homebrew, and a new window with Homebrew in it', async () => {
    fs.writeFileSync(zprofile, `${BREW_PROFILE}\n`);
    const window = await openWindow('gh');
    const { output } = await window.run('command -v gh; gh --version; gh auth status');
    await window.close();
    check(output.includes(`${BREW}/bin/gh`), output);
    return output;
  });
  await report.point('Dusk as a service on a Mac where nobody signed in to anything', async () => {
    const window = await openWindow('service');
    const installed = await window.run(INSTALL, { timeoutMs: 90_000 });
    check(installed.status === 0 && (await waitFor(true, { seconds: 60 })) !== null, said(installed));
    await window.close();
    const answer = await found();
    check(/GitHub CLI: none/.test(answer), answer);
    return answer;
  }, { needs: ['A built copy of Dusk', 'The GitHub CLI from Homebrew, and a new window with Homebrew in it'] });

  await report.point('Tools added with Claude Code and with Codex', async () => {
    const window = await openWindow('agents');
    const lines = [];
    for (const command of [
      'curl -fsSL https://claude.ai/install.sh | bash',
      `npm install -g --prefix ~/.local @openai/codex`,
      '~/.local/bin/claude mcp add --scope user --transport http linear https://mcp.linear.app/mcp',
      '~/.local/bin/claude mcp add --scope user github -- npx -y @modelcontextprotocol/server-github',
      '~/.local/bin/codex mcp add notion -- npx -y @notionhq/notion-mcp-server',
    ]) {
      const done = await window.run(command, { timeoutMs: 300_000 });
      check(done.status === 0, `$ ${command}\n${said(done)}`);
      lines.push(`$ ${command}\n${done.output.split('\n').slice(-2).join('\n')}`);
    }
    await window.close();
    return tidy(lines.join('\n'));
  });

  await report.point('The Claude and Cursor apps, opened once', async () => {
    const { status, stdout, stderr } = spawnSync(`${BREW}/bin/brew`, ['install', '--cask', 'claude', 'cursor'], {
      encoding: 'utf8', timeout: 900_000, env: { ...process.env, HOMEBREW_NO_AUTO_UPDATE: '1', HOMEBREW_NO_ANALYTICS: '1' },
    });
    check(status === 0, `${stdout}${stderr}`.trim().split('\n').slice(-15).join('\n'));
    for (const app of ['Claude', 'Cursor']) execFileSync('open', [`/Applications/${app}.app`]);
    await sleep(25_000);
    lookAtScreen(path.join(out, 'apps-opened.png'), { temp, secret: true });
    for (const app of ['Claude', 'Cursor']) spawnSync('osascript', ['-e', `tell application "${app}" to quit`], { timeout: 20_000 });
    await sleep(3000);
    const files = (dir) => {
      const { stdout: list } = spawnSync('/usr/bin/find', [dir, '-maxdepth', '2', '(', '-iname', '*mcp*', '-o', '-iname', '*config*', '-o', '-iname', '*extension*', ')'], { encoding: 'utf8' });
      return tidy(list.trim().split('\n').sort().join(', ')) || 'none';
    };
    return [`Claude: ${files(path.join(support, 'Claude'))}`, `Cursor: ${files(path.join(support, 'Cursor'))}`, `~/.cursor: ${files(path.join(home, '.cursor'))}`].join('\n');
  });
  await report.point('Tools added in the settings of both apps', () => {
    // As their guides have it: "Edit Config" in Claude, and ~/.cursor/mcp.json for Cursor.
    const add = (file, name, server) => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const now = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
      now.mcpServers = { ...now.mcpServers, [name]: server };
      fs.writeFileSync(file, JSON.stringify(now, null, 2));
    };
    add(path.join(support, 'Claude', 'claude_desktop_config.json'), 'slack', { command: 'npx', args: ['-y', '@modelcontextprotocol/server-slack'] });
    add(path.join(home, '.cursor', 'mcp.json'), 'linear', { url: 'https://mcp.linear.app/sse' });
  });

  let service;
  await report.point('What Dusk finds as a service', async () => {
    service = await found();
    for (const [app, name] of [['Claude Code', 'linear'], ['Claude Code', 'github'], ['Codex', 'notion'], ['Cursor', 'linear'], ['Claude Desktop', 'slack']]) {
      check(new RegExp(`${name}[^;]*\\([^)]*${app}`).test(service), `It does not find ${name} of ${app}.\n${service}`);
    }
    return service;
  }, { needs: ['Dusk as a service on a Mac where nobody signed in to anything', 'Tools added with Claude Code and with Codex', 'Tools added in the settings of both apps'] });

  await report.point('The step about tools in setup', async () => {
    const browser = await installBrowsers(temp).chrome.launch();
    try {
      const { page } = await openPage(browser);
      await goToStep(page, BASE, '[data-onb-service]');
      await page.locator('[data-onb-run-check]').first().click({ timeout: 5000 }).catch(() => {});
      await page.waitForTimeout(4000);
      await page.screenshot({ path: path.join(out, 'step-tools.png'), fullPage: true });
      return (await page.locator('[data-onboarding]').innerText()).replace(/\n{2,}/g, '\n');
    } finally {
      await browser.close();
    }
  }, { needs: 'What Dusk finds as a service' });

  await report.point('A GitHub sign-in in the Keychain is read in the background too', async () => {
    // Made up, and kept the way `gh auth login` keeps one on a Mac. There is no way to the network.
    const token = 'made-up-token-for-the-mac-check';
    execFileSync('/usr/bin/security', ['add-generic-password', '-U', '-s', 'gh:github.com', '-a', 'dana-reyes', '-w', token]);
    const hosts = path.join(home, '.config', 'gh', 'hosts.yml');
    fs.mkdirSync(path.dirname(hosts), { recursive: true });
    fs.writeFileSync(hosts, 'github.com:\n    users:\n        dana-reyes:\n    git_protocol: https\n    user: dana-reyes\n', { mode: 0o600 });
    const env = { HOME: home, PATH: `${BREW}/bin:/usr/bin:/bin`, HTTPS_PROXY: 'http://127.0.0.1:9' };
    const { status, output } = await fromLaunchd([`${BREW}/bin/gh`, 'auth', 'status', '--hostname', 'github.com'], { temp, env });
    fs.rmSync(hosts);
    spawnSync('/usr/bin/security', ['delete-generic-password', '-s', 'gh:github.com']);
    check(/dana-reyes \(keyring\)/.test(output), `ended with ${status}\n${output}`);
    return output;
  }, { needs: 'The GitHub CLI from Homebrew, and a new window with Homebrew in it' });

  await report.point('Homebrew came after the service: is the GitHub CLI found', async () => {
    fs.rmSync(zprofile);
    const window = await openWindow('before-homebrew');
    // A Mac on which nothing puts Homebrew's folder on the PATH yet.
    await window.run(`export PATH="$(print -r -- $PATH | tr ':' '\\n' | grep -v homebrew | paste -sd: -)"`);
    const program = (await window.run('command -v gh')).output;
    const installed = await window.run(INSTALL, { timeoutMs: 90_000 });
    check(installed.status === 0 && (await waitFor(true, { seconds: 60 })) !== null, said(installed));
    await window.close();
    const answer = await found();
    check(!/GitHub CLI: unavailable/.test(answer), `Homebrew has it in ${BREW}/bin/gh, and Dusk says:\n${answer}`);
    return `In that window gh is ${program || 'not found'}.\n${answer}`;
  }, { needs: 'Dusk as a service on a Mac where nobody signed in to anything' });

  await report.point('The Tailscale app answers a program without a window', async () => {
    const { status, stdout, stderr } = spawnSync(`${BREW}/bin/brew`, ['install', '--cask', 'tailscale-app'], {
      encoding: 'utf8', timeout: 600_000, env: { ...process.env, HOMEBREW_NO_AUTO_UPDATE: '1', HOMEBREW_NO_ANALYTICS: '1' },
    });
    const app = '/Applications/Tailscale.app/Contents/MacOS/Tailscale';
    check(fs.existsSync(app), `ended with ${status}\n${`${stdout}${stderr}`.trim().split('\n').slice(-10).join('\n')}`);
    const answer = await fromLaunchd([app, 'status', '--json'], { temp, env: { HOME: home, PATH: '/usr/bin:/bin' }, seconds: 20 });
    const other = ['/usr/local/bin/tailscale', `${BREW}/bin/tailscale`].filter((file) => fs.existsSync(file));
    return `ended with ${answer.status}: ${answer.output.slice(0, 400)}\nA tailscale command: ${other.join(', ') || 'none'}`;
  });

  if (job()) {
    const window = await openWindow('end');
    await window.run(UNINSTALL, { timeoutMs: 90_000 });
    await window.close();
  }
}
