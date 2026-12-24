/**
 * The versions on this computer. Each one is a whole copy of the code with its packages and its
 * build, in a folder of its own under `.versions`, made in the place where it runs. `current` names
 * that one, and one rename changes it, so a start finds a whole version at any moment.
 */
import fs from 'node:fs';
import path from 'node:path';
import { command } from './product.mjs';
import { run } from './shell.mjs';
import { Stop } from './talk.mjs';

const LAUNCHER = new URL('./launcher.mjs', import.meta.url);
/** The files that a login service may start. */
const ENTRIES = ['start.js', 'index.js'];

export function places(root) {
  const versions = path.join(root, '.versions');
  return {
    root,
    versions,
    current: path.join(versions, 'current'),
    // What pnpm and npm fetched for the builds here. The next one needs less, and a removal takes it along.
    packages: path.join(versions, 'packages'),
    state: path.join(versions, 'state.json'),
    lock: path.join(versions, 'lock'),
    // Between an update and the terminal the server runs in: what the update wants, and what ended there.
    hold: path.join(versions, 'hold.json'),
    ended: path.join(versions, 'ended.json'),
    replacing: path.join(versions, 'replacing-files'),
    data: path.join(root, 'data'),
    inbox: path.join(root, 'data', 'command-inbox.sqlite'),
    backups: path.join(root, 'backups'),
  };
}

