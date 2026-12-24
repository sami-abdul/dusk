/**
 * The known reasons a start fails, each as one line that says what to do, and the note of where this
 * copy runs. Nothing here opens the inbox, so a start that cannot work leaves it alone: a second copy
 * would otherwise sync, and could alert, before it failed on the port.
 */
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BRAND } from '@dusk/shared/brand';
import { folderOf, quote } from './build-info.js';
import type { RuntimeConfig } from './types.js';

/**
 * Where the inbox and everything else the server keeps is: the `data` folder of this copy. A version that
 * an update made has a link there to the one folder that all versions use.
 */
export const DATA_DIR = realFolder(fileURLToPath(new URL('../../data', import.meta.url)));

function realFolder(folder: string): string {
  return fs.existsSync(folder) ? fs.realpathSync(folder) : folder;
}

/** A start that cannot go on, with a message made for the person who started it. */
export class StartProblem extends Error {}

export type Address = Pick<RuntimeConfig, 'host' | 'port'>;

/**
 * Where a browser on this computer reaches an address the server listens on. One that means every
 * address of this computer becomes 127.0.0.1, because the server takes changes from a page there and
 * refuses them from `[::1]`.
 */
export function localUrl({ host, port }: Address): string {
  const bare = host.trim().replace(/^\[|\]$/g, '');
  const reachable = ['', '0.0.0.0', '::'].includes(bare) ? '127.0.0.1' : bare;
  return `http://${reachable.includes(':') ? `[${reachable}]` : reachable}:${port}`;
}

function addressOf(url: string): Address {
  const { hostname, port } = new URL(url);
  return { host: hostname.replace(/^\[|\]$/g, ''), port: Number(port) || 80 };
}

// ---- The note of where this copy runs ----

/** What `running.json` holds next to the inbox while the server runs. */
export interface Running {
  pid: number;
  url: string;
  /** The build that runs, or null when it runs from its source. */
  build: string | null;
  /** The `scripts/start.mjs` that runs it in a terminal. An update asks that one to start the next version. */
  parent?: number | null;
}

/** Its number when `scripts/start.mjs` started this process, and null under a login service. */
export function startParent(): number | null {
  return Number(process.env.COMMAND_INBOX_PARENT) === process.ppid ? process.ppid : null;
}

const runningFile = (dataDir: string) => path.join(dataDir, 'running.json');

