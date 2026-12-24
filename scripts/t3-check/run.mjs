#!/usr/bin/env node
/**
 * Checks a commit against two real, linked T3 servers on GitHub's machines, from any computer. It waits
 * for the end, says for every point whether it holds, and saves the logs and pictures.
 *
 *   node scripts/t3-check/run.mjs                      the commit this folder is on
 *   node scripts/t3-check/run.mjs <branch or commit>   another one
 *   node scripts/t3-check/run.mjs --minutes 10         watches for ten minutes instead of four, as the nightly run does
 *   node scripts/t3-check/run.mjs --with <branch>      with the check as it is on that branch
 *
 * A commit that is the newest of a branch is checked as that branch does it, and any other one as main does.
 * It needs the GitHub CLI, signed in as someone who may write to the repository, and a pushed commit.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { question, usedUp } from '../lib/github.mjs';
import { readResults } from '../mac-check/lib/results.mjs';
import { lines, setupOf, verdict } from './lib/jobs.mjs';

/** GitHub may not answer for this long before the command gives up. */
const PATIENCE = 300_000;
const { values: opt, positionals: [wanted = 'HEAD'] } = parseArgs({
  allowPositionals: true, options: { minutes: { type: 'string', default: '4' }, with: { type: 'string' } },
});
const stop = (line) => {
  console.error(line);
  process.exit(2);
};
const clock = (at) => new Date(at).toTimeString().slice(0, 5);
const tell = (line) => console.log(`${clock(Date.now())}  ${line}`);
const run = (command, args) => spawnSync(command, args, { encoding: 'utf8' });

/** Leaves GitHub alone until `at`, when it takes calls from this login again. */
async function leaveUntil(at) {
  tell(`GitHub takes no more calls from this login until ${clock(at)}. This goes on then.`);
  await new Promise((resolve) => setTimeout(resolve, Math.max(0, at - Date.now()) + 10_000 + 10_000 * Math.random()));
}

/** The same after a command that GitHub refused. Its words do not name the time, but the answer to a plain call does. */
async function refused() {
  let at = Date.now() + 60_000;
  try {
    question('repos/{owner}/{repo}')();
  } catch (error) {
    at = error.until ?? at;
  }
  await leaveUntil(at);
}

/** What a command says. One that GitHub refused, as the calls are used up, did nothing and is given again. */
async function must(command, args, problem) {
  for (;;) {
    const { status, stdout, stderr } = run(command, args);
    if (status === 0) return stdout.trim();
    if (!usedUp(stderr)) stop(`${problem}\n${(stderr ?? '').trim()}`);
    await refused();
  }
}

if (!(Number(opt.minutes) > 0)) stop('--minutes takes a number, such as 4.');
// A job at GitHub ends after 30 minutes, and what comes before the watch takes some of them.
if (Number(opt.minutes) > 20) stop('--minutes takes 20 at most.');
const repository = await must('gh', ['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner'], 'This needs the GitHub CLI, signed in, and a folder of the repository.');
const here = wanted === 'HEAD' ? await must('git', ['rev-parse', 'HEAD'], 'This folder has no commit.') : wanted;
const commit = await must('gh', ['api', `repos/${repository}/commits/${encodeURIComponent(here)}`, '--jq', '.sha'], `GitHub does not have ${wanted}. Push it first.`);
// Asked now, so that a wrong name does not come out only after the wait for another check.
if (opt.with) await must('gh', ['api', `repos/${repository}/commits/${encodeURIComponent(opt.with)}`, '--jq', '.sha'], `GitHub does not have the branch ${opt.with}.`);
/** The branches whose newest commit it is. What a branch changed in the check goes with what it changed in the app. */
const its = opt.with ? [] : (await must('gh', ['api', `repos/${repository}/commits/${commit}/branches-where-head`, '--jq', '.[].name'], 'GitHub does not say which branch the commit is on.')).split('\n');
const from = opt.with ?? (its.includes('main') ? 'main' : its[0] || 'main');

