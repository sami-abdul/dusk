/**
 * What `pnpm start` runs. It checks the Node.js version before the server loads, because the server
 * imports `node:sqlite`, and on an older Node.js that import fails with a stack trace that does not
 * say what to do. `node server/dist/index.js` still starts the server without the check.
 */
import { fork } from 'node:child_process';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BRAND } from '@dusk/shared/brand';

/** The oldest Node.js major version the server runs on. Keep `engines.node` in package.json in step. */
export const MIN_NODE_MAJOR = 24;

/** The message for a Node.js version that is too old, or null when it is new enough. */
export function nodeVersionProblem(version: string): string | null {
  const major = Number.parseInt(version.replace(/^v/, ''), 10);
  if (Number.isInteger(major) && major >= MIN_NODE_MAJOR) return null;
  return `${BRAND.name} needs Node.js ${MIN_NODE_MAJOR} or newer, and this is Node.js ${version}. ` +
    `Install Node.js ${MIN_NODE_MAJOR} or newer, then run pnpm start again.`;
}

const entry = fileURLToPath(import.meta.url);

function startInBackground(): void {
  const data = path.resolve(path.dirname(entry), '../../data');
  mkdirSync(data, { recursive: true });
  const log = openSync(path.join(data, 'server.log'), 'a', 0o600);
  try {
    const child = fork(entry, ['--report-ready'], {
      detached: true,
      stdio: ['ignore', log, log, 'ipc'],
    });
    // Keep the parent alive until listen succeeds or the child exits.
    const failed = () => {
      console.error(`${BRAND.name} could not start. Check data/server.log.`);
      process.exitCode = 1;
    };
    child.once('error', failed);
    child.once('exit', failed);
    child.once('message', () => {
      child.off('exit', failed);
      child.disconnect();
      child.unref();
      console.log(`${BRAND.name} started with process ID ${child.pid}. See data/server.log for the address.`);
    });
  } finally {
    closeSync(log);
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === entry;
if (isMain) {
  const problem = nodeVersionProblem(process.versions.node);
  if (problem) {
    console.error(problem);
    process.exit(1);
  }
  if (process.argv[2] === '--background') {
    startInBackground();
  } else {
    const { startServer } = await import('./index.js');
    await startServer();
    if (process.argv[2] === '--report-ready') process.send?.('listening');
  }
}
