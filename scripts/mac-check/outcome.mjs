#!/usr/bin/env node
/**
 * Puts the results of all parts on the page of the run and publishes the outcome as a commit status.
 *
 *   node scripts/mac-check/outcome.mjs <folder with the results> [the parts that ran, separated by commas]
 */
import fs from 'node:fs';
import { names, PARTS } from './lib/machines.mjs';
import { publish, readResults } from './lib/results.mjs';

const [folder, wanted = ''] = process.argv.slice(2);
const { GITHUB_REPOSITORY, GITHUB_RUN_ATTEMPT, GITHUB_SHA, GITHUB_STEP_SUMMARY, GH_TOKEN, MACS, RUN_URL } = process.env;
// A run that could not even be planned names no parts, and has to answer for all of them. When a Mac
// did not come, what an earlier attempt of the run left is no answer to this one.
const parts = names(wanted).length > 0 ? names(wanted) : PARTS;
const outcome = readResults(folder, parts, MACS === 'cancelled' ? GITHUB_RUN_ATTEMPT : undefined);
const { results, failed, line } = outcome;
const cell = (text) => text.replace(/\|/g, '\\|').replace(/[<>]/g, (c) => (c === '<' ? '&lt;' : '&gt;')).replace(/\n/g, '<br>');
const mark = { ok: '✅', failed: '❌', skipped: '➖', 'not reached': '⬜' };
const page = [`# On a Mac. ${line}`, '', ...failed.map(({ part, title }) => `- ❌ ${part}: ${cell(title)}`), ''];
for (const [name, { part, points }] of results) {
  page.push(`## ${part ?? name}`, '');
  if (points.length > 0) page.push('| | Point | What was seen | Time |', '|---|---|---|---|');
  for (const point of points) {
    page.push(`| ${mark[point.state]} | ${cell(point.title)} | ${cell(point.saw.slice(0, 1500))} | ${point.seconds} s |`);
  }
  page.push('');
}
console.log(`${line}\n${failed.map(({ part, title }) => `  ${part}: ${title}`).join('\n')}`);

if (GITHUB_STEP_SUMMARY) fs.appendFileSync(GITHUB_STEP_SUMMARY, page.join('\n').slice(0, 900_000));
if (GH_TOKEN) await publish({ repository: GITHUB_REPOSITORY, commit: GITHUB_SHA, url: RUN_URL }, outcome);
