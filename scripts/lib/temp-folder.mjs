/**
 * Temp folders, and programs that work in them, that last no longer than the script: they go when it
 * ends, when it breaks, on Ctrl+C and when it is killed.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Makes a temp folder and starts the program in `command(dir)`, if there is one: its path, then its arguments.
 *
 * `errors` is the program's error output and closes when the program has ended. `remove()` ends the
 * program, deletes the folder and returns when both are gone. When the script starts another program that
 * writes there, it hands it `line` as a descriptor. After a kill the folder then stays until that one ended.
 */
export function tempFolder(prefix, command = () => []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  // A killed script cannot clean up, so a second process does. The shell ends at once and leaves it without
  // a parent and in a session of its own. Whoever ends the script together with its process group, or with
  // every process below it, does not reach it.
  const cleaner = [process.execPath, path.join(import.meta.dirname, 'cleaner.mjs'), dir, ...command(dir)];
  const shell = spawn('/bin/sh', ['-c', '"$@" &', 'sh', ...cleaner], {
    detached: true,
    stdio: ['ignore', 'ignore', 'pipe', 'pipe'],
  });
  const line = shell.stdio[3];
  // None of this keeps a script alive that is done.
  for (const handle of [shell, shell.stderr, line]) handle.unref();
  const gone = new Promise((resolve) => line.on('error', () => {}).once('close', resolve).resume());
  return {
    dir,
    line,
    errors: shell.stderr,
    remove() {
      line.ref();
      line.resume(); // Node stops reading what it has handed to another program.
      line.end();
      return gone;
    },
  };
}
