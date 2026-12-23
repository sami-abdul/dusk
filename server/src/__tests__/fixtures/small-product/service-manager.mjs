/**
 * Stands in for systemd and launchd in tests of the update command. It really starts and stops the
 * program a service file names, starts it again when it ends, and keeps what it prints.
 *   service-manager.mjs systemctl|launchctl|journalctl <arguments of the real one>
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const STATE = process.env.STAND_IN_STATE;
const [tool, ...args] = process.argv.slice(2);
const at = (name, what) => path.join(STATE, `${name}.${what}`);
const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');
const isAlive = (pid) => {
  try {
    return Boolean(pid) && process.kill(pid, 0);
  } catch {
    return false;
  }
};
const manager = (name) => Number(read(at(name, 'manager')));
const plain = (text) => text.replace(/&amp;/g, '&');

function commandIn(file) {
  const text = read(file);
  if (file.endsWith('.plist')) return [...text.split('<array>')[1].split('</array>')[0].matchAll(/<string>([^<]*)</g)].map((m) => plain(m[1]));
  return [.../^ExecStart=(.*)$/m.exec(text)[1].matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]);
}

async function supervise(name, file) {
  let child;
  let ending = false;
  process.on('SIGTERM', () => {
    ending = true;
    if (child) child.kill('SIGTERM');
    else process.exit();
  });
  while (!ending) {
    const [program, ...rest] = commandIn(file);
    const log = fs.openSync(at(name, 'log'), 'a');
    // The real ones know nothing of what is set in the terminal.
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('COMMAND_INBOX_')));
    child = spawn(program, rest, { stdio: ['ignore', log, log], cwd: path.dirname(STATE), env });
    fs.writeFileSync(at(name, 'pid'), String(child.pid));
    await new Promise((resolve) => child.once('exit', resolve));
    fs.closeSync(log);
    fs.rmSync(at(name, 'pid'), { force: true });
    child = undefined;
    if (!ending) await pause(300);
  }
  process.exit();
}

function start(name, file) {
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'supervise', name, file], { detached: true, stdio: 'ignore' });
  fs.writeFileSync(at(name, 'manager'), String(child.pid));
  child.unref();
}

async function stop(name) {
  const pid = manager(name);
  if (isAlive(pid)) process.kill(pid, 'SIGTERM');
  while (isAlive(pid)) await pause(20);
}

fs.mkdirSync(STATE, { recursive: true });
if (tool === 'supervise') await supervise(...args);
if (tool !== 'supervise') fs.appendFileSync(path.join(STATE, 'calls'), `${tool} ${args.join(' ')}\n`);

if (tool === 'systemctl') {
  const [, action, ...rest] = args;
  const name = rest.at(-1)?.replace(/\.service$/, '');
  const file = path.join(process.env.HOME, '.config', 'systemd', 'user', `${name}.service`);
  if (['stop', 'restart', 'disable'].includes(action)) await stop(name);
  if (['start', 'restart'].includes(action) && !isAlive(manager(name))) start(name, file);
  if (action === 'show') console.log(Number(read(at(name, 'pid'))));
}

if (tool === 'launchctl') {
  const [action, target, file] = args;
  if (action === 'bootstrap') {
    const name = /<key>Label<\/key>\s*<string>([^<]*)</.exec(read(file))[1];
    if (isAlive(manager(name))) {
      console.error('Bootstrap failed: 5: Input/output error');
      process.exit(5);
    }
    start(name, file);
    fs.writeFileSync(at(name, 'file'), file);
  } else {
    const name = target.split('/').at(-1);
    if (!isAlive(manager(name))) {
      console.error('Could not find service');
      process.exit(113);
    }
    // The real one can answer before the job is gone, too.
    if (action === 'bootout') process.kill(manager(name), 'SIGTERM');
    if (action === 'print') console.log(`gui/501/${name} = {\n\tpath = ${read(at(name, 'file'))}\n\tstate = running\n\tpid = ${read(at(name, 'pid'))}\n}`);
  }
}

if (tool === 'journalctl') process.stdout.write(read(at(args[args.indexOf('-u') + 1], 'log')));
