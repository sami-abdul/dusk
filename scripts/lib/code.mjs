/** Where the files of a version come from, which version a folder holds, and what was changed in it. */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { again, command, ROOT, typed } from './product.mjs';
import { find, run, tail } from './shell.mjs';
import { inWords, stopped, Stop } from './talk.mjs';

/**
 * Everything at the top of an archive. The folder a person unpacked it in may hold other things too, and
 * those are never read, copied or deleted.
 */
export const PARTS = [
  '.gitignore', 'CLAUDE.md', 'DESIGN.md', 'LICENSE', 'NOTICES.md', 'PRODUCT.md', 'README.md', 'docs', 'openspec',
  'package.json', 'packages', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'scripts', 'server', 'voice', 'web',
];

/** What an install, a build by hand and dictation make next to those files. */
export const MADE = [
  'node_modules', ...['packages/shared', 'server', 'web'].flatMap((part) => [`${part}/node_modules`, `${part}/dist`]),
  'web/tsconfig.tsbuildinfo', 'voice/.venv', 'voice/__pycache__',
];

const VERSION_FILE = 'scripts/lib/version.txt';

/** What the version file says. `git archive` fills it in, on the pages of the repository too. In a checkout it says nothing. */
function readVersion(folder) {
  const file = path.join(folder, VERSION_FILE);
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const [commit, time] = ['commit', 'time'].map((name) => new RegExp(`^${name} (\\w+)$`, 'm').exec(text)?.[1]);
  return commit ? { commit, time: Number(time) } : null;
}

/** Whether git brings the versions here. It does not in an unpacked archive that a person keeps in a repository of their own. */
export const isCheckout = (folder) => fs.existsSync(path.join(folder, '.git')) && !readVersion(folder);

function git(folder, ...args) {
  return run('git', ['-C', folder, ...args]).catch((err) => {
    if (err instanceof Stop) throw err;
    throw new Stop(err.code === 'ENOENT'
      ? `This copy is a git checkout, and there is no git on this computer. Install git, then run this again:${again()}`
      : `Nothing was changed. git says:\n${tail(err.output, 4)}`);
  });
}

// ---- Which version a folder holds ----

/** The commit a version is made from, and its time. */
export async function versionOf(folder) {
  if (!isCheckout(folder)) return readVersion(folder);
  const [commit, time] = (await git(folder, 'log', '-1', '--format=%H %ct')).trim().split(' ');
  return { commit, time: Number(time) };
}

/**
 * Which of these files a person touched. `git archive` gives every file the time of the commit, the tools
 * that unpack keep it, and each change sets another. Null when not one file has that time: some ways to
 * copy a folder lose it, and then nothing here can tell. The version file does not count, an install writes it.
 */
export async function touchedFiles(folder, files) {
  if (isCheckout(folder)) return changedInCheckout(folder);
  const version = readVersion(folder);
  if (!version) return null;
  const came = files.filter((name) => name !== VERSION_FILE);
  const touched = came.filter((name) => fs.statSync(path.join(folder, name)).mtimeMs !== version.time * 1000);
  return touched.length < came.length ? touched : null;
}

/** Files in a few words, at most three of them by their names. */
export const someOf = (files) => inWords(files.length > 3 ? [...files.slice(0, 3), `${files.length - 3} more`] : files);
/** What a version with changes says of them. */
export const withChanges = (names) => names && `, with changes in ${names}`;

const day = (time) => new Date(time * 1000).toISOString().slice(0, 10);
export const describe = (version) => `${day(version.time)} (${version.commit.slice(0, 7)})`;
/** The name of the folder a version gets. */
export const nameOf = (version) => `${day(version.time)}-${version.commit.slice(0, 7)}`;

