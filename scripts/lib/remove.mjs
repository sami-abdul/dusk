/** `scripts/remove.sh`: takes this copy off the computer, and keeps what is the person's in one folder. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { changedInArchive, copyFiles, followedFiles, isCheckout, MADE, onlyHere, PARTS } from './code.mjs';
import { holdsInbox, isCopy, keepCopy, sizeOf, stamp } from './copies.mjs';
import { rightsProblem, roomProblem } from './make.mjs';
import { again, APP, command, ROOT, systemProblem, userProblem } from './product.mjs';
import { howItRuns, keepRunning, LOG, logOf, MAC, otherCopy, quit, refuseServiceByHand, servicesOf } from './running.mjs';
import { SETTINGS, settingsFolders } from './settings.mjs';
import { run, tail } from './shell.mjs';
import { agree, helpOf, inWords, main, options, say, step, Stop, toTheEnd } from './talk.mjs';
import { alone, currentVersion, folderOf, places } from './versions.mjs';

const HOME = os.homedir();
/** What the server keeps in `data`. */
const KEPT = /^(command-inbox\.sqlite.*|vapid\.json|running\.json.*|connectors|uploads|tmp)$/;
const namesIn = (folder) => (fs.existsSync(folder) ? fs.readdirSync(folder) : []);
const settingsFiles = () => settingsFolders().flatMap((folder) => SETTINGS.map((name) => path.join(folder, name))).filter((file) => fs.existsSync(file));

/** The files that came with this copy, those of them that were changed, and why the code has to stay, if it has to. */
async function codeOf(p) {
  if (isCheckout(p.root)) {
    const stays = await onlyHere(p.root);
    return { came: stays ? [] : await followedFiles(p.root), changed: [], stays };
  }
  const version = currentVersion(p);
  const was = await changedInArchive(p.root, version && folderOf(p, version));
  if (!was) return { came: [], changed: [], stays: 'nothing says which of the files came with it' };
  return { ...was, changed: was.changed.filter((name) => fs.existsSync(path.join(p.root, name))), stays: null };
}

// ---- Deleting ----

/** What the system did not let this delete, with its reason. */
const stuck = new Map();
const isStuck = (at) => [...stuck.keys()].some((one) => at === one || at.startsWith(`${one}/`));

/** Does one part. When the system refuses it the others go on, so a person gets one list of what is left. */
function attempt(at, work) {
  try {
    work();
  } catch (err) {
    stuck.set(at, err.message);
  }
}

const drop = (at, recursive = false) => attempt(at, () => fs.rmSync(at, { recursive, force: true }));

/** Deletes a folder that nothing is in any more, and says whether it is gone. */
function removeEmpty(folder) {
  try {
    if (namesIn(folder).join() === '.DS_Store') fs.rmSync(path.join(folder, '.DS_Store'));
    // A person can keep it on another disk, with a link here.
    if (!namesIn(folder).length && fs.lstatSync(folder).isSymbolicLink()) fs.unlinkSync(folder);
    else fs.rmdirSync(folder);
  } catch {
    // Something else is in it, or it is gone already.
  }
  return !fs.existsSync(folder);
}

/** Deletes the files, and then the folders they leave empty, the deepest ones first. */
function removeFiles(root, names) {
  for (const name of names) drop(path.join(root, name));
  const folders = new Set(names.flatMap((name) => name.split('/').slice(0, -1).map((_, index, parts) => parts.slice(0, index + 1).join('/'))));
  for (const name of [...folders].sort((a, b) => b.split('/').length - a.split('/').length)) removeEmpty(path.join(root, name));
}

/** Deletes what is the product's in its folder. What it does not know stays. */
function deleteFrom(p, code) {
  attempt(p.data, () => namesIn(p.data).filter((name) => KEPT.test(name)).forEach((name) => drop(path.join(p.data, name), true)));
  attempt(p.backups, () => namesIn(p.backups).filter(isCopy).forEach((name) => drop(path.join(p.backups, name), true)));
  for (const folder of [p.data, p.backups]) removeEmpty(folder);
  for (const at of [p.versions, `${p.data}.restoring`, `${p.data}.restoring.part`, ...MADE.map((name) => path.join(p.root, name))]) drop(at, true);
  if (code.stays) return;
  removeFiles(p.root, code.came);
  drop(path.join(p.root, '.git'), true);
  if (!removeEmpty(p.root) && !namesIn(p.root).length) drop(p.root, true);
}

