import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BRAND } from '@dusk/shared';
import { afterEach, describe, expect, it } from 'vitest';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const { command } = await import(path.join(REPO, 'scripts/lib/product.mjs'));

const cleanup: string[] = [];
afterEach(() => {
  for (const dir of cleanup.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/**
 * A scratch checkout and HOME, with fake `systemctl` and `launchctl` that only log their arguments,
 * so no real service manager is ever reached.
 */
function scratch(built = true, waitSeconds = 30) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'keep-running-'));
  cleanup.push(dir);
  const checkout = path.join(dir, 'check out');
  for (const file of ['package.json', 'scripts/keep-running.sh', 'scripts/lib/run.sh', 'packages/shared/src/brand.ts']) {
    mkdirSync(path.dirname(path.join(checkout, file)), { recursive: true });
    copyFileSync(path.join(REPO, file), path.join(checkout, file));
  }
  if (built) {
    mkdirSync(path.join(checkout, 'server', 'dist'), { recursive: true });
    writeFileSync(path.join(checkout, 'server', 'dist', 'start.js'), '');
  }
  const home = path.join(dir, 'home');
  mkdirSync(home);
  // First on PATH once a test makes it, and with every character that a service file writes in its own way.
  const tools = path.join(dir, 'R&D "100%" \\ $x');
  const bin = path.join(dir, 'bin');
  mkdirSync(bin);
  const log = path.join(dir, 'calls.log');
  const systemctl = path.join(bin, 'systemctl');
  // With this file systemd stops nothing, and says of the service what stands in the file.
  const stays = path.join(dir, 'stays');
  writeFileSync(systemctl, [
    '#!/bin/sh',
    `echo "systemctl $*" >> '${log}'`,
    `[ -e '${stays}' ] || exit 0`,
    'case "$2" in',
    "  show-environment | disable | daemon-reload) echo 'Failed to connect to bus' >&2; exit 1 ;;",
    `  is-active) cat '${stays}' ;;`,
    'esac',
    '',
  ].join('\n'));
  chmodSync(systemctl, 0o755);
  // Without this folder systemd runs nothing for this account.
  const systemd = path.join(dir, 'systemd');
  mkdirSync(systemd);
  // A fake launchd with one label. The file \`loaded\` holds the plist the label was loaded from, and
  // \`print\` reports it as the real one does; with no such file it answers that no job is loaded.
  const loaded = path.join(dir, 'loaded');
  const bootoutFails = path.join(dir, 'bootout-fails');
  const printFails = path.join(dir, 'print-fails');
  // A bootout answers with this code, and lets go of the label only after the number of `print`
  // calls in `lingers`. A bootstrap answers "Input/output error" as often as `not-ready` says.
  const bootoutCode = path.join(dir, 'bootout-code');
  const lingers = path.join(dir, 'lingers');
  const notReady = path.join(dir, 'not-ready');
  // What launchd says the job does. Without it the job runs.
  const state = path.join(dir, 'state');
  // What `print` answers after the path line.
  const more = path.join(dir, 'more');
  writeFileSync(more, '}\n');
  const launchctl = path.join(bin, 'launchctl');
  writeFileSync(
    launchctl,
    [
      '#!/bin/sh',
      `echo "launchctl $*" >> '${log}'`,
      // Counts the number in a file down by one, and fails once it is used up or was never set.
      'left() { [ -s "$1" ] && n=$(cat "$1") && [ "$n" -gt 0 ] && echo $((n - 1)) > "$1"; }',
      `leaving='${path.join(dir, 'leaving')}'`,
      `[ -e "$leaving" ] && ! left '${lingers}' && rm -f '${loaded}' "$leaving"`,
      'case "$1" in',
      `  print) [ -e '${printFails}' ] && exit 5; [ -e '${loaded}' ] || exit 113; printf 'gui/501/x = {\\n\\tactive count = 1\\n\\tpath = %s\\n\\tstate = %s\\n' "$(cat '${loaded}')" "$(cat '${state}' 2>/dev/null || echo running)"; cat '${more}'; exit 0 ;;`,
      `  bootout) [ -e '${bootoutFails}' ] && { echo 'Boot-out failed: 5: Input/output error' >&2; exit 5; }; if [ -s '${lingers}' ]; then : > "$leaving"; else rm -f '${loaded}'; fi; exit "$(cat '${bootoutCode}' 2>/dev/null || echo 0)" ;;`,
      `  bootstrap) left '${notReady}' && { echo 'Bootstrap failed: 5: Input/output error' >&2; exit 5; }; printf '%s' "$3" > '${loaded}'; exit 0 ;;`,
      'esac',
      'exit 0',
      '',
    ].join('\n'),
  );
  chmodSync(launchctl, 0o755);
  const run = (os: 'Linux' | 'Darwin', ...args: string[]) => runIn(home, os, ...args);
  const runIn = (homeDir: string, os: 'Linux' | 'Darwin', ...args: string[]) => {
    try {
      const out = execFileSync('sh', [path.join(checkout, 'scripts', 'keep-running.sh'), ...args], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          HOME: homeDir,
          PATH: [...(existsSync(tools) ? [tools] : []), path.dirname(process.execPath), bin, '/usr/bin', '/bin'].join(':'),
          KEEP_RUNNING_OS: os,
          KEEP_RUNNING_SYSTEMCTL: path.join(bin, 'systemctl'),
          KEEP_RUNNING_LAUNCHCTL: path.join(bin, 'launchctl'),
          KEEP_RUNNING_SYSTEMD: systemd,
          KEEP_RUNNING_WAIT: String(waitSeconds),
        },
      });
      return { code: 0, out };
    } catch (err) {
      const e = err as { status: number; stdout: string; stderr: string };
      return { code: e.status, out: e.stdout + e.stderr };
    }
  };
  const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []);
  return { checkout, home, tools, run, runIn, calls, loaded, more, bootoutFails, printFails, bootoutCode, lingers, notReady, state, stays, systemd };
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
      'systemctl --user show-environment',
      'systemctl --user daemon-reload',
      'systemctl --user enable command-inbox.service',
      'systemctl --user restart command-inbox.service',
    ]);
    expect(installed.out).toContain(`${BRAND.name} runs now, and starts by itself whenever you log in.`);
    expect(installed.out).toContain('Service: systemd user service command-inbox');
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

  it.each([['Linux', '.config/systemd/user'], ['Darwin', 'Library/LaunchAgents']] as const)('stops until it is started again on %s', (os, folder) => {
    const s = scratch();
    const services = () => readdirSync(path.join(s.home, folder));
    expect(s.run(os, 'start')).toMatchObject({ code: 0, out: expect.stringContaining(`${BRAND.name} runs now, and starts by itself whenever you log in.`) });
    expect(services()).toHaveLength(1);
    expect(s.run(os, 'stop')).toEqual({
      code: 0,
      out: `${BRAND.name} is stopped, and stays off when you log in. Your inbox stays as it is. To start it again, run: sh "${realpathSync(s.checkout)}/scripts/keep-running.sh" start\n`,
    });
    // Without its file no login starts it.
    expect(services()).toEqual([]);
    expect(s.run(os, 'status').out).toBe(`No command-inbox service is installed, so ${BRAND.name} does not start by itself. ` +
      `To start it now and at every login, run: sh "${realpathSync(s.checkout)}/scripts/keep-running.sh" start\n`);
  });

  it('says on macOS when the Node.js the service starts with is gone', () => {
    const s = scratch();
    const status = () => s.run('Darwin', 'status', '--name', 'second-copy').out;
    expect(s.run('Darwin', 'install', '--name', 'second-copy').code).toBe(0);
    expect(status()).toContain('The second-copy service is loaded');
    const plist = path.join(s.home, 'Library', 'LaunchAgents', 'second-copy.plist');
    const body = readFileSync(plist, 'utf8').replace(process.execPath, '/gone/R&amp;D/node');
    writeFileSync(plist, body);
    const again = `the Node.js of the second-copy service is gone from /gone/R&D/node. Run: sh "${realpathSync(s.checkout)}/scripts/keep-running.sh" install --name second-copy`;
    // The process goes on without the file it was started from.
    expect(status()).toContain(` still runs, but it cannot start again: ${again}`);
    writeFileSync(s.state, 'spawn scheduled');
    expect(status()).toContain(` cannot start: ${again}`);
    // Without an answer from launchd nobody knows whether it runs.
    writeFileSync(s.printFails, '');
    const unknown = status();
    expect(unknown).toMatch(/could not say whether .* still runs \(exit 5\)/);
    expect(unknown).toContain(`, and it cannot start again: ${again}`);
    rmSync(s.printFails);
    // Only launchd knows the folder that a path without its start is in.
    writeFileSync(plist, body.replace('/gone/R&amp;D/node', 'tools/node'));
    expect(status()).toContain('The second-copy service is loaded');
    // In a file someone else wrote the program can be anything, and install would refuse it.
    writeFileSync(plist, body.replace('Written by scripts/keep-running.sh', 'Written by hand'));
    expect(status()).toContain('The second-copy service is loaded');
  });

  /** A scratch checkout whose service has a Node.js of its own, which does what `is` says. */
  function withNode(os: 'Linux' | 'Darwin') {
    const s = scratch();
    mkdirSync(s.tools);
    const node = path.join(s.tools, 'node');
    const is = (script: string) => writeFileSync(node, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    is(`exec '${process.execPath}' "$@"`);
    expect(s.run(os, 'install').code).toBe(0);
    return { ...s, node, is, again: `Run: sh "${realpathSync(s.checkout)}/scripts/keep-running.sh" install\n` };
  }

  it.each(['Linux', 'Darwin'] as const)('says on %s when the Node.js of the service does not start', (os) => {
    const s = withNode(os);
    // The service starts it in the folder of the app and with the PATH in its file, whatever this terminal has.
    const file = path.join(s.home, os === 'Linux' ? '.config/systemd/user/command-inbox.service' : 'Library/LaunchAgents/command-inbox.plist');
    writeFileSync(file, readFileSync(file, 'utf8').replace(':/usr/bin:/bin', ':/usr/bin:/bin:/only-there'));
    s.is('case ${PWD##*/}$PATH in "check out"*:/only-there) echo v24.0.0 ;; esac');
    expect(s.run(os, 'status').out).not.toContain('Node.js');
    // Words that are no version do not count as one.
    s.is('echo Starting; exit 127');
    expect(s.run(os, 'status').out).toContain(` cannot start again: the Node.js of the command-inbox service at ${s.node} does not start. ${s.again}`);
    rmSync(s.node);
    expect(s.run(os, 'status').out).toContain(` cannot start again: the Node.js of the command-inbox service is gone from ${s.node}. ${s.again}`);
    expect(s.run(os, 'install').code).toBe(0);
    expect(s.run(os, 'status').out).not.toContain('Node.js');
  });

  it.each(['Linux', 'Darwin'] as const)('leaves the service on %s alone when the Node.js of the terminal does not start', (os) => {
    const s = withNode(os);
    s.is('echo it lacks something >&2; exit 127');
    const before = s.calls().length;
    expect(s.run(os, 'install')).toEqual({
      code: 1,
      out: expect.stringMatching(/^The Node\.js at .* does not start\. It says:\n {2}it lacks something\n[^]* run this again:\n {2}sh "[^"]*\/scripts\/keep-running\.sh" install\n$/),
    });
    expect(s.calls().slice(before).filter((call) => !call.startsWith('launchctl print'))).toEqual([]);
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

  it('installs right after a removal, while launchd is not ready for the same label', () => {
    const s = scratch();
    expect(s.run('Darwin', 'install').code).toBe(0);
    writeFileSync(s.lingers, '1');
    expect(s.run('Darwin', 'uninstall').code).toBe(0);
    expect(existsSync(s.loaded)).toBe(false);
    writeFileSync(s.notReady, '1');
    const installed = s.run('Darwin', 'install');
    expect(installed.out).toContain(`${BRAND.name} runs now, and starts by itself whenever you log in.`);
    expect(installed.out).toContain('Service: launchd agent command-inbox');
    expect(installed.code).toBe(0);
    expect(s.calls().filter((c) => c.startsWith('launchctl bootstrap'))).toHaveLength(3);
    expect(existsSync(s.loaded)).toBe(true);
  });

  it.each([
    ['still stopping it', 36],
    ['stopping it already', 37],
    ['done with it', 3],
  ])('goes on when launchd answers that it is %s', (_, code) => {
    const s = scratch();
    expect(s.run('Darwin', 'install').code).toBe(0);
    writeFileSync(s.bootoutCode, String(code));
    writeFileSync(s.lingers, '1');
    const removed = s.run('Darwin', 'uninstall');
    expect(removed.out).toContain('Removed the command-inbox service');
    expect(removed.code).toBe(0);
  });

  it.each([['Darwin', 'launchd agent'], ['Linux', 'systemd user service']] as const)(
    'says on %s that the copy in a terminal has to stop before the service can run',
    (system, service) => {
      const s = scratch();
      const data = path.join(s.checkout, 'data');
      mkdirSync(data);
      const install = (pid: number, parent: number | null) => {
        writeFileSync(path.join(data, 'running.json'), JSON.stringify({ pid, url: 'http://127.0.0.1:8470', build: null, parent }));
        return s.run(system, 'install');
      };
      const waits = install(process.pid, process.ppid);
      expect(waits.code).toBe(0);
      expect(waits.out).toContain(`The ${service} command-inbox starts ${BRAND.name} when you log in.`);
      expect(waits.out).toContain(`${BRAND.name} still runs in a terminal now. Press Ctrl+C there`);
      expect(waits.out).not.toContain('runs now, and starts by itself');

      const runs = `${BRAND.name} runs now, and starts by itself whenever you log in.\nService: ${service} command-inbox`;
      // The service's own copy has no terminal, and a note stays behind when the power goes.
      expect(install(process.pid, null).out).toContain(runs);
      const gone = spawnSync('true').pid;
      expect(install(gone, gone).out).toContain(runs);
    },
  );

  it.each(['Darwin', 'Linux'] as const)('does not say on %s that it is stopped while a copy in a terminal goes on', (system) => {
    const s = scratch();
    expect(s.run(system, 'start').code).toBe(0);
    const data = path.join(s.checkout, 'data');
    mkdirSync(data);
    writeFileSync(path.join(data, 'running.json'), JSON.stringify({ pid: process.pid, url: 'http://127.0.0.1:8470', build: null, parent: process.ppid }));
    const stopped = s.run(system, 'stop');
    expect(stopped.code).toBe(0);
    expect(stopped.out).toContain(`${BRAND.name} no longer starts when you log in, but it still runs in a terminal now. Press Ctrl+C there to stop it.`);
    expect(stopped.out).not.toContain('is stopped');
    expect(s.run(system, 'stop').out).toBe(`No command-inbox service is installed. If ${BRAND.name} runs in a terminal, press Ctrl+C there to stop it.\n`);
  });

  // Without a session of its own, as after su, systemctl reaches nothing and says no word on the service.
  it.each([['', true], ['active', true], ['activating', true], ['inactive', false], ['failed', false]])(
    'takes the service away on Linux only when systemd stopped it or says that it is off: "%s"',
    (word, goesOn) => {
      const s = scratch();
      s.run('Linux', 'start');
      writeFileSync(s.stays, word);
      const stopped = s.run('Linux', 'stop');
      expect(existsSync(path.join(s.home, '.config/systemd/user/command-inbox.service'))).toBe(goesOn);
      expect(stopped.code).toBe(goesOn ? 1 : 0);
      expect(stopped.out).toContain(goesOn
        ? `Failed to connect to bus\nsystemd did not stop ${BRAND.name}, for the reason above. If you came to this account with su or sudo, log in to it directly. Then run: sh `
        : `${BRAND.name} is stopped, and stays off when you log in.`);
    },
  );

  // The other commands ask systemd about each service file, so one that nothing can start would stop them all.
  it('leaves no service file on a Linux without systemd', () => {
    const s = scratch();
    const units = () => readdirSync(path.join(s.home, '.config/systemd/user'));
    expect(s.run('Linux', 'start').code).toBe(0);
    // WSL can switch systemd off, with the file still there.
    rmSync(s.systemd, { recursive: true });
    writeFileSync(s.stays, '');
    expect(s.run('Linux', 'stop').code).toBe(0);
    expect(units()).toEqual([]);
    const at = `sh "${realpathSync(s.checkout)}/scripts/`;
    expect(s.run('Linux', 'start')).toEqual({
      code: 1,
      out: `Failed to connect to bus\n${BRAND.name} cannot start by itself here, for the reason above. To run it in this terminal, run: ${at}start.sh"\n` +
        `If you came to this account with su or sudo, log in to it directly. Then run: ${at}keep-running.sh" start\n`,
    });
    expect(units()).toEqual([]);
  });

  it('says what launchd said, and what to do, when the job never loads', () => {
    const s = scratch(true, 1);
    writeFileSync(s.notReady, '99');
    const installed = s.run('Darwin', 'install', '--name', 'dusk-test');
    expect(installed.code).toBe(1);
    expect(installed.out).toContain('Bootstrap failed: 5: Input/output error');
    expect(installed.out).toContain('/scripts/keep-running.sh" install --name dusk-test');
    expect(installed.out).not.toContain('runs now, and starts by itself');
  });

  it('keeps the plist when the job does not end in time', () => {
    const s = scratch(true, 1);
    expect(s.run('Darwin', 'install').code).toBe(0);
    writeFileSync(s.lingers, '99');
    const removed = s.run('Darwin', 'uninstall');
    expect(removed.code).toBe(1);
    expect(removed.out).toContain('has not stopped');
    expect(existsSync(path.join(s.home, 'Library', 'LaunchAgents', 'command-inbox.plist'))).toBe(true);
  });

  it('still owns its job when launchd says so at length, with $HOME spelled another way', () => {
    const s = scratch();
    // The real answer runs to several KB after the path line. This one is longer than a pipe holds.
    writeFileSync(s.more, '\t\tSOME_ENVIRONMENT_VARIABLE => a value long enough to fill the pipe\n'.repeat(3000) + '}\n');
    expect(s.run('Darwin', 'install').code).toBe(0);
    expect(s.runIn(`${s.home}/`, 'Darwin', 'install').code).toBe(0);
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

  it('names the app from the brand file, and keeps systemd from expanding $ and % in paths', () => {
    const s = scratch();
    const brand = path.join(s.checkout, 'packages', 'shared', 'src', 'brand.ts');
    writeFileSync(brand, readFileSync(brand, 'utf8').replace(`name: '${BRAND.name}'`, "name: 'Lantern'"));
    const installed = s.run('Linux', 'install');
    expect(installed.out).toContain('Lantern runs now, and starts by itself whenever you log in.');
    expect(installed.out).toContain('Service: systemd user service command-inbox');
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

  it('names a command the way it works in every folder', () => {
    const s = scratch();
    const home = realpathSync(s.home);
    const next = (folder: string, cwd: string) => / run: (.+)\n/.exec(execFileSync('sh', [path.join(folder, 'scripts', 'keep-running.sh'), 'status'], {
      cwd, encoding: 'utf8', env: { HOME: home, PATH: '/usr/bin:/bin', KEEP_RUNNING_OS: 'Linux' },
    }))![1];
    const checkout = realpathSync(s.checkout);
    expect(next(checkout, checkout)).toBe(`sh "${checkout}/scripts/keep-running.sh" start`);
    renameSync(checkout, path.join(home, 'dusk'));
    expect(next(path.join(home, 'dusk'), '/')).toBe('sh ~/dusk/scripts/keep-running.sh start');
    // A shell reads the same folder in it, whatever its name, and the other scripts print it the same.
    let folder = path.join(home, 'dusk');
    for (const name of ['my $apps & "x"', `it's $mine, "x" \\ and new!`]) {
      const odd = path.join(home, name);
      renameSync(folder, odd);
      folder = odd;
      expect(next(odd, '/')).toBe(command(odd, 'keep-running.sh start'));
      const typed = next(odd, '/')!.replace(/^sh (.+) start$/, 'printf %s $1');
      expect(execFileSync('sh', ['-c', typed], { encoding: 'utf8' })).toBe(path.join(odd, 'scripts', 'keep-running.sh'));
    }
    // A terminal takes ! for an earlier command, also in double quotes.
    expect(next(folder, '/')).toMatch(/^sh '/);
  });

  it('asks for a build first, and refuses a name that is not plain', () => {
    const s = scratch(false);
    const result = s.run('Linux', 'install');
    expect(result.code).toBe(1);
    expect(result.out).toBe(`${BRAND.name} is not built yet. Run: sh "${realpathSync(s.checkout)}/scripts/install.sh"\n`);
    expect(s.run('Linux', 'install', '--name', '../evil').code).toBe(2);
    expect(s.run('Linux', 'install', '--name', '-evil').code).toBe(2);
    expect(s.calls()).toEqual([]);
  });
});
