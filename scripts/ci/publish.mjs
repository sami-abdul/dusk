#!/usr/bin/env node
/*
 * Reads the results of every part, decides, and publishes one answer for the commit: a commit status,
 * a page on the run, and answer.json with the failing tests by name.
 *
 *   node scripts/ci/publish.mjs <results folder> <answer file>
 *
 * Ends with 1 when the answer is a failure.
 */
import fs from 'node:fs';
import path from 'node:path';
import { decide } from './answer.mjs';

const [folder, answerFile] = process.argv.slice(2);
const { GITHUB_API_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_SERVER_URL, GITHUB_SHA, GITHUB_STEP_SUMMARY, GITHUB_TOKEN, STATUS_NAME } = process.env;

const files = fs.existsSync(folder) ? fs.readdirSync(folder, { recursive: true }).filter((name) => name.endsWith('.json')) : [];
const results = files.map((name) => JSON.parse(fs.readFileSync(path.join(folder, name), 'utf8')));
const answer = { commit: GITHUB_SHA, run: Number(GITHUB_RUN_ID), ...decide(results), parts: results.map(({ part, ok, seconds }) => ({ part, ok, seconds })) };
fs.writeFileSync(answerFile, `${JSON.stringify(answer, null, 2)}\n`);

const list = (title, tests) => (tests.length === 0 ? [] : ['', `### ${title}`, '', ...tests.map((test) => `- \`${test.where}\` ${test.name}: ${test.message}`)]);
const page = [
  `## ${answer.ok ? 'Passed' : 'Failed'}`,
  '',
  answer.line,
  ...answer.trouble.map((text) => `- ${text}`),
  ...list('Failed twice', answer.failed),
  ...list('Passed on the second try', answer.secondTry),
];
if (GITHUB_STEP_SUMMARY) fs.appendFileSync(GITHUB_STEP_SUMMARY, `${page.join('\n')}\n`);
console.log(page.join('\n'));

const response = await fetch(`${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/statuses/${GITHUB_SHA}`, {
  method: 'POST',
  headers: { authorization: `Bearer ${GITHUB_TOKEN}`, accept: 'application/vnd.github+json', 'content-type': 'application/json' },
  body: JSON.stringify({
    state: answer.ok ? 'success' : 'failure',
    context: STATUS_NAME,
    description: answer.line,
    target_url: `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`,
  }),
});
if (!response.ok) {
  console.error(`the status could not be published: GitHub answered ${response.status}`);
  process.exit(1);
}
process.exit(answer.ok ? 0 : 1);
