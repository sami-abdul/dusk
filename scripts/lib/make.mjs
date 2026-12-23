/** Makes a version: its files, its packages and its build, in the folder where it will stay. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sizeOf } from './copies.mjs';
import { APP } from './product.mjs';
import { find, run, tail } from './shell.mjs';
import { step, Stop } from './talk.mjs';
import { buildOf, folderOf, linkShared, removeFolder } from './versions.mjs';

const MIN_PNPM = 10;
/** Where the installers of pnpm and Homebrew put programs, for a shell that does not name them in PATH. */
const FOLDERS = ['.local/share/pnpm', 'Library/pnpm', '.local/bin'].map((at) => path.join(os.homedir(), at)).concat('/opt/homebrew/bin', '/usr/local/bin');

/** For a program that asks nothing and fetches every package, whatever this shell is set to. */
function buildEnv() {
  const env = {
    ...process.env, CI: 'true', COREPACK_ENABLE_DOWNLOAD_PROMPT: '0',
    PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH}`,
  };
  delete env.NODE_ENV;
  return env;
}

/** The pnpm to build with. A missing or old one is no reason to stop: npm, which comes with Node.js, fetches one for this build. */
async function findPnpm(env) {
  const pnpm = find('pnpm', FOLDERS);
  // Asked outside the project, where pnpm would fetch the version a project names.
  const version = pnpm && await run(pnpm, ['--version'], { cwd: os.tmpdir(), env }).catch(() => '');
  if (parseInt(version, 10) >= MIN_PNPM) return [pnpm];
  const npm = find('npm', [path.dirname(process.execPath)]);
  if (npm) return [npm, 'exec', '--yes', `--package=pnpm@${MIN_PNPM}`, '--', 'pnpm'];
  throw new Stop(`${APP} is built with pnpm ${MIN_PNPM} or newer, and there is none on this computer. ` +
    'Install it as https://pnpm.io/installation says, then run this again.');
}

const megabytes = (bytes) => `${Math.ceil(bytes / 1e6)} MB`;

/** What stands in the way of making a version here, or of going back to one that is `made`, as one line, or null. */
export function placeProblem(p, made = false) {
  try {
    fs.accessSync(p.root, fs.constants.W_OK);
  } catch {
    return `You cannot write to ${p.root}. If another user owns it, run: sudo chown -R "$(id -un)" "${p.root}"`;
  }
  // The version, the packages pnpm keeps for the next one, and two copies of the inbox.
  const needed = (made ? 0 : 700e6) + 2 * sizeOf(p.data);
  const { bavail, bsize } = fs.statfsSync(p.root);
  return bavail * bsize < needed ? `The disk is almost full: ${megabytes(bavail * bsize)} free, and this needs ${megabytes(needed)}. Make room, then run this again.` : null;
}

function explain(err, p) {
  const output = String(err.output ?? err.message);
  const log = path.join(p.versions, 'last-build.log');
  fs.writeFileSync(log, output);
  if (/ENOSPC/.test(output) || err.code === 'ENOSPC') return 'The disk is full. Nothing was changed. Make room, then run this again.';
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ERR_SOCKET_TIMEOUT|FETCH_FAIL/.test(output)) {
    return 'The packages could not be fetched. Nothing was changed. Check the internet connection, then run this again.';
  }
  return `It could not be built. Nothing was changed. The last lines were:\n${tail(output)}\nAll of it is in ${log}`;
}

/** Builds a version unless it is there already, whole. `put` fills an empty folder with its files. */
export async function makeVersion(p, { name, put }) {
  const folder = folderOf(p, name);
  if (buildOf(folder)) return folder;
  removeFolder(folder);
  fs.mkdirSync(folder, { recursive: true });
  try {
    const env = buildEnv();
    const [pnpm, ...before] = await findPnpm(env);
    await put(folder);
    linkShared(folder);
    await step('Fetching its packages', () => run(pnpm, [...before, 'install', '--frozen-lockfile'], { cwd: folder, env }));
    await step('Building it', () => run(pnpm, [...before, 'build'], { cwd: folder, env }));
    if (!buildOf(folder)) throw new Error('The build ended without a result.');
  } catch (err) {
    removeFolder(folder);
    throw err instanceof Stop ? err : new Stop(explain(err, p));
  }
  return folder;
}
