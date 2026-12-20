import fs from 'node:fs';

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
