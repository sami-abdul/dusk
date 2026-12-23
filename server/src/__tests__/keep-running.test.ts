import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../scripts/keep-running.sh');

const cleanup: string[] = [];
afterEach(() => {
  for (const dir of cleanup.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/**
 * A scratch checkout and HOME, with fake `systemctl` and `launchctl` that only log their arguments,
 * so no real service manager is ever reached.
 */
function scratch(built = true) {
  // The real path, since macOS names its temp folder through a link and the script follows links.
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'keep-running-')));
  cleanup.push(dir);
  const checkout = path.join(dir, 'check out');
  mkdirSync(path.join(checkout, 'scripts'), { recursive: true });
  copyFileSync(SCRIPT, path.join(checkout, 'scripts', 'keep-running.sh'));
  if (built) {
    mkdirSync(path.join(checkout, 'server', 'dist'), { recursive: true });
    writeFileSync(path.join(checkout, 'server', 'dist', 'start.js'), '');
  }
  const home = path.join(dir, 'home');
  mkdirSync(home);
  const bin = path.join(dir, 'bin');
  mkdirSync(bin);
  const log = path.join(dir, 'calls.log');
  const systemctl = path.join(bin, 'systemctl');
  writeFileSync(systemctl, `#!/bin/sh\necho "systemctl $*" >> '${log}'\nexit 0\n`);
  chmodSync(systemctl, 0o755);
  // A fake launchd with one label. The file \`loaded\` holds the plist the label was loaded from, and
  // \`print\` reports it as the real one does; with no such file it answers that no job is loaded.
  const loaded = path.join(dir, 'loaded');
  const bootoutFails = path.join(dir, 'bootout-fails');
  const printFails = path.join(dir, 'print-fails');
  const padding = path.join(dir, 'padding');
  writeFileSync(padding, '\t\tSOME_ENVIRONMENT_VARIABLE => a value long enough to fill the pipe\n'.repeat(3000) + '}\n');
  const launchctl = path.join(bin, 'launchctl');
  writeFileSync(
    launchctl,
    [
      '#!/bin/sh',
      `echo "launchctl $*" >> '${log}'`,
      'case "$1" in',
      // The real answer runs to several KB after the path line, so this one pads to about 200 KB.
      `  print) [ -e '${printFails}' ] && exit 5; [ -e '${loaded}' ] || exit 113; printf 'gui/501/x = {\\n\\tactive count = 1\\n\\tpath = %s\\n\\tstate = running\\n' "$(cat '${loaded}')"; cat '${padding}'; exit 0 ;;`,
      `  bootout) [ -e '${bootoutFails}' ] && { echo 'Boot-out failed: 5: Input/output error' >&2; exit 5; }; rm -f '${loaded}'; exit 0 ;;`,
      `  bootstrap) printf '%s' "$3" > '${loaded}'; exit 0 ;;`,
      'esac',
      'exit 0',
      '',
    ].join('\n'),
  );
  chmodSync(launchctl, 0o755);
  const run = (os: 'Linux' | 'Darwin', ...args: string[]) => runIn(home, os, ...args);
  const runIn = (homeDir: string, os: 'Linux' | 'Darwin', ...args: string[]) => {
    try {
      const out = execFileSync('bash', [path.join(checkout, 'scripts', 'keep-running.sh'), ...args], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          HOME: homeDir,
          PATH: [path.dirname(process.execPath), bin, '/usr/bin', '/bin'].join(':'),
          KEEP_RUNNING_OS: os,
          KEEP_RUNNING_SYSTEMCTL: path.join(bin, 'systemctl'),
          KEEP_RUNNING_LAUNCHCTL: path.join(bin, 'launchctl'),
        },
      });
      return { code: 0, out };
    } catch (err) {
      const e = err as { status: number; stdout: string; stderr: string };
      return { code: e.status, out: e.stdout + e.stderr };
    }
  };
  const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []);
  return { checkout, home, run, runIn, calls, loaded, bootoutFails, printFails };
}

