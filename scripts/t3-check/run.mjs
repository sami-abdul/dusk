#!/usr/bin/env node
/**
 * Checks a commit against two real, linked T3 servers on GitHub's machines, from any computer. It waits
 * for the end, says for every point whether it holds, and saves the logs and pictures.
 *
 *   pnpm check:t3                      the commit this folder is on
 *   pnpm check:t3 <branch or commit>   another one
 *   pnpm check:t3 --minutes 10         watches for ten minutes instead of four, as the nightly run does
 *   pnpm check:t3 --with <branch>      with the check as it is on that branch, not on main
 *
 * It needs the GitHub CLI, signed in as someone who may write to the repository, and a pushed commit.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { readResults } from '../mac-check/lib/results.mjs';
import { JOBS, lines, setups, verdict } from './lib/jobs.mjs';

/** GitHub may not answer for this long before the command gives up. */
const PATIENCE = 300_000;
const { values: opt, positionals: [wanted = 'HEAD'] } = parseArgs({
  allowPositionals: true, options: { minutes: { type: 'string', default: '4' }, with: { type: 'string', default: 'main' } },
});
const stop = (line) => {
  console.error(line);
  process.exit(2);
};
const tell = (line) => console.log(`${new Date().toTimeString().slice(0, 5)}  ${line}`);
const run = (command, args) => spawnSync(command, args, { encoding: 'utf8' });
const must = (command, args, problem) => {
  const { status, stdout, stderr } = run(command, args);
  if (status !== 0) stop(`${problem}\n${(stderr ?? '').trim()}`);
  return stdout.trim();
};

if (!(Number(opt.minutes) > 0)) stop('--minutes takes a number, such as 4.');
// A job at GitHub ends after 30 minutes, and what comes before the watch takes some of them.
if (Number(opt.minutes) > 20) stop('--minutes takes 20 at most.');
if (run('gh', ['auth', 'status']).status !== 0) stop('This needs the GitHub CLI, signed in: gh auth login');
const repository = must('gh', ['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner'], 'This is no folder of the repository.');
const here = wanted === 'HEAD' ? must('git', ['rev-parse', 'HEAD'], 'This is no folder of the repository.') : wanted;
const commit = must('gh', ['api', `repos/${repository}/commits/${encodeURIComponent(here)}`, '--jq', '.sha'], `GitHub does not have ${wanted}. Push it first.`);
// A check takes eight of the twenty machines GitHub gives, and the tests of pull requests need the others.
for (let told = false; ; told = true) {
  const other = run('gh', ['run', 'list', '--workflow', 't3.yml', '--json', 'status,url', '--jq', 'map(select(.status != "completed"))[0].url // ""']).stdout.trim();
  if (!other) break;
  if (!told) tell(`Another check runs. This one starts after it: ${other}`);
  await new Promise((resolve) => setTimeout(resolve, 10_000 + 20_000 * Math.random()));
}
const said = must('gh', ['workflow', 'run', 't3.yml', '--ref', opt.with, '-f', `commit=${commit}`, '-f', `minutes=${opt.minutes}`], 'It did not start.');
const id = /\/runs\/(\d+)/.exec(said)?.[1];
if (!id) stop('It has started, but this GitHub CLI is too old to say where. Update it, or look at the Actions page of the repository.');
const url = `https://github.com/${repository}/actions/runs/${id}`;
tell(`${commit.slice(0, 8)} is on its way: ${url}`);

const told = new Set();
for (let heard = Date.now(); ;) {
  await new Promise((resolve) => setTimeout(resolve, 10_000));
  const { status, stdout, stderr } = run('gh', ['run', 'view', id, '--json', 'status,jobs']);
  if (status !== 0) {
    if (Date.now() - heard > PATIENCE) stop(`GitHub does not say how the run is going: ${stderr.trim()}\nIt goes on there: ${url}`);
    continue;
  }
  heard = Date.now();
  const now = JSON.parse(stdout);
  for (const { name, status: state } of now.jobs) {
    if (state !== 'completed' || told.has(name) || !JOBS.some((job) => job.name === name)) continue;
    told.add(name);
    tell(`${name}: done`);
  }
  if (now.status === 'completed') break;
}
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 't3-check-'));
for (let tries = 3; run('gh', ['run', 'download', id, '--dir', folder, '--pattern', 't3-*']).status !== 0;) {
  if (--tries === 0) stop(`The results did not reach this computer. They are at the end of ${url}`);
  // GitHub's command refuses to write over what the last try left.
  fs.rmSync(folder, { recursive: true, force: true });
}

const { results, failed } = readResults(folder, JOBS.map(({ name }) => name));
const word = (state) => ({ ok: 'ok', failed: 'FAILED', undefined: '' }[state] ?? state).padEnd(13);
console.log(`\n${setups.map((setup) => setup.padEnd(13)).join('  ')}`);
for (const [title, states] of lines(results)) console.log(`${setups.map((setup) => word(states[setup])).join('  ')}  ${title}`);
// What several jobs saw alike is told once.
const faults = new Map();
for (const { part, title, saw } of failed) {
  const fault = `${title}\n${saw.split('\n').map((text) => `        ${text}`).join('\n')}`;
  faults.set(fault, [...(faults.get(fault) ?? []), part]);
}
for (const [fault, parts] of faults) console.log(`\nFAILED  ${fault}\n        In ${parts.join('; ')}`);
console.log(`\n${verdict(results)}. Every point: ${url}\nLogs and pictures: ${folder}`);
process.exit(failed.length > 0 ? 1 : 0);
