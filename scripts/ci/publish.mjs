#!/usr/bin/env node
/*
 * Reads the results of every part, decides, and publishes one answer for the commit: a commit status,
 * a page on the run, and answer.json with the failing tests by name.
 *
 *   STATUS_NAME=dusk/tests NEEDS='types build server' node scripts/ci/publish.mjs <results folder> <answer file>
 *
 * NEEDS names every part that has to be there. MACHINES names the machines when several run the same
 * parts, and then every one of them needs all parts. Ends with 1 when the answer is a failure.
 */
import fs from 'node:fs';
import path from 'node:path';
import { decide, newestResults, onEach, ranInAttempt } from './answer.mjs';
import { publish, read } from './status.mjs';

const [folder, answerFile] = process.argv.slice(2);
const { GITHUB_RUN_ATTEMPT = '1', GITHUB_RUN_ID, GITHUB_SHA, GITHUB_STEP_SUMMARY, JOBS = '', MACHINES = '', NEEDS = '' } = process.env;

const groups = Object.fromEntries(
  JOBS.split('\n').map((line) => line.trim()).filter(Boolean).map((line) => {
    const eq = line.lastIndexOf('=');
    return [line.slice(0, eq), line.slice(eq + 1)];
  }),
);
const attempt = Number(GITHUB_RUN_ATTEMPT) || 1;
let ran = new Set();
let cancelled = [];
// On a re-run, check which matrix jobs actually ran in this attempt so a job that lost its runner or
// timed out before uploading can never fall back to an earlier attempt's passing artifact.
if (attempt > 1 && Object.keys(groups).length > 0 && GITHUB_RUN_ID) {
  try {
    const [run, listed] = await Promise.all([
      read(`actions/runs/${GITHUB_RUN_ID}/attempts/${attempt}`),
      read(`actions/runs/${GITHUB_RUN_ID}/attempts/${attempt}/jobs?per_page=100`),
    ]);
    ({ ran, cancelled } = ranInAttempt(listed.jobs ?? [], run.run_started_at, groups));
  } catch (error) {
    // Fail closed: if GitHub cannot say which jobs ran in this attempt, accept only this attempt's artifacts.
    console.error(`could not read attempt ${attempt} jobs: ${error instanceof Error ? error.message : String(error)}`);
    ran = new Set(Object.values(groups));
  }
}

const files = fs.existsSync(folder) ? newestResults(fs.readdirSync(folder, { recursive: true }), { attempt, ran }) : [];
/** A file cut short by a time limit is no result, so its part counts as not finished. */
const results = files.flatMap((name) => {
  try {
    return [JSON.parse(fs.readFileSync(path.join(folder, name), 'utf8'))];
  } catch {
    return [];
  }
});
const answer = {
  commit: GITHUB_SHA,
  run: Number(GITHUB_RUN_ID),
  ...decide(results, onEach(MACHINES.split(' ').filter(Boolean), NEEDS.split(' ').filter(Boolean)), { cancelled }),
  parts: results.map(({ part, ok, seconds }) => ({ part, ok, seconds })),
};
fs.writeFileSync(answerFile, `${JSON.stringify(answer, null, 2)}\n`);

const list = (title, tests) => (tests.length === 0 ? [] : ['', `### ${title}`, '', ...tests.map((test) => `- \`${test.where}\` ${test.name}: ${test.message}`)]);
const page = [
  `## ${answer.ok ? 'Passed' : 'Failed'}`,
  '',
  answer.line,
  '',
  ...answer.trouble.map((text) => `- ${text}`),
  ...answer.details.map((text) => `  - ${text}`),
  ...list('Failed twice', answer.failed),
  ...list('Passed on the second try', answer.secondTry),
];
if (GITHUB_STEP_SUMMARY) fs.appendFileSync(GITHUB_STEP_SUMMARY, `${page.join('\n')}\n`);
console.log(page.join('\n'));

process.exit((await publish(answer)) && answer.ok ? 0 : 1);
