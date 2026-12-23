// A rig that nobody uses goes down by itself, so a forgotten one does not hold this computer's memory
// and processors. The time of one file says when somebody last used the rig: the rig's commands set it,
// and the door does when something comes in from the host. Every container looks at it.
import fs from 'node:fs';

const FILE = '/rig-used';
const limit = Number(process.env.RIG_IDLE) * 60_000;

let noted = 0;
export function used() {
  if (Date.now() - noted < 5000) return;
  noted = Date.now();
  fs.utimesSync(FILE, new Date(), new Date());
}

if (limit) {
  setInterval(() => {
    // A container ends with its first program. The rig's data is on the host and stays.
    if (Date.now() - fs.statSync(FILE).mtimeMs > limit) process.exit(0);
  }, 5000);
}
