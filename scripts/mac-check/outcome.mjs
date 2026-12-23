#!/usr/bin/env node
/**
 * Puts the results of all parts on the page of the run and publishes the outcome as a commit status.
 *
 *   node scripts/mac-check/outcome.mjs <folder with the results> [the parts that ran, separated by commas]
 */
import fs from 'node:fs';
import { readResults } from './lib/results.mjs';

const [folder, expected = ''] = process.argv.slice(2);
const { results, failed, line } = readResults(folder, expected.split(',').map((name) => name.trim()).filter(Boolean));
const cell = (text) => text.replace(/\|/g, '\\|').replace(/[<>]/g, (c) => (c === '<' ? '&lt;' : '&gt;')).replace(/\n/g, '<br>');
const mark = { ok: '✅', failed: '❌', skipped: '➖', 'not reached': '⬜' };
const page = [`# Dusk on a Mac. ${line}`, '', ...failed.map(({ part, title }) => `- ❌ ${part}: ${cell(title)}`), ''];
for (const [name, result] of results) {
  page.push(`## ${result?.part ?? name}`, '');
  if (!result) page.push('❌ This part left no result: GitHub had no free Mac for it, or it broke off.', '');
  else {
    page.push('| | Point | What was seen | Time |', '|---|---|---|---|');
    for (const point of result.points) {
      page.push(`| ${mark[point.state]} | ${cell(point.title)} | ${cell(point.saw.slice(0, 1500))} | ${point.seconds} s |`);
    }
    page.push('');
  }
}
console.log(`${line}\n${failed.map(({ part, title }) => `  ${part}: ${title}`).join('\n')}`);

const { GITHUB_STEP_SUMMARY, GH_TOKEN, GITHUB_REPOSITORY, STATUS_SHA, RUN_URL } = process.env;
if (GITHUB_STEP_SUMMARY) fs.appendFileSync(GITHUB_STEP_SUMMARY, page.join('\n').slice(0, 900_000));
if (GH_TOKEN && GITHUB_REPOSITORY && STATUS_SHA) {
  const response = await fetch(`https://api.github.com/repos/${GITHUB_REPOSITORY}/statuses/${STATUS_SHA}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${GH_TOKEN}`, accept: 'application/vnd.github+json' },
    body: JSON.stringify({
      state: failed.length === 0 ? 'success' : 'failure',
      context: 'dusk/mac',
      description: line.slice(0, 140),
      target_url: RUN_URL,
    }),
  });
  if (!response.ok) throw new Error(`GitHub refused the status: ${response.status} ${await response.text()}`);
}
