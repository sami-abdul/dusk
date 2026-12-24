#!/usr/bin/env node
/**
 * Puts what the jobs left on the page of the run, and the outcome on the commit as a status.
 *
 *   node scripts/t3-check/outcome.mjs <folder with the results>
 */
import fs from 'node:fs';
import { APP } from '../lib/product.mjs';
import { mark, page, publish, readResults } from '../mac-check/lib/results.mjs';
import { JOBS, STATUS, lines, setups, verdict } from './lib/jobs.mjs';

const { CHECKS, COMMIT, GITHUB_REPOSITORY, GITHUB_RUN_ATTEMPT, GITHUB_STEP_SUMMARY, GH_TOKEN, RUN_URL, STOPPED } = process.env;
// Jobs that are started again leave the others' results as they are. But when a job was cancelled, what
// an earlier attempt of the run left is no answer to this one.
const stopped = STOPPED === 'true';
const outcome = readResults(process.argv[2], JOBS.map(({ name }) => name), { stopped, attempt: CHECKS === 'cancelled' ? GITHUB_RUN_ATTEMPT : undefined });
const { results } = outcome;
outcome.line = verdict(results, stopped);
const row = (cells) => `| ${cells.join(' | ')} |`;
const table = [
  row([...setups, 'Point']), row([...setups, ''].map(() => '---')),
  ...[...lines(results, stopped)].map(([title, states]) => row([...setups.map((setup) => mark[states[setup]] ?? ''), title])),
];
for (const [name, result] of results) result.part = `${name}: ${result.part ?? 'nothing'}`;
console.log(`${outcome.line}\n${table.join('\n')}`);
if (GITHUB_STEP_SUMMARY) fs.appendFileSync(GITHUB_STEP_SUMMARY, page(`${APP} at ${COMMIT.slice(0, 8)} with two linked T3 servers`, outcome, table));
if (GH_TOKEN) await publish({ repository: GITHUB_REPOSITORY, commit: COMMIT, url: RUN_URL, context: STATUS }, outcome);
