/** `scripts/remove.sh`: takes this copy off the computer, and keeps what is the person's in one folder. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { changedInArchive, copyFiles, followedFiles, isCheckout, MADE, onlyHere, PARTS, removeAllEmpty, removeEmpty, removeFiles } from './code.mjs';
import { holdsInbox, isCopy, keepCopy, sizeOf, stamp } from './copies.mjs';
import { busy, isOurs, placesIn } from './inside-t3-folder.mjs';
import { removeBuild } from './inside-t3.mjs';
import { findPnpm, megabytes, PNPM, rightsProblem, roomProblem, storesOutside } from './make.mjs';
import { again, APP, command, ROOT, systemProblem, typed, userProblem } from './product.mjs';
import { howItRuns, keepRunning, LOG, logOf, MAC, otherCopy, quit, refuseServiceByHand, servicesOf } from './running.mjs';
import { namedT3Folders, SETTINGS, settingsFolders } from './settings.mjs';
import { run, tail } from './shell.mjs';
import { unusedFrontendFolder } from './t3-data.mjs';
import { agree, helpOf, inWords, main, options, say, step, Stop, toTheEnd } from './talk.mjs';
import { alone, currentVersion, folderOf, places, readJson } from './versions.mjs';

const HOME = os.homedir();
/** What the server keeps in `data`. */
const KEPT = /^(command-inbox\.sqlite.*|vapid\.json|running\.json.*|connectors|uploads|tmp)$/;
const namesIn = (folder) => (fs.existsSync(folder) ? fs.readdirSync(folder) : []);
const settingsFiles = () => settingsFolders().flatMap((folder) => SETTINGS.map((name) => path.join(folder, name))).filter((file) => fs.existsSync(file));

/**
 * The files that came with this copy, those of them that were changed, and why the code has to stay, if it
 * has to. `git` says that the repository in the folder came with it too, and is not one a person made there.
 */
