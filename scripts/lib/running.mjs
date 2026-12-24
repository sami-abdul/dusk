/** How this copy runs on this computer, and how to stop it, start it and see that it answers. */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { again, APP, command } from './product.mjs';
import { run, tail } from './shell.mjs';
import { Stop } from './talk.mjs';
import { isAlive, places, readJson, writeWhole } from './versions.mjs';

// The same names as in keep-running.sh, so tests can put stand-ins in place of the real programs.
export const MAC = (process.env.KEEP_RUNNING_OS ?? os.type()) === 'Darwin';
export const SYSTEMCTL = process.env.KEEP_RUNNING_SYSTEMCTL ?? 'systemctl';
const LAUNCHCTL = process.env.KEEP_RUNNING_LAUNCHCTL ?? 'launchctl';
const HOME = os.homedir();
const domain = `gui/${process.getuid()}`;

async function until(done, seconds) {
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) {
    if (await done()) return true;
    await pause(200);
  }
  return false;
}

// ---- Login services ----

/** What `keep-running.sh` calls the service it makes, and what it writes in the file. */
const NAME = 'command-inbox';
const MARK = 'Written by scripts/keep-running.sh';

/** Makes the login service of a copy and starts it, or stops it and takes it away. */
export const keepRunning = (root, action, name = NAME) => run('bash', [path.join(root, 'scripts', 'keep-running.sh'), action, '--name', name]);

/** Whether this computer starts a program at every login without an administrator. */
export const canServe = () => MAC || run(SYSTEMCTL, ['--user', 'show-environment']).then(() => true, () => false);

/** The option that names a login service to `keep-running.sh`, when it is not the usual one. */
const nameOption = (service) => !service || service.name === NAME ? '' : ` --name ${service.name}`;

/** How a person starts a copy that does not run: here, or at every login again after `keep-running.sh stop`. */
export async function howToStart(root) {
  const here = `Start it with: ${command(root, 'start.sh')}`;
  // A service that is stopped still has its file, and a second one next to it would want the same inbox.
  const [service] = servicesOf(root);
  if ((service && !service.ours) || !(await canServe())) return here;
  return `${here}\nTo start it whenever you log in, run: ${command(root, `keep-running.sh start${nameOption(service)}`)}`;
}

const serviceFolder = () => MAC
  ? path.join(HOME, 'Library', 'LaunchAgents')
  : path.join(process.env.XDG_CONFIG_HOME || path.join(HOME, '.config'), 'systemd', 'user');
const EXTENSION = MAC ? '.plist' : '.service';

