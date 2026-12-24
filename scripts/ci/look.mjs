#!/usr/bin/env node
/*
 * Looks at a push before its tests start, and leaves them out when they would only repeat others:
 *
 *   main gets files with which a commit has passed already. Whatever was tested on top of main lands so.
 *   A branch that has passed takes main in and changes nothing else. A merge line tests the two together
 *   before they land, so this is only for a repository that has one.
 *
 * It publishes the answer for the commit then, and sets `needed=no`. Every other push is tested, and so is one
 * that this script cannot judge.
 *
 *   STATUS_NAME=dusk/tests node scripts/ci/look.mjs <answer file>
 *
 * STORE names the cache that has to be there before a run on main may be left out.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { isPass, NOT_RUN } from './answer.mjs';
import { publish, read, statusOf } from './status.mjs';

const [answerFile] = process.argv.slice(2);
const { GITHUB_OUTPUT, GITHUB_REF_NAME, GITHUB_RUN_ID, GITHUB_SHA, GITHUB_STEP_SUMMARY, STATUS_NAME, STORE } = process.env;

/** Each status has a workflow of the same name. */
const [product, workflow] = STATUS_NAME.split('/');
const TESTS = `${product}/tests`;
const runs = async (which) => (await read(`actions/workflows/${workflow}.yml/runs?${which}`)).workflow_runs;
const short = (commit) => commit.slice(0, 7);

/** Git says no with a 1. Anything above is a fault, such as a file it could not fetch, and no answer. */
function git(...args) {
  const { status, stdout, stderr, error } = spawnSync('git', args, { encoding: 'utf8' });
  if (status !== 0 && status !== 1) throw new Error(`git ${args[0]} gave no answer: ${error?.message ?? stderr.trim().split('\n')[0]}`);
  return { ok: status === 0, said: stdout.trim() };
}
/** The id of everything a commit holds. Two commits with the same id hold the same files. */
const files = git('rev-parse', `${GITHUB_SHA}^{tree}`).said;

async function judge() {
  const main = GITHUB_REF_NAME === 'main';
  // All branches install from the packages that a run on main puts aside. So when these are new, one has to run.
  if (main && STORE && (await read(`actions/caches?ref=refs/heads/main&key=${STORE}`)).actions_caches.length === 0) return { why: 'no run on main has put these packages aside' };
  // This very commit may have an answer, from another branch or from whoever has merged it. That stays.
  const own = await statusOf(GITHUB_SHA);
  if (isPass(own)) return { line: own.description ?? 'Passed already', url: own.target_url, published: true };
  if (own && own.state !== 'success') return { why: 'this commit did not pass before' };
  return main ? onMain() : onBranch();
}

async function onMain() {
  // On the busiest day these are two hours. What lands was tested minutes ago.
  for (const run of await runs('status=success&per_page=100')) {
    if (run.head_commit?.tree_id !== files) continue;
    const tested = await statusOf(run.head_sha);
    if (isPass(tested)) return { line: `The same files as the tested ${short(run.head_sha)}`, url: tested.target_url };
  }
  return { why: 'no commit with these files has passed' };
}

async function onBranch() {
  const [, first, second, ...more] = git('rev-list', '--parents', '-n', '1', GITHUB_SHA).said.split(' ');
  if (!second || more.length > 0) return { why: 'this is no merge of two commits' };
  if (!git('merge-base', '--is-ancestor', second, 'origin/main').ok) return { why: `${short(second)} is not on main` };
  const alone = git('merge-tree', '--write-tree', '--no-messages', first, second);
  if (!alone.ok || alone.said !== files) return { why: 'somebody solved or changed something in this merge' };
  if ((await statusOf(first, TESTS))?.state !== 'success') return { why: `${short(first)} has not passed` };
  if (STATUS_NAME !== TESTS) {
    // These run only for some pushes. So when that commit has no answer the last try on the branch counts, if there is one.
    const last = (await statusOf(first)) ? first : (await runs(`branch=${encodeURIComponent(GITHUB_REF_NAME)}&per_page=20`)).find((run) => run.id < Number(GITHUB_RUN_ID))?.head_sha;
    if (last && (await statusOf(last))?.state !== 'success') return { why: `the last try, on ${short(last)}, has not passed` };
  }
  return { line: NOT_RUN };
}

const { line, url, why, published } = await judge().catch((error) => ({ why: error.message }));
const page = line ? `## Nothing to run\n\n${line}.${url ? ` Its tests: ${url}` : ''}` : `## Everything runs\n\nBecause ${why}.`;
console.log(page);
if (GITHUB_STEP_SUMMARY) fs.appendFileSync(GITHUB_STEP_SUMMARY, `${page}\n`);
if (line && (published || (await publish({ ok: true, line, url })))) {
  const answer = { commit: GITHUB_SHA, run: Number(GITHUB_RUN_ID), ok: true, line, trouble: [], details: [], failed: [], secondTry: [], tests: 0, parts: [] };
  fs.writeFileSync(answerFile, `${JSON.stringify(answer, null, 2)}\n`);
  fs.appendFileSync(GITHUB_OUTPUT, 'needed=no\n');
}
