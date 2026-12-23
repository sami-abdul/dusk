#!/usr/bin/env node
/**
 * Does the parts of the Mac check on this machine.
 *
 *   node scripts/mac-check/check.mjs <part>[,<part>...] [--out <folder>]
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
const known = fs.readdirSync(path.join(here, 'parts')).map((file) => path.basename(file, '.mjs'));
const [list = '', ...rest] = process.argv.slice(2);
const parts = list.split(',').filter(Boolean);
if (parts.length === 0 || parts.some((part) => !known.includes(part))) {
  console.error(`usage: check.mjs <part>[,<part>...] [--out <folder>]\nThe parts: ${known.join(', ')}`);
  process.exit(2);
}
if (process.platform !== 'darwin' || process.env.GITHUB_ACTIONS !== 'true') {
  console.error('This changes the machine it runs on. It runs on a Mac of GitHub\'s only.');
  process.exit(2);
}
const temp = process.env.RUNNER_TEMP ?? os.tmpdir();
const folder = path.resolve(rest[rest.indexOf('--out') + 1] ?? path.join(temp, 'mac-check'));
let bad = 0;
for (const part of parts) {
  const { default: run, title } = await import(`./parts/${part}.mjs`);
  const report = new Report(title, path.join(folder, part));
  console.log(`\n${title}\n`);
  try {
    await run(report, { repo: path.resolve(here, '..', '..'), out: report.out, home: os.homedir(), temp });
  } catch (err) {
    // The check itself broke. The other parts still run.
    await report.point('The check of this part ran to its end', () => {
      throw err;
    });
  }
  report.finish();
  bad += report.failed.length;
  console.log(`\n${report.points.filter((point) => point.state === 'ok').length} of ${report.points.length} points are ok, ${report.failed.length} failed.`);
}
// Whatever a part left running must not hold the job.
process.exit(bad > 0 ? 1 : 0);
