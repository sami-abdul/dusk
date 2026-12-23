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
import { decide, onEach } from './answer.mjs';

const [folder, answerFile] = process.argv.slice(2);
const { GITHUB_API_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_SERVER_URL, GITHUB_SHA, GITHUB_STEP_SUMMARY, GITHUB_TOKEN, MACHINES = '', NEEDS = '', STATUS_NAME } = process.env;

const files = fs.existsSync(folder) ? fs.readdirSync(folder, { recursive: true }).filter((name) => name.endsWith('.json')) : [];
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
  ...decide(results, onEach(MACHINES.split(' ').filter(Boolean), NEEDS.split(' ').filter(Boolean))),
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

/** A merge waits for this status, so one bad moment at GitHub must not lose it. */
async function publish(tries) {
  const status = {
    state: answer.ok ? 'success' : 'failure',
    context: STATUS_NAME,
    description: answer.line,
    target_url: `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`,
  };
  const answered = await fetch(`${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/statuses/${GITHUB_SHA}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${GITHUB_TOKEN}`, accept: 'application/vnd.github+json', 'content-type': 'application/json' },
    body: JSON.stringify(status),
    signal: AbortSignal.timeout(20_000),
  }).then((response) => response.status, () => 0);
  if (answered === 201) return true;
  console.error(`the status could not be published: ${answered === 0 ? 'no answer' : `answer ${answered}`} from GitHub`);
  if (tries <= 1) return false;
  await new Promise((resolve) => setTimeout(resolve, 5_000));
  return publish(tries - 1);
}
process.exit((await publish(5)) && answer.ok ? 0 : 1);
