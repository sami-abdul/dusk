// Real, linked T3 servers in containers, with a Dusk next to the first. See README.md.
import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { BRAND } from '../../../packages/shared/src/brand.ts';
import { PUSH_HOST, openAlert, subscription } from './alerts.mjs';
import { PIECES } from './fetch.mjs';
import { T3Client } from './t3.mjs';

const exec = promisify(execFile);
const HERE = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
// Docker takes a relative path in a mount for the name of a volume.
export const STATE = path.resolve(process.env.T3_RIG_HOME ?? path.join(os.homedir(), '.cache', 't3-rig'));
/** The machines a rig can have, in this order. Every rig has the first two. */
export const MACHINES = ['laptop', 'studio', 'office', 'attic'];
export const ROUTES = ['lan', 'tailscale', 'connect'];
export const label = (machine) => machine[0].toUpperCase() + machine.slice(1);
const HOME = '/home/dana';
const T3_PORT = 3773;
const TAILNET = 'example-rig.ts.net';

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export class RigError extends Error {}

export async function docker(args, options = {}) {
  try {
    const { stdout } = await exec('docker', args, { maxBuffer: 64 * 1024 * 1024, ...options });
    return stdout.trim();
  } catch (error) {
    const said = (error.stderr || error.message).trim();
    throw Object.assign(new RigError(`docker ${args.slice(0, 3).join(' ')} failed: ${said.slice(-1500)}`), { said });
  }
}

/** The command that holds a lock, or 0 when the lock names none. */
function holder(dir) {
  try {
    return Number(fs.readFileSync(path.join(dir, 'pid'), 'utf8')) || 0;
  } catch {
    return 0;
  }
}

/** Removes a dead command's lock. One command does this at a time, so none removes a lock that another just took. */
function clearLock(dir, pid) {
  const turn = `${dir}.clear`;
  try {
    fs.mkdirSync(turn);
  } catch {
    return false;
  }
  try {
    if (holder(dir) === pid) fs.rmSync(dir, { recursive: true, force: true });
  } finally {
    fs.rmdirSync(turn);
  }
  return true;
}