describe('Keeping Dusk running', () => {
  it('installs, reports and removes a systemd user unit on Linux', () => {
    const s = scratch();
    const installed = s.run('Linux', 'install');
    expect(installed.code).toBe(0);
    const unit = path.join(s.home, '.config', 'systemd', 'user', 'command-inbox.service');
    const body = readFileSync(unit, 'utf8');
    expect(body).toContain('Written by scripts/keep-running.sh');
    expect(body).toContain(`ExecStart="${process.execPath}" "${path.join(s.checkout, 'server', 'dist', 'start.js')}"`);
    expect(body).toContain(`WorkingDirectory=${s.checkout}\n`);
    expect(body).toContain('Restart=always');
    expect(body).toContain('WantedBy=default.target');
    expect(s.calls()).toEqual([
      'systemctl --user daemon-reload',
      'systemctl --user enable command-inbox.service',
      'systemctl --user restart command-inbox.service',
    ]);
    // Without the built brand file the script names the app plainly.
    expect(installed.out).toContain('The app now runs as the systemd user service command-inbox');
    expect(installed.out).toContain('loginctl enable-linger');

    s.run('Linux', 'status');
    expect(s.calls().at(-1)).toBe('systemctl --user --no-pager status command-inbox.service');

    expect(s.run('Linux', 'uninstall').code).toBe(0);
    expect(existsSync(unit)).toBe(false);
    expect(s.calls().slice(-2)).toEqual(['systemctl --user disable --now command-inbox.service', 'systemctl --user daemon-reload']);
  });

  it('installs and removes a launchd agent on macOS', () => {
    const s = scratch();
    expect(s.run('Darwin', 'install', '--name', 'dusk-test').code).toBe(0);
    const plist = path.join(s.home, 'Library', 'LaunchAgents', 'dusk-test.plist');
    const body = readFileSync(plist, 'utf8');
    // An XML comment may not hold `--`, or launchd cannot read the file.
    for (const comment of body.match(/<!--[\s\S]*?-->/g) ?? []) expect(comment.slice(4, -3)).not.toContain('--');
    expect(body).toContain('<key>RunAtLoad</key>\n  <true/>');
    expect(body).toContain('<key>KeepAlive</key>\n  <true/>');
    expect(body).toContain(`<string>${path.join(s.checkout, 'server', 'dist', 'start.js')}</string>`);
    expect(s.calls().at(-1)).toMatch(/^launchctl bootstrap gui\/\d+ .*dusk-test\.plist$/);
    expect(s.run('Darwin', 'uninstall', '--name', 'dusk-test').code).toBe(0);
    expect(existsSync(plist)).toBe(false);
  });

  it('never stops a launchd job it did not load, even when its own plist does not exist', () => {
    const s = scratch();
    const plist = path.join(s.home, 'Library', 'LaunchAgents', 'command-inbox.plist');
    // Someone else's job holds the label, loaded from a plist somewhere else.
    writeFileSync(s.loaded, '/Library/LaunchAgents/someone-else.plist');
    const installed = s.run('Darwin', 'install');
    expect(installed.code).toBe(1);
    expect(installed.out).toContain('/Library/LaunchAgents/someone-else.plist');
    expect(installed.out).toContain('was not set up by this script');
    expect(existsSync(plist)).toBe(false);
    const removed = s.run('Darwin', 'uninstall');
    expect(removed.out).toContain('/Library/LaunchAgents/someone-else.plist');
    expect(s.calls().filter((c) => !c.startsWith('launchctl print'))).toEqual([]);
    expect(readFileSync(s.loaded, 'utf8')).toBe('/Library/LaunchAgents/someone-else.plist');
  });

  it('leaves a job alone when its own plist is there but the label was loaded from another', () => {
    const s = scratch();
    expect(s.run('Darwin', 'install').code).toBe(0);
    writeFileSync(s.loaded, '/elsewhere/command-inbox.plist');
    for (const action of ['install', 'uninstall']) {
      const result = s.run('Darwin', action);
      expect(result.code, action).toBe(1);
      expect(result.out, action).toContain('/elsewhere/command-inbox.plist');
    }
    expect(s.calls().filter((c) => c.startsWith('launchctl bootout'))).toEqual([]);
    expect(existsSync(path.join(s.home, 'Library', 'LaunchAgents', 'command-inbox.plist'))).toBe(true);
  });

  it('says so when launchd will not stop the job, and keeps the plist', () => {
    const s = scratch();
    expect(s.run('Darwin', 'install').code).toBe(0);
    const plist = path.join(s.home, 'Library', 'LaunchAgents', 'command-inbox.plist');
    writeFileSync(s.bootoutFails, '');
    const removed = s.run('Darwin', 'uninstall');
    expect(removed.code).toBe(1);
    expect(removed.out).not.toContain('Removed the');
    expect(removed.out).toContain('could not stop');
    expect(existsSync(plist)).toBe(true);
    const reinstalled = s.run('Darwin', 'install');
    expect(reinstalled.code).toBe(1);
    expect(reinstalled.out).toContain('could not stop');
  });

  it('still owns its job when launchd says so at length, with $HOME spelled another way', () => {
    const s = scratch();
    for (let i = 0; i < 2; i++) {
      expect(s.run('Darwin', 'install').code).toBe(0);
      expect(s.runIn(`${s.home}/`, 'Darwin', 'install').code).toBe(0);
    }
    expect(s.runIn(`${s.home}/`, 'Darwin', 'uninstall').code).toBe(0);
    expect(existsSync(s.loaded)).toBe(false);
  });

  it('stops its own job after its plist was deleted by hand', () => {
    const s = scratch();
    expect(s.run('Darwin', 'install').code).toBe(0);
    const plist = path.join(s.home, 'Library', 'LaunchAgents', 'command-inbox.plist');
    rmSync(plist);
    expect(s.run('Darwin', 'install').code).toBe(0);
    rmSync(plist);
    const removed = s.run('Darwin', 'uninstall');
    expect(removed.code).toBe(0);
    expect(removed.out).toContain('Removed the command-inbox service');
    expect(existsSync(s.loaded)).toBe(false);
  });

  it('changes nothing when launchctl cannot say whether the job is loaded', () => {
    const s = scratch();
    expect(s.run('Darwin', 'install').code).toBe(0);
    const plist = path.join(s.home, 'Library', 'LaunchAgents', 'command-inbox.plist');
    writeFileSync(s.printFails, '');
    for (const action of ['install', 'uninstall']) {
      const result = s.run('Darwin', action);
      expect(result.code, action).toBe(1);
      expect(result.out, action).toContain('could not say whether');
    }
    expect(existsSync(plist)).toBe(true);
    expect(s.calls().filter((c) => c.startsWith('launchctl bootout'))).toEqual([]);
  });

  it('names the app from the built brand file, and keeps systemd from expanding $ and % in paths', () => {
    const s = scratch();
    const brand = path.join(s.checkout, 'packages', 'shared', 'dist', 'brand.js');
    mkdirSync(path.dirname(brand), { recursive: true });
    writeFileSync(brand, "export const BRAND = { name: 'Lantern' };\n");
    const installed = s.run('Linux', 'install');
    expect(installed.out).toContain('Lantern now runs as the systemd user service');
    const body = readFileSync(path.join(s.home, '.config', 'systemd', 'user', 'command-inbox.service'), 'utf8');
    expect(body).toContain('Description=Lantern for T3 Code (command-inbox)');
    expect(body).toMatch(/^Environment="PATH=[^$\n]*"$/m);
  });

  it('never replaces a service file it did not write', () => {
    const s = scratch();
    const unit = path.join(s.home, '.config', 'systemd', 'user', 'command-inbox.service');
    mkdirSync(path.dirname(unit), { recursive: true });
    writeFileSync(unit, '[Service]\nExecStart=/somewhere/else\n');
    for (const action of ['install', 'uninstall']) {
      const result = s.run('Linux', action);
      expect(result.code).toBe(1);
      expect(result.out).toContain('was not written by this script');
    }
    expect(readFileSync(unit, 'utf8')).toBe('[Service]\nExecStart=/somewhere/else\n');
    expect(s.calls()).toEqual([]);
  });

  it('asks for a build first, and refuses a name that is not plain', () => {
    const s = scratch(false);
    const result = s.run('Linux', 'install');
    expect(result.code).toBe(1);
    expect(result.out).toContain('Run pnpm install and pnpm build');
    expect(s.run('Linux', 'install', '--name', '../evil').code).toBe(2);
    expect(s.run('Linux', 'install', '--name', '-evil').code).toBe(2);
    expect(s.calls()).toEqual([]);
  });
});
