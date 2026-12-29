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

/** A path or an option as a person can type it, with ~ for the home folder. The same as `typed` in `lib/run.sh`. */
export function typed(word) {
  const home = `${os.homedir()}/`;
  const inHome = word.startsWith(home) ? word.slice(home.length) : '';
  if (!/^[\w./:=-]+$/.test(inHome || word)) {
    // In double quotes a terminal still takes ! for an earlier command.
    return word.includes('!') ? `'${word.replaceAll("'", "'\\''")}'` : `"${word.replace(/[\\"$`]/g, '\\$&')}"`;
  }
  return inHome ? `~/${inHome}` : word;
}

/** One of the commands of the copy in `root`, as a person can type it in any folder and in a new terminal. */
export function command(root, words) {
  const [name, ...rest] = words.split(' ');
  return ['sh', typed(path.join(root, 'scripts', name)), ...rest].join(' ');
}

/** This command as it was typed, with `more` after it, on a line of its own to copy. A path in it is made whole. */
export function again(...more) {
  const name = path.basename(process.argv[1], '.mjs');
  // The words of these two are paths, also when nothing is there: the new folder, or a file that Safari renamed.
  const isPath = (word) => word && !word.startsWith('-') && (['move', 'update'].includes(name) || /^\.\.?\//.test(word) || fs.existsSync(word));
  const words = process.argv.slice(2).map((word) => (isPath(word) ? path.resolve(word) : word));
  return `\n  ${command(ROOT, [`${name}.sh`, ...[...words, ...more].map(typed)].join(' '))}`;
}

const read = (file) => fs.readFileSync(path.join(CODE, file), 'utf8');

/** The product name, read from the source of the brand file because the built one may not exist yet. */
export const APP = /^\s*name: '([^']+)'/m.exec(read('packages/shared/src/brand.ts'))[1];

/** Where the code and the releases of this app are. */
export const REPOSITORY = JSON.parse(read('package.json')).repository;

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
  return installed ? null : `The packages ${APP} needs are not installed. Run:\n  cd ${typed(ROOT)} && pnpm install && pnpm build`;
}

/** Ends the command with one line instead of a stack trace. */
export function stop(line) {
  console.error(line);
  process.exit(1);
}
