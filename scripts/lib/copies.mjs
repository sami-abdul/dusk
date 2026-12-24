/** Copies of the inbox and the settings, in `backups`, which only their owner can read. */
import fs from 'node:fs';
import path from 'node:path';
import { SETTINGS, settingsFolders } from './settings.mjs';
import { run } from './shell.mjs';
import { fill, inPlace, readJson } from './versions.mjs';

const KEPT = 3;

/** A moment as the first part of a name, in the time of this computer. */
export const stamp = (now = new Date()) => {
  const two = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;
};

/** Whether something in `backups` has a name from here. */
export const isCopy = (name) => /^\d{4}-\d\d-\d\d-\d{6}-[a-z-]+(\.part)?$/.test(name);

/** The name of a copy made now. Two in one second get names in their order too. */
export function nameCopy(p, reason) {
  const names = fs.existsSync(p.backups) ? fs.readdirSync(p.backups) : [];
  const now = new Date();
  while (names.some((name) => name.startsWith(stamp(now)))) now.setSeconds(now.getSeconds() + 1);
  return `${stamp(now)}-${reason}`;
}

/** The bytes in a folder. A link in it counts for nothing, also one that leads to a folder, which a recursive read of Node.js would follow. */
export const sizeOf = (folder) => fs.existsSync(folder)
  ? fs.readdirSync(folder, { withFileTypes: true }).reduce((sum, entry) => {
    const at = path.join(folder, entry.name);
    return sum + (entry.isDirectory() ? sizeOf(at) : entry.isFile() ? fs.statSync(at).size : 0);
  }, 0)
  : 0;

const settings = () => [...settingsFolders(), process.env.COMMAND_INBOX_CONFIG].filter((at) => at && fs.existsSync(at));

/** Copies settings as files of their own, also when a person keeps them elsewhere and has links here. */
async function copySettings(from, to) {
  await run('cp', ['-RPp', fs.realpathSync(from), to]);
  for (const name of fs.statSync(to).isDirectory() ? SETTINGS : []) {
    const [original, file] = [path.join(from, name), path.join(to, name)];
    if (!fs.existsSync(original) || !fs.lstatSync(file).isSymbolicLink()) continue;
    fs.unlinkSync(file); // On Node 24.0 rmSync leaves a link to nothing.
    fs.copyFileSync(original, file);
  }
}

const copyInside = (from, to) => run('cp', ['-RPp', `${from}/.`, to]);
const toDisk = () => run('sync', []).catch(() => {});

/** Says in a copy which version used that inbox last, because an older one must never open it. */
function sign(p, folder) {
  const { commit, time } = inPlace(p) ?? {};
  if (commit) fs.writeFileSync(path.join(folder, 'version.json'), JSON.stringify({ commit, time }));
}

/** The version that used the inbox of a copy last, or null when the copy does not say. */
export const usedBy = (folder) => readJson(path.join(folder, 'version.json'));

/** Whether a folder is a copy with an inbox in it. */
export const holdsInbox = (folder) => fs.existsSync(path.join(folder, 'data', 'command-inbox.sqlite'));

/** Copies the inbox and the settings while nothing has the inbox open. Until it is whole it has another name. */
export async function keepCopy(p, name, into = p.backups) {
  const folder = path.join(into, name);
  const making = `${folder}.part`;
  fs.mkdirSync(into, { recursive: true, mode: 0o700 });
  fs.mkdirSync(making, { mode: 0o700 });
  await fill([making], async () => {
    fs.mkdirSync(path.join(making, 'data'), { mode: 0o700 });
    if (fs.existsSync(p.data)) await copyInside(p.data, path.join(making, 'data'));
    fs.rmSync(path.join(making, 'data', 'running.json'), { force: true });
    for (const from of settings()) await copySettings(from, path.join(making, `settings-${path.basename(from)}`));
    sign(p, making);
    await toDisk();
  });
  fs.renameSync(making, folder);
  return folder;
}

/**
 * Puts the inbox of a copy in place, or an empty one, and keeps the one that was there as another copy.
 * The new one is made whole first, so at any moment either the old inbox or the new one is there, and the
 * launcher finishes the last step when this is cut off right before it.
 */
export async function putBack(p, copy, reason) {
  const waiting = `${p.data}.restoring`;
  for (const old of [`${waiting}.part`, waiting]) fs.rmSync(old, { recursive: true, force: true });
  fs.mkdirSync(`${waiting}.part`, { mode: 0o700 });
  await fill([`${waiting}.part`], async () => {
    if (copy) await copyInside(path.resolve(p.backups, copy, 'data'), `${waiting}.part`);
    await toDisk();
  });
  fs.renameSync(`${waiting}.part`, waiting);
  const newer = path.join(p.backups, nameCopy(p, reason));
  fs.mkdirSync(newer, { recursive: true, mode: 0o700 });
  sign(p, newer);
  if (fs.existsSync(p.data)) fs.renameSync(p.data, path.join(newer, 'data'));
  fs.renameSync(waiting, p.data);
  return newer;
}

/** Takes a `putBack` back: the inbox it kept in `before` goes in place again. Nothing is copied, so this needs no room. */
export function undo(p, before) {
  const useless = `${p.data}.restoring.part`;
  fs.rmSync(useless, { recursive: true, force: true });
  if (fs.existsSync(p.data)) fs.renameSync(p.data, useless);
  if (fs.existsSync(path.join(before, 'data'))) fs.renameSync(path.join(before, 'data'), p.data);
  for (const folder of [before, useless]) fs.rmSync(folder, { recursive: true, force: true });
}

/** Keeps the newest copies that updates made, and every copy that was made for another reason. */
export function removeOldCopies(p, keep = []) {
  const made = fs.existsSync(p.backups) ? fs.readdirSync(p.backups).sort() : [];
  const old = ['before-update', 'failed-update'].flatMap((reason) => made.filter((name) => name.endsWith(`-${reason}`)).slice(0, -KEPT));
  for (const name of [...old, ...made.filter((one) => one.endsWith('.part'))]) {
    if (!keep.includes(name)) fs.rmSync(path.join(p.backups, name), { recursive: true, force: true });
  }
}