/** Writes the note, unless it names another copy that still runs, such as a service next to `pnpm dev`. */
export async function noteRunning(dataDir: string, running: Running): Promise<void> {
  const other = readRunning(dataDir);
  if (other && other.url !== running.url && (await isUp(other))) return;
  const file = runningFile(dataDir);
  try {
    // Written aside and renamed, so a reader never sees half of it.
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(running), { mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
  } catch (err) {
    console.warn('[start] could not note where the server runs:', err);
  }
}

/** The copy that noted itself in this folder and still lives, or null. */
export function readRunning(dataDir: string): Running | null {
  try {
    const note = JSON.parse(fs.readFileSync(runningFile(dataDir), 'utf8')) as Running;
    return Number.isInteger(note.pid) && URL.canParse(note.url) && isAlive(note.pid) ? note : null;
  } catch {
    return null;
  }
}

/** Takes the note away on a clean stop, unless another copy wrote one since. */
export function forgetRunning(dataDir: string): void {
  if (readRunning(dataDir)?.pid === process.pid) fs.rmSync(runningFile(dataDir), { force: true });
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // A process of another user exists too.
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

// ---- What stands in the way of a start ----

/** One of this copy's commands with its whole path, because these lines are read in a log too, from any folder. */
const command = (name: string) => `sh ${quote(path.join(folderOf(fileURLToPath(new URL('../..', import.meta.url))), 'scripts', name))}`;

/** Why the server cannot start here, as one line, or null when nothing known stands in the way. */
export async function startProblem(config: Address, dataDir = DATA_DIR): Promise<string | null> {
  const running = readRunning(dataDir);
  if (running && (await isUp(running))) return `${BRAND.name} is already running. Open ${running.url} in your browser.`;
  if (!Number.isInteger(config.port) || config.port < 0 || config.port > 65535) {
    return 'The port is not a number from 1 to 65535. Fix COMMAND_INBOX_PORT, or "port" in workspaces.json.';
  }
  const refused = await listenError(config);
  if (refused) return explainStartError(refused, config, dataDir);
  try {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    fs.accessSync(dataDir, fs.constants.R_OK | fs.constants.W_OK | fs.constants.X_OK);
  } catch (err) {
    return explainStartError(err, config, dataDir);
  }
  return null;
}

/** One line for an error a start ran into, or null when it is not a known one. */
export async function explainStartError(err: unknown, config: Address, dataDir = DATA_DIR): Promise<string | null> {
  if (err instanceof StartProblem) return err.message;
  const { code, errcode, syscall, path: file } = (err ?? {}) as Record<'code' | 'errcode' | 'syscall' | 'path', unknown>;
  if (code === 'EADDRINUSE') return portInUse(config);
  if (['EADDRNOTAVAIL', 'EAFNOSUPPORT', 'ENOTFOUND', 'EAI_AGAIN'].includes(String(code))) {
    return `This computer has no address ${config.host}. Fix COMMAND_INBOX_HOST, or "host" in workspaces.json, or remove it to use 127.0.0.1.`;
  }
  if (code === 'EACCES' && syscall === 'listen') {
    return `Port ${config.port} needs administrator rights. Pick one above 1023 with COMMAND_INBOX_PORT, or "port" in workspaces.json.`;
  }
  // SQLite's own codes, without their details: 8 read-only, 11 corrupt, 13 full, 14 cannot open, 26 not a database.
  const sqlite = code === 'ERR_SQLITE_ERROR' && typeof errcode === 'number' ? errcode & 0xff : null;
  if (code === 'ENOSPC' || sqlite === 13) return `The disk is full. Make room, then start ${BRAND.name} again.`;
  const refused = ['EACCES', 'EPERM', 'EROFS'].includes(String(code)) && String(file).startsWith(dataDir);
  if (refused || sqlite === 8 || sqlite === 14) {
    // Before the first start there is no data folder yet, and the folder it goes in is what refuses.
    const folder = fs.existsSync(dataDir) ? dataDir : path.dirname(dataDir);
    return `${BRAND.name} cannot write to its data folder. If another user owns it, run: sudo chown -R "$(id -un)" "${folder}"`;
  }
  if (sqlite === 11 || sqlite === 26) {
    return `The inbox in ${dataDir} is damaged and cannot be opened. To begin with an empty one, or with a kept copy, run: ${command('start-over.sh')}`;
  }
  if (code === 'ERR_MODULE_NOT_FOUND') {
    return `A part of ${BRAND.name} is missing. Run pnpm install and pnpm build, then start it again.`;
  }
  return null;
}

/**
 * Whether the noted copy still holds its address, also while it is too busy to answer. After a crash
 * its process number can belong to another program, and so can its port, so another answer is a no.
 */
async function isUp({ url }: Running): Promise<boolean> {
  const answer = await whoAnswers(url);
  return answer === 'self' || (answer === null && (await listenError(addressOf(url)))?.code === 'EADDRINUSE');
}

async function portInUse(config: Address): Promise<string> {
  if ((await whoAnswers(localUrl(config))) === 'self') {
    return `Another copy of ${BRAND.name} already uses port ${config.port}. Open ${localUrl(config)}, or stop that copy first.`;
  }
  // Never one that needs administrator rights, and never one past the last port.
  const first = config.port < 1023 || config.port > 65_515 ? 8480 : config.port + 1;
  let free = first;
  while (free < first + 20 && (await listenError({ ...config, port: free }))) free++;
  const inTerminal = startParent() !== null || process.stdout.isTTY;
  // The install command keeps the port for the login service, which knows nothing of a terminal.
  const other = inTerminal ? `env COMMAND_INBOX_PORT=${free} ${command('start.sh')}` : `${command('install.sh')} --port ${free}`;
  return `Another program already uses port ${config.port}. Stop it, or use another port: ${other}`;
}

/** The error from listening there, or null when the port is free. */
function listenError({ host, port }: Address): Promise<NodeJS.ErrnoException | null> {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', resolve);
    probe.listen({ host, port }, () => probe.close(() => resolve(null)));
  });
}

/**
 * Who answers at an address: this product, whose health answer has a shape no other program sends,
 * another program, or null when nothing gave a whole answer.
 */
function whoAnswers(url: string): Promise<'self' | 'other' | null> {
  return new Promise((resolve) => {
    // Such as an address with a network zone, `fe80::1%eth0`, which no URL can hold.
    if (!URL.canParse(url)) return resolve(null);
    const { host, port } = addressOf(url);
    const request = http.get(
      {
        host, port, path: '/api/health', signal: AbortSignal.timeout(2000),
        // The server answers to this name whatever address it listens on.
        headers: { host: `127.0.0.1:${port}` },
      },
      (response) => {
        let body = '';
        response.setEncoding('utf8').on('data', (part: string) => {
          body += part;
          if (body.length > 10_000) {
            resolve('other');
            request.destroy();
          }
        });
        response.on('error', () => resolve(null)).on('end', () => {
          try {
            const health = JSON.parse(body) as { ok?: unknown; syncedAt?: unknown; authRequired?: unknown } | null;
            const self = health?.ok === true && typeof health.syncedAt === 'string' && typeof health.authRequired === 'boolean';
            resolve(self ? 'self' : 'other');
          } catch {
            resolve('other');
          }
        });
      },
    );
    request.on('error', () => resolve(null));
  });
}
