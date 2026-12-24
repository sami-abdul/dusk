#!/usr/bin/env node
/**
 * Puts the results of all parts on the page of the run and publishes the outcome as a commit status.
 *
 *   node scripts/mac-check/outcome.mjs <folder with the results> [the parts that ran, separated by commas]
 */
import fs from 'node:fs';
import { names, PARTS } from './lib/machines.mjs';
import { page, publish, readResults } from './lib/results.mjs';

const [folder, wanted = ''] = process.argv.slice(2);
const { GITHUB_REPOSITORY, GITHUB_RUN_ATTEMPT, GITHUB_SHA, GITHUB_STEP_SUMMARY, GH_TOKEN, MACS, RUN_URL, STOPPED } = process.env;
// A run that could not even be planned names no parts, and has to answer for all of them.
const parts = names(wanted).length > 0 ? names(wanted) : PARTS;
// When a Mac did not come or somebody stopped the run, what an earlier attempt of it left is no answer to this one.
const stopped = STOPPED === 'true';
const outcome = readResults(folder, parts, { stopped, attempt: stopped || MACS === 'cancelled' ? GITHUB_RUN_ATTEMPT : undefined });
const { failed, line } = outcome;
console.log(`${line}\n${failed.map(({ part, title }) => `  ${part}: ${title}`).join('\n')}`);

if (GITHUB_STEP_SUMMARY) fs.appendFileSync(GITHUB_STEP_SUMMARY, page('On a Mac', outcome));
if (GH_TOKEN) await publish({ repository: GITHUB_REPOSITORY, commit: GITHUB_SHA, url: RUN_URL }, outcome);
