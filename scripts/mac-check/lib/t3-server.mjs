/**
 * One T3 server on this Mac, in the words of its own command and of its own page. It makes the threads
 * the check needs. An agent that plays scripts answers in them, with no model and no network.
 */
import { execFile, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { sleep } from './terminal.mjs';

export class T3Server {
  /** `base` is T3's home folder, such as ~/.t3, and `code` is where the projects go. */
  constructor({ base, code, temp, rig, name }) {
    Object.assign(this, { base, code, temp, rig, name });
    this.data = path.join(base, 'userdata');
    this.scripts = path.join(temp, `rig-agent-${name}`);
  }

  /** What T3 wrote about its running server, or null. */
  runtime() {
    try {
      return JSON.parse(fs.readFileSync(path.join(this.data, 'server-runtime.json'), 'utf8'));
    } catch {
      return null;
    }
  }

  /** What T3 says about itself, or null when it does not answer. */
  async identity() {
    const port = this.runtime()?.port;
    if (!port) return null;
    try {
      const answer = await fetch(`http://127.0.0.1:${port}/.well-known/t3/environment`, { signal: AbortSignal.timeout(3000) });
      return answer.ok ? await answer.json() : null;
    } catch {
      return null;
    }
  }

  /** Waits until the server answers. Returns the seconds since `from`, or null when the time is up. */
  async answered(from, seconds) {
    while (Date.now() - from < seconds * 1000) {
      if (await this.identity()) return (Date.now() - from) / 1000;
      await sleep(250);
    }
    return null;
  }

  /** The `t3` command, about this server. */
  async run(args) {
    const { stdout } = await promisify(execFile)(this.command, args, {
      timeout: 60_000, maxBuffer: 8 << 20, encoding: 'utf8', env: { ...process.env, T3CODE_HOME: this.base },
    });
    return stdout.trim();
  }

  /** This check's own session with T3. It is not Dusk's. */
  async connect() {
    if (this.client) return this.client;
    const { T3Client } = await import(pathToFileURL(path.join(this.rig, 'lib', 't3.mjs')).href);
    const token = await this.run(['auth', 'session', 'issue', '--token-only', '--ttl', '1d', '--label', 'Mac check']);
    this.client = await new T3Client(`http://127.0.0.1:${this.runtime().port}`, token).connect();
    return this.client;
  }

  disconnect() {
    this.client?.close();
    this.client = undefined;
  }

  async addAgent(node) {
    const wrapper = `${this.scripts}.sh`;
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
    const root = path.join(this.code, title.toLowerCase().replace(/[^a-z0-9]+/g, '-'));
    const find = async () => (await client.threads()).projects.find((one) => one.workspaceRoot === root || one.title === title);
    const known = await find();
    if (known) return known.id;
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, 'README.md'), `# ${title}\n`);
    const git = (...args) => execFileSync('git', ['-C', root, '-c', 'user.name=Dana', '-c', 'user.email=dana@example.test', ...args], { stdio: 'pipe' });
    git('init', '-q', '-b', 'main');
    git('add', '.');
    git('commit', '-q', '-m', `Start ${title}`);
    git('remote', 'add', 'origin', `https://git.example.test/northwind/${path.basename(root)}.git`);
    await this.run(['project', 'add', root, '--title', title]);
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

  /** The rig's made-up threads with these names. Returns the thread ID of each. */
  async content(...keys) {
    const { CONTENT } = await import(pathToFileURL(path.join(this.rig, 'lib', 'content.mjs')).href);
    const made = {};
    for (const key of keys) made[key] = await this.thread(CONTENT.find((one) => one.key === key));
    return made;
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
