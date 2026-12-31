/** The folder of `scripts/inside-t3.sh`: what is its own there, one run at a time, and always a whole build. */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Stop } from './talk.mjs';
import { readJson } from './versions.mjs';

const ELSEWHERE = 'Name an empty or a new folder with --folder.';
/** A line that ends with that advice. `short` is for a screen, where nobody can type an option. */
const elsewhere = (line, instead) => Object.assign(new Stop(`${line} ${ELSEWHERE}`), { short: `${line} ${instead}` });
/** Finder leaves this in a folder that a person only looked at. */
const NOBODYS = '.DS_Store';
const there = (file) => fs.lstatSync(file, { throwIfNoEntry: false });

/** Where each thing lies. The command writes nothing else in the folder. */
export function placesIn(folder) {
  const at = (name) => path.join(folder, name);
  return {
    folder, mark: at('.made-by-inside-t3'), lock: at('.running'), source: at('source'), ready: at('interface'), old: at('interface.old'),
    packages: at('packages'), receipt: at('made.json'), next: at('made.json.new'), log: at('last-build.log'),
    // Ready builds as they were fetched, and one that is being unpacked. What a run that was cut off left in there goes.
    archives: at('archives'), unpacked: at('interface.new'), prepared: at('interface.new.json'),
    // `writeWhole` leaves it when it is cut off. That of the receipt is `next`, and that of the list lies in `archives`.
    halfPrepared: at('interface.new.json.new'),
  };
}

export function isOurs({ mark }) {
  try {
    return Boolean(there(mark)?.isFile());
  } catch {
    // Below a file, or in a folder that nobody may look into. `claim` says so.
    return false;
  }
}

/** Makes the folder, or takes one that is empty. Anything else in it belongs to someone. */
export function claim(p) {
  try {
    fs.mkdirSync(p.folder, { recursive: true });
  } catch (err) {
    throw elsewhere(`${p.folder} cannot be made: ${err.message}.`, 'Put that right, then try again.');
  }
  checkRights(p);
  if (fs.readdirSync(p.folder).some((name) => name !== NOBODYS)) throw elsewhere(`${p.folder} has other files in it.`, 'Move them away, then try again.');
  fs.writeFileSync(p.mark, '');
}

function checkRights({ folder }) {
  try {
    fs.accessSync(folder, fs.constants.W_OK);
  } catch {
    throw elsewhere(`You cannot write to ${folder}.`, 'Put that right, then try again.');
  }
}

/** What is written or removed through a link would be somewhere else. */
function checkLinks({ folder, ...places }) {
  const inSource = ['.git', 'node_modules', 'apps', 'apps/web'].map((name) => path.join(places.source, name));
  for (const file of [...Object.values(places), ...inSource]) {
    if (there(file)?.isSymbolicLink()) throw Object.assign(new Stop(`${file} is a link, and this command makes none there. Nothing was changed. Take it away, or name another folder with --folder.`), { otherFile: file });
  }
}

/** For the list before confirmation. Do not create a lock file just to look. */
export function busy({ lock }) {
  const file = there(lock);
  if (!file) return false;
  if (!file.isFile()) return true;
  const db = new DatabaseSync(lock, { readOnly: true });
  try {
    db.exec('PRAGMA schema_version');
    return false;
  } catch (err) {
    if (/locked/.test(err.message)) return true;
    throw err;
  } finally {
    db.close();
  }
}

/** Does the work while no other run is in the folder. The system lets go of the lock when a run ends, however it ends. */
export async function alone(p, work) {
  checkRights(p);
  checkLinks(p);
  const lock = new DatabaseSync(p.lock);
  try {
    try {
      // A short run, such as one that only looks, is waited for.
      lock.exec('PRAGMA busy_timeout = 1500');
      lock.exec('BEGIN EXCLUSIVE');
    } catch (err) {
      if (!/locked/.test(err.message)) throw err;
      throw Object.assign(new Stop(`Another run of this command works in ${p.folder}. Nothing was changed. Wait until it is done.`), { why: 'busy' });
    }
    return await work();
  } finally {
    lock.close();
  }
}

/** Ends a change of builds that was cut off. The new receipt is whole before any build moves. */
export function settle(p) {
  if (!there(p.ready)) {
    if (there(p.old)) fs.renameSync(p.old, p.ready);
  } else if (there(p.next) && (there(p.old) || !there(p.receipt))) fs.renameSync(p.next, p.receipt);
}

/** The build that is in place, with its receipt, or null. */
export const buildIn = (p) => (fs.existsSync(path.join(p.ready, 'index.html')) ? readJson(p.receipt) : null);

/** Every file and link below a folder. */
const filesIn = (folder) => (there(folder) ? fs.readdirSync(folder, { recursive: true, withFileTypes: true }) : [])
  .filter((one) => !one.isDirectory() && one.name !== NOBODYS).map((one) => path.relative(folder, path.join(one.parentPath, one.name)));

