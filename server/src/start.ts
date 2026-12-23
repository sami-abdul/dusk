/**
 * What `scripts/start.sh` and a login service run. It says each known reason a start fails in one line. The
 * Node.js version comes first, because the server imports `node:sqlite`, and on an older Node.js that
 * import fails with a stack trace. `node server/dist/index.js` still starts the server unchecked.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Loaded here and not above, so a login service without its packages logs what to do, not a stack
// trace. The product name is in the part that is missing.
const { BRAND } = await import('@dusk/shared/brand').catch((err: NodeJS.ErrnoException) => {
  if (err.code === 'ERR_MODULE_NOT_FOUND') stop('A part of the app is missing. Run pnpm install and pnpm build, then start it again.');
  throw err;
});

/** The oldest Node.js major version the server runs on. Keep `engines.node` in package.json in step. */
export const MIN_NODE_MAJOR = 24;

/** The message for a Node.js version that is too old, or null when it is new enough. */
export function nodeVersionProblem(version: string): string | null {
  const major = Number.parseInt(version.replace(/^v/, ''), 10);
  if (Number.isInteger(major) && major >= MIN_NODE_MAJOR) return null;
  return `${BRAND.name} needs Node.js ${MIN_NODE_MAJOR} or newer, and this is Node.js ${version}. ` +
    `Install Node.js ${MIN_NODE_MAJOR} or newer, then start ${BRAND.name} again.`;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const problem = nodeVersionProblem(process.versions.node);
  if (problem) stop(problem);
  const { explainStartError, startProblem } = await import('./start-checks.js');
  const { loadConfig } = await import('./config.js');
  const config = loadConfig();
  const known = await startProblem(config);
  if (known) stop(known);
  try {
    const { startServer } = await import('./index.js');
    await startServer(config);
  } catch (err) {
    const line = await explainStartError(err, config);
    if (line) stop(line);
    throw err;
  }
}

function stop(line: string): never {
  console.error(line);
  process.exit(1);
}
