/** Where the files of a version come from, which version a folder holds, and what was changed in it. */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { command, ROOT } from './product.mjs';
import { find, run, tail } from './shell.mjs';
import { inWords, stopped, Stop } from './talk.mjs';

/**
 * Everything at the top of the repository. The folder a person unpacked it in may hold other things
 * too, and those are never read, copied or deleted.
 */
export const PARTS = [
  '.agents', '.claude', '.gitattributes', '.github', '.gitignore', 'CLAUDE.md', 'DESIGN.md', 'NOTICES.md', 'PRODUCT.md', 'README.md', 'docs', 'openspec',
  'package.json', 'packages', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'scripts', 'server', 'voice', 'web',
];

/** What an install, a build by hand and dictation make next to those files. */
export const MADE = [
  'node_modules', ...['packages/shared', 'server', 'web'].flatMap((part) => [`${part}/node_modules`, `${part}/dist`]),
  'web/tsconfig.tsbuildinfo', 'voice/.venv', 'voice/__pycache__',
];

const VERSION_FILE = 'scripts/lib/version.txt';
const versionText = ({ commit, tree, time }) => `commit ${commit}\ntree ${tree}\ntime ${time}\n`;

export const isCheckout = (folder) => fs.existsSync(path.join(folder, '.git'));

function git(folder, ...args) {
  return run('git', ['-C', folder, ...args]).catch((err) => {
    if (err instanceof Stop) throw err;
    throw new Stop(err.code === 'ENOENT'
      ? 'This copy is a git checkout, and there is no git on this computer. Install git, then run this again.'
      : `Nothing was changed. git says:\n${tail(err.output, 4)}`);
  });
}

// ---- Which version a folder holds ----

/** `git archive` fills the version file in, on the pages of the repository too. In a checkout git knows. */
export async function versionOf(folder) {
  const file = path.join(folder, VERSION_FILE);
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  let [commit, tree, time] = ['commit', 'tree', 'time'].map((name) => new RegExp(`^${name} (\\w+)$`, 'm').exec(text)?.[1]);
  if (!commit && isCheckout(folder)) {
    [commit, tree, time] = (await git(folder, 'log', '-1', '--format=%H %T %ct')).trim().split(' ');
  }
  return commit ? { commit, tree, time: Number(time) } : null;
}

const day = (time) => new Date(time * 1000).toISOString().slice(0, 10);
export const describe = (version) => `${day(version.time)} (${version.commit.slice(0, 7)})`;
/** The name of the folder a version gets. */
export const nameOf = (version) => `${day(version.time)}-${version.commit.slice(0, 7)}`;

