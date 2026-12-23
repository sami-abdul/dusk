import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * The PATH to start a person's tool with: their own, then the folders Homebrew and the usual installers
 * use. A login service keeps the PATH it was installed with, and a tool can come after it. A folder that
 * is not a full path is left out, since it would mean one in the folder the server runs in.
 */
export function commandPath(env: NodeJS.ProcessEnv = process.env): string {
  // Without a PATH a program is looked for in these two, so they stay in it.
  const own = (env.PATH || '/usr/bin:/bin').split(path.delimiter).filter((folder) => path.isAbsolute(folder));
  const local = path.join(env.HOME || os.homedir(), '.local', 'bin');
  const homebrew = process.platform === 'darwin' ? '/opt/homebrew/bin' : '/home/linuxbrew/.linuxbrew/bin';
  return [...new Set([...own, local, homebrew, '/usr/local/bin'])].join(path.delimiter);
}

/** True for an existing file. An empty path means "not configured", and never the working directory. */
export function isFile(target: string): boolean {
  try {
    return target !== '' && fs.statSync(target).isFile();
  } catch {
    return false;
  }
}

/** True for an existing folder. An empty path means "not configured", and never the working directory. */
export function isDirectory(target: string): boolean {
  try {
    return target !== '' && fs.statSync(target).isDirectory();
  } catch {
    return false;
  }
}

/** Parses a JSON file. `null` when it does not exist, and an exception when it exists but is unreadable. */
export function readJsonFile(target: string): unknown {
  if (target === '' || !fs.existsSync(target)) return null;
  return JSON.parse(fs.readFileSync(target, 'utf8'));
}