/** Runs `task` while no other rig command on this host is in the same part. */
async function locked(name, task) {
  fs.mkdirSync(STATE, { recursive: true });
  const dir = path.join(STATE, `.${name}.lock`);
  // An hour, as long as the image may take to build.
  const until = Date.now() + 3_600_000;
  for (let nameless = 0; ;) {
    try {
      fs.mkdirSync(dir);
      fs.writeFileSync(path.join(dir, 'pid'), String(process.pid));
      break;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const pid = holder(dir);
      // A command names itself right after it takes the lock. One that did not in five seconds was killed in between.
      nameless = pid ? 0 : nameless + 1;
      let dead = nameless > 50;
      try {
        if (pid) process.kill(pid, 0);
      } catch (gone) {
        // The command that held the lock has ended without giving it back.
        dead = gone.code === 'ESRCH';
      }
      if (dead && clearLock(dir, pid)) {
        nameless = 0;
        continue;
      }
      if (Date.now() > until) throw new RigError(`Another rig command has held ${dir} for an hour.`);
      await sleep(100);
    }
  }
  try {
    return await task();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const freePort = (port) => new Promise((resolve) => {
  const server = net.createServer().once('error', () => resolve(false)).once('listening', () => server.close(() => resolve(true)));
  server.listen(port, '127.0.0.1');
});

/* ---------- T3's program ---------- */

/** The folders and files named in the setting, as `{ version, file }`, newest version first. */
export function programs(setting = process.env.T3_RIG_PROGRAM) {
  const found = new Map();
  for (const entry of (setting ?? '').split(path.delimiter).filter(Boolean)) {
    const files = fs.existsSync(entry) && fs.statSync(entry).isDirectory()
      ? [path.join(entry, 't3'), ...fs.readdirSync(entry).map((name) => path.join(entry, name, 't3'))]
      : [entry];
    for (const file of files) {
      if (!fs.existsSync(file) || !fs.statSync(file).isFile()) continue;
      const parent = path.basename(path.dirname(path.resolve(file)));
      // A file that names no version gets a name of its own, which its copy in the rig's folder keeps.
      const version = /^(\d+\.\d+\.\d+|file-[0-9a-f]{8}$)/.test(parent) ? parent : `file-${createHash('sha256').update(path.resolve(file)).digest('hex').slice(0, 8)}`;
      if (!found.has(version)) found.set(version, { version, file: path.resolve(file) });
    }
  }
  // A release comes after its own nightly versions, such as 0.1.18-nightly.20261223.
  const key = (v) => (/^[\d.]+$/.test(v) ? `${v}.zzz` : v).split(/[.-]/).map((part) => (/^\d+$/.test(part) ? part.padStart(12, '0') : part)).join('.');
  return [...found.values()].sort((a, b) => key(b.version).localeCompare(key(a.version)));
}

/**
 * The rig's own copies, on this host only. T3 updates itself and deletes a version, also while a rig
 * runs on it, and a machine whose program is gone can start nothing any more.
 */
export const KEPT = path.join(STATE, 'programs');

export function keep({ version, file }) {
  const own = path.join(KEPT, version, 't3');
  fs.mkdirSync(path.dirname(own), { recursive: true });
  const [from, copy] = [fs.statSync(file), fs.statSync(own, { throwIfNoEntry: false })];
  // By time too: a program a person built again can have the size it had.
  const anew = file !== own && !(copy?.size === from.size && copy.mtimeMs >= from.mtimeMs);
  const [page, copied] = [file, own].map((one) => path.join(path.dirname(one), 'client'));
  if (fs.existsSync(page) && (anew || !fs.existsSync(copied))) {
    const half = `${copied}.${process.pid}`;
    fs.cpSync(page, half, { recursive: true, mode: fs.constants.COPYFILE_FICLONE });
    // Another rig may run on the page of before. Then it has that folder, which stays until no rig is on this version.
    if (fs.existsSync(copied)) fs.renameSync(copied, `${copied}.before-${Date.now()}`);
    fs.renameSync(half, copied);
  }
  if (anew) {
    const half = `${own}.${process.pid}`;
    fs.copyFileSync(file, half, fs.constants.COPYFILE_FICLONE);
    fs.renameSync(half, own);
  }
  fs.utimesSync(path.dirname(own), new Date(), new Date());
  return { version, file: own };
}

/** Deletes the copies that no rig has and none was started with for a week, and at once the pages of an earlier build. */
function forgetPrograms() {
  const used = new Set(Rig.names().flatMap((name) => Object.values(new Rig(name).info.t3 ?? {}).map((one) => one.version)));
  for (const { version } of programs(KEPT)) {
    if (used.has(version)) continue;
    const dir = path.join(KEPT, version);
    const old = Date.now() - fs.statSync(dir).mtimeMs > 7 * 24 * 3_600_000 ? [''] : fs.readdirSync(dir).filter((name) => name.startsWith('client.before-'));
    for (const name of old) fs.rmSync(path.join(dir, name), { recursive: true, force: true });
  }
}

/** What a rig can run on here: the programs the setting names and the rig's own copies, newest first of each. */
export function allPrograms(setting = process.env.T3_RIG_PROGRAM) {
  const named = programs(setting);
  return [...named, ...programs(KEPT).filter((own) => !named.some((one) => one.version === own.version))];
}

/** The program a person asked for: a path, or the start of a version such as `0.1.17`. */
export function program(wanted, setting = process.env.T3_RIG_PROGRAM) {
  if (wanted && wanted.includes('/')) {
    const [one] = programs(wanted);
    if (!one) throw new RigError(`No T3 program at ${wanted}.`);
    return one;
  }
  // The rig's own copies do not stand in for a setting with a mistake in it.
  if (setting && !programs(setting).length) throw new RigError(`T3_RIG_PROGRAM names no T3 program: ${setting}`);
  const all = allPrograms(setting);
  if (!all.length) throw new RigError(`No T3 program. ${NO_PROGRAM}`);
  const match = wanted ? all.find((one) => one.version === wanted) ?? all.find((one) => one.version.startsWith(wanted)) : all[0];
  if (!match) throw new RigError(`No T3 ${wanted}. This host has ${all.map((one) => one.version).join(' and ')}.`);
  return match;
}
export const NO_PROGRAM = 'Set T3_RIG_PROGRAM to T3\'s program file for Linux, or to a folder of versions such as ~/.t3/runtime/versions, or download one with: node scripts/t3-rig/rig.mjs fetch';

/* ---------- One rig ---------- */

export class Rig {
  constructor(name) {
    if (!/^[a-z0-9][a-z0-9-]{0,24}$/.test(name ?? '')) {
      throw new RigError('Name your rig with --rig <name> or T3_RIG=<name>: small letters, digits and dashes.');
    }
    this.name = name;
    this.dir = path.join(STATE, 'rigs', name);
    this.file = path.join(this.dir, 'rig.json');
    this.clients = new Map();
  }

  /** The names of the rigs that run on this computer now. */
  static async active() {
    const names = await docker(['ps', '--filter', 'label=dusk.t3rig', '--format', '{{.Label "dusk.t3rig"}}']);
    return [...new Set(names.split('\n').filter(Boolean))];
  }

  static names() {
    try {
      return fs.readdirSync(path.join(STATE, 'rigs')).filter((name) => fs.existsSync(path.join(STATE, 'rigs', name, 'rig.json')));
    } catch {
      return [];
    }
  }

  get info() {
    try {
      return this.cached ??= JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      throw new RigError(`There is no rig named ${this.name}. Start one with: up --rig ${this.name}`);
    }
  }

  save(changes) {
    this.cached = { ...(fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : {}), ...changes };
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(`${this.file}.new`, JSON.stringify(this.cached, null, 2));
    fs.renameSync(`${this.file}.new`, this.file);
  }

  container(machine) { return `t3rig-${this.name}-${machine}`; }
  network(which) { return `t3rig-${this.name}-${which}`; }
  home(machine) { return path.join(this.dir, machine, 'home'); }
  agentDir(machine) { return path.join(this.dir, machine, 'agent'); }

  /** This rig's machines. Laptop is the one Dusk runs on. */
  get machines() { return this.info.machines ?? ['laptop', 'studio']; }

  /** Where a machine is reached, by route. Each rig has networks of its own, picked by its number. */
  address(machine, route) {
    const { slot } = this.info;
    const last = 11 + MACHINES.indexOf(machine);
    if (route === 'lan') return { ip: `10.213.${slot}.${last}`, host: `10.213.${slot}.${last}`, url: `http://10.213.${slot}.${last}:${T3_PORT}` };
    if (route === 'tailscale') return { ip: `100.97.${slot}.${last}`, host: `${machine}.${TAILNET}`, url: `https://${machine}.${TAILNET}` };
    // A public address, as T3 Connect's are. It exists only on this rig's own closed network.
    const id = createHash('sha256').update(`${this.name}/${machine}`).digest('hex').slice(0, 32);
    return { ip: `29.213.${slot}.${last}`, host: `prod-${id}.t3coderelay.com`, url: `https://prod-${id}.t3coderelay.com` };
  }

  /** Each machine has one more closed network, which only it and the rig's door are on. */
  door(machine) { return `${this.#doorPart(machine)}.${MACHINES.indexOf(machine) % 2 ? 139 : 11}`; }
  #doorPart(machine) { return `198.${18 + Math.floor(MACHINES.indexOf(machine) / 2)}.${this.info.slot}`; }
  subnet(which) {
    const { slot } = this.info;
    if (which.startsWith('door-')) {
      const machine = which.slice(5);
      return `${this.#doorPart(machine)}.${MACHINES.indexOf(machine) % 2 ? 128 : 0}/25`;
    }
    return { lan: `10.213.${slot}.0/24`, tailscale: `100.97.${slot}.0/24`, connect: `29.213.${slot}.0/24` }[which];
  }
  get networks() { return [...ROUTES, ...this.machines.map((machine) => `door-${machine}`)]; }

  /** The host's own address of a machine's T3, for tools and tests. */
  port(name) { return this.info.ports[name] ?? this.info.ports.dusk + 1 + MACHINES.indexOf(name); }
  t3Url(machine) { return `http://127.0.0.1:${this.port(machine)}`; }
  get duskUrl() { return `http://127.0.0.1:${this.info.ports.dusk}`; }

  /* ---------- Start ---------- */

  /** Whether nobody used the rig for so long that its containers end, within seconds of each other. */
  get over() {
    const { idle } = this.info;
    return idle > 0 && Date.now() - (fs.statSync(path.join(this.dir, 'used'), { throwIfNoEntry: false })?.mtimeMs ?? 0) > idle * 60_000;
  }

  /**
   * Notes that somebody uses the rig, now and for as long as this program has it open. Once its time
   * is over a use comes too late, or it would keep the containers that have not ended yet. Only a
   * start, `fresh`, begins the time again.
   */
  use({ fresh = false } = {}) {
    const file = path.join(this.dir, 'used');
    const note = (anew) => {
      try {
        if (!anew && this.over) return;
        // In place: the containers hold this very file.
        fs.closeSync(fs.openSync(file, 'a'));
        fs.utimesSync(file, new Date(), new Date());
      } catch {
        // Somebody deleted the rig meanwhile.
      }
    };
    note(fresh);
    // Well below the shortest limit, so the rig does not end during a long step of a command.
    this.using ??= setInterval(() => note(false), 15_000).unref();
  }

  /**
   * Starts rigs one after another, and while three run on this computer it waits until one is down.
   * T3_RIG_MOST is another number than three.
   */
  async #inTurn(say, start) {
    const most = Number(process.env.T3_RIG_MOST || 3);
    if (!(most >= 1)) throw new RigError('T3_RIG_MOST says how many rigs may run at once, at least 1.');
    for (let told = false; ; await sleep(5000)) {
      const full = await locked('start', async () => {
        const active = await Rig.active();
        // One that runs already takes no more room when it starts again.
        if (active.length >= most && !active.includes(this.name)) return active;
        await start();
        return null;
      });
      if (!full) return;
      if (!told) say(`${full.length} rigs run on this computer: ${full.join(', ')}. This one starts when there is room again.`);
      told = true;
    }
  }

  /**
   * `t3` names T3's version for each machine, `machines` says how many there are, `routes` what the
   * links carry, and `idle` after how many minutes without use the rig goes down by itself, 0 for
   * never. `reader` is false for no history reader, and `own` for the rig's small one instead of
   * this host's.
   */
  async up({ t3 = {}, machines, routes, dusk, reader = true, insecureLan = false, idle = 20, say = () => undefined } = {}) {
    const count = machines ?? (fs.existsSync(this.file) ? this.machines.length : 2);
    if (!(count >= 2 && count <= MACHINES.length)) throw new RigError(`A rig has 2 to ${MACHINES.length} machines.`);
    if (!(idle === 0 || idle >= 1)) throw new RigError('Say after how many minutes without use the rig goes down, at least 1, or 0 for never.');
    const names = MACHINES.slice(0, count);
    const version = await docker(['version', '--format', '{{.Server.Version}}']);
    if (Number.parseInt(version, 10) < 28) throw new RigError(`The rig needs Docker 28 or newer to keep its machines away from this host. This is ${version}.`);
    const wanted = Object.fromEntries(names.map((machine) => [machine, keep(program(t3[machine]))]));
    // Before anything changes, so a wrong name or a failed build leaves the rig as it is. And before
    // the wait for room, as HEAD can name another commit after it.
    const build = dusk ? await duskBuild(dusk, say) : null;
    const image = await ensureImage(say);
    await this.#inTurn(say, async () => {
      // A person can build their folder again during the wait, so it is looked at once more.
      const now = build && !build.commit ? await duskBuild(build.folder) : build;
      await this.#raise({ names, wanted, image, routes, dusk: now, reader, insecureLan, idle, say });
    });
  }

  /** Picks the number that this rig's ports and networks come from. */
  async #place() {
    const taken = new Set(Rig.names().map((name) => new Rig(name).info.slot));
    const subnets = await docker(['network', 'ls', '-q']).then((ids) => (ids
      ? docker(['network', 'inspect', ...ids.split('\n'), '--format', '{{range .IPAM.Config}}{{.Subnet}} {{end}}']) : ''));
    for (let slot = 1; slot < 250; slot++) {
      if (taken.has(slot) || subnets.includes(`10.213.${slot}.`) || subnets.includes(`198.18.${slot}.`)) continue;
      const ports = Object.fromEntries(['dusk', ...MACHINES].map((one, i) => [one, 28000 + slot * 10 + i]));
      if (!(await Promise.all(Object.values(ports).map(freePort))).every(Boolean)) continue;
      this.save({ name: this.name, slot, ports, createdAt: new Date().toISOString() });
      return;
    }
    throw new RigError('This host has no room for another rig. Stop one with: down --rig <name>');
  }

  async #raise({ names, wanted, image, routes, dusk, reader, insecureLan, idle, say }) {
    if (!fs.existsSync(this.file)) await this.#place();
    this.save({
      image, machines: names, t3: wanted, reader: reader === 'own' ? reader : reader ? historyReader() : null, insecureLan, idle,
      cut: Object.fromEntries(names.map((machine) => [machine, []])),
    });
    this.use({ fresh: true });
    forgetPrograms();

    say(`Rig ${this.name}: ${names.map((machine) => `T3 ${wanted[machine].version} on ${label(machine)}`).join(', ')}`);
    await this.#certificates();
    for (const which of this.networks) await this.#network(which);
    for (const machine of names) {
      this.#prepareHome(machine);
      // Every start is without faults: cut addresses are back, and a slow line is fast again.
      this.slow(machine, 0);
    }
    if (dusk) await this.installDusk(dusk, say);
    // A rig that had more machines before must not leave them running.
    for (const machine of MACHINES.slice(names.length)) await docker(['rm', '-f', this.container(machine)]).catch(() => undefined);
    for (const machine of names) await this.#createMachine(machine);
    await this.#createDoor();
    await Promise.all(names.map((machine) => this.startT3(machine)));
    for (const machine of names) await this.#name(machine);
    for (const machine of names.slice(1)) await this.link(machine, say, routes);
    if (dusk) await this.startDusk();
  }

  async #network(which) {
    const name = this.network(which);
    if (await docker(['network', 'ls', '-q', '--filter', `name=^${name}$`])) return;
    // `isolated`, new in Docker 28, gives the host no address on it. Without that a machine reaches the host's own programs there.
    await docker(['network', 'create', '--internal', '-o', 'com.docker.network.bridge.gateway_mode_ipv4=isolated', '--label', `dusk.t3rig=${this.name}`, '--subnet', this.subnet(which), name]);
  }

  #prepareHome(machine) {
    const home = this.home(machine);
    const { version } = this.info.t3[machine];
    const versions = path.join(home, '.t3', 'runtime', 'versions', version);
    for (const dir of [path.join(versions, 'client'), path.join(home, '.t3', 'userdata'), path.join(home, '.local', 'bin'), path.join(home, 'dusk', 'data'), this.agentDir(machine)]) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const link = path.join(versions, 'node_modules');
    if (!fs.lstatSync(link, { throwIfNoEntry: false })) fs.symlinkSync('/opt/t3-packages/node_modules', link);
    // The command as T3's installer writes it on Linux.
    const launcher = path.join(home, '.local', 'bin', 't3');
    fs.writeFileSync(launcher, `#!/bin/sh\nexec '${HOME}/.t3/runtime/versions/${version}/t3' "$@"\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(home, '.t3', 'runtime', 'launchers'), `${HOME}/.local/bin/t3\n`);
    const settings = path.join(home, '.t3', 'userdata', 'settings.json');
    if (!fs.existsSync(settings)) {
      fs.writeFileSync(settings, JSON.stringify({
        providerInstances: {
          agent: {
            driver: 'acpRegistry', displayName: 'Rig agent', enabled: true,
            config: { enabled: true, source: 'local', commandPath: '/usr/local/bin/node', commandArgs: ['/rig/agent.mjs'] },
          },
        },
      }, null, 2));
    }
    if (machine === 'laptop') {
      const config = path.join(home, '.config', 'command-inbox', 'workspaces.json');
      const reader = `${HOME}/.local/bin/t3-history`;
      fs.rmSync(path.join(home, '.local', 'bin', 't3-history'), { force: true });
      if (this.info.reader) {
        const start = this.info.reader === 'own' ? 'exec node --disable-warning=ExperimentalWarning /rig/t3-history.mjs'
          : 'PYTHONPATH=/opt/t3-history exec /usr/bin/python3 -m wattson_rulebook.t3history';
        fs.writeFileSync(path.join(home, '.local', 'bin', 't3-history'), `#!/bin/sh\n${start} "$@"\n`, { mode: 0o755 });
      }
      // Dusk's own settings file names the reader. The rest of the file is the person's to change.
      const current = fs.existsSync(config) ? JSON.parse(fs.readFileSync(config, 'utf8')) : {};
      if (this.info.reader) current.t3HistoryBin = reader;
      else if (current.t3HistoryBin === reader) delete current.t3HistoryBin;
      if (Object.keys(current).length) {
        fs.mkdirSync(path.dirname(config), { recursive: true });
        fs.writeFileSync(config, JSON.stringify(current, null, 2), { mode: 0o600 });
      } else fs.rmSync(config, { force: true });
    }
  }

  /** An authority of the rig's own, and one certificate for each machine's https names. */
  async #certificates() {
    const dir = path.join(this.dir, 'tls');
    const names = (machine) => `subjectAltName=${[
      this.address(machine, 'tailscale').host, this.address(machine, 'connect').host, `${machine}.local`, machine, ...(machine === 'laptop' ? [PUSH_HOST] : []),
    ].map((name) => `DNS:${name}`).join(',')}\n`;
    const named = (machine) => path.join(dir, `${machine}.cnf`);
    const missing = this.machines.filter((machine) => !fs.existsSync(path.join(dir, machine, 'cert.pem')) || fs.readFileSync(named(machine), 'utf8') !== names(machine));
    if (!missing.length) return;
    for (const machine of missing) {
      fs.mkdirSync(path.join(dir, machine), { recursive: true });
      // An old one goes first, so it is not taken for the new one when making that fails.
      fs.rmSync(path.join(dir, machine, 'cert.pem'), { force: true });
      fs.writeFileSync(named(machine), names(machine));
    }
    await docker(['run', '--rm', ...userArgs(await rootless()), '--network', 'none', '-v', `${dir}:/tls`, this.info.image, 'sh', '-ec', `
      cd /tls
      [ -f ca.pem ] || openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj "/CN=T3 rig authority" -keyout ca-key.pem -out ca.pem 2>/dev/null
      for m in ${missing.join(' ')}; do
        openssl req -newkey rsa:2048 -nodes -subj "/CN=$m" -keyout $m/key.pem -out $m.csr 2>/dev/null
        openssl x509 -req -in $m.csr -CA ca.pem -CAkey ca-key.pem -CAcreateserial -days 3650 -extfile $m.cnf -out $m/cert.pem 2>/dev/null
        cp ca.pem $m/ca.pem
      done`]);
  }

  async #createMachine(machine) {
    const name = this.container(machine);
    await docker(['rm', '-f', name]).catch(() => undefined);
    const { t3, reader, ports, idle } = this.info;
    const hosts = this.machines.flatMap((m) => [
      ...['tailscale', 'connect'].map((route) => `${this.address(m, route).host}:${this.address(m, route).ip}`),
      `${m}.local:${this.address(m, 'lan').ip}`,
    ]);
    // The alerts Dusk sends end on its own machine.
    if (machine === 'laptop') hosts.push(`${PUSH_HOST}:127.0.0.1`);
    // T3's program, and the files of its own page where it looks for them. A program that came alone has no page.
    const pieces = PIECES.map((piece) => path.join(path.dirname(t3[machine].file), piece)).filter((piece) => fs.existsSync(piece));
    const mounts = [
      `${this.home(machine)}:${HOME}`,
      ...pieces.map((piece) => `${piece}:${HOME}/.t3/runtime/versions/${t3[machine].version}/${path.basename(piece)}:ro`),
      `${path.join(HERE, 'machine')}:/rig:ro`,
      `${path.join(this.dir, 'tls', machine)}:/rig-tls:ro`,
      `${this.agentDir(machine)}:/rig-agent`,
      `${path.join(this.dir, 'used')}:/rig-used:ro`,
      ...(machine === 'laptop' && Array.isArray(reader) ? reader.map((file) => `${file}:/opt/t3-history/wattson_rulebook/${path.basename(file)}:ro`) : []),
    ];
    const onTailnet = (one) => ({ name: one, dns: this.address(one, 'tailscale').host, ip: this.address(one, 'tailscale').ip });
    const front = { t3Port: T3_PORT, doorAddress: this.door(machine), duskPort: machine === 'laptop' ? ports.dusk : null };
    await docker([
      'create', '--init', '--name', name, '--hostname', machine, '--label', `dusk.t3rig=${this.name}`,
      ...userArgs(await rootless()),
      '--network', this.network(`door-${machine}`), '--ip', this.door(machine),
      // No name outside the rig resolves, so nothing here can call an outside service.
      '--dns', '127.0.0.1',
      ...hosts.flatMap((entry) => ['--add-host', entry]),
      ...mounts.flatMap((mount) => ['-v', mount]),
      ...Object.entries({
        HOME, USER: 'dana', LANG: 'C.UTF-8', PATH: `${HOME}/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`,
        // The rig's authority, for programs that read Node's own list: Dusk, and T3 before 0.1.18.
        NODE_EXTRA_CA_CERTS: '/rig-tls/ca.pem',
        T3CODE_TELEMETRY_ENABLED: 'false', RIG_IDLE: idle, RIG_FRONT: JSON.stringify(front),
        RIG_TAILNET: JSON.stringify({ self: onTailnet(machine), peers: this.machines.filter((one) => one !== machine).map(onTailnet) }),
      }).flatMap(([key, value]) => ['-e', `${key}=${value}`]),
      this.info.image, 'node', '/rig/front.mjs',
    ]);
    for (const route of ROUTES) await docker(['network', 'connect', '--ip', this.address(machine, route).ip, this.network(route), name]);
    await docker(['start', name]);
    // It joins the system's list too, where T3, git and curl look.
    await docker(['exec', '-u', '0', name, 'sh', '-ec',
      'cp /rig-tls/ca.pem /usr/local/share/ca-certificates/rig.crt; update-ca-certificates >/dev/null 2>&1; ln -sf /rig/tailscale.mjs /usr/local/bin/tailscale']);
  }

  async #createDoor() {
    const name = this.container('door');
    await docker(['rm', '-f', name]).catch(() => undefined);
    const passes = [
      { published: this.port('dusk'), host: this.door('laptop'), port: this.port('dusk') },
      ...this.machines.map((machine) => ({ published: this.port(machine), host: this.door(machine), port: T3_PORT })),
    ].map((pass, i) => ({ ...pass, listen: 9001 + i }));
    await docker([
      'create', '--init', '--name', name, '--label', `dusk.t3rig=${this.name}`, ...userArgs(await rootless()),
      ...passes.flatMap((pass) => ['-p', `127.0.0.1:${pass.published}:${pass.listen}`]),
      '-v', `${path.join(HERE, 'machine')}:/rig:ro`, '-v', `${path.join(this.dir, 'used')}:/rig-used`,
      '-e', `RIG_IDLE=${this.info.idle}`, '-e', `RIG_DOOR=${JSON.stringify(passes)}`,
      this.info.image, 'node', '/rig/door.mjs',
    ]);
    for (const machine of this.machines) await docker(['network', 'connect', this.network(`door-${machine}`), name]);
    await docker(['start', name]);
  }

  /* ---------- Programs on a machine ---------- */

  exec(machine, args, options) {
    this.use();
    return docker(['exec', '-w', HOME, this.container(machine), ...args], options);
  }

  /** Runs a machine's own `t3` command. */
  t3(machine, args) {
    return this.exec(machine, ['t3', ...args]);
  }

  async #start(machine, program, command, env = {}) {
    const logs = `${HOME}/${program}.log`;
    await docker(['exec', '-d', '-w', HOME, ...Object.entries(env).flatMap(([key, value]) => ['-e', `${key}=${value}`]), this.container(machine),
      'sh', '-c', `echo $$ > /tmp/${program}.pid; exec ${command} >> ${logs} 2>&1`]);
  }

  async #stop(machine, program) {
    await this.exec(machine, ['sh', '-c', `
      p=$(cat /tmp/${program}.pid 2>/dev/null) || exit 0
      kill -TERM "$p" 2>/dev/null || { rm -f /tmp/${program}.pid; exit 0; }
      for i in $(seq 1 150); do kill -0 "$p" 2>/dev/null || break; sleep 0.1; done
      kill -KILL "$p" 2>/dev/null; rm -f /tmp/${program}.pid; exit 0`]);
  }

  async running(machine, program) {
    return (await this.exec(machine, ['sh', '-c', `p=$(cat /tmp/${program}.pid 2>/dev/null) && kill -0 "$p" 2>/dev/null && echo yes || echo no`]).catch(() => 'no')) === 'yes';
  }

  async startT3(machine) {
    if (!(await this.running(machine, 't3'))) await this.#start(machine, 't3', `t3 serve --host 0.0.0.0 --port ${T3_PORT} ${HOME}`);
    await this.#answers(`${this.t3Url(machine)}/.well-known/t3/environment`, 90, `T3 on ${label(machine)}`, machine, 't3');
    this.clients.get(machine)?.then((client) => client.close(), () => undefined);
    this.clients.delete(machine);
  }

  stopT3(machine) { return this.#stop(machine, 't3'); }

  async #answers(url, seconds, what, machine, program) {
    const from = Date.now();
    const until = from + seconds * 1000;
    while (Date.now() < until) {
      try {
        const answer = await fetch(url, { signal: AbortSignal.timeout(3000) });
        if (answer.ok) return answer.json().catch(() => null);
      } catch {
        // Not yet.
      }
      // On a busy host the first look can come before the program has written its number.
      if (Date.now() - from > 3000 && !(await this.running(machine, program))) break;
      await sleep(250);
    }
    const log = await this.exec(machine, ['tail', '-n', '25', `${HOME}/${program}.log`]).catch(() => '');
    throw new RigError(`${what} does not answer. The end of its log:\n${log}`);
  }

  async #name(machine) {
    if ((await this.identity(machine)).label === label(machine)) return;
    await this.t3(machine, ['environment', 'name', label(machine)]);
  }

  async identity(machine) {
    return (await fetch(`${this.t3Url(machine)}/.well-known/t3/environment`, { signal: AbortSignal.timeout(5000) })).json();
  }

  /** The rig's own session with a machine's T3, made with T3's command. It is not Dusk's. */
  client(machine) {
    let client = this.clients.get(machine);
    if (!client) {
      this.use();
      client = (async () => {
        const token = await this.t3(machine, ['auth', 'session', 'issue', '--token-only', '--ttl', '30d', '--label', 'Rig']);
        return new T3Client(this.t3Url(machine), token).connect();
      })();
      this.clients.set(machine, client);
    }
    return client;
  }

  close() {
    clearInterval(this.using);
    this.using = undefined;
    for (const client of this.clients.values()) client.then((one) => one.close(), () => undefined);
    this.clients.clear();
  }

  /** The machines Laptop's T3 is linked to, as T3 lists them. */
  async links() {
    return JSON.parse(await this.t3('laptop', ['environment', 'list', '--json']));
  }

  /** A pairing code of a machine, as `t3 pair` gives a person there. `scopes` limits what it is good for. */
  async code(machine, { ttl = '5m', label: name = BRAND.name, route = 'tailscale', scopes = [] } = {}) {
    return JSON.parse(await this.t3(machine, ['auth', 'pairing', 'create', '--ttl', ttl, '--label', name, '--base-url', this.address(machine, route).url,
      ...scopes.flatMap((scope) => ['--scope', scope]), '--json']));
  }

  /** Links Laptop to another machine with a code from there, the way a person links two machines in T3. */
  async link(machine, say = () => undefined, routes = ['tailscale', 'connect']) {
    const { environmentId } = await this.identity(machine);
    if ((await this.links()).some((link) => link.environmentId === environmentId)) return;
    const { credential } = await this.code(machine, { label: 'Laptop' });
    // T3 refuses a plain http address here, so a link carries https ones, on the home network too.
    const urls = routes.map((route) => (route === 'lan' ? `https://${machine}.local` : this.address(machine, route).url));
    say(await this.t3('laptop', ['environment', 'link', urls[0], ...urls.slice(1).flatMap((url) => ['--url', url]), '--pairing-code', credential, '--access', 'full-access']));
  }

  /** Removes the link in Laptop's T3, as a person does in its settings. */
  async unlink(machine) {
    await this.t3('laptop', ['environment', 'unlink', (await this.identity(machine)).environmentId]);
  }

  /* ---------- Dusk ---------- */

  /** `source` is a folder or a commit, or what `duskBuild` returned for one. */
  async installDusk(source, say = () => undefined) {
    const { folder, label } = typeof source === 'string' ? await duskBuild(source, say) : source;
    const target = path.join(this.home('laptop'), 'dusk');
    fs.mkdirSync(target, { recursive: true });
    for (const name of fs.readdirSync(target)) if (name !== 'data') fs.rmSync(path.join(target, name), { recursive: true, force: true });
    const copy = (from, to, hard) => exec('cp', ['-a', ...(hard ? ['-l'] : []), from, to]).catch((error) => {
      if (!hard) throw error;
      fs.rmSync(to, { recursive: true, force: true });
      return exec('cp', ['-a', from, to]);
    });
    fs.copyFileSync(path.join(folder, 'package.json'), path.join(target, 'package.json'));
    // The built server imports shared scripts by relative path. Take them from the version under test.
    const library = path.join(folder, 'scripts/lib');
    if (fs.existsSync(library)) fs.cpSync(library, path.join(target, 'scripts/lib'), { recursive: true });
    await copy(path.join(folder, 'node_modules'), path.join(target, 'node_modules'), true);
    for (const part of ['server', 'web', ...fs.readdirSync(path.join(folder, 'packages')).map((name) => `packages/${name}`)]) {
      fs.mkdirSync(path.join(target, part), { recursive: true });
      for (const piece of ['package.json', 'dist', 'node_modules']) {
        const from = path.join(folder, part, piece);
        if (fs.existsSync(from)) await copy(from, path.join(target, part, piece), piece === 'node_modules');
      }
    }
    this.save({ dusk: label });
  }

  async startDusk() {
    if (await this.running('laptop', 'dusk')) return;
    await this.#start('laptop', 'dusk', 'sh -c "cd dusk && exec node server/dist/start.js"', {
      COMMAND_INBOX_PORT: String(this.info.ports.dusk),
      ...(this.info.insecureLan ? { COMMAND_INBOX_ALLOW_INSECURE_LAN: '1' } : {}),
    });
    await this.#answers(`${this.duskUrl}/api/health`, 60, BRAND.name, 'laptop', 'dusk');
  }

  stopDusk() { return this.#stop('laptop', 'dusk'); }

  /** One request to Dusk's own interface, as its page makes them. */
  async dusk(route, { method = 'GET', body, ms = 60_000 } = {}) {
    this.use();
    const answer = await fetch(`${this.duskUrl}${route}`, {
      method, signal: AbortSignal.timeout(ms),
      ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    });
    const text = await answer.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
    if (!answer.ok) throw Object.assign(new RigError(`${BRAND.name} answered ${answer.status} to ${method} ${route}: ${text.slice(0, 400)}`), { status: answer.status, data });
    return data;
  }

  /** Waits until Dusk shows a machine as online. */
  async duskOnline(machine, seconds = 60) {
    const { environmentId } = await this.identity(machine);
    const until = Date.now() + seconds * 1000;
    while (Date.now() < until) {
      const { environments } = await this.dusk('/api/environments');
      if (environments.find((one) => one.id === environmentId)?.status === 'online') return environmentId;
      await sleep(250);
    }
    throw new RigError(`${BRAND.name} did not show ${label(machine)} as online within ${seconds} seconds.`);
  }

  /**
   * Finishes Dusk's setup the way its page does: setup ends, this machine pairs by itself, then the
   * linked ones are paired. On a busy host T3's command can take longer than Dusk waits for it, so
   * this presses the button again, as a person does.
   */
  async ready() {
    const { state } = await this.dusk('/api/onboarding/state');
    if (state.status !== 'completed') await this.dusk('/api/onboarding/complete', { method: 'POST', body: { expectedVersion: state.version } });
    for (const machine of this.machines) {
      const { environmentId } = await this.identity(machine);
      for (let tries = 0; ; tries++) {
        try {
          const known = (await this.dusk('/api/environments')).environments.some((one) => one.id === environmentId);
          if (machine === 'laptop' && tries) await this.dusk('/api/environments/pair', { method: 'POST', body: { mode: 'local' } });
          if (machine !== 'laptop' && !known) await this.connectLinked(environmentId);
          await this.duskOnline(machine, 30);
          break;
        } catch (error) {
          if (tries === 5) throw error;
        }
      }
    }
  }

  /**
   * Presses Connect for a machine Laptop's T3 links to, once Dusk shows it. A build from before that
   * button has a route of its own. Says when it was pressed.
   */
  async connectLinked(environmentId, seconds = 60) {
    const shown = async () => (await this.dusk('/api/environments/setup-map')).machines.some((one) => one.environmentId === environmentId);
    for (const until = Date.now() + seconds * 1000; !(await shown()); await sleep(250)) {
      if (Date.now() > until) throw new RigError(`${BRAND.name} did not show the linked machine within ${seconds} seconds.`);
    }
    const pressed = Date.now();
    try {
      await this.dusk('/api/environments/connect', { method: 'POST', body: { environmentIds: [environmentId] } });
    } catch (error) {
      if (error.status !== 404) throw error;
      await this.dusk('/api/environments/pair-linked', { method: 'POST', body: { environmentId } });
    }
    return pressed;
  }

  /**
   * Turns Dusk's alerts on, as its page does in a browser. The page says it again each time it opens,
   * and after some updates Dusk sends that browser nothing until it did.
   */
  async wantAlerts() {
    const wanted = this.info.alerts ?? subscription();
    await this.dusk('/api/push/subscribe', { method: 'POST', body: wanted.body });
    this.save({ alerts: wanted });
    const { pushStatus } = await this.dusk('/api/snapshot');
    if (!pushStatus.subscriptionCount) throw new RigError(`${BRAND.name} has no browser that it sends alerts to.`);
  }

  /** The alerts Dusk sent, oldest first, with the title and the words a person sees. */
  alerts() {
    const dir = path.join(this.agentDir('laptop'), 'alerts');
    const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((name) => name.endsWith('.json')).sort() : [];
    return files.map((name) => {
      const { at, body } = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
      return { at, ...openAlert(Buffer.from(body, 'base64'), this.info.alerts) };
    });
  }

  /* ---------- Faults ---------- */

  /** Takes one address of a machine away, as when Tailscale is turned off. The others stay. */
  async cut(machine, route) {
    this.use();
    const { cut } = this.info;
    if (cut[machine].includes(route)) return;
    await docker(['network', 'disconnect', this.network(route), this.container(machine)]);
    this.save({ cut: { ...cut, [machine]: [...cut[machine], route] } });
  }

  async restore(machine, route) {
    this.use();
    const { cut } = this.info;
    if (!cut[machine].includes(route)) return;
    await docker(['network', 'connect', '--ip', this.address(machine, route).ip, this.network(route), this.container(machine)]);
    this.save({ cut: { ...cut, [machine]: cut[machine].filter((one) => one !== route) } });
  }

  /** Makes a machine's https addresses pass at most `kb` kilobytes a second. Zero ends that. */
  slow(machine, kb) {
    this.use();
    fs.writeFileSync(path.join(this.agentDir(machine), 'slow'), String(kb));
  }

  async down({ keep = false } = {}) {
    this.close();
    // By label, so nothing is left behind by a rig whose file is gone or whose start stopped halfway.
    const mine = ['--filter', `label=dusk.t3rig=${this.name}`];
    const containers = (await docker(['ps', '-aq', ...mine])).split('\n').filter(Boolean);
    if (containers.length) await docker(['rm', '-f', ...containers]);
    const networks = (await docker(['network', 'ls', '-q', ...mine])).split('\n').filter(Boolean);
    if (networks.length) await docker(['network', 'rm', ...networks]);
    if (!keep) fs.rmSync(this.dir, { recursive: true, force: true });
    this.cached = undefined;
  }

  /* ---------- Plans ---------- */

  /**
   * Adds an agent with a paid plan to a machine's T3, or changes how much of it is left. `used` is
   * the share of the short window, `week` of the week, both in percent.
   */
  async plan(machine, name, { used, week, signedOut, driver = 'codex' } = {}) {
    const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    // Dusk asks only a plan whose folder is in the home folder of the machine.
    const dir = path.join(this.home(machine), '.plans', id);
    const file = path.join(dir, 'plan.json');
    fs.mkdirSync(dir, { recursive: true });
    const before = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
    fs.writeFileSync(file, JSON.stringify(Object.fromEntries(Object.entries({ ...before, used, week, signedOut }).map(([key, value]) => [key, value ?? before[key]]))));
    const client = await this.client(machine);
    const { providerInstances } = await client.call('server.getSettings');
    if (!providerInstances?.[id]) {
      const binaryPath = driver === 'claudeAgent' ? '/rig/claude.mjs' : '/rig/codex.mjs';
      await client.call('server.updateSettings', {
        patch: { providerInstances: { ...providerInstances, [id]: {
          driver, displayName: name, enabled: true,
          config: { enabled: true, binaryPath, homePath: `${HOME}/.plans/${id}` },
        } } },
      });
    }
    // T3 reads limits when it starts, after a turn and every few minutes. This is its Refresh button.
    await client.call('server.refreshProviders', { instanceId: id }, 60_000);
    return id;
  }

  /* ---------- Threads ---------- */

  /** Writes what the agent will do on this thread's next turn, or on the turn that starts with `prompt`. */
  script(machine, threadId, steps, prompt, always) {
    this.use();
    const dir = path.join(this.agentDir(machine), ...(threadId ? ['threads', encodeURIComponent(threadId)] : ['prompts']));
    fs.mkdirSync(dir, { recursive: true });
    // Agents take them by name, so two of the same moment need an order too.
    this.scripts = (this.scripts ?? 0) + 1;
    const file = path.join(dir, `${Date.now()}-${String(this.scripts).padStart(6, '0')}-${randomUUID()}`);
    fs.writeFileSync(file, JSON.stringify({ prompt, always, steps }));
    fs.renameSync(file, `${file}.json`);
  }

  /** Adds a git repository on the machine as a project, once. Returns its ID. */
  async project(machine, title) {
    const client = await this.client(machine);
    const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const root = `${HOME}/code/${slug}`;
    const find = async () => (await client.threads()).projects.find((one) => one.workspaceRoot === root);
    const known = await find();
    if (known) return known.id;
    // The title goes in as an argument, so quotes and dollar signs in it stay text.
    await this.exec(machine, ['sh', '-ec', `
      mkdir -p ${root}; cd ${root}; [ -d .git ] || {
        git init -q -b main .; git config user.name Dana; git config user.email dana@example.test
        echo "# $1" > README.md; git add README.md; git commit -q -m "Start $1"
        git remote add origin git@github.com:example-northwind/${slug}.git; }`, 'sh', title]);
    await this.t3(machine, ['project', 'add', root, '--title', title]);
    for (let i = 0; i < 40; i++) {
      const added = await find();
      if (added) return added.id;
      await sleep(100);
    }
    throw new RigError(`T3 did not add the project ${title}.`);
  }

  /**
   * Starts a thread with a first message and lets the agent play `steps`. `by` says who opens it. The
   * `user` does it the way T3's own page does, and with `text: null` nobody has written in it yet. The
   * `command` is T3's own, `t3 thread start`. An `agent` works in a thread of a person, which is made
   * for this, and opens the new one with the tool that T3 gives to every agent.
   */
  async thread(machine, { title, project = 'Website', text = `${title}, please.`, steps, by = 'user', plan, claude, approvals = false, wait = true }) {
    if (!['user', 'command', 'agent'].includes(by)) throw new RigError('Say who opens the thread: user, command or agent.');
    // T3's command has no option for it, and T3 allows every command in the threads it starts.
    if (approvals && by === 'command') throw new RigError("A thread that T3's command started never asks for approval in T3. Leave out --by command or --approve.");
    const client = await this.client(machine);
    const projectId = await this.project(machine, project);
    let instanceId = 'agent';
    let model = 'default';
    if (claude) {
      instanceId = await this.plan(machine, typeof claude === 'string' ? claude : 'Claude rig', { driver: 'claudeAgent' });
      const { providers = [] } = await client.call('server.getConfig', {});
      model = providers.find((one) => one.instanceId === instanceId)?.models?.[0]?.slug ?? 'claude-sonnet-5-5';
    } else if (plan) {
      instanceId = await this.plan(machine, plan);
      model = 'gpt-5.6';
    }
    const modes = { modelSelection: { instanceId, model }, runtimeMode: approvals ? 'approval-required' : 'full-access' };
    let threadId = randomUUID();
    if (by === 'user') {
      await client.command({
        type: 'thread.create', threadId, projectId, title, createdBy: 'user', creationSource: 'web', ...modes,
        interactionMode: 'default', branch: null, worktreePath: null,
      });
      if (text !== null) await this.message(machine, threadId, text, { steps, wait });
      return threadId;
    }
    if (by === 'command') {
      if (steps) this.script(machine, null, steps, text);
      ({ threadId } = JSON.parse(await this.t3(machine, ['thread', 'start', projectId, text, '--title', title, '--provider', instanceId, '--model', model, '--json'])));
    } else {
      const before = new Set((await client.list()).threads.map((one) => one.id));
      await this.thread(machine, { title: 'Give this to another agent', project, steps: [
        { tool: 't3_thread_launch', input: { title, message: text, ...modes }, script: steps }, { say: 'Another agent works on it now.' },
      ] });
      threadId = (await client.list()).threads.find((one) => one.title === title && !before.has(one.id))?.id;
      if (!threadId) throw new RigError(`The agent on ${label(machine)} could not open a thread with T3's tool.`);
    }
    if (wait) await this.settled(machine, threadId);
    return threadId;
  }

  /** Sends a message to a thread, from a person or from another agent, and waits for the answer. */
  async message(machine, threadId, text, { by = 'user', steps, wait = true } = {}) {
    const client = await this.client(machine);
    const { thread, runs } = await client.thread(threadId);
    // T3 does not tell an agent with a plan which thread it is in, so its script goes by the prompt.
    if (steps) this.script(machine, thread.modelSelection.instanceId === 'agent' ? threadId : null, steps, text);
    const before = runs.at(-1)?.ordinal ?? 0;
    if (by === 'user') {
      await client.command({
        type: 'message.dispatch', threadId, messageId: randomUUID(), text, attachments: [], createdBy: 'user', creationSource: 'web',
        dispatchMode: { type: 'start_immediately' },
      });
    } else await this.t3(machine, ['thread', 'send', threadId, text]);
    if (wait) await this.settled(machine, threadId, before);
  }

  /**
   * Waits until the turn after the first `before` turns has ended, or waits on a person. It goes by the number
   * T3 gives a turn, because a read of a long thread holds only its newest turns.
   */
  async settled(machine, threadId, before = 0, seconds = 60) {
    const client = await this.client(machine);
    const until = Date.now() + seconds * 1000;
    while (Date.now() < until) {
      const now = await client.thread(threadId);
      const last = now.runs.at(-1);
      if (last?.ordinal > before && (now.runtimeRequests.some((one) => one.status === 'pending') ||
        !['queued', 'preparing', 'starting', 'running', 'waiting'].includes(last.status))) return now;
      await sleep(150);
    }
    throw new RigError(`The turn in ${threadId} on ${label(machine)} did not end within ${seconds} seconds.`);
  }

  /** Waits until no thread of project "Old work" has a turn that runs, so its rows are final. */
  async quiet(machine, seconds = 60) {
    const client = await this.client(machine);
    const until = Date.now() + seconds * 1000;
    for (let still = 0; still < 4; await sleep(500)) {
      if (Date.now() > until) throw new RigError(`Threads on ${label(machine)} were still running after ${seconds} seconds.`);
      const { threads, projects } = await client.list();
      const old = projects.find((one) => one.title === 'Old work')?.id;
      still = threads.some((one) => one.projectId === old && one.activeRunId) ? 0 : still + 1;
    }
  }

  /** Answers what a thread asks for in T3 itself: `allow` or `deny` a command, or a question's answer. */
  async answer(machine, threadId, text) {
    const client = await this.client(machine);
    const { runtimeRequests, turnItems, runs } = await client.call('orchestration.getThreadProjection', { threadId, fields: ['runtimeRequests', 'turnItems', 'runs'] });
    const open = runtimeRequests.find((one) => one.status === 'pending');
    if (!open) throw new RigError('That thread asks for nothing.');
    const questions = turnItems.find((one) => one.type === 'user_input_request' && one.requestId === open.id)?.questions ?? [];
    if (!questions.length && !['allow', 'deny'].includes(text)) throw new RigError('Say allow or deny.');
    await client.command({
      type: 'runtime-request.respond', threadId, requestId: open.id, createdBy: 'user', creationSource: 'web',
      ...(questions.length ? { answers: Object.fromEntries(questions.map((one) => [one.id, text])) } : { decision: text === 'allow' ? 'accept' : 'decline' }),
    });
    await this.settled(machine, threadId, runs.at(-1).ordinal - 1);
  }

  /** Goes back in a thread to before its last turns, as a person does there to write something else. The files stay as they are. */
  async goBack(machine, threadId, turns = 1, seconds = 30) {
    const client = await this.client(machine);
    for (const until = Date.now() + seconds * 1000; Date.now() < until; await sleep(200)) {
      const { runs, checkpoints } = await client.call('orchestration.getThreadProjection', { threadId, fields: ['runs', 'checkpoints'] });
      const standing = runs.filter((one) => one.status !== 'rolled_back').map((one) => one.id);
      if (turns > standing.length) throw new RigError(`Turns to go back over in that thread: ${standing.length}. You asked for ${turns}.`);
      const [before = null, last] = [standing.at(-1 - turns), standing.at(-1)];
      const point = checkpoints.findLast((one) => one.runId === before);
      // T3 keeps the files as they are after each turn, a moment after its end, and goes back only from there.
      if (!point || !checkpoints.some((one) => one.runId === last)) continue;
      await client.command({ type: 'checkpoint.rollback', threadId, scopeId: point.scopeId, checkpointId: point.id, restoreFiles: false });
      // T3 takes the command at once and goes back a moment later.
      for (; Date.now() < until; await sleep(200)) {
        const now = await client.call('orchestration.getThreadProjection', { threadId, fields: ['runs'] });
        if (now.runs.find((one) => one.id === last)?.status === 'rolled_back') return;
      }
      throw new RigError(`T3 on ${label(machine)} did not go back in that thread within ${seconds} seconds.`);
    }
    throw new RigError(`T3 on ${label(machine)} kept nothing to go back to in that thread.`);
  }

  /** Changes a thread's place in T3's list, as a person does there. */
  async mark(machine, threadId, state) {
    const commands = {
      settled: { type: 'thread.settle' }, unsettled: { type: 'thread.unsettle', reason: 'user' },
      archived: { type: 'thread.archive' }, unarchived: { type: 'thread.unarchive' },
      snoozed: { type: 'thread.snooze', snoozedUntil: new Date(Date.now() + 72 * 3_600_000).toISOString() },
      unsnoozed: { type: 'thread.unsnooze', reason: 'user' }, deleted: { type: 'thread.delete' },
    };
    if (!Object.hasOwn(commands, state)) throw new RigError(`Name a state: ${Object.keys(commands).join(', ')}.`);
    await (await this.client(machine)).command({ ...commands[state], threadId });
  }

  /** Posts a message from the agent of an existing thread. Another agent's message starts the turn. */
  async say(machine, threadId, text, { by = 'agent', prompt = 'Where does this stand?' } = {}) {
    await this.message(machine, threadId, prompt, { by, steps: [{ say: text }] });
  }

  async find(machine, wanted) {
    if (!wanted) throw new RigError('Name a thread by its ID or by a part of its title.');
    const { threads, archivedThreads = [] } = await (await this.client(machine)).threads();
    const all = [...threads, ...archivedThreads];
    const hits = all.filter((one) => one.id === wanted || one.title.toLowerCase() === wanted.toLowerCase());
    const near = hits.length ? hits : all.filter((one) => one.id.startsWith(wanted) || one.title.toLowerCase().includes(wanted.toLowerCase()));
    if (near.length !== 1) throw new RigError(near.length ? `"${wanted}" fits ${near.length} threads on ${label(machine)}. Use the full title or the ID.` : `No thread "${wanted}" on ${label(machine)}.`);
    return near[0];
  }
}

