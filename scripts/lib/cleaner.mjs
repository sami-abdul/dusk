/**
 * Cleans up after a script, however that script ended. `temp-folder.mjs` starts it:
 *
 *   node cleaner.mjs <folder> [<program> [<argument> ...]]
 *
 * Runs the program, if there is one, until the script is gone or asks for the end, or until the program
 * ends by itself. Then it ends everything the program started and deletes the folder.
 *
 * Descriptor 3 leads to the script. Nothing is sent on it. The system closes the script's side when the
 * script is gone, and every program it handed that side to, also after a kill, which no script can answer.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

const [folder, program, ...args] = process.argv.slice(2);

// In a process group of its own, so a signal to the group reaches all of it and nothing else.
const child = program ? spawn(program, args, { detached: true, stdio: ['ignore', 'ignore', 'inherit'] }) : null;
const childEnded = new Promise((resolve) => {
  child?.once('error', (error) => resolve(console.error(error.message)));
  child?.once('exit', (code, signal) => {
    endGroup(); // What it started can outlive it.
    resolve(console.error(`It ended with ${code ?? signal}.`));
  });
});

await new Promise((resolve) => {
  // Half open, so the script's side closes only when this process ends. That tells it that all is gone.
  new net.Socket({ fd: 3, allowHalfOpen: true }).once('end', resolve).once('error', resolve).resume();
  for (const signal of ['SIGHUP', 'SIGINT', 'SIGTERM']) process.on(signal, resolve);
  childEnded.then(resolve);
});

if (child?.pid && child.exitCode === null && child.signalCode === null) {
  endGroup();
  await Promise.race([childEnded, pause(5_000)]);
}
removeSocketFolder();
for (let tries = 0; tries < 50 && fs.existsSync(folder); tries++) {
  try {
    fs.rmSync(folder, { recursive: true, force: true });
  } catch {
    await pause(100); // Something the script started still writes there and ends in a moment.
  }
}
process.exit(0);

function endGroup() {
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    // Nothing of it runs any more.
  }
}

/**
 * Chrome keeps the socket of its profile in a second temp folder, because the path of a socket must be
 * short, and leaves it behind. A link in the profile names it. Only an empty folder is deleted here.
 */
function removeSocketFolder() {
  try {
    const second = path.dirname(fs.readlinkSync(path.join(folder, 'SingletonSocket')));
    for (const name of ['SingletonSocket', 'SingletonCookie']) fs.rmSync(path.join(second, name), { force: true });
    fs.rmdirSync(second);
  } catch {
    // The program was not Chrome, or had not come that far.
  }
}
