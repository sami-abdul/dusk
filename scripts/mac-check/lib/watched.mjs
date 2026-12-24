/** Runs a program that may hang or break off. */
import { spawn } from 'node:child_process';

/**
 * Shows what the program prints and waits for its end. When it prints nothing for `quietMs`, it is
 * stopped. What it started and left running ends with it, or that would be in the way of what comes
 * next. Returns its status or the signal that ended it, whether it hung, and the end of its complaints.
 */
export function runWatched(command, args, { quietMs }) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    let hung = false;
    let errors = '';
    let timer;
    const stopAll = () => {
      try {
        // Detached, so its ID is also that of the group it started everything in.
        process.kill(-child.pid, 'SIGKILL');
      } catch (err) {
        // Nothing of it is left. macOS says EPERM for that while the last ones are not cleared away yet.
        if (err.code !== 'ESRCH' && err.code !== 'EPERM') throw err;
      }
    };
    const heard = () => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        hung = true;
        stopAll();
      }, quietMs);
    };
    const end = () => {
      clearTimeout(timer);
      for (const stream of [child.stdout, child.stderr]) stream.destroy();
      resolve({ status: child.exitCode ?? child.signalCode, hung, errors: errors.trim() });
    };
    child.stdout.on('data', (text) => {
      heard();
      process.stdout.write(text);
    });
    child.stderr.setEncoding('utf8').on('data', (text) => {
      heard();
      errors = (errors + text).slice(-2000);
      process.stderr.write(text);
    });
    child.once('spawn', heard);
    child.once('error', reject);
    child.once('close', end);
    child.once('exit', () => {
      clearTimeout(timer);
      stopAll();
      // Something outside that group can hold its output open for good.
      timer = setTimeout(end, 2000);
    });
  });
}
