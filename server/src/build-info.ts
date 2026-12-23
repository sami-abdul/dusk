import fs from 'node:fs';

/**
 * The id that `scripts/build-stamp.mjs` gave the build this server runs from, new for every build, so
 * an answer can be told from one of another build. Null when the server runs from its source.
 */
export function readBuildId(): string | null {
  try {
    const { id } = JSON.parse(fs.readFileSync(new URL('./build.json', import.meta.url), 'utf8')) as { id?: unknown };
    return typeof id === 'string' ? id : null;
  } catch {
    return null;
  }
}
