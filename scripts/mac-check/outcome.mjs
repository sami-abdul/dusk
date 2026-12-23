#!/usr/bin/env node
/**
 * Puts the results of all parts on one page and publishes the outcome as a commit status.
 *
 *   node scripts/mac-check/outcome.mjs <folder with the results> [the parts that ran, separated by commas]
 *
 * It reads GITHUB_STEP_SUMMARY for the page, and posts the status when it has GH_TOKEN, a repository
 * and STATUS_SHA. A part that left no result counts as failed: silence is not success.
 */
import fs from 'node:fs';
import path from 'node:path';

const [folder, expected = ''] = process.argv.slice(2);
const results = new Map();
if (fs.existsSync(folder)) {
  for (const entry of fs.readdirSync(folder, { recursive: true })) {
    if (path.basename(entry) !== 'result.json') continue;
    results.set(path.basename(path.dirname(entry)), JSON.parse(fs.readFileSync(path.join(folder, entry), 'utf8')));
  }
}
const parts = [...new Set([...expected.split(',').map((name) => name.trim()).filter(Boolean), ...results.keys()])];
const cell = (text) => text.replace(/\|/g, '\\|').replace(/[<>]/g, (c) => (c === '<' ? '&lt;' : '&gt;')).replace(/\n/g, '<br>');
const mark = { ok: '✅', failed: '❌', skipped: '➖', 'not reached': '⬜' };
const failed = [];
const page = [];
let total = 0;
for (const name of parts) {
  const result = results.get(name);
  if (!result) {
    total += 1;
    failed.push(`${name}: it left no result`);
    page.push(`## ${name}`, '', '❌ This part left no result: GitHub had no free Mac for it, or it broke off. The run says which.', '');
    continue;
  }
  page.push(`## ${result.part}`, '', '| | Point | What was seen | Time |', '|---|---|---|---|');
  for (const point of result.points) {
    total += 1;
    if (point.state === 'failed') failed.push(`${name}: ${point.title}`);
    page.push(`| ${mark[point.state]} | ${cell(point.title)} | ${cell(point.saw.slice(0, 1500))} | ${point.seconds} s |`);
  }
  page.push('');
}
const short = failed.length === 0 ? `All ${total} points are ok` : `${failed.length} of ${total} points failed`;
const text = [`# Dusk on a Mac: ${short.toLowerCase()}`, '', ...failed.map((line) => `- ❌ ${cell(line)}`), '', ...page].join('\n');
console.log(`${short}\n${failed.map((line) => `  ${line}`).join('\n')}`);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, text.slice(0, 900_000));
fs.writeFileSync('mac-check-outcome.md', text);

const { GH_TOKEN, GITHUB_REPOSITORY, STATUS_SHA, RUN_URL } = process.env;
if (GH_TOKEN && GITHUB_REPOSITORY && STATUS_SHA) {
  const response = await fetch(`https://api.github.com/repos/${GITHUB_REPOSITORY}/statuses/${STATUS_SHA}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${GH_TOKEN}`, accept: 'application/vnd.github+json' },
    body: JSON.stringify({
      state: failed.length === 0 ? 'success' : 'failure',
      context: 'dusk/mac',
      description: short.slice(0, 140),
      target_url: RUN_URL,
    }),
  });
  if (!response.ok) throw new Error(`GitHub refused the status: ${response.status} ${await response.text()}`);
}
