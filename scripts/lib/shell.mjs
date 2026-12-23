/** Other programs, run without a shell so that any name of a folder is safe. */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { stopped } from './talk.mjs';

/**
 * Runs a program and gives back what it printed. A failure carries its code and its output. Each one
 * gets a process group of its own: Ctrl+C then reaches only this command, which ends the whole group
 * or, where that would do harm, lets it finish. `terminal` leaves it in the terminal, to ask there.
 */
export function run(file, args, { cwd, env = process.env, terminal = false } = {}) {
  return new Promise((resolve, reject) => {
    if (stopped.aborted) return reject(stopped.reason);
    const child = spawn(file, args, { cwd, env, detached: !terminal, stdio: [terminal ? 'inherit' : 'ignore', 'pipe', 'pipe'] });
    const end = () => {
      try {
        process.kill(terminal ? child.pid : -child.pid, 'SIGTERM');
      } catch {
        // It ended by itself.
      }
    };
    stopped.addEventListener('abort', end, { once: true });
    let out = '';
    let all = '';
    child.stdout.on('data', (part) => {
      out += part;
      all += part;
    });
    child.stderr.on('data', (part) => (all += part));
    child.on('error', (err) => reject(Object.assign(err, { output: err.message })));
    child.on('close', (code) => {
      stopped.removeEventListener('abort', end);
      if (code === 0) resolve(out);
      else reject(stopped.reason ?? Object.assign(new Error(`${path.basename(file)} ended with code ${code}`), { exit: code, output: all }));
    });
  });
}

/** The last lines of a program's output, which hold the reason it failed. */
export const tail = (text, lines = 15) =>
  String(text ?? '').trimEnd().split('\n').slice(-lines).map((line) => `  ${line}`).join('\n');

/** A program by name, from PATH and then from the folders that installers use. */
export function find(name, folders = []) {
  for (const folder of [...(process.env.PATH ?? '').split(path.delimiter), ...folders]) {
    const file = path.join(folder, name);
    try {
      if (folder && fs.statSync(file).isFile()) {
        fs.accessSync(file, fs.constants.X_OK);
        return file;
      }
    } catch {
      // Not in this folder.
    }
  }
  return null;
}
