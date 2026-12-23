#!/usr/bin/env node
/**
 * Checks Dusk on a real Mac.
 *
 *   node scripts/mac-check/check.mjs <part> [--out <folder>]
 *
 * It installs programs, starts services and writes to the home folder, so it runs only on a machine
 * that is thrown away afterwards, such as GitHub's. It ends with 1 when a point failed.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Report } from './lib/report.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const parts = fs.readdirSync(path.join(here, 'parts')).map((file) => path.basename(file, '.mjs'));
const [part, ...rest] = process.argv.slice(2);
if (!parts.includes(part)) {
  console.error(`usage: check.mjs <${parts.join(' | ')}> [--out <folder>]`);
  process.exit(2);
}
if (process.platform !== 'darwin' || process.env.GITHUB_ACTIONS !== 'true') {
  console.error('This changes the machine it runs on. It runs on a Mac of GitHub\'s only.');
  process.exit(2);
}
const temp = process.env.RUNNER_TEMP ?? os.tmpdir();
const out = path.resolve(rest[rest.indexOf('--out') + 1] ?? path.join(temp, 'mac-check'), part);
const { default: run, title } = await import(`./parts/${part}.mjs`);
const report = new Report(title, out);
console.log(`${title}\n`);
await run(report, { repo: path.resolve(here, '..', '..'), out, home: os.homedir(), temp });
const { failed, points } = report;
console.log(`\n${points.filter((p) => p.state === 'ok').length} of ${points.length} points are ok, ${failed.length} failed.`);
// Whatever a part left running must not hold the job.
process.exit(failed.length > 0 ? 1 : 0);
