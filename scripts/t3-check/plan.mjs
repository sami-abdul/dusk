#!/usr/bin/env node
/**
 * Says for the workflow which commit a run checks, and which jobs that takes: none at night when the
 * newest commit of main was checked before.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { JOBS, STATUS } from './lib/jobs.mjs';

const { COMMIT, GITHUB_EVENT_NAME, GITHUB_OUTPUT, GITHUB_REPOSITORY, GITHUB_SHA } = process.env;
const commit = COMMIT || GITHUB_SHA;
if (!/^[0-9a-f]{40}$/.test(commit ?? '')) {
  console.error('Name a commit by its full 40 characters.');
  process.exit(2);
}
/** A check that was stopped before a point failed left an open status, which is no answer. */
const answered = () => JSON.parse(execFileSync('gh', ['api', `repos/${GITHUB_REPOSITORY}/commits/${commit}/status`], { encoding: 'utf8', timeout: 30_000 }))
  .statuses.some(({ context, state }) => context === STATUS && state !== 'pending');
const jobs = GITHUB_EVENT_NAME === 'schedule' && answered() ? [] : JOBS;
if (GITHUB_OUTPUT) fs.appendFileSync(GITHUB_OUTPUT, `commit=${commit}\njobs=${jobs.length ? JSON.stringify(jobs) : ''}\n`);
console.log(jobs.length ? `${commit}: ${jobs.length} jobs` : `${commit} was checked before.`);
