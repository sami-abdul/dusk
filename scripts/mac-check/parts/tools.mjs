/**
 * The tools Dusk finds by itself on a Mac: the GitHub CLI, and the tool lists of the agent apps, each
 * written by the real program. Nothing here is signed in to, and no tool is ever called.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { APP } from '../../lib/product.mjs';
import { api, BASE, buildApp, INSTALL, job, UNINSTALL, waitFor } from '../lib/app.mjs';
import { goToStep, installBrowsers, openPage } from '../lib/browsers.mjs';
import { said, takeAway } from '../lib/commands.mjs';
import { fromLaunchd } from '../lib/launchd.mjs';
import { installApp, openApp } from '../lib/mac-apps.mjs';
import { BREW, BREW_PROFILE, installNodeFromItsSite } from '../lib/node.mjs';
import { installWith } from '../lib/outside.mjs';
import { check, Skip } from '../lib/report.mjs';
import { tryToLook } from '../lib/screen.mjs';
import { sleep, Terminal } from '../lib/terminal.mjs';

export const title = `The tools ${APP} finds on a Mac`;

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
  const tidy = (text) => text.replaceAll(home, '~');
  /** What the scan in setup finds, as its page gets it: the places it looked at, and the apps that use each tool. */
  const found = async () => {
    const { services, lastCheck } = await api('/api/connectors/machine-check', { method: 'POST', body: { consent: true }, seconds: 60 });
    const used = services.filter((one) => one.usedBy.length > 0);
    return {
      uses: (app, tool) => used.some((one) => one.id === tool && one.usedBy.includes(app)),
      gh: lastCheck.sources.find((one) => one.source === 'gh_cli').summary,
      text: [
        ...lastCheck.sources.map((source) => `${source.label}: ${source.state}. ${source.summary}`),
        ...used.map((one) => `${one.name} is used by ${one.usedBy.join(', ')}`),
      ].join('\n'),
    };
  };

  await report.point(`A built copy of ${APP}`, async () => {
    await installNodeFromItsSite(temp);
    await takeAway(home);
    buildApp({ repo, folder, temp });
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
  await report.point(`${APP} as a service on a Mac where nobody signed in to anything`, async () => {
    const window = await openWindow('service');
    const installed = await window.run(INSTALL, { timeoutMs: 90_000 });
    check(installed.status === 0 && (await waitFor(true, { seconds: 60 })) !== null, said(installed));
    await window.close();
    const { gh, text } = await found();
    check(gh === 'Not signed in', text);
    return text;
  }, { needs: [`A built copy of ${APP}`, 'The GitHub CLI from Homebrew, and a new window with Homebrew in it'] });

  await report.point('Tools added with Claude Code and with Codex', async () => {
    const window = await openWindow('agents');
    const lines = [];
    const show = (command, { output }) => lines.push(`$ ${command}\n${output.split('\n').slice(-2).join('\n')}`);
    for (const command of ['curl -fsSL https://claude.ai/install.sh | bash', 'npm install -g --prefix ~/.local @openai/codex']) {
      show(command, await installWith(window, command, { timeoutMs: 300_000 }));
    }
    for (const command of [
      '~/.local/bin/claude mcp add --scope user --transport http linear https://mcp.linear.app/mcp',
      '~/.local/bin/claude mcp add --scope user github -- npx -y @modelcontextprotocol/server-github',
      '~/.local/bin/codex mcp add plane -- npx -y @makeplane/plane-mcp-server',
    ]) {
      const done = await window.run(command, { timeoutMs: 300_000 });
      check(done.status === 0, `$ ${command}\n${said(done)}`);
      show(command, done);
    }
    await window.close();
    return tidy(lines.join('\n'));
  });

  // Grok Build is the app that was called Cursor. It says itself where it keeps its settings.
  let grok = '.cursor';
  await report.point('The Claude and Grok Build apps, opened once', async () => {
    const apps = [['claude', 'Claude'], ['grok-build-app', 'Grok Build']];
    for (const [cask, app] of apps) {
      installApp(cask, `/Applications/${app}.app`);
      openApp(`/Applications/${app}.app`);
    }
    await sleep(25_000);
    const { missing } = tryToLook(path.join(out, 'apps-opened.jpg'), { temp, secret: true });
    for (const [, app] of apps) spawnSync('osascript', ['-e', `tell application "${app}" to quit`], { timeout: 20_000 });
    await sleep(3000);
    const { nameLong, dataFolderName } = JSON.parse(fs.readFileSync('/Applications/Grok Build.app/Contents/Resources/app/product.json', 'utf8'));
    const files = (dir) => {
      const { stdout: list } = spawnSync('/usr/bin/find', [dir, '-maxdepth', '2', '(', '-iname', '*mcp*', '-o', '-iname', '*config*', '-o', '-iname', '*extension*', ')'], { encoding: 'utf8' });
      return tidy(list.trim().split('\n').sort().join(', ')) || 'none';
    };
    grok = dataFolderName;
    return `Claude: ${files(path.join(support, 'Claude'))}\n${nameLong}: ${files(path.join(support, nameLong))}\n~/${grok}: ${files(path.join(home, grok))}${missing}`;
  });
  await report.point('Tools added in the settings of both apps', () => {
    // As their guides have it: "Edit Config" in Claude, and mcp.json in the settings folder of Grok Build.
    const add = (file, name, server) => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const now = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
      now.mcpServers = { ...now.mcpServers, [name]: server };
      fs.writeFileSync(file, JSON.stringify(now, null, 2));
    };
    add(path.join(support, 'Claude', 'claude_desktop_config.json'), 'slack', { command: 'npx', args: ['-y', '@modelcontextprotocol/server-slack'] });
    add(path.join(home, grok, 'mcp.json'), 'linear', { url: 'https://mcp.linear.app/sse' });
  });

  await report.point(`What ${APP} finds as a service`, async () => {
    const { uses, text } = await found();
    const added = [['Claude Code', 'linear'], ['Claude Code', 'github'], ['Codex', 'plane'], ['Cursor', 'linear'], ['Claude Desktop', 'slack']];
    const missed = added.filter(([app, tool]) => !uses(app, tool));
    check(missed.length === 0, `It does not find ${missed.map(([app, tool]) => `${tool} of ${app}`).join(', ')}.\n${text}`);
    return text;
  }, { needs: [`${APP} as a service on a Mac where nobody signed in to anything`, 'Tools added with Claude Code and with Codex', 'Tools added in the settings of both apps'] });

  await report.point('The step about tools in setup', async () => {
    const browser = await installBrowsers(temp).chrome.launch();
    try {
      const { page } = await openPage(browser);
      await goToStep(page, BASE, '[data-onb-service]');
      await page.locator('[data-onb-run-check]').first().click({ timeout: 5000 }).catch(() => {});
      await page.waitForTimeout(4000);
      await page.screenshot({ quality: 80, path: path.join(out, 'step-tools.jpg'), fullPage: true });
      return (await page.locator('[data-onboarding]').innerText()).replace(/\n{2,}/g, '\n');
    } finally {
      await browser.close();
    }
  }, { needs: `What ${APP} finds as a service` });

  await report.point('A GitHub sign-in in the Keychain is read in the background too', async () => {
    // Made up, and kept the way `gh auth login` keeps one on a Mac: under the account, and as the one in
    // use under no name. There is no way to the network.
    const token = 'made-up-token-for-the-mac-check';
    for (const account of ['dana-reyes', '']) execFileSync('/usr/bin/security', ['add-generic-password', '-U', '-s', 'gh:github.com', '-a', account, '-w', token]);
    const settings = path.join(home, '.config', 'gh');
    fs.mkdirSync(settings, { recursive: true });
    fs.writeFileSync(path.join(settings, 'config.yml'), 'version: "1"\n', { mode: 0o600 });
    fs.writeFileSync(path.join(settings, 'hosts.yml'), 'github.com:\n    users:\n        dana-reyes:\n    git_protocol: https\n    user: dana-reyes\n', { mode: 0o600 });
    const env = { HOME: home, PATH: `${BREW}/bin:/usr/bin:/bin`, HTTPS_PROXY: 'http://127.0.0.1:9' };
    const { status, output } = await fromLaunchd([`${BREW}/bin/gh`, 'auth', 'status', '--hostname', 'github.com'], { temp, env });
    fs.rmSync(settings, { recursive: true });
    for (let i = 0; i < 2; i++) spawnSync('/usr/bin/security', ['delete-generic-password', '-s', 'gh:github.com']);
    check(/dana-reyes \(keyring\)/.test(output), `ended with ${status}\n${output}`);
    return output;
  }, { needs: 'The GitHub CLI from Homebrew, and a new window with Homebrew in it' });

  await report.point('Homebrew came after the service: is the GitHub CLI found', async () => {
    if (BREW === '/usr/local') throw new Skip("On an Intel Mac Homebrew's folder is on the PATH of every window, so nothing in it comes too late.");
    fs.rmSync(zprofile);
    const window = await openWindow('before-homebrew');
    // A Mac on which nothing puts Homebrew's folder on the PATH yet.
    await window.run(`export PATH="$(print -r -- $PATH | tr ':' '\\n' | grep -v homebrew | paste -sd: -)"`);
    const program = (await window.run('command -v gh')).output;
    const installed = await window.run(INSTALL, { timeoutMs: 90_000 });
    check(installed.status === 0 && (await waitFor(true, { seconds: 60 })) !== null, said(installed));
    await window.close();
    const { gh, text } = await found();
    check(gh === 'Not signed in', `Homebrew has it in ${BREW}/bin/gh, and ${APP} says:\n${text}`);
    return `In that window gh is ${program || 'not found'}.\n${text}`;
  }, { needs: `${APP} as a service on a Mac where nobody signed in to anything` });

  // Until somebody has opened the app and given it its rights, it never answers as a command, not even with
  // its version. So this shows that the server asks the command and not the window, and that it goes on.
  await report.point(`${APP} looks for machines while Tailscale's app is there and nobody has set it up`, async () => {
    installApp('tailscale-app', '/Applications/Tailscale.app');
    const from = Date.now();
    await api('/api/environments/scan-tailnet', { method: 'POST', body: {}, seconds: 60 });
    const seconds = (Date.now() - from) / 1000;
    // Run by Node.js, as the server runs it: a program that launchd starts itself is always the window.
    const asked = (extra) => fromLaunchd(['/usr/local/bin/node', '-e', `
      const { spawnSync } = require('node:child_process');
      const env = { ...process.env, ...${JSON.stringify(extra)} };
      const { status, signal, stdout, stderr } = spawnSync('/Applications/Tailscale.app/Contents/MacOS/Tailscale', ['status', '--json'], { encoding: 'utf8', timeout: 5000, env });
      console.log(\`ended with \${status ?? signal}: \${(stdout + stderr).trim().slice(0, 400)}\`);
    `], { temp, env: { HOME: home, PATH: '/usr/bin:/bin' } });
    const [command, plain] = [await asked({ TAILSCALE_BE_CLI: '1' }), await asked({})];
    const lines = `${APP} was done after ${seconds.toFixed(1)} s.\nAsked as ${APP} asks it, the app ${command.output}\nWithout the word to act as a command, it ${plain.output}`;
    check(seconds < 15 && !/GUI/.test(command.output) && /GUI/.test(plain.output), lines);
    return lines;
  }, { needs: `${APP} as a service on a Mac where nobody signed in to anything` });

  if (job()) await report.point('The service is taken away at the end', async () => {
    const window = await openWindow('end');
    const removed = await window.run(UNINSTALL, { timeoutMs: 90_000 });
    await window.close();
    check(removed.status === 0, said(removed));
  });
}