const stopFor = (file) => Object.assign(new Stop(`${file} is not from this command, and this would remove it. Nothing was changed. Move it away, or name another folder with --folder.`), { otherFile: file });

/** Stops when a folder holds a file that is not one of ours. */
export function checkFiles(folder, isMade) {
  const other = filesIn(folder).find((name) => !isMade(name));
  if (other) throw stopFor(path.join(folder, other));
}

/** Stops when a file of someone else is among the builds. The receipt names what came with this one and with the one before. */
export function checkBuilds(p) {
  const { files = [], before = [] } = readJson(p.receipt) ?? {};
  const made = new Set([...files, ...before]);
  for (const folder of [p.ready, p.old]) checkFiles(folder, (name) => made.has(name));
}

/** Left in the source while git changes its files, with the tag that it changes them to. */
const changing = ({ source }) => path.join(source, '.git', 'changing');

/** Stops when a file of someone else is in the source. `own` are the files there that the command and the build write, and a folder with a / at its end. */
export async function checkSource(p, git, address, own) {
  const at = (name) => path.join(p.source, '.git', name);
  if (!fs.existsSync(at('config')) || !fs.readFileSync(at('config'), 'utf8').includes(address)) {
    const other = filesIn(p.source).find((name) => !name.startsWith(`.git${path.sep}`));
    if (other) throw stopFor(path.join(p.source, other));
    return;
  }
  // Of a git that was cut off. No other run is here now.
  for (const name of ['index.lock', 'shallow.lock', 'config.lock']) fs.rmSync(at(name), { force: true });
  const names = async (...args) => (await git(...args)).split('\0').filter(Boolean);
  const changed = await names('--no-optional-locks', 'status', '--porcelain', '-z', '--no-renames', '--untracked-files=all');
  const written = new Set(own);
  const isOwn = (name) => written.has(name) || own.some((one) => one.endsWith('/') && name.startsWith(one));
  if (fs.existsSync(changing(p))) for (const name of await names('ls-tree', '-r', '-z', '--name-only', fs.readFileSync(changing(p), 'utf8'))) written.add(name);
  // Two letters say what happened to a file. One that is gone cannot be lost.
  const other = changed.filter((line) => /[^D ]/.test(line.slice(0, 2))).map((line) => line.slice(3)).find((name) => !isOwn(name));
  if (other) throw stopFor(path.join(p.source, other));
}

/** Changes the source to a tag. What an earlier run added goes. The packages stay, since git ignores them. */
export async function changeSource(p, git, tag) {
  fs.writeFileSync(changing(p), tag);
  await git('checkout', '--quiet', '--force', '--detach', tag);
  await git('clean', '-fdq');
  fs.rmSync(changing(p));
}

/**
 * Puts a whole build in place of the one before. T3 keeps the folder, not what is in it, and loads the new one by
 * itself. The build before comes back when anything goes wrong, and `settle` ends what was cut off. `check` can still
 * end it: it comes after all that a busy disk can hold up, and right before anything moves.
 */
export function publish(p, made, about, check = () => {}) {
  checkBuilds(p);
  const files = filesIn(made);
  fs.rmSync(p.old, { recursive: true, force: true });
  try {
    // Before anything moves, because a full disk shows here.
    fs.writeFileSync(p.next, JSON.stringify({ ...about, files, before: readJson(p.receipt)?.files ?? [] }), { flush: true });
    check();
    if (there(p.ready)) fs.renameSync(p.ready, p.old);
    fs.renameSync(made, p.ready);
    fs.renameSync(p.next, p.receipt);
  } catch (err) {
    if (there(p.old)) {
      fs.rmSync(p.ready, { recursive: true, force: true });
      fs.renameSync(p.old, p.ready);
    }
    fs.rmSync(p.next, { force: true });
    throw err;
  }
  try {
    fs.rmSync(p.old, { recursive: true, force: true });
  } catch {
    // The new build is in place. The next run removes the rest.
  }
}

/** Removes all that the command made, and the folder when nothing else is in it. A file of someone else stops it before, and `check` looks for one outside the builds. Gives back whether the folder is gone. */
export async function takeAway(p, check) {
  await alone(p, async () => {
    settle(p);
    checkBuilds(p);
    await check();
    // The receipt last: until then another run knows whose files these are.
    for (const file of [p.old, p.unpacked, p.prepared, p.halfPrepared, p.ready, p.archives, p.source, p.packages, p.log, p.next, p.receipt]) fs.rmSync(file, { recursive: true, force: true });
  });
  for (const file of [p.lock, `${p.lock}-journal`, p.mark, path.join(p.folder, NOBODYS)]) fs.rmSync(file, { force: true });
  try {
    fs.rmdirSync(p.folder);
    return true;
  } catch (err) {
    if (err.code !== 'ENOTEMPTY' && err.code !== 'EEXIST') throw err;
    return false;
  }
}