/** Written aside and renamed, so a reader finds the old file or the new one and never half of it, also after a power cut. */
export function writeWhole(file, text, mode = 0o644) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.new`, text, { mode, flush: true });
  fs.renameSync(`${file}.new`, file);
}

/** Fills new folders, whole or not at all: when the work fails, they are deleted again. */
export async function fill(folders, work) {
  try {
    await work();
  } catch (err) {
    for (const folder of folders) fs.rmSync(folder, { recursive: true, force: true });
    throw err;
  }
}

export function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

// ---- Which version runs ----

const entryOf = (folder, name = 'start.js') => path.join(folder, 'server', 'dist', name);

export function isLauncher(folder) {
  try {
    return fs.readFileSync(entryOf(folder), 'utf8').startsWith('// launcher:');
  } catch {
    return false;
  }
}

/** The name of the version that runs from `.versions`, or null when none does. */
export function currentVersion(p) {
  if (!isLauncher(p.root)) return null;
  try {
    return fs.readlinkSync(p.current);
  } catch {
    return null;
  }
}

export const folderOf = (p, version) => path.join(p.versions, version);

const stampFile = (folder) => path.join(folder, 'server', 'dist', 'build.json');
const stampOf = (folder) => readJson(stampFile(folder));

/** What a whole build says about itself, or null. While a build runs its stamp says that it is not done. */
export const buildOf = (folder) => {
  const stamp = stampOf(folder);
  return stamp?.unfinished ? null : stamp;
};

/** Whether a build by hand in the folder was cut off or failed after it wrote over the launcher. */
export const hasHalfABuild = (p) => !isLauncher(p.root) && Boolean(stampOf(p.root)?.unfinished);

/** Whether the folder holds a whole build made in it by hand, which then is what runs. Older ones have no stamp. */
export const hasOwnBuild = (p) => !isLauncher(p.root) && !stampOf(p.root)?.unfinished
  && fs.existsSync(entryOf(p.root, 'index.js')) && fs.existsSync(path.join(p.root, 'web', 'dist', 'index.html'));

/** What the build says that runs from here, or null when there is none. One from before the stamp says nothing. */
export function inPlace(p) {
  const version = currentVersion(p);
  return version ? buildOf(folderOf(p, version)) : hasOwnBuild(p) ? (stampOf(p.root) ?? {}) : null;
}

/** Makes a version the one that runs, from the next start on. */
export async function pointTo(p, version) {
  // A power cut after the rename must not find files that never reached the disk.
  await run('sync', []).catch(() => {});
  const next = `${p.current}.new`;
  // A cut right here leaves this link, and on Node 24.0 rmSync refuses a link to a folder.
  if (fs.lstatSync(next, { throwIfNoEntry: false })) fs.unlinkSync(next);
  fs.symlinkSync(version, next);
  fs.renameSync(next, p.current);
  for (const name of ENTRIES) writeWhole(entryOf(p.root, name), fs.readFileSync(LAUNCHER, 'utf8'));
  // It was about the build that was there, and one that failed would stop a restart from the page.
  fs.rmSync(stampFile(p.root), { force: true });
}

/** The inbox and the voice packages stay in the folder a person knows. Every version uses those. */
export function linkShared(folder) {
  fs.symlinkSync(path.join('..', '..', 'data'), path.join(folder, 'data'));
  if (fs.existsSync(path.join(folder, 'voice'))) {
    fs.symlinkSync(path.join('..', '..', '..', 'voice', '.venv'), path.join(folder, 'voice', '.venv'));
  }
}

/** Copies the build that was made by hand to a version folder, so an update can go back to it. */
export async function adoptOwnBuild(p) {
  const { mtime } = fs.statSync(entryOf(p.root, 'index.js'));
  const version = `${mtime.toISOString().slice(0, 16).replace(/[T:]/g, '-')}-built-here`;
  const folder = folderOf(p, version);
  removeFolder(folder);
  fs.mkdirSync(path.join(folder, 'voice'), { recursive: true });
  const copy = (name) => run('cp', ['-RPp', path.join(p.root, name), path.join(folder, path.dirname(name))]);
  for (const name of ['package.json', 'LICENSE', 'NOTICES.md', 'node_modules', 'packages', 'scripts', 'server', 'web']) {
    if (fs.existsSync(path.join(p.root, name))) await copy(name);
  }
  const voice = path.join(p.root, 'voice');
  for (const name of fs.existsSync(voice) ? fs.readdirSync(voice) : []) {
    if (name !== '.venv') await copy(path.join('voice', name));
  }
  linkShared(folder);
  // From here on it counts as whole, also when its build is from before the stamp.
  if (!buildOf(folder)) writeWhole(stampFile(folder), JSON.stringify({ id: null }));
  return version;
}

/** Deletes a version folder. The links in it go first, so nothing they lead to can be touched. */
export function removeFolder(folder) {
  for (const link of ['data', path.join('voice', '.venv')]) {
    const file = path.join(folder, link);
    if (fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) fs.unlinkSync(file);
  }
  // Its stamp goes before the rest, so what a power cut leaves of it never counts as whole.
  fs.rmSync(stampFile(folder), { force: true });
  fs.rmSync(folder, { recursive: true, force: true });
}

/** Deletes every version but the ones named, and what a command that was cut off left behind. */
export function removeOthers(p, keep) {
  const stay = [...keep, path.basename(p.packages)];
  for (const entry of fs.readdirSync(p.versions, { withFileTypes: true })) {
    if (entry.isDirectory() && !stay.includes(entry.name)) removeFolder(path.join(p.versions, entry.name));
  }
}

// ---- What the commands remember ----

/** `previous`: what `--back` returns to. `pending`: a change between two versions that has begun and not ended. */
export const readState = (p) => ({ previous: null, pending: null, ...readJson(p.state) });
export const writeState = (p, change) => writeWhole(p.state, JSON.stringify({ ...readState(p), ...change }, null, 2), 0o600);

/** Only the update command knows how to go on after an update that was cut off. */
export function refuseHalfAnUpdate(p) {
  if (readState(p).pending && inPlace(p)) throw new Stop(`The last update was cut off. End it first, with: ${command(p.root, 'update.sh')}`);
}

export function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

/** The command line of a process, or nothing when it cannot be read. */
const commandOf = async (pid) => fs.existsSync('/proc/self/cmdline')
  ? fs.promises.readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => '')
  : run('ps', ['-o', 'command=', '-p', String(pid)]).catch(() => '');

/** Runs a command while no other one can change the same copy. */
export async function alone(p, work) {
  fs.mkdirSync(p.versions, { recursive: true });
  const owner = Number(fs.existsSync(p.lock) && fs.readFileSync(p.lock, 'utf8'));
  // After a power cut the number can belong to any other program.
  if (owner && isAlive(owner) && /\.mjs/.test(await commandOf(owner))) throw new Stop('Another install or update of this copy is still running. Wait until it is done.');
  fs.rmSync(p.lock, { force: true });
  fs.writeFileSync(p.lock, String(process.pid), { flag: 'wx' });
  try {
    return await work();
  } finally {
    fs.rmSync(p.lock, { force: true });
  }
}
