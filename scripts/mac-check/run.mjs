#!/usr/bin/env node
/**
 * Checks a branch on a real, clean Mac at GitHub, from any computer. It waits for the end, says which
 * points failed, and saves the logs and pictures.
 *
 *   pnpm check:mac                        every part, on the branch of this folder
 *   pnpm check:mac readme,tests           only these parts
 *   pnpm check:mac --branch main          another branch
 *   pnpm check:mac --mac macos-26         on Apple silicon, for which the wait can be long
 *
 * It needs the GitHub CLI, signed in as someone who may write to the repository, and a pushed branch.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { machinesFor, names } from './lib/machines.mjs';
import { publish, readResults } from './lib/results.mjs';

const ROUNDS = 3;
/** GitHub may not answer for this long before the command gives up. */
const PATIENCE_SECONDS = 300;
const { values, positionals } = parseArgs({ allowPositionals: true, options: { branch: { type: 'string' }, mac: { type: 'string', default: '' } } });
const run = (command, args) => execFileSync(command, args, { encoding: 'utf8' }).trim();
const stop = (line) => {
  console.error(line);
  process.exit(2);
};
const sleep = (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));

let parts;
try {
  parts = names(machinesFor(names(positionals.join(',')), values.mac).map((machine) => machine.parts).join(','));
} catch (err) {
  stop(err.message);
}
if (spawnSync('gh', ['auth', 'status'], { stdio: 'ignore' }).status !== 0) stop('This needs the GitHub CLI, signed in: gh auth login');
const branch = values.branch ?? run('git', ['branch', '--show-current']);
if (!values.branch) {
  const there = run('git', ['ls-remote', 'origin', `refs/heads/${branch}`]).split('\t')[0];
  if (there !== run('git', ['rev-parse', 'HEAD'])) stop(`GitHub has another commit of ${branch} than this folder. Push first: git push`);
}
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'mac-check-'));

/** Starts one run, waits until it has ended and saves what its parts left. `expected` is the commit of the round before. */
async function once(wanted, round, expected) {
  const newest = () => run('gh', ['run', 'list', '--workflow', 'mac.yml', '--branch', branch, '--event', 'workflow_dispatch', '--limit', '1', '--json', 'databaseId', '--jq', '.[0].databaseId']);
  const before = newest();
  const said = run('gh', ['workflow', 'run', 'mac.yml', '--ref', branch, '-f', `parts=${wanted.join(',')}`, '-f', `mac=${values.mac}`]);
  let id = /\/runs\/(\d+)/.exec(said)?.[1];
  while (!id) {
    // An older GitHub CLI does not say which run it started, and GitHub lists it a moment later.
    await sleep(5);
    if (newest() !== before) id = newest();
  }
  const { url, headSha: commit } = JSON.parse(run('gh', ['run', 'view', id, '--json', 'url,headSha']));
  console.log(`Started: ${url}`);
  if (expected && commit !== expected) stop(`${branch} got a new commit in the meantime, and this run checks that one. Start it again for every part.`);
  const told = new Map();
  let macs;
  let heard = Date.now();
  while (true) {
    await sleep(15);
    const { status, stdout, stderr } = spawnSync('gh', ['run', 'view', id, '--json', 'status,jobs'], { encoding: 'utf8' });
    if (status !== 0) {
      if (Date.now() - heard > PATIENCE_SECONDS * 1000) stop(`GitHub does not say how the run is going: ${stderr.trim()}\nIt goes on there: ${url}`);
      continue;
    }
    heard = Date.now();
    const now = JSON.parse(stdout);
    macs = now.jobs.filter(({ name }) => name.includes(' on '));
    for (const job of macs) {
      const state = job.status === 'completed' ? 'has ended' : job.status === 'in_progress' ? 'runs' : 'waits for a Mac';
      if (told.get(job.name) !== state) console.log(`${new Date().toTimeString().slice(0, 5)}  ${job.name} ${state}`);
      told.set(job.name, state);
    }
    if (now.status === 'completed') break;
  }
  spawnSync('gh', ['run', 'download', id, '--dir', path.join(folder, `${round}`), '--pattern', 'mac-*'], { stdio: 'inherit' });
  // A job that got no Mac did nothing. Then the whole run was cancelled, with the parts on other Macs.
  return { url, commit, short: macs.some((job) => job.steps.length === 0) };
}

let last;
let outcome;
let round = 0;
do {
  round += 1;
  last = await once(outcome?.unfinished ?? parts, round, last?.commit);
  outcome = readResults(folder, parts);
  if (outcome.unfinished.length === 0 || !last.short) break;
  console.log(`GitHub had too few Macs. Without a result: ${outcome.unfinished.join(', ')}.${round < ROUNDS ? ' They start again.' : ''}`);
} while (round < ROUNDS);
const { failed, line } = outcome;
for (const { part, title, saw } of failed) console.log(`\nFAILED  ${part}: ${title}\n${saw.split('\n').map((text) => `        ${text}`).join('\n')}`);
console.log(`\n${line}\nLogs and pictures: ${folder}`);
// Each run answered for its own parts. Together they answer for all of them.
if (round > 1) {
  try {
    publish({ repository: run('gh', ['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner']), ...last }, outcome);
  } catch {
    console.error('The commit did not get this answer as its status.');
  }
}
process.exit(failed.length > 0 ? 1 : 0);
