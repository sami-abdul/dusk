#!/usr/bin/env node
/**
 * Puts the results of all parts on the page of the run and publishes the outcome as a commit status.
 *
 *   node scripts/mac-check/outcome.mjs <folder with the results> [the parts that ran, separated by commas]
 */
import fs from 'node:fs';
import { names } from './lib/machines.mjs';
import { publish, readResults } from './lib/results.mjs';

const [folder, expected = ''] = process.argv.slice(2);
const outcome = readResults(folder, names(expected));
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

const { GITHUB_STEP_SUMMARY, GH_TOKEN, GITHUB_REPOSITORY, GITHUB_SHA, RUN_URL } = process.env;
if (GITHUB_STEP_SUMMARY) fs.appendFileSync(GITHUB_STEP_SUMMARY, page.join('\n').slice(0, 900_000));
if (GH_TOKEN) publish({ repository: GITHUB_REPOSITORY, commit: GITHUB_SHA, url: RUN_URL }, outcome);
