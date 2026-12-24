/**
 * What the scripts need to know before anything is installed or built, so only Node's own modules
 * are used here.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The copy of the code this file is part of. It can be one of the versions that an update keeps. */
export const CODE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** The folder a person knows, with the inbox and the commands in it. */
export const ROOT = path.basename(path.dirname(CODE)) === '.versions' ? path.resolve(CODE, '..', '..') : CODE;

/** The folder the person is in, or null when it is gone. Some commands leave it later, because they delete or move it. */
const HERE = (() => {
  try {
    return process.cwd();
  } catch {
    return null;
  }
})();

/** One of the commands of the copy in `root`, as the person can type it in the folder they are in. */
export function command(root, words) {
  if (HERE === root) return `sh scripts/${words}`;
  const [name, ...rest] = words.split(' ');
  const file = path.join(root, 'scripts', name);
  const inHome = path.relative(os.homedir(), file);
  return ['sh', /^\w[\w./-]*$/.test(inHome) ? `~/${inHome}` : `"${file.replace(/[\\"$`]/g, '\\$&')}"`, ...rest].join(' ');
}

const read = (file) => fs.readFileSync(path.join(CODE, file), 'utf8');

/** The product name, read from the source of the brand file because the built one may not exist yet. */
export const APP = /^\s*name: '([^']+)'/m.exec(read('packages/shared/src/brand.ts'))[1];

const MIN_NODE = Number(/\d+/.exec(JSON.parse(read('package.json')).engines.node)[0]);

/** The line for a Node.js that is too old, or null. */
export function nodeProblem(command, version = process.versions.node) {
  if (parseInt(version, 10) >= MIN_NODE) return null;
  return `${APP} needs Node.js ${MIN_NODE} or newer, and this is Node.js ${version}. ` +
    `Install Node.js ${MIN_NODE} or newer, then run ${command} again.`;
}

/** The line for a system it does not run on, or null. */
export function systemProblem(platform = process.platform) {
  return platform === 'win32' ? `${APP} runs on macOS and Linux. On Windows, run it inside WSL.` : null;
}

/** The line for files that the next start of this user could not read, or null. */
export const userProblem = () => process.env.SUDO_USER
  ? 'Run this without sudo. It works for your own user and needs no other rights.'
  : null;

/** The line for packages that are not there, or null. */
export function packagesProblem() {
  const installed = ['packages/shared', 'server', 'web'].every((part) => fs.existsSync(path.join(CODE, part, 'node_modules')));
  return installed ? null : `The packages ${APP} needs are not installed. Run pnpm install, then pnpm build.`;
}

/** Ends the command with one line instead of a stack trace. */
export function stop(line) {
  console.error(line);
  process.exit(1);
}