/** The version in a folder, the name its own folder gets, and how its files get there. */
export async function versionIn(folder, only) {
  const inGit = isCheckout(folder);
  const version = await versionOf(folder);
  const files = sourceFiles(folder, only);
  const touched = await touchedFiles(folder, files);
  // A file that was only saved again has another time too, and in some copies all have. Without the internet the time has to do.
  const original = version && !inGit && touched?.length !== 0 ? await originalOf(folder, 10_000) : null;
  const changed = original ? changedSince(original, folder) : touched;
  const isPlain = changed?.length === 0 && (!original || files.every((name) => fs.existsSync(path.join(original, name))));
  const asCommitted = isPlain && inGit;
  const hash = asCommitted ? '' : hashOf(folder, files, changed);
  return {
    version, files, changes: someOf(changed ?? []), words: version ? describe(version) : 'as it is in this folder',
    // With changes the files count as they are, under a name that only the same ones get.
    name: isPlain ? nameOf(version) : `${version ? nameOf(version) : day(Date.now() / 1000)}-${hash}`,
    put: (into) => {
      if (asCommitted) return filesOfCommit(folder, version.commit, into);
      const areThere = files.every((name) => fs.existsSync(path.join(folder, name)));
      if (areThere) copyFiles(folder, into, files);
      // The name and the words are those of the files as they were before the question.
      if (!areThere || hashOf(into, files, changed) !== hash) {
        throw new Stop(`Files in ${folder} were changed after this had looked at them, so it stopped. To take them as they are now, run it again:${again()}`);
      }
      // The time of the version says later that a file is as it came.
      const asTheyCame = original ? files.filter((name) => !differs(path.join(into, name), path.join(original, name))) : [];
      for (const name of asTheyCame) fs.utimesSync(path.join(into, name), version.time, version.time);
      if (inGit) fs.writeFileSync(path.join(into, VERSION_FILE), `commit ${version.commit}\ntime ${version.time}\n`);
    },
  };
}

// ---- The files that came with a version ----

