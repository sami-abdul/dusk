/**
 * The first and the last step of `pnpm build`. The stamp says so while a build runs, so one that failed or
 * was stopped halfway is known. Then it holds the version that was built, and an id that tells the
 * answers of one build from those of another.
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { changedInCheckout, isCheckout, PARTS, sourceFiles, treeHash, versionOf } from './lib/code.mjs';
import { CODE, nodeProblem, packagesProblem, ROOT, stop, systemProblem } from './lib/product.mjs';

const stamp = path.join(CODE, 'server', 'dist', 'build.json');

/** The version, or nothing when neither the files nor git can say. */
async function version() {
  const found = await versionOf(CODE).catch(() => null);
  if (!found) return {};
  const changed = isCheckout(CODE) ? (await changedInCheckout(CODE)).length > 0 : treeHash(CODE, sourceFiles(CODE, CODE === ROOT ? PARTS : undefined)) !== found.tree;
  return { commit: found.commit, time: found.time, changed };
}

if (process.argv[2] === 'begin') {
  const problem = systemProblem() ?? nodeProblem('pnpm build') ?? packagesProblem();
  if (problem) stop(problem);
  fs.mkdirSync(path.dirname(stamp), { recursive: true });
  fs.writeFileSync(stamp, JSON.stringify({ unfinished: true }));
} else {
  fs.writeFileSync(stamp, JSON.stringify({ id: randomUUID(), ...(await version()) }));
}
