/**
 * The real T3 for Mac. It comes from its maker's own release while the check runs and stays on this
 * machine: it is in no artifact, cache or log.
 */
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { check } from './report.mjs';
import { sleep } from './terminal.mjs';

const RELEASES = 'https://github.com/pingdotgg/t3code/releases';
const get = async (url) => {
  const response = await fetch(url, { headers: { 'user-agent': 'generic-client' } });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response;
};

/**
 * Downloads a release's app for this kind of Mac, checks it and puts it into Applications, as a
 * person drags it there. `release` is a tag, such as `v0.1.17`, or `latest`.
 */
export async function installT3App(temp, release = 'latest') {
  const from = release === 'latest' ? `${RELEASES}/latest/download` : `${RELEASES}/download/${release}`;
  // The file T3 reads before it updates itself: each download with its checksum.
  const list = await (await get(`${from}/${release.includes('nightly') ? 'nightly' : 'latest'}-mac.yml`)).text();
  const version = /^version: '?([^'\s]+)/m.exec(list)?.[1];
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const [, name, sum] = new RegExp(`url: (\\S+-${arch}\\.dmg)\\s+sha512: (\\S+)`).exec(list) ?? [];
  check(name && sum, `The release ${release} has no app for ${arch}. It lists:\n${list}`);
  const folder = path.join(temp, 't3-download');
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, name);
  const bytes = Buffer.from(await (await get(`${from}/${name}`)).arrayBuffer());
  check(createHash('sha512').update(bytes).digest('base64') === sum, `${name} does not have the checksum its maker published.`);
  fs.writeFileSync(file, bytes);
  const mount = path.join(folder, 'mounted');
  execFileSync('hdiutil', ['attach', '-nobrowse', '-readonly', '-mountpoint', mount, file], { stdio: 'pipe' });
  try {
    const app = fs.readdirSync(mount).find((name) => name.endsWith('.app'));
    execFileSync('ditto', [path.join(mount, app), path.join('/Applications', app)]);
    return { version, app: path.join('/Applications', app) };
  } finally {
    spawnSync('hdiutil', ['detach', mount]);
    fs.rmSync(file, { force: true });
  }
}

/** T3 on this Mac, as a person has it: an app that is opened and quit, and the command it brings. */
export class T3OnMac {
  constructor({ app, home, temp, rig }) {
    Object.assign(this, { app, home, temp, rig });
    this.data = path.join(home, '.t3', 'userdata');
    this.scripts = path.join(temp, 'rig-agent');
  }

  /** Its processes: all of them, or only those of a folder inside the app. */
  pids(inside = '') {
    const program = `${this.app}/Contents/${inside}`.replace(/[.()[\]+*?^$|{}\\]/g, '\\$&');
    const { stdout } = spawnSync('/usr/bin/pgrep', ['-f', `^${program}`], { encoding: 'utf8' });
    return stdout.trim().split('\n').filter(Boolean).map(Number);
  }

  /** What T3 wrote about its running server, or null. */
  runtime() {
    try {
      return JSON.parse(fs.readFileSync(path.join(this.data, 'server-runtime.json'), 'utf8'));
    } catch {
      return null;
    }
  }

  async answers() {
    const port = this.runtime()?.port;
    if (!port) return false;
    try {
      return (await fetch(`http://127.0.0.1:${port}/.well-known/t3/environment`, { signal: AbortSignal.timeout(3000) })).ok;
    } catch {
      return false;
    }
  }

  /** Opens the app as Finder does. Returns the seconds until its server answers, or null. */
  async start({ seconds = 120 } = {}) {
    const from = Date.now();
    spawnSync('launchctl', ['setenv', 'T3CODE_TELEMETRY_ENABLED', 'false']);
    execFileSync('open', [this.app]);
    while (Date.now() - from < seconds * 1000) {
      if (await this.answers()) return (Date.now() - from) / 1000;
      await sleep(250);
    }
    return null;
  }

  /** Quits the app, as Cmd+Q does, and waits until all of it is gone. */
  async stop() {
    this.client?.close();
    this.client = undefined;
    for (const pid of this.pids('MacOS/')) process.kill(pid, 'SIGTERM');
    for (let i = 0; i < 100 && this.pids().length > 0; i++) await sleep(200);
    const left = this.pids();
    for (const pid of left) process.kill(pid, 'SIGKILL');
    return left.length;
  }

  /** The `t3` command, from where Dusk looks for it. */
  async run(args) {
    const { stdout } = await promisify(execFile)(this.command, args, { timeout: 60_000, maxBuffer: 8 << 20, encoding: 'utf8' });
    return stdout.trim();
  }

