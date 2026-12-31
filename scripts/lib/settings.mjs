/** The settings outside the folder. The server reads them in `server/src/config.ts`, in the same order. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { again, CODE } from './product.mjs';
import { run } from './shell.mjs';
import { resolveT3DataDir } from './t3-data.mjs';
import { Stop } from './talk.mjs';
import { fill, writeWhole } from './versions.mjs';

const brand = fs.readFileSync(path.join(CODE, 'packages/shared/src/brand.ts'), 'utf8');
const names = /configDirNames: \[([^\]]*)\]/.exec(brand)[1].match(/[\w-]+/g);

/** The files in them. */
export const SETTINGS = ['workspaces.json', 'linear.env', 'plane.env'];

/** The folders under `~/.config` that may hold them. */
export const settingsFolders = () => names.map((name) => path.join(os.homedir(), '.config', name));

/** The settings that a copy holds, each with the folder it is for. */
export const settingsIn = (copy) => settingsFolders().map((folder) => [path.join(copy, `settings-${path.basename(folder)}`), folder]).filter(([from]) => fs.existsSync(from));

/** Puts the settings of a copy in place on a computer that has none, and gives back the folders it filled. */
export async function takeSettings(copy) {
  if (settingsFolders().some((folder) => fs.existsSync(folder) && fs.readdirSync(folder).length)) return [];
  const inside = settingsIn(copy);
  const folders = inside.map(([, folder]) => folder);
  await fill(folders, async () => {
    for (const [from, folder] of inside) {
      fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
      await run('cp', ['-RPp', `${from}/.`, folder]);
    }
  });
  return folders;
}

/** The main file, with the port in it. A new one goes in the first folder. */
function mainFile() {
  if (process.env.COMMAND_INBOX_CONFIG) return process.env.COMMAND_INBOX_CONFIG;
  const files = settingsFolders().map((folder) => path.join(folder, SETTINGS[0]));
  return files.find((file) => fs.existsSync(file)) ?? files[0];
}

function read(file) {
  if (!fs.existsSync(file)) return {};
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Stop(`${file} cannot be read: ${err.message}. Fix it, then run this again:${again()}`);
  }
}

/** The same choice as the server. An unreadable setting is no reason to guess a folder for removal. */
export function t3DataDir() {
  try {
    const configured = process.env.T3_DATA_DIR?.trim() || read(mainFile()).t3DataDir;
    const folder = resolveT3DataDir(os.homedir(), configured);
    return path.isAbsolute(folder) ? folder : undefined;
  } catch {
    return undefined;
  }
}

/** Where the server will listen. */
export function address() {
  const saved = read(mainFile());
  return {
    host: process.env.COMMAND_INBOX_HOST ?? saved.host ?? '127.0.0.1',
    port: Number(process.env.COMMAND_INBOX_PORT ?? saved.port ?? 8470),
    outside: process.env.COMMAND_INBOX_TAILSCALE_URL ?? saved.tailscaleUrl ?? '',
  };
}

/** Keeps settings for every start, also those of a login service, which knows nothing of this terminal. Gives the file. */
export function saveSettings(change) {
  const file = mainFile();
  const settings = { ...read(file), ...change };
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeWhole(fs.existsSync(file) ? fs.realpathSync(file) : file, `${JSON.stringify(settings, null, 2)}\n`, 0o600);
  return file;
}
