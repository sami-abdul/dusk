/**
 * What `pnpm start` runs. It checks the Node.js version before the server loads, because the server
 * imports `node:sqlite`, and on an older Node.js that import fails with a stack trace that does not
 * say what to do. `node server/dist/index.js` still starts the server without the check.
 */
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

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const problem = nodeVersionProblem(process.versions.node);
  if (problem) {
    console.error(problem);
    process.exit(1);
  }
  const { startServer } = await import('./index.js');
  await startServer();
}
