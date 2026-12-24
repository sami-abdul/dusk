#!/usr/bin/env node
/**
 * Says which Macs a run needs, for the workflow's matrix.
 *
 *   node scripts/mac-check/plan.mjs [parts, separated by commas] [the kind of Mac for all of them]
 */
import fs from 'node:fs';
import { BY_ITSELF, machinesFor, names } from './lib/machines.mjs';

const [wanted = '', mac = ''] = process.argv.slice(2);
try {
  const machines = machinesFor(process.env.GITHUB_EVENT_NAME === 'push' ? BY_ITSELF : names(wanted), mac);
  const answer = `machines=${JSON.stringify(machines)}\nparts=${machines.map((machine) => machine.parts).join(',')}\n`;
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, answer);
  console.log(answer);
} catch (err) {
  console.error(err.message);
  process.exit(2);
}
