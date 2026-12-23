#!/usr/bin/env node
/**
 * Checks a branch on a real, clean Mac of GitHub's, from any computer. It waits for the end, says which
 * points failed, and saves the logs and pictures.
 *
 *   pnpm check:mac                        every part, on the branch of this folder
 *   pnpm check:mac readme,t3              only these parts
 *   pnpm check:mac --branch main          another branch
 *   pnpm check:mac --mac macos-26         on Apple silicon, for which the wait can be long
 *
 * It needs the GitHub CLI, signed in as someone who may write to the repository, and a pushed branch.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { readResults } from './lib/results.mjs';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { branch: { type: 'string' }, mac: { type: 'string', default: '' } } });
const run = (command, args) => execFileSync(command, args, { encoding: 'utf8' }).trim();
const stop = (line) => {
  console.error(line);
  process.exit(2);
};
const sleep = (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));

if (spawnSync('gh', ['auth', 'status'], { stdio: 'ignore' }).status !== 0) stop('This needs the GitHub CLI, signed in: gh auth login');
const branch = values.branch ?? run('git', ['branch', '--show-current']);
if (!values.branch) {
  const there = run('git', ['ls-remote', 'origin', `refs/heads/${branch}`]).split('\t')[0];
  if (there !== run('git', ['rev-parse', 'HEAD'])) stop(`GitHub has another commit of ${branch} than this folder. Push first: git push`);
}
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'dusk-on-a-mac-'));
const plan = run('node', [fileURLToPath(new URL('./plan.mjs', import.meta.url)), positionals.join(','), values.mac]);
let parts = /^parts=(.*)$/m.exec(plan)[1].split(',');

/** Starts one run, waits until it has ended and saves what its parts left. */
async function once(names, round) {
  const newest = () => run('gh', ['run', 'list', '--workflow', 'mac.yml', '--branch', branch, '--event', 'workflow_dispatch', '--limit', '1', '--json', 'databaseId', '--jq', '.[0].databaseId']);
  const before = newest();
  const said = run('gh', ['workflow', 'run', 'mac.yml', '--ref', branch, '-f', `parts=${names.join(',')}`, '-f', `mac=${values.mac}`]);
  let id = /\/runs\/(\d+)/.exec(said)?.[1];
  while (!id) {
    // An older GitHub CLI does not say which run it started, and GitHub lists it a moment later.
    await sleep(5);
    if (newest() !== before) id = newest();
  }
  console.log(`Started: ${run('gh', ['run', 'view', id, '--json', 'url', '--jq', '.url'])}`);
  const told = new Map();
  while (true) {
    await sleep(15);
    const { status, stdout } = spawnSync('gh', ['run', 'view', id, '--json', 'status,conclusion,jobs'], { encoding: 'utf8' });
    if (status !== 0) continue;
    const now = JSON.parse(stdout);
    for (const job of now.jobs.filter(({ name }) => name.includes(' on '))) {
      const state = job.status === 'completed' ? 'has ended' : job.status === 'in_progress' ? 'runs' : 'waits for a Mac';
      if (told.get(job.name) !== state) console.log(`${new Date().toTimeString().slice(0, 5)}  ${job.name} ${state}`);
      told.set(job.name, state);
    }
    if (now.status === 'completed') break;
  }
  spawnSync('gh', ['run', 'download', id, '--dir', path.join(folder, `${round}`), '--pattern', 'mac-*'], { stdio: 'inherit' });
}

for (let round = 1; round <= 3; round++) {
  await once(parts, round);
  parts = [...readResults(folder, parts).results].filter(([, result]) => !result).map(([name]) => name);
  if (parts.length === 0) break;
  console.log(`Without a result: ${parts.join(', ')}.${round < 3 ? ' They start again.' : ''}`);
}
const { failed, line } = readResults(folder, parts);
for (const { part, title, saw } of failed) console.log(`\nFAILED  ${part}: ${title}\n${saw.split('\n').map((text) => `        ${text}`).join('\n')}`);
console.log(`\n${line}\nLogs and pictures: ${folder}`);
process.exit(failed.length > 0 ? 1 : 0);
