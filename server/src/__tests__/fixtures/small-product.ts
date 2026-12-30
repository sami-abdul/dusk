/**
 * A product small enough to install and update in a test: the real `scripts/` around a server of a few
 * lines, with a git history, a download address and stand-ins for pnpm, npm, systemd and launchd. Everything
 * is in one temporary folder, and every process it starts is ended again.
 */
import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const STAND_INS = path.join(REPO, 'server/src/__tests__/fixtures/small-product');

const FILES: Record<string, string> = {
  '.gitignore': 'node_modules/\ndist/\ndata/\n.versions/\nbackups/\n.venv/\n*.log\n',
  '.gitattributes': 'scripts/lib/version.txt export-subst\n/.gitattributes export-ignore\n',
  // The tests run in an unpacked archive too, and there this file holds a version.
  'scripts/lib/version.txt': 'commit $Format:%H$\ntime $Format:%ct$\n',
  'README.md': 'One.\n',
  'packages/shared/src/brand.ts': "export const BRAND = {\n  name: 'Small',\n  configDirNames: ['command-inbox', 'dusk'],\n};\n",
  'server/package.json': '{ "type": "module" }\n',
  'server/src/start.js': `
    import path from 'node:path';
    import { fileURLToPath } from 'node:url';
    if (path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) (await import('./index.js')).start();
  `,
  'server/src/index.js': `
    import fs from 'node:fs';
    import http from 'node:http';
    import path from 'node:path';
    import { loadConfig } from './config.js';
    import { Store } from './db.js';
    import { localUrl } from './start-checks.js';
    import { folderOf, isBeingUpdated } from '${pathToFileURL(path.join(REPO, 'server/src/build-info.ts'))}';
    export function start() {
      const config = loadConfig();
      const data = new URL('../../data/', import.meta.url);
      const store = new Store(new URL('command-inbox.sqlite', data).pathname.replaceAll('%20', ' '));
      const { id } = JSON.parse(fs.readFileSync(new URL('./build.json', import.meta.url), 'utf8'));
      const note = new URL('running.json', data);
      const names = ['127.0.0.1', config.tailscaleUrl && new URL(config.tailscaleUrl).hostname];
      const server = http.createServer((request, response) => {
        if (request.url.startsWith('/api/') && !names.includes(request.headers.host.split(':')[0])) return response.writeHead(403).end();
        if (request.url === '/api/health') return response.end(JSON.stringify({ ok: true, build: id }));
        if (request.url === '/') return response.end(fs.readFileSync(new URL('../../web/dist/index.html', import.meta.url)));
        response.end('ok');
      });
      server.listen(config.port, config.host, () => {
        const parent = Number(process.env.COMMAND_INBOX_PARENT) === process.ppid ? process.ppid : null;
        fs.writeFileSync(note, JSON.stringify({ pid: process.pid, url: localUrl(config), build: id, parent }));
        console.log('version', store.version, 'is up');
      });
      const stop = () => {
        store.db.close();
        fs.rmSync(note, { force: true });
        // What the real server tells its open pages at this moment.
        fs.appendFileSync(process.env.HOME + '/../stops', isBeingUpdated(folderOf(path.resolve(import.meta.dirname, '../..'))) + '\\n');
        process.exit(0);
      };
      process.on('SIGTERM', stop);
      process.on('SIGINT', stop);
    }
  `,
  // Each version adds a line to the inbox when it opens it, so a test can read which ones used it.
  'server/src/db.js': `
    import { DatabaseSync } from 'node:sqlite';
    export class Store {
      version = 1;
      constructor(file) {
        this.db = new DatabaseSync(file);
        this.db.exec('PRAGMA journal_mode = WAL; CREATE TABLE IF NOT EXISTS used (version)');
        this.db.prepare('INSERT INTO used VALUES (?)').run(this.version);
      }
    }
  `,
  'server/src/config.js': `
    import fs from 'node:fs';
    const file = process.env.HOME + '/.config/command-inbox/workspaces.json';
    export const loadConfig = () => ({
      host: '127.0.0.1', ...(fs.existsSync(file) && JSON.parse(fs.readFileSync(file, 'utf8'))),
      ...(process.env.COMMAND_INBOX_PORT && { port: Number(process.env.COMMAND_INBOX_PORT) }),
    });
  `,
  'server/src/start-checks.js': `
    export const localUrl = ({ host, port }) => 'http://' + host + ':' + port;
    export const startProblem = async ({ host }) => (host === 'nowhere' ? 'This computer has no address nowhere.' : null);
    export const explainStartError = async (err) => (err.errcode === 26 ? 'The inbox is damaged.' : null);
  `,
  'server/src/adapters/t3-install.js': "export const t3InstallState = () => 'missing';\nexport const t3StartLine = () => 'T3 is not here yet.';\n",
  'web/package.json': '{ "type": "module" }\n',
  'web/src/index.html': '<script type="module" src="/app.js"></script>',
  'voice/uv.lock': 'one\n',
};

