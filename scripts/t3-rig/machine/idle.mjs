// A rig that nobody uses goes down by itself, so a forgotten one does not hold this computer's memory
// and processors. The time of one file says when somebody last used the rig: the rig's commands set it,
// and the door does when something comes in from the host. Every container looks at it.
import fs from 'node:fs';

const FILE = '/rig-used';
const limit = Number(process.env.RIG_IDLE) * 60_000;

/** Once this is true it stays true until the next start, so all containers end and not only some. */
const over = () => limit > 0 && Date.now() - fs.statSync(FILE).mtimeMs > limit;

let noted = 0;
export function used() {
  if (Date.now() - noted < 5000 || over()) return;
  noted = Date.now();
  fs.utimesSync(FILE, new Date(), new Date());
}

if (limit) {
  setInterval(() => {
    // A container ends with its first program. The rig's data is on the host and stays.
    if (over()) process.exit(0);
  }, 5000);
}