/** The text of a service file with the characters written as they are in a path. */
const plain = (text) => MAC
  ? text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
  : text.replace(/%h/g, HOME).replace(/%%/g, '%').replace(/\$\$/g, '$').replace(/\\(["\\])/g, '$1');

/** The folder that a login service works in, when it is still there. */
function workingFolder(text) {
  const folder = (MAC ? /<key>WorkingDirectory<\/key>\s*<string>([^<]*)</ : /^WorkingDirectory=(.*)$/m).exec(text)?.[1];
  return folder && fs.existsSync(folder) ? fs.realpathSync(folder) : null;
}

/**
 * The folders that a login service may start a copy from: the one it works in, and what its command has
 * before the program. A folder can have spaces in its name, so each place where one may begin counts.
 */
function foldersOf(text) {
  const named = [...text.matchAll(/([^"<>\n]*?)\/(?:server\/dist\/|scripts\/start)/g)]
    .flatMap(([, before]) => [...before.matchAll(/(?<![^\s='])\//g)].map(({ index }) => before.slice(index)));
  return [workingFolder(text), ...named.filter((folder) => fs.existsSync(folder)).map((folder) => fs.realpathSync(folder))];
}

/** Every login service of this person, with the text of its file. */
function allServices() {
  const folder = serviceFolder();
  return (fs.existsSync(folder) ? fs.readdirSync(folder) : []).filter((name) => name.endsWith(EXTENSION)).flatMap((name) => {
    const file = path.join(folder, name);
    try {
      const text = plain(fs.readFileSync(file, 'utf8'));
      const label = MAC ? /<key>Label<\/key>\s*<string>([^<]*)</.exec(text)?.[1] : name.slice(0, -EXTENSION.length);
      return label ? [{ name: label, file, text }] : [];
    } catch {
      return [];
    }
  });
}

/**
 * The login services that start the server of this folder. `ours` are the ones that `keep-running.sh`
 * made, and the others were made by hand. A backup of the inbox only names the folder.
 */
export function servicesOf(root) {
  return allServices().filter(({ text }) => foldersOf(text).includes(root)).map(({ name, file, text }) => ({ kind: MAC ? 'launchd' : 'systemd', name, file, ours: text.includes(MARK) }));
}

/** Another folder that a login service starts a copy from, whatever that service is called, or null. */
export function otherCopy(root) {
  const isCopy = (folder) => folder && folder !== root && fs.existsSync(path.join(folder, 'packages', 'shared', 'src', 'brand.ts'));
  return allServices().flatMap(({ text }) => foldersOf(text)).find(isCopy) ?? null;
}

/** Ends a command that takes the folder away from a login service which someone made by hand. */
export function refuseServiceByHand(services) {
  const other = services.find((service) => !service.ours);
  if (other) {
    throw new Stop(`The login service ${other.name} starts ${APP} from this folder, and someone made it by hand. ` +
      `Nothing was changed. Its file is\n  ${other.file}\nRemove that service, then run this again:${again()}`);
  }
}

/** Whether launchd knows the service, and the same as `stateOf`. */
const printed = (service) => run(LAUNCHCTL, ['print', `${domain}/${service.name}`]).then(
  (out) => {
    const pid = Number(/^\s*pid = (\d+)/m.exec(out)?.[1] ?? 0);
    return { loaded: true, pid, kept: pid > 0 || /^\s*state = spawn scheduled/m.test(out) };
  },
  (err) => {
    // What it answers when it knows no such service.
    if (err.exit === 113) return { loaded: false, pid: 0, kept: false };
    throw err;
  },
);

/** The process a service runs now, or 0, and whether it is `kept` running, which it is between two starts too. */
async function stateOf(service) {
  try {
    if (service.kind === 'launchd') return await printed(service);
    const out = await run(SYSTEMCTL, ['--user', 'show', '-p', 'MainPID', '-p', 'ActiveState', `${service.name}.service`]);
    return { pid: Number(/^MainPID=(\d+)$/m.exec(out)?.[1] ?? 0), kept: /^ActiveState=(active|activating|reloading)$/m.test(out) };
  } catch (err) {
    if (err instanceof Stop) throw err;
    throw new Stop(`This cannot tell whether the login service ${service.name} runs. ${service.kind === 'systemd' ? 'systemctl' : 'launchctl'} says:\n` +
      `${tail(err.output, 3)}\nIn a terminal on this computer, signed in as yourself, run this again:${again()}`);
  }
}

/** The folder of a Mac that no program in the background may read, when a path is in it. */
export function closedFolder(at) {
  const first = path.relative(HOME, at).split(path.sep)[0];
  return MAC && ['Desktop', 'Documents', 'Downloads'].includes(first) ? first : null;
}

// ---- What runs now ----

/** What the server says about where it runs, while it does. */
export const readNote = (p) => {
  const note = readJson(path.join(p.data, 'running.json'));
  return note && Number.isInteger(note.pid) && isAlive(note.pid) ? note : null;
};

/**
 * The folder of another copy that runs on this computer at a port, or null. A copy from before the note stays
 * unnamed, and so does one that was started as `node server/dist/start.js`, whose command names no folder.
 */
async function copyAt(port, root) {
  // Without `ww` a Mac cuts long lines off.
  const lines = (await run('ps', ['-axww', '-o', 'args=']).catch(() => '')).split('\n');
  const folders = new Set(lines.filter((line) => /\/server\/dist\/(start|index)\.js/.test(line)).flatMap(foldersOf));
  const portOf = (folder) => {
    // Null for a note that is not there, and for an address no URL can hold. A URL leaves out port 80.
    const url = URL.parse(readNote(places(folder))?.url ?? '');
    return url && Number(url.port || 80);
  };
  // Compared on the disk, because a Mac opens `~/Dusk` as `~/dusk` too, and both names stay as they were typed.
  const isOther = (folder) => {
    try {
      const [at, own] = [folder, root].map((one) => fs.statSync(one));
      return at.dev !== own.dev || at.ino !== own.ino;
    } catch {
      // The folder of another person on this computer, whose note nobody else can read either.
      return false;
    }
  };
  return [...folders].find((folder) => folder && isOther(folder) && portOf(folder) === port) ?? null;
}

/** How a person stops the copy in another folder. */
function howToStop(folder) {
  const inTerminal = 'press Ctrl+C in the terminal the other one runs in.';
  const parent = readNote(places(folder))?.parent;
  const isInTerminal = Boolean(parent && isAlive(parent));
  const [service] = servicesOf(folder);
  // Without a parent it can also run under something this does not know, such as a service of the whole system.
  if (!service) return isInTerminal ? inTerminal : 'stop the other one, with Ctrl+C in its terminal or in the program that started it.';
  // It can have a login service and run in a terminal all the same. The service goes first, or it would take over.
  const then = isInTerminal ? `\nThen ${inTerminal}` : '';
  // `keep-running.sh` leaves a service alone that it did not write.
  if (!service.ours) return `stop the login service ${service.name}, which someone made by hand. Its file is\n  ${service.file}${then}`;
  return `run: ${command(folder, `keep-running.sh uninstall${nameOption(service)}`)}${then}`;
}

/** What a person reads when a copy in another folder has the port, or null. Asked before anything is changed. */
export async function otherCopyAt(port, root, what = 'the copy in this folder could not start', wish = 'To use this one instead') {
  const folder = await copyAt(port, root);
  return folder && `${APP} already runs from ${folder}, at port ${port}, so ${what}. Nothing was changed.\n${wish}, first ${howToStop(folder)}`;
}

/** Whether any program has the inbox open. Asking takes the whole file for a moment, which no one else then has. */
async function inboxInUse(p) {
  if (!fs.existsSync(p.inbox)) return false;
  const { DatabaseSync } = await import('node:sqlite');
  const inbox = new DatabaseSync(p.inbox);
  try {
    inbox.exec('PRAGMA busy_timeout = 0; PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; COMMIT;');
    return false;
  } catch (err) {
    return (err.errcode & 0xff) === 5;
  } finally {
    inbox.close();
  }
}

async function parentOf(pid) {
  try {
    // The name of the program comes first, in brackets, and may hold anything.
    if (fs.existsSync('/proc/self/stat')) return Number(fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').at(-1).split(' ')[1]);
    return Number(await run('ps', ['-o', 'ppid=', '-p', String(pid)]));
  } catch {
    return 0;
  }
}

/** The server that a terminal runs, also before it said where it listens, or 0. */
async function childOf(parent) {
  const list = `/proc/${parent}/task/${parent}/children`;
  const out = fs.existsSync(list) ? fs.readFileSync(list, 'utf8') : await run('pgrep', ['-P', String(parent)]).catch(() => '');
  return parseInt(out, 10) || 0;
}

/**
 * How the server runs now: under a login service, or in a terminal through `scripts/start.mjs`. Null
 * when nothing runs it. Ends the command when it runs in a way that nothing here can stop and start.
 */
export async function howItRuns(p) {
  const inUse = await inboxInUse(p);
  // After a power cut the numbers in the note can belong to other programs. The server always has its inbox open.
  const note = inUse ? readNote(p) : null;
  const line = [];
  for (let pid = note?.pid ?? 0; pid > 1 && line.length < 20; pid = await parentOf(pid)) line.push(pid);
  const terminal = note?.parent && isAlive(note.parent) ? { kind: 'terminal', parent: note.parent, url: note.url } : null;
  for (const service of servicesOf(p.root)) {
    const { pid, kept } = await stateOf(service);
    // A copy from before this command leaves no note, and neither does one that ends right after each start.
    if (kept && (!note || line.includes(pid))) return { ...service, url: note?.url ?? null };
    if (kept && terminal) {
      throw new Stop(`${APP} runs in a terminal, and the login service ${service.name} tries to start it too. Stop it in the terminal with Ctrl+C, then run this again:${again()}`);
    }
  }
  if (terminal) return terminal;
  if (!inUse) return null;
  throw new Stop(`${APP} runs, but not in a way this command can stop and start. Stop it first, with Ctrl+C in its terminal ` +
    `or in the program that started it. Then run this again:${again()}`);
}

/** Whether what ran the server is still there to run it again. A terminal may have been closed since. */
export const canStart = (runner) => runner.kind === 'terminal' ? isAlive(runner.parent) : fs.existsSync(runner.file);

// ---- Stop and start ----

const WAIT = 30;

/** Stops the server and waits until nothing has the inbox open. */
export async function stop(p, runner) {
  if (runner.kind === 'systemd') await run(SYSTEMCTL, ['--user', 'stop', `${runner.name}.service`]);
  if (runner.kind === 'launchd') {
    await run(LAUNCHCTL, ['bootout', `${domain}/${runner.name}`]).catch((err) => {
      // 36 and 37 say that launchd is still stopping it, 3 and 113 that it is gone already.
      if (![3, 36, 37, 113].includes(err.exit)) throw err;
    });
    await until(() => printed(runner).then(({ loaded }) => !loaded, () => false), WAIT);
  }
  if (runner.kind === 'terminal') {
    writeWhole(p.hold, JSON.stringify({ pid: process.pid, run: readJson(p.hold)?.run ?? 0 }));
    const pid = readNote(p)?.pid ?? await childOf(runner.parent);
    if (pid) process.kill(pid, 'SIGTERM');
    if (pid && !(await until(() => !isAlive(pid), WAIT)) && isAlive(pid)) process.kill(pid, 'SIGKILL');
  }
  if (!(await until(async () => !(await inboxInUse(p)), WAIT))) throw new Error(`${APP} was told to stop, and a program still has its inbox open.`);
}

/** Stops the server for good: a login service that was made here is taken away, and a terminal gets its prompt back. */
export async function quit(p, runner) {
  if (runner.kind === 'terminal') process.kill(runner.parent, 'SIGTERM');
  else await keepRunning(p.root, 'uninstall', runner.name);
  if (!(await until(async () => !(await inboxInUse(p)), WAIT))) throw new Error(`${APP} was told to stop, and a program still has its inbox open.`);
  // What runs in the terminal ends a moment after the server, and until then it counts as able to start it.
  if (runner.kind === 'terminal') await until(() => !isAlive(runner.parent), WAIT);
}

/** Starts the server the way it ran. The terminal it ran in goes on with it. */
export async function start(p, runner) {
  if (runner.kind === 'systemd') {
    // One that failed too often is refused until this is said.
    await run(SYSTEMCTL, ['--user', 'reset-failed', `${runner.name}.service`]).catch(() => {});
    await run(SYSTEMCTL, ['--user', 'start', `${runner.name}.service`]);
  }
  if (runner.kind === 'launchd') {
    let refused;
    // For a while after launchd let go of a service it refuses the same one.
    const loaded = await until(() => run(LAUNCHCTL, ['bootstrap', domain, runner.file]).then(() => true, (err) => {
      refused = err;
      return printed(runner).then((now) => now.loaded, () => false);
    }), WAIT);
    if (!loaded) throw refused;
  }
  if (runner.kind === 'terminal') writeWhole(p.hold, JSON.stringify({ pid: process.pid, run: (readJson(p.hold)?.run ?? 0) + 1 }));
}

/** Lets the terminal go its own way again after an update. */
export function letGo(p) {
  for (const file of [p.hold, p.ended]) fs.rmSync(file, { force: true });
}

// ---- Does it answer ----

/** The server answers to the name of this computer whatever address it listens on. */
function get(url, file, name = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const { hostname, port } = new URL(url);
    const request = http.get({
      host: hostname.replace(/^\[|\]$/g, ''), port, path: file, signal: AbortSignal.timeout(5000),
      // Without the proxy that this shell may name, which cannot reach this computer.
      agent: false,
      headers: { host: `${name}:${port}` },
    }, (response) => {
      let body = '';
      response.setEncoding('utf8').on('data', (part) => (body += part)).on('error', reject)
        .on('end', () => (response.statusCode === 200 ? resolve(body) : reject(new Error(`${file} answered ${response.statusCode}`))));
    });
    request.on('error', reject);
  });
}

/** Whether the server at an address is of this build, with a page a browser can load. */
export async function answers(url, build) {
  try {
    const health = JSON.parse(await get(url, '/api/health'));
    if (health.ok !== true || (build && health.build !== build)) return false;
    const script = /<script[^>]+src="(\/[^"]+)"/.exec(await get(url, '/'))?.[1];
    return Boolean(script && (await get(url, script)));
  } catch {
    return false;
  }
}

/** Whether the server that answers at `url` lets in other devices that open it at `address`. */
export const opensAt = (url, address) => get(url, '/api/health', new URL(address).hostname).then(() => true, () => false);

/**
 * Waits until the server answers with the build that was started, and still does a moment later, so
 * that one which starts and falls over does not count. A version from before the note does not say
 * where it listens. There its old address has to do, or its process when that is not known either.
 */
export async function waitUntilItAnswers(p, runner, build, seconds) {
  const seen = new Set();
  /** Whether it ended again. A login service tries once more by itself, and twice is enough to know. */
  const fellOver = async () => {
    if (runner.kind === 'terminal') return !canStart(runner) || readJson(p.ended)?.run === readJson(p.hold)?.run;
    seen.add(await stateOf(runner).then(({ pid }) => pid, () => 0));
    seen.delete(0);
    return seen.size > 2;
  };
  const up = async () => {
    const note = readNote(p);
    const url = note?.url ?? (build ? null : runner.url);
    if (url) return (await answers(url, build)) && { url, pid: note?.pid };
    const { pid } = !build && runner.kind !== 'terminal' ? await stateOf(runner) : {};
    return pid && { url: null, pid };
  };
  let first;
  await until(async () => (first = await up()) || (await fellOver()), seconds);
  if (!first) return null;
  await pause(2000);
  const second = await up();
  return second && second.pid === first.pid ? second : null;
}

/** The file `keep-running.sh` names for the server's lines on macOS. On Linux the system keeps them. */
export const LOG = MAC ? path.join(HOME, 'Library', 'Logs', `${NAME}.log`) : null;

/** The file launchd writes the server's lines to. */
export const logOf = (service) => /<key>StandardErrorPath<\/key>\s*<string>([^<]*)</.exec(plain(fs.readFileSync(service.file, 'utf8')))?.[1];

/** The last lines the server wrote, or where to look for them. */
export async function lastWords(runner) {
  if (runner.kind === 'terminal') return `  They are in the terminal ${APP} runs in.`;
  try {
    if (runner.kind === 'systemd') return tail(await run('journalctl', ['--user', '-u', runner.name, '-n', '15', '--no-pager', '-o', 'cat']));
    return tail(fs.readFileSync(logOf(runner), 'utf8').slice(-4000));
  } catch {
    return '  Its log could not be read.';
  }
}