/* ---------- Pieces from the host ---------- */

let rootlessDocker;
/** In rootless Docker the container's root is the person who runs it, so files stay theirs. */
const rootless = async () => (rootlessDocker ??= (await docker(['info', '--format', '{{.SecurityOptions}}'])).includes('rootless'));
const userArgs = (isRootless) => (isRootless ? [] : ['--user', `${process.getuid()}:${process.getgid()}`]);

/** Builds the image. Docker Hub refuses a request now and then and takes the same one a moment later, so its refusal is no failure yet. */
async function buildImage(args, say) {
  for (let left = 2; ; left -= 1) {
    try {
      return await docker(['build', ...args], { timeout: 60 * 60_000 });
    } catch (error) {
      // The last line names an address of Docker's when the answer came from there. A fault of ours names the step.
      if (!left || !/^(?:ERROR|Error response from daemon): .*https:\/\/[\w.-]*docker[\w.-]*\//m.test(error.said)) throw error;
      say('Docker Hub refused the base image. Trying again in ten seconds.');
      await sleep(10_000);
    }
  }
}

/** The image, named by what goes into it, built the first time it is needed. */
export async function ensureImage(say = () => undefined) {
  const hash = createHash('sha256');
  for (const file of ['Dockerfile', 'machine/node-pty/index.js', 'machine/node-pty/package.json']) hash.update(fs.readFileSync(path.join(HERE, file)));
  const base = process.env.T3_RIG_BASE ?? '';
  const tag = `dusk-t3-rig:${hash.update(base).digest('hex').slice(0, 12)}`;
  return locked('image', async () => {
    if (await docker(['images', '-q', tag])) return tag;
    say('Building the image. This happens once and needs the internet for a few minutes.');
    await buildImage(['-t', tag, ...(base ? ['--build-arg', `BASE=${base}`] : []), HERE], say);
    return tag;
  });
}

/** The files of the kit's history reader, or null on a host that has none. */
export function historyReader(folder = process.env.T3_RIG_HISTORY ?? path.join(os.homedir(), '.config', 'wattson-t3', 'global', 'hooks')) {
  const files = ['__init__.py', 't3history.py', 't3state.py'].map((name) => path.join(folder, 'wattson_rulebook', name));
  return files.every((file) => fs.existsSync(file)) ? files : null;
}

const run = (command, args, cwd) => new Promise((resolve, reject) => {
  const child = spawn(command, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (chunk) => { out += chunk; });
  child.stderr.on('data', (chunk) => { out += chunk; });
  child.on('error', reject);
  child.on('close', (code) => (code === 0 ? resolve(out) : reject(new RigError(`${command} ${args.join(' ')} failed:\n${out.slice(-3000)}`))));
});

const hasBuild = (folder) => ['server/dist/start.js', 'web/dist/index.html'].every((file) => fs.existsSync(path.join(folder, file)));

/** A built Dusk: a folder a person built, or a commit built once and kept. */
export async function duskBuild(source, say = () => undefined) {
  if (fs.existsSync(source) && fs.statSync(source).isDirectory()) {
    const folder = path.resolve(source);
    if (!hasBuild(folder)) {
      throw new RigError(`${folder} is not built. Run pnpm install and pnpm build there first, or name a commit.`);
    }
    const commit = await exec('git', ['-C', folder, 'describe', '--always', '--dirty', '--abbrev=9']).then((r) => r.stdout.trim(), () => 'no commit');
    return { folder, label: `folder at ${commit}` };
  }
  const repo = process.env.T3_RIG_REPO ?? process.cwd();
  const find = () => exec('git', ['-C', repo, 'rev-parse', '--verify', '--quiet', `${source}^{commit}`]).then((r) => r.stdout.trim(), () => null);
  let commit = await find();
  let why = '';
  // The checkout of one of GitHub's machines has a single commit. Another one comes by its full name,
  // one at a time, as git refuses a second such fetch while the first one runs.
  if (!commit && /^[0-9a-f]{40}$/.test(source)) {
    commit = await locked('fetch', async () => {
      // In a full checkout a fetch of one commit alone would cut off the history behind it for good.
      const shallow = (await exec('git', ['-C', repo, 'rev-parse', '--is-shallow-repository'])).stdout.trim() === 'true';
      await exec('git', ['-C', repo, 'fetch', '-q', ...(shallow ? ['--depth', '1'] : []), 'origin', source]);
    }).then(find, (error) => {
      why = ` Fetching it failed: ${(error.stderr || error.message).trim().slice(-500)}`;
      return null;
    });
  }
  if (!commit) throw new RigError(`${source} is neither a folder nor a commit of the repository in ${repo}.${why}`);
  const folder = path.join(STATE, 'builds', commit);
  await locked(`build-${commit.slice(0, 12)}`, async () => {
    if (fs.existsSync(path.join(folder, '.built'))) return;
    say(`Building ${BRAND.name} at ${commit.slice(0, 9)}. This happens once for each commit.`);
    fs.rmSync(folder, { recursive: true, force: true });
    fs.mkdirSync(folder, { recursive: true });
    await run('sh', ['-c', 'git -C "$1" archive "$2" | tar -x -C "$3"', 'sh', repo, commit, folder]);
    await run('pnpm', ['install', '--frozen-lockfile', '--prefer-offline'], folder);
    await run('pnpm', ['build'], folder);
    fs.writeFileSync(path.join(folder, '.built'), commit);
  });
  if (!hasBuild(folder)) throw new RigError(`${BRAND.name} at ${commit.slice(0, 9)} is too old for the rig: its build has no server/dist/start.js.`);
  return { folder, commit, label: `commit ${commit.slice(0, 9)}` };
}
