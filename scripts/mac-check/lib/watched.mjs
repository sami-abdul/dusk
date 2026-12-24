/** Runs a program that may hang. */
import { spawn } from 'node:child_process';

/**
 * Shows what the program prints and waits for its end. When it prints nothing for `quietMs`, it is
 * stopped together with what it started, or that would be in the way of what comes next. Returns its
 * status, and whether it hung.
 */
export function runWatched(command, args, { quietMs }) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'inherit'], detached: true });
    let hung = false;
    let timer;
    const heard = () => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        hung = true;
        // Detached, so its ID is also that of the group it started everything in.
        process.kill(-child.pid, 'SIGKILL');
      }, quietMs);
    };
    const end = () => {
      clearTimeout(timer);
      child.stdout.destroy();
      resolve({ status: child.exitCode, hung });
    };
    child.stdout.on('data', (text) => {
      heard();
      process.stdout.write(text);
    });
    child.once('spawn', heard);
    child.once('error', reject);
    child.once('close', end);
    child.once('exit', () => {
      clearTimeout(timer);
      // Something it left running can hold its output open for good.
      timer = setTimeout(end, 2000);
    });
  });
}
