/** The settings outside the folder. The server reads them in `server/src/config.ts`, in the same order. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CODE } from './product.mjs';
import { Stop } from './talk.mjs';
import { writeWhole } from './versions.mjs';

const brand = fs.readFileSync(path.join(CODE, 'packages/shared/src/brand.ts'), 'utf8');
const names = /configDirNames: \[([^\]]*)\]/.exec(brand)[1].match(/[\w-]+/g);

/** The folders under `~/.config` that may hold them. */
export const settingsFolders = () => names.map((name) => path.join(os.homedir(), '.config', name));

/** The main file, with the port in it. A new one goes in the first folder. */
function mainFile() {
  if (process.env.COMMAND_INBOX_CONFIG) return process.env.COMMAND_INBOX_CONFIG;
  const files = settingsFolders().map((folder) => path.join(folder, 'workspaces.json'));
  return files.find((file) => fs.existsSync(file)) ?? files[0];
}

function read(file) {
  if (!fs.existsSync(file)) return {};
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Stop(`${file} cannot be read: ${err.message}. Fix it, then run this again.`);
  }
}

/** Where the server will listen. */
export function address() {
  const saved = read(mainFile());
  return {
    host: process.env.COMMAND_INBOX_HOST ?? saved.host ?? '127.0.0.1',
    port: Number(process.env.COMMAND_INBOX_PORT ?? saved.port ?? 8470),
  };
}

/** Keeps a port for every start, also those of a login service, which knows nothing of this terminal. */
export function savePort(port) {
  const file = mainFile();
  const settings = { ...read(file), port };
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeWhole(fs.existsSync(file) ? fs.realpathSync(file) : file, `${JSON.stringify(settings, null, 2)}\n`, 0o600);
}
