/** Runs a program that may hang or break off. */
import { spawn } from 'node:child_process';
import { everyProcess, signal } from './processes.mjs';

/** How much of a command is shown. Its own name can come after the long path of what runs it. */
const LONGEST = 240;

/** The programs that `top` started, those that they started, and all that is in a group of one of them. */
function startedBy(top) {
  const all = [...everyProcess()];
  const found = new Set([top]);
  for (let before = 0; before < found.size;) {
    before = found.size;
    for (const [id, { parent, group }] of all) if (found.has(parent) || found.has(group)) found.add(id);
  }
  return all.filter(([id]) => id !== top && found.has(id));
}

/** Ends `top` and all it started. Each is held still first, so that it starts no other one meanwhile. */
function endWithAll(top) {
  const held = new Set();
  const send = (id, name) => {
    try {
      signal(id, name);
    } catch (err) {
      // It belongs to somebody else, or macOS has not cleared it away yet.
      if (err.code !== 'EPERM') throw err;
    }
  };
  for (let more = [top]; more.length > 0; more = startedBy(top).map(([id]) => id).filter((id) => !held.has(id))) {
    for (const id of more) {
      held.add(id);
      send(id, 'SIGSTOP');
    }
  }
  for (const id of held) send(id, 'SIGKILL');
}

/**
 * Shows what the program prints and waits for its end. When it prints nothing for `quietMs`, it is
 * stopped with all it started, also what runs in a group of its own, or that would be in the way of what
 * comes next. When it ends by itself, what is left in its group ends. Returns its status or the signal
 * that ended it, whether it hung, the end of its complaints, and a line for each program that still ran
 * under it when it hung.
 */
export function runWatched(command, args, { quietMs }) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    let hung = false;
    let errors = '';
    let running = [];
    let timer;
    const endGroup = () => {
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
        // The newest first: the page of the run shows only the beginning of a long reason.
        running = startedBy(child.pid).toReversed().map(([id, { time, command }]) => `${id}  ${time}  ${command.trim().slice(0, LONGEST)}`);
        endWithAll(child.pid);
      }, quietMs);
    };
    const end = () => {
      clearTimeout(timer);
      for (const stream of [child.stdout, child.stderr]) stream.destroy();
      resolve({ status: child.exitCode ?? child.signalCode, hung, running, errors: errors.trim() });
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
      endGroup();
      // Something outside that group can hold its output open for good.
      timer = setTimeout(end, 2000);
    });
  });
}