export interface Outcome {
  code: number;
  out: string;
}

/** A command of the copy in a folder of a test, as the product prints it for any terminal. */
export const line = (folder: string, words: string): string => words.replace(/^\S+/, (name) => `sh "${folder}/scripts/${name}"`);

export class SmallProduct {
  readonly dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'small-product-')));
  readonly home = path.join(this.dir, 'home');
  private readonly origin = path.join(this.dir, 'origin');
  private readonly state = path.join(this.dir, 'services');
  private readonly children: ChildProcess[] = [];
  private web?: http.Server;
  /** Gives this computer a pnpm that is too old, so npm has to fetch one. */
  hasOldPnpm(): void {
    fs.writeFileSync(path.join(this.dir, 'bin/pnpm'), '#!/bin/sh\necho 9.0.0\n');
  }

  /** What a person set in the terminal they type the commands in. */
  readonly terminal: NodeJS.ProcessEnv = {};
  /** The archives that were asked for, by the branch or the commit they were asked for with. */
  readonly fetched: string[] = [];
  /** How the address of the repository answers: with the whole archive, with a part of it, or never. */
  answer: 'whole' | 'part' | 'none' = 'whole';
  port = 0;
  /** When the newest version was made, in seconds. Real ones are apart too. */
  private time = Math.floor(Date.now() / 1000) - 3600;

  /** `system` picks the login service: systemd, launchd, or none at all. */
  constructor(private readonly system: 'Linux' | 'Darwin' | 'none' = 'none') {
    const bin = path.join(this.dir, 'bin');
    fs.mkdirSync(bin);
    fs.mkdirSync(path.join(this.home, '.config', 'command-inbox'), { recursive: true });
    fs.symlinkSync(process.execPath, path.join(bin, 'node'));
    const program = (name: string, command: string) => fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${command}\n`, { mode: 0o755 });
    for (const name of ['pnpm', 'npm']) program(name, `exec sh '${STAND_INS}/${name}.sh' "$@"`);
    // Of all programs on this computer only those of this test, so none of them is taken for another copy.
    program('ps', `[ "$1" = -axww ] && { /bin/ps "$@" | grep -F '${this.dir}'; exit; }\nexec /bin/ps "$@"`);
    for (const name of ['systemctl', 'launchctl', 'journalctl']) {
      program(name, system === 'none' ? 'exit 1' : `exec sh '${STAND_INS}/service-manager.sh' ${name} "$@"`);
    }
  }

  /** Makes the first version, with a free port and an address to download from. */
  async begin(): Promise<void> {
    this.port = await freePort();
    fs.writeFileSync(path.join(this.home, '.config', 'command-inbox', 'workspaces.json'), JSON.stringify({ port: this.port }));
    this.web = http.createServer((request, response) => {
      const { pathname, searchParams } = new URL(request.url!, 'http://small');
      if (pathname === '/api/v3/repos/small/commits') {
        const newest = this.git('log', `-${searchParams.get('per_page')}`, '--format=%H %s', searchParams.get('sha')!).toString().trim().split('\n');
        return response.end(JSON.stringify(newest.map((one) => ({ sha: one.slice(0, 40), commit: { message: `${one.slice(41)}\n\nThe reason.` } }))));
      }
      const name = /^\/small\/archive\/(?:refs\/heads\/)?(\w+)\.tar\.gz$/.exec(pathname)?.[1];
      try {
        this.fetched.push(name!);
        const file = this.git('archive', '--format=tar.gz', `--prefix=small-${name}/`, name!);
        if (this.answer === 'part') response.write(file.subarray(0, 100), () => response.destroy());
        if (this.answer === 'whole') response.end(file);
      } catch {
        response.writeHead(404).end();
      }
    });
    await new Promise<void>((resolve) => this.web!.listen(0, '127.0.0.1', resolve));
    const repository = `http://127.0.0.1:${(this.web.address() as AddressInfo).port}/small`;
    fs.mkdirSync(this.origin);
    this.git('init', '--quiet', '--initial-branch=main');
    fs.cpSync(path.join(REPO, 'scripts'), path.join(this.origin, 'scripts'), { recursive: true });
    this.commit({ ...FILES, 'package.json': JSON.stringify({ type: 'module', repository, engines: { node: '>=24.0.0' } }, null, 2) }, 'The first version');
  }

  /** From here on nobody answers at the address of the repository. */
  goOffline(): void {
    this.web!.close();
    this.web!.closeAllConnections();
  }

  private git(...args: string[]): Buffer {
    const who = ['-c', 'user.name=Dana Reyes', '-c', 'user.email=dana@example.test', '-c', 'commit.gpgsign=false'];
    const env = { ...this.env, GIT_COMMITTER_DATE: `${this.time} +0000` };
    return execFileSync('git', ['-C', this.origin, ...who, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1e8 });
  }

  /** Commits files. Null deletes one. */
  commit(files: Record<string, string | null>, subject: string): string {
    for (const [name, text] of Object.entries(files)) {
      const file = path.join(this.origin, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      if (text === null) fs.rmSync(file);
      else fs.writeFileSync(file, text);
    }
    this.time += 60;
    this.git('add', '--all');
    this.git('commit', '--quiet', '-m', subject);
    return this.git('rev-parse', 'HEAD').toString().trim();
  }

  /** The next version, which says its number in the inbox. */
  release(version: number, files: Record<string, string | null> = {}): string {
    return this.commit({ 'server/src/db.js': FILES['server/src/db.js']!.replace('version = 1', `version = ${version}`), 'README.md': `Version ${version}.\n`, ...files }, `Version ${version}`);
  }

  /** A copy of the newest version in a folder with a space in its name, from git or from an archive. */
  get(how: 'git' | 'archive'): string {
    const folder = path.join(this.home, how === 'git' ? 'my clone' : 'my copy');
    if (how === 'git') execFileSync('git', ['clone', '--quiet', this.origin, folder], { env: this.env });
    else fs.renameSync(this.unpack(), folder);
    return folder;
  }

  /** The newest version in a folder of its own, as a person unpacks it. */
  unpack(): string {
    const folder = fs.mkdtempSync(path.join(this.dir, 'unpacked-'));
    execFileSync('tar', ['-xzf', '-', '-C', folder], { input: this.git('archive', '--format=tar.gz', 'main') });
    return folder;
  }

  /** The newest version, sent as small.tar.gz, where Safari saves it: without the .gz, and under another name while that one is taken. */
  receive(): string {
    const [first, second] = ['small.tar', 'small-2.tar'].map((name) => path.join(this.home, 'Downloads', name));
    fs.mkdirSync(path.dirname(first!), { recursive: true });
    const file = fs.existsSync(first!) ? second! : first!;
    fs.writeFileSync(file, this.git('archive', '--format=tar', 'main'));
    return file;
  }

  get env(): NodeJS.ProcessEnv {
    return {
      PATH: `${path.join(this.dir, 'bin')}:/usr/bin:/bin`, HOME: this.home, STAND_IN_STATE: this.state,
      // Without a login service it is a Linux, also when the test runs on a Mac: every Mac has launchd.
      KEEP_RUNNING_OS: this.system === 'none' ? 'Linux' : this.system, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null',
      ...this.terminal,
    };
  }

  /** Runs a command of the product the way a person types it. */
  run(folder: string, command: string, ...args: string[]): Promise<Outcome> {
    return new Promise((resolve) => {
      execFile('sh', [`scripts/${command}.sh`, ...args], { cwd: folder, env: this.env, encoding: 'utf8' }, (err, stdout, stderr) => {
        resolve({ code: err ? Number(err.code ?? 1) : 0, out: stdout + stderr });
      });
    });
  }

  /** The same for a command that has to work. Gives what it said. */
  async works(folder: string, command: string, ...args: string[]): Promise<string> {
    const { code, out } = await this.run(folder, command, ...args);
    if (code) throw new Error(`${command} ended with ${code} and said:\n${out}`);
    return out;
  }

  /** Starts a command that goes on, and ends it when the test does. */
  open(folder: string, command: string, ...args: string[]): { child: ChildProcess; out: () => string; says: (text: string) => Promise<void>; ended: Promise<number> } {
    const child = spawn('sh', [`scripts/${command}.sh`, ...args], { cwd: folder, env: this.env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    this.children.push(child);
    let out = '';
    child.stdout!.on('data', (part) => (out += part));
    child.stderr!.on('data', (part) => (out += part));
    return {
      child, out: () => out,
      says: (text) => until(() => out.includes(text), () => `it never said "${text}", but:\n${out}`),
      ended: new Promise((resolve) => child.once('exit', (code, signal) => resolve(signal ? -1 : code ?? -1))),
    };
  }

  /** The versions that opened the inbox of a folder, in order. */
  used(folder: string): number[] {
    const out = execFileSync(process.execPath, ['--no-warnings', '-e', `
      const { DatabaseSync } = require('node:sqlite');
      const db = new DatabaseSync(process.argv[1], { readOnly: true });
      console.log(JSON.stringify(db.prepare('SELECT version FROM used ORDER BY rowid').all().map((row) => row.version)));
    `, path.join(folder, 'data', 'command-inbox.sqlite')], { encoding: 'utf8' });
    return JSON.parse(out) as number[];
  }

  /** For each time a version of the program was stopped, whether it knew that an update did it. */
  stops(): boolean[] {
    return fs.readFileSync(path.join(this.dir, 'stops'), 'utf8').trim().split('\n').map((word) => word === 'true');
  }

  running(folder: string): { pid: number; url: string; build: string } | null {
    const file = path.join(folder, 'data', 'running.json');
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
  }

  answers(): Promise<boolean> {
    return fetch(`http://127.0.0.1:${this.port}/api/health`).then((answer) => answer.ok, () => false);
  }

  /** Ends every terminal with all that runs in it, the way a power cut does. */
  cutPower(): void {
    for (const child of this.children) kill(-child.pid!);
  }

  async end(): Promise<void> {
    this.cutPower();
    for (const name of fs.existsSync(this.state) ? fs.readdirSync(this.state) : []) {
      if (!/\.(manager|pid)$/.test(name)) continue;
      try {
        const pid = Number(fs.readFileSync(path.join(this.state, name), 'utf8'));
        if (pid > 0) kill(pid);
      } catch (error) {
        // The supervisor removes the file when its child ends, also after we listed it.
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    this.web?.close();
    this.web?.closeAllConnections();
    fs.rmSync(this.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

function kill(pid: number): void {
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // It ended by itself.
  }
}

export async function until(done: () => boolean | Promise<boolean>, otherwise: () => string, ms = 30_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await done())) {
    if (Date.now() > end) throw new Error(otherwise());
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/**
 * A free port that stays free until the product takes it. The system gives the ports above 32767 to any
 * program that connects somewhere, and each test process starts looking in a place of its own.
 */
let nextPort = 20_000 + (process.pid % 120) * 100;
async function freePort(): Promise<number> {
  for (;;) {
    const port = nextPort++;
    const free = await new Promise((resolve) => {
      const probe = http.createServer().once('error', () => resolve(false)).listen(port, '127.0.0.1', () => probe.close(() => resolve(true)));
    });
    if (free) return port;
  }
}