async function codeOf(p) {
  if (isCheckout(p.root)) {
    const stays = await onlyHere(p.root);
    return { came: stays ? [] : await followedFiles(p.root), changed: [], stays, git: true };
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

/** Only the default folder is known. Never follow a link to somebody else's folder. */
function ourInterface(p) {
  try {
    return fs.lstatSync(p.folder).isDirectory() && isOurs(p);
  } catch {
    return false;
  }
}

/** A build or a change in T3 since the question can keep the folder. Other failures go in the usual list. */
async function deleteInterface(p, named) {
  const unused = () => {
    const now = namedT3Folders();
    return now && ourInterface(p) && unusedFrontendFolder([...named, ...now], p.folder);
  };
  if (!unused()) return;
  const changed = new Error('T3 may need the interface now.');
  try {
    const gone = await removeBuild(p, () => {
      if (!unused()) throw changed;
    });
    if (!gone) return `${typed(p.folder)} has other files in it, and those stay.`;
  } catch (err) {
    if (err.otherFile) return `${typed(p.folder)} stays because ${typed(err.otherFile)} did not come with ${APP}.`;
    if (err !== changed && err.why !== 'busy') stuck.set(p.folder, err.message);
  }
}

/** Deletes what is the product's in its folder. What it does not know stays. */
function deleteFrom(p, code) {
  attempt(p.data, () => namesIn(p.data).filter((name) => KEPT.test(name)).forEach((name) => drop(path.join(p.data, name), true)));
  attempt(p.backups, () => namesIn(p.backups).filter(isCopy).forEach((name) => drop(path.join(p.backups, name), true)));
  for (const folder of [p.data, p.backups]) removeEmpty(folder);
  for (const at of [p.versions, `${p.data}.restoring`, `${p.data}.restoring.part`, ...MADE.map((name) => path.join(p.root, name))]) drop(at, true);
  if (code.stays) return;
  removeFiles(p.root, code.came, drop);
  // The update command of an older version left the folders of what it deleted, also of three parts that are no more.
  for (const name of ['.agents', '.claude', '.github', ...PARTS]) removeAllEmpty(path.join(p.root, name));
  if (code.git) drop(path.join(p.root, '.git'), true);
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

/** What is in a folder of another program. One that this user may not read must not end a removal. */
function pathsIn(folder) {
  try {
    return fs.readdirSync(folder).map((name) => path.join(folder, name));
  } catch {
    return [];
  }
}

/** How big folders are together, to go behind their name, or nothing when some of it cannot be read. */
function sizeInWords(...folders) {
  try {
    return `, ${megabytes(folders.reduce((sum, folder) => sum + sizeOf(folder), 0))}`;
  } catch {
    return '';
  }
}

/** The packages of a copy that has them outside its folder, and the pnpm that npm fetched for it there. */
async function packagesOutside(p) {
  const stores = storesOutside(p);
  if (!stores.length) return [];
  const isPnpm = (folder) => String(readJson(path.join(folder, 'package.json'))?._npx?.packages) === PNPM;
  const folders = [...stores, ...pathsIn(path.join(HOME, '.npm', '_npx')).filter(isPnpm)];
  // When the builds use a pnpm of the person's own, most of it can be theirs, and counting it takes long.
  const isShared = await findPnpm(p).then((found) => found.length === 1, () => false);
  const size = isShared ? '' : sizeInWords(...folders);
  return [`  The folders with the packages it fetched${size}: ${inWords(folders.map(typed))}`, `    ${APP} cannot tell whether other projects here use them too.`];
}

/** What other programs fetched for this one and may use elsewhere too. */
async function sharedFolders(p) {
  const [models, packages] = [path.join(HOME, '.cache/huggingface/hub'), path.join(HOME, '.cache/uv')];
  return [
    ...await packagesOutside(p),
    ...(fs.existsSync(path.join(p.root, 'voice', '.venv')) && fs.existsSync(packages) ? [`  The packages that uv keeps for every project: ${packages}`] : []),
    ...pathsIn(models).filter((folder) => /faster-whisper/.test(path.basename(folder))).map((folder) => `  The speech model of dictation${sizeInWords(folder)}: ${folder}`),
  ];
}

const list = (names) => [...names.slice(0, 12).map((name) => `  ${name}`), ...(names.length > 12 ? [`  and ${names.length - 12} more`] : [])];

async function remove(p, given) {
  const services = servicesOf(p.root);
  refuseServiceByHand(services);
  const runner = await howItRuns(p);
  // Going back to an older version was cut off, and its inbox waits under this name.
  if (!fs.existsSync(p.data) && fs.existsSync(`${p.data}.restoring`)) fs.renameSync(`${p.data}.restoring`, p.data);
  const [code, fetched] = await step('Looking at what is here', async () => [await codeOf(p), await sharedFolders(p)]);
  const shared = otherCopy(p.root);
  const inside = placesIn(path.join(HOME, `.${APP.toLowerCase()}-inside-t3`));
  const named = !shared && ourInterface(inside) ? namedT3Folders() : null;
  let takeInside = false;
  if (unusedFrontendFolder(named, inside.folder)) attempt(inside.folder, () => { takeInside = !busy(inside); });
  const settings = shared ? [] : settingsFiles();
  const logs = [...new Set([...services.map(logOf), ...(shared ? [] : [LOG])])].filter((file) => file && fs.existsSync(file));
  const older = namesIn(p.backups).filter(isCopy).sort();
  const inbox = fs.existsSync(p.inbox) && 'your inbox';
  const personal = [inbox, settingsFiles().length && 'your settings'].filter(Boolean);
  const extra = [code.changed.length && 'the files you changed', older.length && 'the copies in backups/'].filter(Boolean);
  const mine = [...personal, ...extra];
  const copy = !given['keep-nothing'] && mine.length ? path.join(HOME, `${APP.toLowerCase()}-copy-${stamp()}`) : null;
  const kept = [...personal, (personal.length || older.length) && 'the sign-ins of your connected tools', ...extra].filter(Boolean);
  const otherDisk = fs.statSync(p.root).dev !== fs.statSync(HOME).dev;
  const full = copy && roomProblem(HOME, sizeOf(p.data) + (otherDisk ? sizeOf(p.backups) : 0));
  if (full) throw new Stop(`${full}\nTo remove it without a copy of your inbox, run:${again('--keep-nothing')}`);

  const here = code.stays ? `${inWords([inbox, 'what was built'].filter(Boolean))} in ${p.root}` : p.root;
  say('', `This takes ${APP} off this computer. It deletes`, ...[here, ...settings, ...services.map(({ file }) => file), ...logs].map((name) => `  ${name}`),
    ...(takeInside ? [`  ${typed(inside.folder)}${sizeInWords(inside.folder)}`] : []), '',
    code.stays ? `The code in that folder stays, because ${code.stays}.` : 'Files in that folder that did not come with it stay.',
    copy ? `First it copies ${inWords(kept)} to\n  ${copy}` : mine.length ? `It keeps no copy of ${inWords(mine)}. What it deletes is gone for good.` : 'There is no inbox here to keep.', '');
  if (!(await agree(`Remove ${APP}?`, given.yes, 'no'))) return say('Nothing was changed.');

  // A folder that is gone cannot be the one this works in.
  process.chdir(HOME);
  let insideKept;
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
      if (takeInside) insideKept = await deleteInterface(inside, named);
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
    say(`What is yours is in ${copy}`, ...(holder ? [`To use it again, install ${APP} in the same folder and run: ${command(p.root, `start-over.sh --with ${typed(holder)}`)}`] : []),
      'It holds your access to connected accounts too. Delete it when you no longer need it.');
  }
  if (code.stays) say('', `The code is still in ${p.root}, because ${code.stays}.`);
  if (shared) say('', `Your settings stay, because ${APP} in ${shared} uses them.`);
  if (insideKept) say('', insideKept);
  const theirs = code.stays ? [] : theirsIn(p.root);
  if (theirs.length) say('', `These files did not come with ${APP} and are still in ${p.root}:`, ...list(theirs));
  for (const folder of shared ? [] : settingsFolders()) {
    const others = namesIn(folder).filter((name) => !isStuck(path.join(folder, name)));
    if (others.length) say('', `Other files are still in ${folder}:`, ...list(others));
  }
  // As the server calls itself there: `clientName` in server/src/this-computer.ts.
  const computer = os.hostname().replace(/[\u0000-\u001f\u007f]+/g, '').trim().replace(/\.local$/i, '').slice(0, 64);
  const name = computer ? `${APP} on ${computer}` : APP;
  say('', 'Some things only you can remove, if you set them up:',
    `  In T3 Code, on each computer you connected: every entry that says ${name} under Settings, Sharing & access`,
    `    An older one can say another name this computer had, or only ${APP}, Inbox or t3 pair.`,
    ...(!insideKept && ourInterface(inside) && !isStuck(inside.folder) ? [shared
      ? `  ${typed(inside.folder)} stays for ${APP} in ${shared}.`
      : `  In T3 Code on this computer: choose View > Restore Bundled Frontend, then delete ${typed(inside.folder)}`] : []),
    '  At accounts such as Slack or Google: the access you gave',
    '  In your browser and on your phone: the icon, and the permission to notify you',
    ...(MAC ? ['  In System Settings, under Privacy & Security: Full Disk Access for Node.js'] : []),
    ...fetched,
    '', `Close the pages of ${APP} that are still open in your browser.`,
    ...(fs.existsSync(p.root) ? [] : ['', 'If this terminal is still in the folder that is gone, run: cd']));
}

await main(async () => {
  const given = options({ '--yes': 'flag', '--keep-nothing': 'flag' }, helpOf('remove.sh'));
  const p = places(ROOT);
  const problem = systemProblem() ?? userProblem() ?? rightsProblem(p.root);
  if (problem) throw new Stop(problem);
  await alone(p, () => remove(p, given));
});