/** What is left in the folder that is the person's, by name. */
function theirsIn(root) {
  const ours = [...PARTS, 'data', 'backups'];
  const inside = (name) => {
    try {
      return fs.readdirSync(path.join(root, name), { recursive: true, withFileTypes: true })
        .filter((entry) => !entry.isDirectory()).map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)));
    } catch {
      // A file, or a folder that nobody may read.
      return [name];
    }
  };
  return namesIn(root).flatMap((name) => (ours.includes(name) ? inside(name) : [name])).filter((name) => !isStuck(path.join(root, name))).sort();
}

// ---- The command ----

/** Where pnpm keeps what it fetched. A setting can put that anywhere, and pnpm notes the folder in what it installs. */
function packageStores(p) {
  const notes = [p.root, ...namesIn(p.versions).map((name) => path.join(p.versions, name))].map((folder) => path.join(folder, 'node_modules', '.modules.yaml'));
  const noted = notes.filter((file) => fs.existsSync(file)).map((file) => /"?storeDir"?: *"?([^"\n]+)/.exec(fs.readFileSync(file, 'utf8'))?.[1]);
  const usual = ['.local/share/pnpm/store', 'Library/pnpm/store'].map((name) => path.join(HOME, name));
  return new Set([...noted.filter(Boolean).map((store) => path.dirname(store)), ...usual]);
}

/** What other programs fetched for this one and may use elsewhere too. */
function sharedFolders(p, dictation) {
  const models = path.join(HOME, '.cache/huggingface/hub');
  return [
    ...[...packageStores(p)].map((folder) => ['The packages it fetched, which your own projects share if you use pnpm', folder]),
    ...(dictation ? [['The packages that uv keeps for every project', path.join(HOME, '.cache/uv')]] : []),
    ...namesIn(models).filter((name) => /faster-whisper/.test(name)).map((name) => ['The speech model of dictation', path.join(models, name)]),
  ].filter(([, folder]) => fs.existsSync(folder)).map(([what, folder]) => `  ${what}: ${folder}`);
}

const list = (names) => [...names.slice(0, 12).map((name) => `  ${name}`), ...(names.length > 12 ? [`  and ${names.length - 12} more`] : [])];

