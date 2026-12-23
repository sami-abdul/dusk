/**
 * What `pnpm start` runs: a small parent that starts the server and, when the server ends with exit
 * code 75, starts it again. That is how the server asks for a restart, and `COMMAND_INBOX_RESTARTS`
 * tells it that someone is there to do it. A login service starts the server again by itself, so it
 * runs `server/dist/start.js` directly.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { APP, nodeProblem, packagesProblem, ROOT, stop, systemProblem } from './lib/product.mjs';

const RESTART = 75;
const DIST = path.join(ROOT, 'server', 'dist');

function buildProblem() {
  if (fs.existsSync(path.join(DIST, 'build.json'))) return null;
  return fs.existsSync(path.join(DIST, 'start.js'))
    ? `The last build of ${APP} did not finish. Run pnpm build, then pnpm start.`
    : `${APP} is not built yet. Run pnpm build, then pnpm start.`;
}

const problem = systemProblem() ?? nodeProblem('pnpm start') ?? packagesProblem() ?? buildProblem();
if (problem) stop(problem);

let server;
let stopping = false;

function start() {
  server = spawn(process.execPath, [path.join(DIST, 'start.js')], {
    stdio: 'inherit',
    env: { ...process.env, COMMAND_INBOX_RESTARTS: '1' },
  });
  server.on('error', (err) => stop(`${APP} could not start: ${err.message}`));
  server.on('exit', (code, signal) => {
    if (code === RESTART && !stopping) start();
    else process.exit(signal ? 128 + os.constants.signals[signal] : code);
  });
}

// The server closes its inbox before it ends, so this waits for it. A closed terminal asks for the same.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => {
    stopping = true;
    server.kill(signal === 'SIGHUP' ? 'SIGTERM' : signal);
  });
}

start();