/** The rules of a `.gitignore`, as far as this repository uses them. */
function ignoreRules(folder) {
  const file = path.join(folder, '.gitignore');
  const lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n') : [];
  return lines.filter((line) => line.trim() && !line.startsWith('#')).map((line) => {
    const keep = line.startsWith('!');
    const onlyFolders = line.endsWith('/');
    const pattern = line.replace(/^!/, '').replace(/\/$/, '');
    const anywhere = !pattern.includes('/');
    const words = pattern.replace(/^\//, '').split('*').map((word) => word.replace(/[.+?^${}()|[\]\\]/g, '\\$&'));
    return { keep, onlyFolders, test: new RegExp(`${anywhere ? '(^|/)' : '^'}${words.join('[^/]*')}$`) };
  });
}

/**
 * The files in a folder that its `.gitignore` does not name. In an unpacked archive those are the ones
 * it came with. `only` leaves out what a person keeps next to them at the top of the folder.
 */
export function sourceFiles(folder, only) {
  const rules = ignoreRules(folder);
  const ignored = (name, isFolder) => {
    const last = rules.findLast((rule) => (isFolder || !rule.onlyFolders) && rule.test.test(name));
    return Boolean(last && !last.keep);
  };
  const files = [];
  const walk = (inside) => {
    for (const entry of fs.readdirSync(path.join(folder, inside), { withFileTypes: true })) {
      const name = inside ? `${inside}/${entry.name}` : entry.name;
      if (name === '.git' || (!inside && only && !only.includes(name)) || ignored(name, entry.isDirectory())) continue;
      if (entry.isDirectory()) walk(name);
      else if (entry.isFile()) files.push(name);
    }
  };
  walk('');
  return files.sort();
}

/** A few letters that stand for these files with what is in them, and for which of them count as changed. */
function hashOf(folder, files, changed) {
  const hash = createHash('sha256').update(JSON.stringify(changed));
  for (const name of files.filter((one) => one !== VERSION_FILE)) {
    const body = fs.readFileSync(path.join(folder, name));
    hash.update(`${name}\0${body.length}\0`).update(body);
  }
  return hash.digest('hex').slice(0, 7);
}

export const differs = (a, b) => !fs.existsSync(b) || !fs.readFileSync(a).equals(fs.readFileSync(b));

/** The files that came with a version and are not as they came in this folder. One that is gone counts too, because an update brings it back. */
const changedSince = (original, folder) =>
  sourceFiles(original).filter((name) => name !== VERSION_FILE && differs(path.join(original, name), path.join(folder, name)));

/**
 * The files an unpacked archive came with, and those that are not as they came. Null when nothing can
 * tell. `known` is the folder of the version it was installed from. Without one the original is fetched.
 */
export async function changedInArchive(folder, known) {
  const version = await versionOf(folder);
  if (!version) return null;
  const untouched = async (at, files) => (await touchedFiles(at, files))?.length === 0;
  // What a person changed before the install is in that folder too, so one with changes cannot tell. It has another name.
  const tells = known && path.basename(known) === nameOf(version) && await untouched(known, sourceFiles(known));
  const files = sourceFiles(folder, PARTS);
  if (!tells && await untouched(folder, files)) return { came: files, changed: [] };
  const original = tells ? known : await originalOf(folder);
  return original && { came: sourceFiles(original), changed: changedSince(original, folder) };
}

/** The files a checkout holds that its commit does not, without the ones git does not follow. */
export async function changedInCheckout(folder) {
  const out = await git(folder, 'status', '--porcelain=v1', '-z', '--untracked-files=no', '--no-renames');
  return out.split('\0').filter(Boolean).map((line) => line.slice(3));
}

/** The files that git follows in a checkout. */
export const followedFiles = async (folder) => (await git(folder, 'ls-files', '-z')).split('\0').filter(Boolean);

/** Why the code of a checkout has to stay, if it has to: what it holds that is nowhere else. */
export async function onlyHere(folder) {
  const store = path.join(folder, '.git');
  if (!fs.statSync(store).isDirectory()) return 'it is a second work folder of another git checkout';
  const many = (count, one, more) => (count ? [`${count} ${count === 1 ? one : more}`] : []);
  try {
    // A file that was only deleted is nothing to lose.
    const files = (await git(folder, 'status', '--porcelain', '-z', '--no-renames')).split('\0').filter((line) => line && !/^( D|D )/.test(line)).length;
    // People tell git to look away from a file to keep a change of their own in it.
    const hidden = (await git(folder, 'ls-files', '-v', '-z')).split('\0').filter((line) => /^[a-zS]/.test(line) && fs.existsSync(path.join(folder, line.slice(2)))).length;
    const commits = Number(await git(folder, 'rev-list', '--count', 'HEAD', '--branches', '--tags', '--not', '--remotes'));
    const stashes = (await git(folder, 'stash', 'list')).split('\n').filter(Boolean).length;
    const folders = fs.existsSync(path.join(store, 'worktrees')) ? fs.readdirSync(path.join(store, 'worktrees')).length : 0;
    const found = [
      ...many(files + hidden, 'file that is changed or new', 'files that are changed or new'),
      ...many(commits, 'commit that is on no other computer', 'commits that are on no other computer'),
      ...many(stashes, 'change that was put away with git stash', 'changes that were put away with git stash'),
      ...many(folders, 'work folder that belongs to it', 'work folders that belong to it'),
    ];
    return found.length ? `it holds ${inWords(found)}` : null;
  } catch {
    return 'git cannot say whether anything in it is only here';
  }
}

// ---- Getting a version ----

/** The address of the public repository, which is where a newer version is. */
const repositoryOf = (folder) => JSON.parse(fs.readFileSync(path.join(folder, 'package.json'), 'utf8')).repository;

/** The newest commit of the branch a checkout follows, and what stands in the way of moving to it. */
export async function newestOf(folder) {
  const branch = (await git(folder, 'branch', '--show-current')).trim();
  if (!branch) throw new Stop(`This checkout is not on a branch. Run: git -C ${typed(folder)} switch main`);
  const follows = await git(folder, 'rev-parse', '--abbrev-ref', `${branch}@{upstream}`).then((out) => out.trim(), () => null);
  if (!follows) throw new Stop(`The branch ${branch} follows no branch to update from. Run: git -C ${typed(folder)} switch main`);
  // In the terminal, because the remote may ask for a password.
  await run('git', ['-C', folder, 'fetch', '--quiet'], { terminal: true }).catch((err) => {
    throw err instanceof Stop ? err : new Stop(`The new version could not be fetched. Nothing was changed. git says:\n${tail(err.output, 4)}`);
  });
  const own = Number(await git(folder, 'rev-list', '--count', `${follows}..HEAD`));
  if (own) {
    throw new Stop(`The branch ${branch} has ${own} ${own === 1 ? 'commit' : 'commits'} of your own that ${follows} does not have. ` +
      'Bring the new version in with git, then run pnpm install and pnpm build.');
  }
  const [commit, time] = (await git(folder, 'log', '-1', '--format=%H %ct', follows)).trim().split(' ');
  const version = { commit, time: Number(time) };
  const added = (await git(folder, 'diff', '--name-only', '-z', '--diff-filter=A', '--no-renames', 'HEAD', follows)).split('\0').filter(Boolean);
  return { version, inTheWay: added.filter((name) => fs.existsSync(path.join(folder, name))) };
}

/** How many changes an update names. The address of the whole list stands for the rest. */
const NAMED = 4;

/** The titles of the newest changes between two commits, one more than are named. */
async function titlesBetween(folder, from, to) {
  if (isCheckout(folder)) {
    return (await git(folder, 'log', '--no-merges', `-${NAMED + 1}`, '--format=%s', `${from}..${to}`)).split('\n').filter(Boolean);
  }
  const { origin, pathname } = new URL(repositoryOf(folder));
  const api = origin === 'https://github.com' ? 'https://api.github.com' : `${origin}/api/v3`;
  const answer = await fetch(`${api}/repos${pathname}/commits?sha=${to}&per_page=${NAMED + 1}`, { signal: AbortSignal.any([stopped, AbortSignal.timeout(5_000)]) });
  const commits = await answer.json();
  const known = commits.findIndex(({ sha }) => sha === from);
  return commits.slice(0, known < 0 ? undefined : known).map(({ commit }) => commit.message.split('\n')[0]);
}

/** What changed between two commits, the newest first and in the words of their authors, and where to read the rest. */
export async function newsBetween(folder, from, to) {
  if (from === to) return [];
  const all = `${repositoryOf(folder)}/compare/${from.slice(0, 7)}...${to.slice(0, 7)}`;
  const titles = await titlesBetween(folder, from, to).catch(nothing);
  if (!titles) return [all];
  const news = titles.slice(0, NAMED).map((title) => title.replace(/ \(#\d+\)$/, ''));
  return titles.length > NAMED ? [...news, `More: ${all}`] : news;
}

/** Moves a checkout to a newer commit. Files of its own that are in the way were copied before this. */
export async function moveOn(folder, commit, { changed = [], inTheWay = [] } = {}) {
  if (changed.length) await git(folder, 'restore', '--source=HEAD', '--staged', '--worktree', '--', ...changed);
  for (const name of inTheWay) fs.rmSync(path.join(folder, name), { force: true });
  await git(folder, 'merge', '--ff-only', '--quiet', commit);
}

/** Puts the files of a commit into an empty folder. */
export async function filesOfCommit(folder, commit, into) {
  const archive = path.join(into, '.archive.tar');
  await git(folder, 'archive', '--format=tar', '-o', archive, commit);
  await run('tar', ['-xf', archive, '-C', into]);
  fs.rmSync(archive);
}

/** A folder of its own for what is unpacked, which goes when the command ends. */
function scratch() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-update-'));
  process.once('exit', () => fs.rmSync(folder, { recursive: true, force: true }));
  return folder;
}

/** For what a command can do without when nobody answers. Ctrl+C still ends it at once. */
function nothing() {
  stopped.throwIfAborted();
  return null;
}

/** Fetches an archive from the public repository and gives back the folder it holds. `patience` is the time for the first answer. */
export async function download(address, patience = 120_000) {
  const noAnswer = new AbortController();
  const clock = setTimeout(() => noAnswer.abort(), patience);
  const answer = await fetch(address, { signal: AbortSignal.any([stopped, noAnswer.signal, AbortSignal.timeout(120_000)]) }).catch(() => null);
  clearTimeout(clock);
  // It can break off after it began.
  const body = answer?.ok ? await answer.arrayBuffer().catch(() => null) : null;
  stopped.throwIfAborted();
  if (!body) {
    throw new Stop(answer && !answer.ok
      ? `${address} answered ${answer.status}. Nothing was changed. If you have a newer archive, name it: ${command(ROOT, 'update.sh <archive>')}`
      : `The new version could not be fetched from ${new URL(address).host}. Nothing was changed. Check the internet connection, then run this again:${again()}`);
  }
  const file = path.join(scratch(), 'new.tar.gz');
  fs.writeFileSync(file, Buffer.from(body));
  return unpack(file);
}

export const newestArchive = (folder) => download(`${repositoryOf(folder)}/archive/refs/heads/main.tar.gz`);
/** The version in a folder as it came, or null when it cannot be fetched. */
const originalOf = async (folder, patience) => download(`${repositoryOf(folder)}/archive/${(await versionOf(folder)).commit}.tar.gz`, patience).catch(nothing);

/** The folder with a version in it: an archive is unpacked first, with or without a folder around its files. */
export async function unpack(given) {
  if (!fs.existsSync(given)) throw new Stop(`There is no ${given}.`);
  let folder = given;
  if (fs.statSync(given).isFile()) {
    folder = scratch();
    const zip = /\.zip$/i.test(given);
    if (zip && !find('unzip')) throw new Stop(`This computer has no unzip. Unpack ${given} yourself, then name the folder instead.`);
    await (zip ? run('unzip', ['-q', given, '-d', folder]) : run('tar', ['-xf', given, '-C', folder])).catch((err) => {
      throw err instanceof Stop ? err : new Stop(`${given} could not be unpacked. Nothing was changed.\n${tail(err.output, 4)}`);
    });
  }
  const inside = fs.readdirSync(folder, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => path.join(folder, entry.name));
  const found = [folder, ...inside].find((at) => fs.existsSync(path.join(at, VERSION_FILE)));
  if (!found) throw new Stop(`${given} does not hold a version this command can install.`);
  return found;
}

/** Copies files between folders, each one whole and with its time, which says with which version it came. */
export function copyFiles(from, to, files) {
  for (const name of files) {
    const [source, target] = [path.join(from, name), path.join(to, name)];
    const { atime, mtime } = fs.statSync(source);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(source, `${target}.new`);
    fs.utimesSync(`${target}.new`, atime, mtime);
    fs.renameSync(`${target}.new`, target);
  }
}

/** Deletes a folder that nothing is in any more, and says whether it is gone. */
export function removeEmpty(folder) {
  try {
    const names = () => (fs.existsSync(folder) ? fs.readdirSync(folder) : []);
    if (names().join() === '.DS_Store') fs.rmSync(path.join(folder, '.DS_Store'));
    // A person can keep it on another disk, with a link here, which can lead to nothing by now.
    if (!names().length && fs.lstatSync(folder).isSymbolicLink()) fs.unlinkSync(folder);
    else fs.rmdirSync(folder);
  } catch {
    // Something else is in it, or it is gone already.
  }
  return !fs.existsSync(folder);
}

/** Deletes every folder in this one that holds nothing, and then this one if nothing is left in it. */
export function removeAllEmpty(folder) {
  try {
    if (!fs.lstatSync(folder).isDirectory()) return;
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) if (entry.isDirectory()) removeAllEmpty(path.join(folder, entry.name));
  } catch {
    // It is not there, or nobody may read it.
  }
  removeEmpty(folder);
}

/** Deletes files, and then the folders they leave empty, the deepest ones first. */
export function removeFiles(root, names, drop = (at) => fs.rmSync(at, { force: true })) {
  for (const name of names) drop(path.join(root, name));
  const folders = new Set(names.flatMap((name) => name.split('/').slice(0, -1).map((_, index, parts) => parts.slice(0, index + 1).join('/'))));
  for (const name of [...folders].sort((a, b) => b.split('/').length - a.split('/').length)) removeEmpty(path.join(root, name));
}
