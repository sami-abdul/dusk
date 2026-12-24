/** What pnpm and npm keep of what they fetched for this copy, outside its folder, and who else uses it. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sizeOf } from './copies.mjs';
import { findPnpm, megabytes, PNPM } from './make.mjs';
import { APP, typed } from './product.mjs';
import { inWords } from './talk.mjs';
import { readJson } from './versions.mjs';

const namesIn = (folder) => (fs.existsSync(folder) ? fs.readdirSync(folder) : []);

/** The folders in which pnpm keeps the packages of this copy. A setting can put that anywhere, and pnpm notes it in what it installs. */
function storesOf(p) {
  const notes = [p.root, ...namesIn(p.versions).map((name) => path.join(p.versions, name))].map((folder) => path.join(folder, 'node_modules', '.modules.yaml'));
  const stores = notes.filter((file) => fs.existsSync(file)).map((file) => /"?storeDir"?: *"?([^"\n]+)/.exec(fs.readFileSync(file, 'utf8'))?.[1]);
  return [...new Set(stores)].filter((store) => store && fs.existsSync(store));
}

/** The projects that were installed from a store and are still there. pnpm keeps a link to each in this folder of the store. */
const linksOf = (store) => path.join(store, 'projects');
const projectsOf = (store) => namesIn(linksOf(store)).map((name) => path.join(linksOf(store), name)).filter((link) => fs.existsSync(link)).map((link) => fs.realpathSync(link));

/** npm's folder when the pnpm for these builds is all it ever fetched, and otherwise the part of it with that pnpm. */
function npmFolders() {
  const npm = path.join(os.homedir(), '.npm');
  const [programs, index] = [path.join(npm, '_npx'), path.join(npm, '_cacache', 'index-v5')];
  const isOurs = (name) => String(readJson(path.join(programs, name, 'package.json'))?._npx?.packages) === PNPM;
  const ours = namesIn(programs).filter(isOurs);
  // Each file there names the addresses it holds the answers of.
  const wasForPnpm = (file) => (fs.readFileSync(file, 'utf8').match(/"key":"[^"]*"/g) ?? []).every((key) => /\/p?npm(\/-\/[^/"]+)?"$/.test(key));
  const nothingElse = () => ours.length === namesIn(programs).length
    && namesIn(npm).every((name) => ['_cacache', '_logs', '_npx', '_update-notifier-last-checked'].includes(name))
    && (!fs.existsSync(index) || fs.readdirSync(index, { recursive: true, withFileTypes: true })
      .every((entry) => !entry.isFile() || wasForPnpm(path.join(entry.parentPath, entry.name))));
  if (ours.length && nothingElse()) return [npm];
  return ours.map((name) => path.join(programs, name));
}

/** The folder to delete for a store. The two above it, which pnpm made for it, go along when nothing else is in them. */
function whole(folder) {
  const above = path.dirname(folder);
  return ['store', 'pnpm'].includes(path.basename(above)) && namesIn(above).length === 1 ? whole(above) : folder;
}

/** The lines on the packages that a removal leaves. They are made before it deletes anything, because pnpm's notes go with the versions. */
export async function packagesLeft(p) {
  const stores = storesOf(p);
  const folders = [...stores, ...npmFolders()];
  if (!folders.length) return [];
  const root = fs.realpathSync(p.root);
  const other = stores.flatMap(projectsOf).find((project) => !`${project}/`.startsWith(`${root}/`));
  const hasPnpm = await findPnpm().then((found) => found.length === 1, () => false);
  // Before pnpm noted its projects, one of a person's own could use the store unseen.
  if (!other && !hasPnpm && stores.every((store) => fs.existsSync(linksOf(store)))) {
    const size = megabytes(folders.reduce((sum, folder) => sum + sizeOf(folder), 0));
    return [`The packages it fetched are still here, ${size}, and nothing else on this computer uses them. To delete them, run:`,
      `  rm -rf ${folders.map((folder) => typed(whole(folder))).join(' ')}`];
  }
  const where = `The packages it fetched are in ${inWords(folders.map(typed))}`;
  return [
    // Another copy of this is known by its folder, not by the one of its version.
    other ? `${where}, and other projects here use them too, such as ${typed(other.split('/.versions/')[0])}.` : `${where}. ${APP} cannot tell whether other projects here use them too.`,
    ...(hasPnpm ? ['To delete only what no project uses, run:', '  pnpm store prune'] : []),
  ];
}
