/** Copies of the inbox and the settings, in `backups`, which only their owner can read. */
import fs from 'node:fs';
import path from 'node:path';
import { settingsFolders } from './settings.mjs';
import { run } from './shell.mjs';
import { buildOf, currentVersion, folderOf } from './versions.mjs';

const KEPT = 3;

const stamp = (now) => {
  const two = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;
};

/** The name of a copy made now. Two in one second get names in their order too. */
export function nameCopy(p, reason) {
  const names = fs.existsSync(p.backups) ? fs.readdirSync(p.backups) : [];
  const now = new Date();
  while (names.some((name) => name.startsWith(stamp(now)))) now.setSeconds(now.getSeconds() + 1);
  return `${stamp(now)}-${reason}`;
}

export const sizeOf = (folder) => fs.existsSync(folder)
  ? fs.readdirSync(folder, { recursive: true, withFileTypes: true })
    .reduce((sum, entry) => sum + (entry.isFile() ? fs.statSync(path.join(entry.parentPath, entry.name)).size : 0), 0)
  : 0;

const settings = () => [...settingsFolders(), process.env.COMMAND_INBOX_CONFIG].filter((at) => at && fs.existsSync(at));
const copyInside = (from, to) => run('cp', ['-RPp', `${from}/.`, to]);
const toDisk = () => run('sync', []).catch(() => {});

/** Says in a copy which version used that inbox last, because an older one must never open it. */
function sign(p, folder) {
  const version = currentVersion(p);
  const { commit, time } = buildOf(version ? folderOf(p, version) : p.root) ?? {};
  if (commit) fs.writeFileSync(path.join(folder, 'version.json'), JSON.stringify({ commit, time }));
}

/** Copies the inbox and the settings while nothing has the inbox open. Until it is whole it has another name. */
export async function keepCopy(p, name) {
  const folder = path.join(p.backups, name);
  const making = `${folder}.part`;
  fs.mkdirSync(p.backups, { recursive: true, mode: 0o700 });
  fs.mkdirSync(making, { mode: 0o700 });
  fs.mkdirSync(path.join(making, 'data'), { mode: 0o700 });
  if (fs.existsSync(p.data)) await copyInside(p.data, path.join(making, 'data'));
  fs.rmSync(path.join(making, 'data', 'running.json'), { force: true });
  for (const from of settings()) await run('cp', ['-RPp', from, path.join(making, `settings-${path.basename(from)}`)]);
  sign(p, making);
  await toDisk();
  fs.renameSync(making, folder);
  return folder;
}

/**
 * Puts the inbox of a copy in place and keeps the one that was there as another copy. A copy of the
 * copy is made first, so at any moment either the old inbox or the new one is whole, and the launcher
 * finishes the last step when this is cut off right before it.
 */
export async function putBack(p, copy, reason) {
  const waiting = `${p.data}.restoring`;
  for (const old of [`${waiting}.part`, waiting]) fs.rmSync(old, { recursive: true, force: true });
  fs.mkdirSync(`${waiting}.part`, { mode: 0o700 });
  await copyInside(path.resolve(p.backups, copy, 'data'), `${waiting}.part`);
  await toDisk();
  fs.renameSync(`${waiting}.part`, waiting);
  const newer = path.join(p.backups, nameCopy(p, reason));
  fs.mkdirSync(newer, { mode: 0o700 });
  sign(p, newer);
  if (fs.existsSync(p.data)) fs.renameSync(p.data, path.join(newer, 'data'));
  fs.renameSync(waiting, p.data);
  return newer;
}

/** Keeps the newest copies that updates made, and every copy that was made for another reason. */
export function removeOldCopies(p, keep = []) {
  const made = fs.existsSync(p.backups) ? fs.readdirSync(p.backups).sort() : [];
  const old = ['before-update', 'failed-update'].flatMap((reason) => made.filter((name) => name.endsWith(`-${reason}`)).slice(0, -KEPT));
  for (const name of [...old, ...made.filter((one) => one.endsWith('.part'))]) {
    if (!keep.includes(name)) fs.rmSync(path.join(p.backups, name), { recursive: true, force: true });
  }
}