  /** This check's own session with T3. It is not Dusk's. */
  async connect() {
    if (this.client) return this.client;
    const { T3Client } = await import(pathToFileURL(path.join(this.rig, 'lib', 't3.mjs')).href);
    const token = await this.run(['auth', 'session', 'issue', '--base-dir', path.dirname(this.data), '--token-only', '--ttl', '1d', '--label', 'Mac check']);
    this.client = await new T3Client(`http://127.0.0.1:${this.runtime().port}`, token).connect();
    return this.client;
  }

  /** Adds the agent that plays scripts, with no model and no network. */
  async addAgent(node) {
    const wrapper = path.join(this.temp, 'rig-agent.sh');
    fs.mkdirSync(this.scripts, { recursive: true });
    fs.writeFileSync(wrapper, `#!/bin/bash\nexport RIG_AGENT_DIR='${this.scripts}'\nexec '${node}' '${path.join(this.rig, 'machine', 'agent.mjs')}'\n`, { mode: 0o755 });
    const client = await this.connect();
    const { providerInstances } = await client.call('server.getSettings');
    await client.call('server.updateSettings', { patch: { providerInstances: { ...providerInstances, agent: {
      driver: 'acpRegistry', displayName: 'Rig agent', enabled: true,
      config: { enabled: true, source: 'local', commandPath: wrapper, commandArgs: [] },
    } } } });
  }

  script(threadId, steps) {
    const folder = path.join(this.scripts, 'threads', encodeURIComponent(threadId));
    fs.mkdirSync(folder, { recursive: true });
    const file = path.join(folder, `${Date.now()}-${randomUUID()}`);
    fs.writeFileSync(file, JSON.stringify({ steps }));
    fs.renameSync(file, `${file}.json`);
  }

  async project(title) {
    const client = await this.connect();
    const root = path.join(this.home, 'code', title.toLowerCase().replace(/[^a-z0-9]+/g, '-'));
    const find = async () => (await client.threads()).projects.find((one) => one.workspaceRoot === root || one.title === title);
    const known = await find();
    if (known) return known.id;
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, 'README.md'), `# ${title}\n`);
    const git = (...args) => execFileSync('git', ['-C', root, '-c', 'user.name=Dana', '-c', 'user.email=dana@example.test', ...args], { stdio: 'pipe' });
    git('init', '-q', '-b', 'main');
    git('add', '.');
    git('commit', '-q', '-m', `Start ${title}`);
    await this.run(['project', 'add', root, '--base-dir', path.dirname(this.data), '--title', title]);
    for (let i = 0; i < 100; i++) {
      const added = await find();
      if (added) return added.id;
      await sleep(100);
    }
    throw new Error(`T3 did not add the project ${title}.`);
  }

  /** Starts a thread the way T3's own page does, and lets the agent play `steps`. */
  async thread({ title, project, text, steps, approvals = false }) {
    const client = await this.connect();
    const threadId = randomUUID();
    await client.command({
      type: 'thread.create', threadId, projectId: await this.project(project), title, createdBy: 'user', creationSource: 'web',
      modelSelection: { instanceId: 'agent', model: 'default' }, runtimeMode: approvals ? 'approval-required' : 'full-access',
      interactionMode: 'default', branch: null, worktreePath: null,
    });
    this.script(threadId, steps);
    await client.command({
      type: 'message.dispatch', threadId, messageId: randomUUID(), text, attachments: [], createdBy: 'user', creationSource: 'web',
      dispatchMode: { type: 'start_immediately' },
    });
    await this.settled(threadId);
    return threadId;
  }

  /** Waits until the turn after the first `before` turns has ended, or waits on a person. */
  async settled(threadId, before = 0, seconds = 60) {
    const until = Date.now() + seconds * 1000;
    let now;
    while (Date.now() < until) {
      now = await (await this.connect()).thread(threadId);
      const last = now.runs.at(-1);
      if (now.runs.length > before && (now.runtimeRequests.some((one) => one.status === 'pending') ||
        !['queued', 'preparing', 'starting', 'running', 'waiting'].includes(last.status))) return now;
      await sleep(200);
    }
    throw new Error(`The turn did not end within ${seconds} seconds: ${JSON.stringify(now?.runs?.map((one) => one.status))}`);
  }
}

/** The rig's folder. Its client, its agent and its made-up threads are used as they are. */
export function rigFolder(repo, temp) {
  const here = fileURLToPath(new URL('../../t3-rig', import.meta.url));
  if (fs.existsSync(here)) return here;
  // TODO before the merge: the rig is still on its own branch.
  const copy = path.join(temp, 'rig');
  fs.mkdirSync(copy, { recursive: true });
  execFileSync('/bin/bash', ['-c', `git -C '${repo}' fetch -q --depth 1 https://github.com/sami-abdul/dusk.git test/real-t3-rig && git -C '${repo}' archive FETCH_HEAD scripts/t3-rig | tar -x -C '${copy}'`], { stdio: 'pipe' });
  return path.join(copy, 'scripts', 't3-rig');
}