async function remove(p, given) {
  const services = servicesOf(p.root);
  refuseServiceByHand(services);
  const runner = await howItRuns(p);
  // Going back to an older version was cut off, and its inbox waits under this name.
  if (!fs.existsSync(p.data) && fs.existsSync(`${p.data}.restoring`)) fs.renameSync(`${p.data}.restoring`, p.data);
  const code = await step('Looking at what is here', () => codeOf(p));
  const shared = otherCopy(p.root);
  const settings = shared ? [] : settingsFiles();
  const logs = [...new Set([...services.map(logOf), ...(shared ? [] : [LOG])])].filter((file) => file && fs.existsSync(file));
  const dictation = fs.existsSync(path.join(p.root, 'voice', '.venv'));
  const fetched = sharedFolders(p, dictation);
  const older = namesIn(p.backups).filter(isCopy).sort();
  const inbox = fs.existsSync(p.inbox) && 'your inbox';
  const mine = [inbox, settingsFiles().length && 'your settings', code.changed.length && 'the files you changed',
    older.length && 'the copies in backups/'].filter(Boolean);
  const copy = !given['keep-nothing'] && mine.length ? path.join(HOME, `${APP.toLowerCase()}-copy-${stamp()}`) : null;
  const otherDisk = fs.statSync(p.root).dev !== fs.statSync(HOME).dev;
  const full = copy && roomProblem(HOME, sizeOf(p.data) + (otherDisk ? sizeOf(p.backups) : 0));
  if (full) throw new Stop(`${full}\nTo remove it without a copy of your inbox, run:${again('--keep-nothing')}`);

  const here = code.stays ? `${inWords([inbox, 'what was built'].filter(Boolean))} in ${p.root}` : p.root;
  say('', `This takes ${APP} off this computer. It deletes`, ...[here, ...settings, ...services.map(({ file }) => file), ...logs].map((name) => `  ${name}`), '',
    code.stays ? `The code in that folder stays, because ${code.stays}.` : 'Files in that folder that did not come with it stay.',
    copy ? `First it copies ${inWords(mine)} to\n  ${copy}` : mine.length ? `It keeps no copy of ${inWords(mine)}. What it deletes is gone for good.` : 'There is no inbox here to keep.', '');
  if (!(await agree(`Remove ${APP}?`, given.yes, 'no'))) return say('Nothing was changed.');

  // A folder that is gone cannot be the one this works in.
  process.chdir(HOME);
  await toTheEnd(async () => {
    try {
      if (runner) await step(`Stopping ${APP}`, () => quit(p, runner));
      for (const { file, name } of services) if (fs.existsSync(file)) await keepRunning(p.root, 'uninstall', name);
      if (copy) {
        await step('Copying what is yours', async () => {
          await keepCopy(p, path.basename(copy), HOME);
          copyFiles(p.root, path.join(copy, 'your-files'), code.changed);
          if (older.length) fs.mkdirSync(path.join(copy, 'backups'), { mode: 0o700 });
          for (const name of older) await run('mv', [path.join(p.backups, name), path.join(copy, 'backups', name)]);
        });
      }
    } catch (err) {
      throw new Stop(`This went wrong, and nothing of yours was deleted:\n${tail(err.output ?? err.message)}\n` +
        `${copy && fs.existsSync(copy) ? `What was copied until then is in ${copy}\n` : ''}` +
        `When that is mended, run this again:${again()}${runner ? `\nTo use ${APP} again instead, run:\n  ${command(p.root, 'install.sh')}` : ''}`);
    }
    await step(`Deleting ${APP}`, async () => {
      [...settings, ...logs].forEach((file) => drop(file));
      if (!shared) settingsFolders().forEach(removeEmpty);
      deleteFrom(p, code);
      if (stuck.size) throw new Error('Something is left.');
    }).catch((err) => {
      if (!stuck.size) throw err;
    });
  });

  if (stuck.size) {
    process.exitCode = 1;
    say('', `${APP} is removed, but this could not be deleted:`, ...list([...stuck.keys()]), `The system says: ${[...stuck.values()][0]}`, 'Delete it yourself.');
  } else say('', `${APP} is removed.`);
  if (copy) {
    const holder = [copy, ...older.toReversed().map((name) => path.join(copy, 'backups', name))].find(holdsInbox);
    say(`What is yours is in ${copy}`, ...(holder ? [`To use it again, install ${APP} and run there: sh scripts/start-over.sh --with "${holder}"`] : []),
      'It holds your access to connected accounts too. Delete it when you no longer need it.');
  }
  if (code.stays) say('', `The code is still in ${p.root}, because ${code.stays}.`);
  if (shared) say('', `Your settings stay, because ${APP} in ${shared} uses them.`);
  const theirs = code.stays ? [] : theirsIn(p.root);
  if (theirs.length) say('', `These files did not come with ${APP} and are still in ${p.root}:`, ...list(theirs));
  for (const folder of shared ? [] : settingsFolders()) {
    const others = namesIn(folder).filter((name) => !isStuck(path.join(folder, name)));
    if (others.length) say('', `Other files are still in ${folder}:`, ...list(others));
  }
  say('', 'Some things only you can remove, if you set them up:',
    `  In T3 Code, on each computer you connected: the entry ${APP}, or Inbox from an earlier version, under Settings, Sharing & access`,
    '  At accounts such as Slack or Google: the access you gave',
    '  In your browser and on your phone: the icon, and the permission to notify you',
    ...(MAC ? ['  In System Settings, under Privacy & Security: Full Disk Access for Node.js'] : []),
    ...fetched,
    ...(fs.existsSync(p.root) ? [] : ['', 'If this terminal is still in the folder that is gone, run: cd']));
}

await main(async () => {
  const given = options({ '--yes': 'flag', '--keep-nothing': 'flag' }, helpOf('remove.sh'));
  const p = places(ROOT);
  const problem = systemProblem() ?? userProblem() ?? rightsProblem(p.root);
  if (problem) throw new Stop(problem);
  await alone(p, () => remove(p, given));
});