/** Asks GitHub until `look` is content with the answer. One that does not come is asked for again, for a while. */
async function until(path, look, problem) {
  const ask = question(`repos/${repository}/actions/${path}`);
  for (let heard = Date.now(); ;) {
    try {
      if (look(ask())) return;
      heard = Date.now();
    } catch (error) {
      if (error.until) {
        await leaveUntil(error.until);
        heard = Date.now();
        continue;
      }
      if (Date.now() - heard > PATIENCE) stop(`${problem}\n${error.message}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 10_000 + 10_000 * Math.random()));
  }
}

// A check takes eight of the twenty machines GitHub gives, and the tests of pull requests need the others.
let waits = false;
await until('workflows/t3.yml/runs?per_page=30', ({ workflow_runs: runs }) => {
  const other = runs.find(({ status }) => status !== 'completed');
  if (other && !waits) tell(`Another check runs. This one starts after it: ${other.html_url}`);
  waits = Boolean(other);
  return !other;
}, 'GitHub does not say whether another check runs.');
const said = await must('gh', ['workflow', 'run', 't3.yml', '--ref', from, '-f', `commit=${commit}`, '-f', `minutes=${opt.minutes}`], 'It did not start.');
const id = /\/runs\/(\d+)/.exec(said)?.[1];
if (!id) stop('It has started, but this GitHub CLI is too old to say where. Update it, or look at the Actions page of the repository.');
const url = `https://github.com/${repository}/actions/runs/${id}`;
tell(`${commit.slice(0, 8)} is on its way, with the check of ${from}: ${url}`);

// The check can come from another branch than this command, so the run says itself which jobs it has.
const jobsOf = question(`repos/${repository}/actions/runs/${id}/jobs?per_page=100`);
const told = new Set();
let names = [];
let stopped = false;
await until(`runs/${id}`, (now) => {
  const all = jobsOf().jobs;
  stopped = all.some(({ name, conclusion }) => name === 'stopped' && conclusion === 'success');
  const jobs = all.filter(({ name }) => setupOf(name));
  for (const { name, status } of jobs) {
    if (status !== 'completed' || told.has(name)) continue;
    told.add(name);
    tell(`${name}: done`);
  }
  // Their names sort in the order of the check. GitHub lists them as it got machines for them.
  names = jobs.map(({ name }) => name).sort();
  return now.status === 'completed';
}, `GitHub does not say how the run is going. It goes on there: ${url}`);
if (names.length === 0) stop(`The run ended before it checked anything. Its page says why: ${url}`);
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 't3-check-'));
for (let tries = 3; ;) {
  const { status, stderr } = run('gh', ['run', 'download', id, '--dir', folder, '--pattern', 't3-*']);
  if (status === 0) break;
  if (usedUp(stderr)) await refused();
  else if (--tries === 0) stop(`The results did not reach this computer. They are at the end of ${url}`);
  // GitHub's command refuses to write over what the last try left.
  fs.rmSync(folder, { recursive: true, force: true });
}

const { results, failed, unfinished } = readResults(folder, names, { stopped });
const setups = [...new Set(names.map(setupOf))];
const word = (state) => ({ ok: 'ok', failed: 'FAILED', undefined: '' }[state] ?? state).padEnd(13);
console.log(`\n${setups.map((setup) => setup.padEnd(13)).join('  ')}`);
for (const [title, states] of lines(results, stopped)) console.log(`${setups.map((setup) => word(states[setup])).join('  ')}  ${title}`);
// What several jobs saw alike is told once.
const faults = new Map();
for (const { part, title, saw } of failed) {
  const fault = `${title}\n${saw.split('\n').map((text) => `        ${text}`).join('\n')}`;
  faults.set(fault, [...(faults.get(fault) ?? []), part]);
}
for (const [fault, parts] of faults) console.log(`\nFAILED  ${fault}\n        In ${parts.join('; ')}`);
console.log(`\n${verdict(results, stopped)}. Every point: ${url}\nLogs and pictures: ${folder}`);
process.exit(failed.length + unfinished.length > 0 ? 1 : 0);
