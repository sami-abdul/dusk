// launcher: starts the version that `.versions/current` names. scripts/install.sh and scripts/update.sh put
// it in place of a build, so a login service that runs this file runs the right version after every update.
// `pnpm build` writes a real build here again, and then that one runs.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const data = path.join(root, 'data');
// Going back to an older version was cut off. Its inbox is complete and waits under this name.
if (!fs.existsSync(data) && fs.existsSync(`${data}.restoring`)) fs.renameSync(`${data}.restoring`, data);
fs.mkdirSync(data, { recursive: true, mode: 0o700 });

const dist = path.join(root, '.versions', 'current', 'server', 'dist');
// The oldest versions have no start.js.
const entry = ['start.js', 'index.js'].map((name) => path.join(dist, name)).find((file) => fs.existsSync(file));
if (!entry) {
  console.error(`The version that should run is not in the .versions folder. Run: sh "${path.join(root, 'scripts', 'install.sh')}"`);
  process.exit(1);
}
// The real path, because a version compares it with its own to know that it was started and not loaded.
process.argv[1] = fs.realpathSync(entry);
await import(pathToFileURL(process.argv[1]).href);