/** The version in a folder, the name its own folder gets, and how its files get there. */
export async function versionIn(folder, only) {
  const version = await versionOf(folder);
  const checkout = isCheckout(folder);
  const files = sourceFiles(folder, only);
  const changed = checkout ? (await changedInCheckout(folder)).length > 0 : treeHash(folder, files) !== version?.tree;
  if (version && !changed) {
    const put = checkout ? (into) => filesOfCommit(folder, version.commit, into) : (into) => copyFiles(folder, into, files);
    return { version, files, name: nameOf(version), words: describe(version), put };
  }
  // With changes of one's own the files count as they are, under a name that no other version has.
  return {
    version, files, name: `${day(Date.now() / 1000)}-${treeHash(folder, files).slice(0, 7)}-changed`,
    words: version ? `${describe(version)} with changes of your own` : 'as it is in this folder',
    put: (into) => {
      copyFiles(folder, into, files);
      if (version) fs.writeFileSync(path.join(into, VERSION_FILE), versionText(version));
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

/**
 * The hash git gives this set of files. Those that start with `#!` are the programs among them, and some
 * tools lose that mark when they unpack, so it comes from the text.
 */
export function treeHash(folder, files) {
  const hash = (type, body) => createHash('sha1').update(`${type} ${body.length}\0`).update(body).digest();
  const root = new Map();
  for (const name of files) {
    const parts = name.split('/');
    const asCommitted = versionText({ commit: '$Format:%H$', tree: '$Format:%T$', time: '$Format:%ct$' });
    const body = name === VERSION_FILE ? Buffer.from(asCommitted) : fs.readFileSync(path.join(folder, name));
    const into = parts.slice(0, -1).reduce((at, part) => at.get(part) ?? at.set(part, new Map()).get(part), root);
    into.set(parts.at(-1), { mode: body.toString('latin1', 0, 2) === '#!' ? '100755' : '100644', id: hash('blob', body) });
  }
  const tree = (entries) => {
    const lines = [...entries].map(([name, entry]) =>
      entry instanceof Map ? { key: `${name}/`, name, mode: '40000', id: tree(entry) } : { key: name, name, ...entry });
    lines.sort((a, b) => Buffer.compare(Buffer.from(a.key), Buffer.from(b.key)));
    return hash('tree', Buffer.concat(lines.flatMap(({ mode, name, id }) => [Buffer.from(`${mode} ${name}\0`), id])));
  };
  return tree(root).toString('hex');
}

const isUntouched = (folder, version, only) => Boolean(version) && treeHash(folder, sourceFiles(folder, only)) === version.tree;

export const differs = (a, b) => !fs.existsSync(b) || !fs.readFileSync(a).equals(fs.readFileSync(b));

/**
 * The files an unpacked archive came with, and those that are not as they came. Null when nothing can
 * tell. `known` is the folder of the version it was installed from. Without one the original is fetched.
 */
export async function changedInArchive(folder, known) {
  const version = await versionOf(folder);
  if (!version) return null;
  if (isUntouched(folder, version, PARTS)) return { came: sourceFiles(folder, PARTS), changed: [] };
  const original = known && isUntouched(known, version)
    ? known
    : await download(`${repositoryOf(folder)}/archive/${version.commit}.tar.gz`).catch(() => null);
  if (!original) return null;
  const came = sourceFiles(original);
  // One that came with it and is gone was changed too: the update would bring it back.
  return { came, changed: came.filter((name) => name !== VERSION_FILE && differs(path.join(original, name), path.join(folder, name))) };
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
  if (!branch) throw new Stop('This checkout is not on a branch. Run: git switch main');
  const follows = await git(folder, 'rev-parse', '--abbrev-ref', `${branch}@{upstream}`).then((out) => out.trim(), () => null);
  if (!follows) throw new Stop(`The branch ${branch} follows no branch to update from. Run: git switch main`);
  // In the terminal, because the remote may ask for a password.
  await run('git', ['-C', folder, 'fetch', '--quiet'], { terminal: true }).catch((err) => {
    throw err instanceof Stop ? err : new Stop(`The new version could not be fetched. Nothing was changed. git says:\n${tail(err.output, 4)}`);
  });
  const own = Number(await git(folder, 'rev-list', '--count', `${follows}..HEAD`));
  if (own) {
    throw new Stop(`The branch ${branch} has ${own} ${own === 1 ? 'commit' : 'commits'} of your own that ${follows} does not have. ` +
      'Bring the new version in with git, then run pnpm install and pnpm build.');
  }
  const [commit, tree, time] = (await git(folder, 'log', '-1', '--format=%H %T %ct', follows)).trim().split(' ');
  const version = { commit, tree, time: Number(time) };
  const added = (await git(folder, 'diff', '--name-only', '-z', '--diff-filter=A', '--no-renames', 'HEAD', follows)).split('\0').filter(Boolean);
  return { version, inTheWay: added.filter((name) => fs.existsSync(path.join(folder, name))) };
}

/** What changed between two commits, in the words of their authors, or nothing when git does not know both. */
export const newsBetween = (folder, from, to) =>
  git(folder, 'log', '--no-merges', '--format=%s', `${from}..${to}`).then((out) => out.split('\n').filter(Boolean), () => []);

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

/** Fetches an archive from the public repository and gives back the folder it holds. */
export async function download(address) {
  const answer = await fetch(address, { signal: AbortSignal.any([stopped, AbortSignal.timeout(120_000)]) }).catch(() => null);
  stopped.throwIfAborted();
  if (!answer?.ok) {
    throw new Stop(answer
      ? `${address} answered ${answer.status}. Nothing was changed. If you have a newer archive, name it: ${command(ROOT, 'update.sh <archive>')}`
      : `The new version could not be fetched from ${new URL(address).host}. Nothing was changed. Check the internet connection, then run this again.`);
  }
  const file = path.join(scratch(), 'new.tar.gz');
  fs.writeFileSync(file, Buffer.from(await answer.arrayBuffer()));
  return unpack(file);
}

export const newestArchive = (folder) => download(`${repositoryOf(folder)}/archive/refs/heads/main.tar.gz`);

/** The folder with a version in it: an archive is unpacked first, with or without a folder around its files. */
export async function unpack(named) {
  // Safari takes the .gz off a file that it saves, and the guide names the file with it.
  const given = [named, named.replace(/\.gz$/i, '')].find((file) => fs.existsSync(file));
  if (!given) throw new Stop(`There is no ${named}.`);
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

/** Copies files between folders, each one whole. */
export function copyFiles(from, to, files) {
  for (const name of files) {
    const target = path.join(to, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(from, name), `${target}.new`);
    fs.renameSync(`${target}.new`, target);
  }
}
