/** The programs that run on this Mac, and a way to hold them still, as a closed lid does. */
import { spawnSync } from 'node:child_process';

/** Every process by its ID, with its parent's ID and its command. */
export function everyProcess() {
  const { stdout } = spawnSync('/bin/ps', ['-axww', '-o', 'pid=,ppid=,command='], { encoding: 'utf8', maxBuffer: 32 << 20 });
  return new Map([...stdout.matchAll(/^\s*(\d+)\s+(\d+)\s+(.*)$/gm)].map(([, id, parent, command]) => [Number(id), { parent: Number(parent), command }]));
}

/** Sends a signal to a process that may have ended since it was listed. */
export function signal(id, name) {
  try {
    process.kill(id, name);
  } catch (err) {
    if (err.code !== 'ESRCH') throw err;
  }
}

/**
 * Holds these processes still, with all they started, while the clock goes on. Returns what lets them go
 * on. A shell comes to rest before the program in it and wakes after it, or it would call that suspended.
 */
export function holdStill(ids) {
  const all = everyProcess();
  const under = (id) => [id, ...[...all].filter(([, one]) => one.parent === id).flatMap(([child]) => under(child))];
  const held = [...new Set(ids.flatMap(under))];
  for (const id of held) signal(id, 'SIGSTOP');
  return () => {
    for (const id of held.toReversed()) signal(id, 'SIGCONT');
  };
}
