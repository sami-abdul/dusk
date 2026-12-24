/**
 * The first and the last step of `pnpm build`. The stamp says so while a build runs, so one that failed or
 * was stopped halfway is known. Then it holds the version that was built, and an id that tells the
 * answers of one build from those of another.
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PARTS, someOf, sourceFiles, touchedFiles, versionOf } from './lib/code.mjs';
import { CODE, nodeProblem, packagesProblem, ROOT, stop, systemProblem } from './lib/product.mjs';

const stamp = path.join(CODE, 'server', 'dist', 'build.json');

/** The version, or nothing when neither the files nor git can say. */
async function version() {
  const found = await versionOf(CODE).catch(() => null);
  if (!found) return {};
  const touched = async () => (await touchedFiles(CODE, sourceFiles(CODE, CODE === ROOT ? PARTS : undefined))) ?? [];
  // An install says which files are changed. In a build by hand the time of each has to tell.
  return { commit: found.commit, time: found.time, changes: process.env.COMMAND_INBOX_CHANGES ?? someOf(await touched()) };
}

if (process.argv[2] === 'begin') {
  const problem = systemProblem() ?? nodeProblem('pnpm build') ?? packagesProblem();
  if (problem) stop(problem);
  fs.mkdirSync(path.dirname(stamp), { recursive: true });
  fs.writeFileSync(stamp, JSON.stringify({ unfinished: true }));
} else {
  fs.writeFileSync(stamp, JSON.stringify({ id: randomUUID(), ...(await version()) }));
}
