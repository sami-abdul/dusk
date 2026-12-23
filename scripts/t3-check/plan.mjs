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
const answered = () => execFileSync('gh', ['api', `repos/${GITHUB_REPOSITORY}/commits/${commit}/status`, '--jq', '.statuses[].context'], { encoding: 'utf8', timeout: 30_000 }).split('\n');
const jobs = GITHUB_EVENT_NAME === 'schedule' && answered().includes(STATUS) ? [] : JOBS;
if (GITHUB_OUTPUT) fs.appendFileSync(GITHUB_OUTPUT, `commit=${commit}\njobs=${jobs.length ? JSON.stringify(jobs) : ''}\n`);
console.log(jobs.length ? `${commit}: ${jobs.length} jobs` : `${commit} was checked before.`);
