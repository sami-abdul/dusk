/**
 * The first and the last step of `pnpm build`. The stamp is gone while a build runs, so one that failed
 * or was stopped halfway is known, and its id tells the answers of one build from those of another.
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { nodeProblem, packagesProblem, ROOT, stop, systemProblem } from './lib/product.mjs';

const stamp = path.join(ROOT, 'server', 'dist', 'build.json');

if (process.argv[2] === 'begin') {
  const problem = systemProblem() ?? nodeProblem('pnpm build') ?? packagesProblem();
  if (problem) stop(problem);
  fs.rmSync(stamp, { force: true });
} else {
  fs.writeFileSync(stamp, JSON.stringify({ id: randomUUID() }));
}
