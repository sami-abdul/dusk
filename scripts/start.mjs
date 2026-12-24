/**
 * What `scripts/start.sh` and `pnpm start` run: a small parent that says each known fault in one line and
 * starts the server in this terminal. An update in another terminal can stop the server and start the
 * next version, and this parent then goes on with that one. A login service needs none of it and runs
 * `server/dist/start.js` directly.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { APP, command, nodeProblem, packagesProblem, ROOT, stop, systemProblem, typed } from './lib/product.mjs';
import { buildOf, currentVersion, folderOf, isAlive, isLauncher, places, readJson, writeWhole } from './lib/versions.mjs';

const p = places(ROOT);
const ENTRY = path.join(ROOT, 'server', 'dist', 'start.js');

function buildProblem() {
  if (!fs.existsSync(ENTRY)) return `${APP} is not built yet. Run: ${command(ROOT, 'install.sh')}`;
  if (isLauncher(ROOT)) {
    return buildOf(folderOf(p, currentVersion(p) ?? '')) ? null : `The version of ${APP} that should run is not whole. Run: ${command(ROOT, 'install.sh')}`;
  }
  return packagesProblem() ?? (buildOf(ROOT) ? null : `The last build of ${APP} did not finish. Run:\n  cd ${typed(ROOT)} && pnpm build && sh scripts/start.sh`);
}

const problem = systemProblem() ?? nodeProblem('it') ?? buildProblem();
if (problem) stop(problem);

/** What a command in another terminal wants, such as an update. `run` goes up by one each time it wants a start. */
const hold = () => {
  const held = readJson(p.hold);
  return held && isAlive(held.pid) ? held : null;
};

let server = null;
let stopping = false;
/** The command that was heard last, and the last start it asked for that was done. */
let heard = { pid: 0, run: 0 };

function start() {
  // Older versions of Node.js 24 would say here that their SQLite is experimental.
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', ENTRY], { stdio: 'inherit', env: { ...process.env, COMMAND_INBOX_PARENT: String(process.pid) } });
  server.on('error', (err) => stop(`${APP} could not start: ${err.message}`));
  server.on('exit', (code, signal) => {
    server = null;
    const held = hold();
    if (stopping || !held) process.exit(signal ? 128 + os.constants.signals[signal] : code);
    if (held.pid !== heard.pid) {
      heard = { pid: held.pid, run: 0 };
      console.log(`${APP} was stopped for a moment. It goes on here by itself.`);
    }
    writeWhole(p.ended, JSON.stringify({ run: heard.run }));
    const watch = setInterval(() => {
      const wanted = hold();
      if (wanted && wanted.run <= heard.run) return;
      heard.run = wanted?.run ?? 0;
      clearInterval(watch);
      start();
    }, 200);
  });
}

// The server closes its inbox before it ends, so this waits for it. A closed terminal asks for the same.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => {
    stopping = true;
    if (!server) process.exit(128 + os.constants.signals[signal]);
    server.kill(signal === 'SIGHUP' ? 'SIGTERM' : signal);
  });
}

start();
