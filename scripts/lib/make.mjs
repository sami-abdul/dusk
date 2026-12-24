/** Makes a version: its files, its packages and its build, in the folder where it will stay. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sizeOf } from './copies.mjs';
import { again, APP, typed } from './product.mjs';
import { find, run, tail } from './shell.mjs';
import { step, Stop } from './talk.mjs';
import { buildOf, folderOf, linkShared, removeFolder } from './versions.mjs';

const MIN_PNPM = 10;
/** What npm is asked for when there is no pnpm to build with. npm notes these words next to what it fetched. */
export const PNPM = `pnpm@${MIN_PNPM}`;
/** Where the installers of pnpm and Homebrew put programs, for a shell that does not name them in PATH. */
const FOLDERS = ['.local/share/pnpm', 'Library/pnpm', '.local/bin'].map((at) => path.join(os.homedir(), at)).concat('/opt/homebrew/bin', '/usr/local/bin');

/** For programs that ask nothing and fetch every package, whatever this shell is set to. They find this Node.js first. */
function buildEnv(...folders) {
  const env = {
    ...process.env, CI: 'true', COREPACK_ENABLE_DOWNLOAD_PROMPT: '0',
    PATH: [path.dirname(process.execPath), ...folders, process.env.PATH].join(path.delimiter),
  };
  delete env.NODE_ENV;
  return env;
}

/** The pnpm to build with. A missing or old one is no reason to stop: npm, which comes with Node.js, fetches one for these builds. */
export async function findPnpm(p) {
  const pnpm = find('pnpm', FOLDERS);
  // Asked outside the project, where pnpm would fetch the version a project names.
  const version = pnpm && await run(pnpm, ['--version'], { cwd: os.tmpdir(), env: buildEnv() }).catch(() => '');
  if (parseInt(version, 10) >= MIN_PNPM) return [pnpm];
  const npm = find('npm', [path.dirname(process.execPath)]);
  if (npm) return [npm, 'exec', '--yes', `--cache=${path.join(p.packages, 'npm')}`, `--package=${PNPM}`, '--', 'pnpm'];
  throw new Stop(`${APP} is built with pnpm ${MIN_PNPM} or newer, and there is none on this computer. ` +
    `Install it as https://pnpm.io/installation says, then run this again:${again()}`);
}

/**
 * The folders outside this one in which pnpm keeps packages of this copy. A version from before `packages` was
 * there has one, and so has a build by hand. pnpm notes it in what it installs.
 */
export function storesOutside(p) {
  const noted = [p.root, ...fs.readdirSync(p.versions).map((name) => path.join(p.versions, name))].map((folder) => {
    try {
      return /"?storeDir"?: *"?([^"\n]+)/.exec(fs.readFileSync(path.join(folder, 'node_modules', '.modules.yaml'), 'utf8'))?.[1];
    } catch {
      return null;
    }
  });
  // After a move the versions still name the one in the old folder, where another copy can be by now.
  return [...new Set(noted)].filter((store) => store && !store.includes('/.versions/') && fs.existsSync(store));
}

export const megabytes = (bytes) => `${Math.ceil(bytes / 1e6)} MB`;

/** The line for a folder that another user owns, or null. */
export function rightsProblem(folder) {
  try {
    fs.accessSync(folder, fs.constants.W_OK);
    return null;
  } catch {
    return `You cannot write to ${folder}. If another user owns it, run: sudo chown -R "$(id -un)" ${typed(folder)}`;
  }
}

/** The line for a disk without room for so many bytes in a folder, or null. */
export function roomProblem(folder, needed) {
  const { bavail, bsize } = fs.statfsSync(folder);
  return bavail * bsize < needed ? `The disk is almost full: ${megabytes(bavail * bsize)} free, and this needs ${megabytes(needed)}. Make room, then run this again:${again()}` : null;
}

/** What stands in the way of making a version here, or of a change that needs no new one, as one line, or null. */
export const placeProblem = (p, made = false) =>
  // The version, the packages pnpm keeps for the next one, and two copies of the inbox.
  rightsProblem(p.root) ?? roomProblem(p.root, (made ? 0 : 700e6) + 2 * sizeOf(p.data));

function explain(err, p) {
  const output = String(err.output ?? err.message);
  const log = path.join(p.versions, 'last-build.log');
  fs.writeFileSync(log, output);
  if (/ENOSPC/.test(output) || err.code === 'ENOSPC') return `The disk is full. Nothing was changed. Make room, then run this again:${again()}`;
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ERR_SOCKET_TIMEOUT|FETCH_FAIL/.test(output)) {
    return `The packages could not be fetched. Nothing was changed. Check the internet connection, then run this again:${again()}`;
  }
  return `It could not be built. Nothing was changed. The last lines were:\n${tail(output)}\nAll of it is in ${log}`;
}

/** Builds a version unless it is there already, whole. `put` fills an empty folder with its files. */
export async function makeVersion(p, { name, put, changes }) {
  const folder = folderOf(p, name);
  if (buildOf(folder)) return folder;
  removeFolder(folder);
  fs.mkdirSync(folder, { recursive: true });
  try {
    const [pnpm, ...before] = await findPnpm(p);
    // The build calls pnpm by its name too, and this shell may not know the folder it is in. Since version 11 pnpm
    // also fetches what the registry says about each package, some 100 MB, and every version reads here where to keep it.
    const env = { ...buildEnv(path.dirname(pnpm)), pnpm_config_cache_dir: path.join(p.packages, 'pnpm-cache') };
    await put(folder);
    linkShared(folder);
    // Packages that are outside already stay in use there. A second folder would leave them behind, and nobody would know of them.
    const [outside] = storesOutside(p);
    // pnpm puts a folder with the number of its format into this one, and notes that one.
    const store = outside ? path.dirname(outside) : path.join(p.packages, 'pnpm');
    await step('Fetching its packages', () => run(pnpm, [...before, 'install', '--frozen-lockfile', '--store-dir', store], { cwd: folder, env }));
    // The files there do not tell all of them, such as one that is gone.
    await step('Building it', () => run(pnpm, [...before, 'build'], { cwd: folder, env: { ...env, COMMAND_INBOX_CHANGES: changes } }));
    if (!buildOf(folder)) throw new Error('The build ended without a result.');
  } catch (err) {
    removeFolder(folder);
    throw err instanceof Stop ? err : new Stop(explain(err, p));
  }
  return folder;
}
