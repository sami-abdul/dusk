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
import { parseArgs } from 'node:util';
import { Report } from './lib/report.mjs';
import './lib/steady-fetch.mjs';
import { runWatched } from './lib/watched.mjs';

/** A part prints each point as it ends, and none takes this long. */
const QUIET_MINUTES = 20;
const self = fileURLToPath(import.meta.url);
const here = path.dirname(self);
const known = fs.readdirSync(path.join(here, 'parts')).map((file) => path.basename(file, '.mjs'));
/** `--alone` is how this starts itself for one part. */
const { values, positionals } = parseArgs({ allowPositionals: true, options: { out: { type: 'string' }, alone: { type: 'boolean' } } });
const parts = positionals.join(',').split(',').filter(Boolean);
if (parts.length === 0 || parts.some((part) => !known.includes(part))) {
  console.error(`usage: check.mjs <part>[,<part>...] [--out <folder>]\nThe parts: ${known.join(', ')}`);
  process.exit(2);
}
if (process.platform !== 'darwin' || process.env.GITHUB_ACTIONS !== 'true') {
  console.error('This changes the machine it runs on. It runs on a Mac of GitHub\'s only.');
  process.exit(2);
}
const temp = process.env.RUNNER_TEMP ?? os.tmpdir();
const folder = path.resolve(values.out ?? path.join(temp, 'mac-check'));

/** Notes that the check itself broke, which is none of the part's own points. */
const broke = (report, message) => report.point('The check of this part ran to its end', () => {
  throw new Error(message);
});

if (values.alone) {
  const [part] = parts;
  const { default: run, title } = await import(`./parts/${part}.mjs`);
  const report = new Report(title, path.join(folder, part));
  console.log(`\n${title}\n`);
  try {
    await run(report, { repo: path.resolve(here, '..', '..'), out: report.out, home: os.homedir(), temp });
  } catch (err) {
    await broke(report, err instanceof Error ? err.message : String(err));
  }
  report.finish();
  console.log(`\n${report.points.filter((point) => point.state === 'ok').length} of ${report.points.length} points are ok, ${report.failed.length} failed.`);
  // Whatever a part left running must not hold the job.
  process.exit(report.failed.length > 0 ? 1 : 0);
}

let bad = 0;
for (const part of parts) {
  // Each in a program of its own, so one that breaks or hangs takes none of the others with it.
  const { status, hung, running, errors } = await runWatched(process.execPath, [self, part, '--out', folder, '--alone'], { quietMs: QUIET_MINUTES * 60_000 });
  const report = Report.goOn(path.join(folder, part));
  if (!report.finished) {
    const still = running.length > 0 ? `This still ran under it, by number, time and command:\n${running.join('\n')}` : 'Nothing was found that still ran under it.';
    await broke(report, `${hung ? `It said nothing for ${QUIET_MINUTES} minutes after its last point, so it was stopped. ${still}` : `It broke off with ${status}.`}\n${errors}`);
    report.finish();
  }
  if (status !== 0) bad += 1;
}
process.exit(bad > 0 ? 1 : 0);
