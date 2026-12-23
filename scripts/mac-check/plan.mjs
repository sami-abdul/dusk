#!/usr/bin/env node
/**
 * Says which Macs a run needs, for the workflow's matrix. Macs are scarce, so parts share one.
 *
 *   node scripts/mac-check/plan.mjs [parts, separated by commas] [the kind of Mac for all of them]
 */
import fs from 'node:fs';

/**
 * GitHub has few Apple silicon Macs to spare: a job for one often gets none. Intel Macs come sooner, and
 * nothing here differs between the two but Homebrew's folder and T3's download.
 */
const MAC = 'macos-26-intel';

/** One machine per entry. Its parts run in this order, and a later one finds what an earlier one left. */
const MACHINES = [
  { name: 'readme', parts: ['readme'] },
  { name: 'service', parts: ['keep-running'] },
  { name: 'suite', parts: ['tests', 'sign-ins'] },
  { name: 't3', parts: ['t3', 'linked'] },
  { name: 'apps', parts: ['tools', 'whatsapp'] },
];

const [wanted = '', mac = ''] = process.argv.slice(2);
const names = wanted.split(',').map((name) => name.trim()).filter(Boolean);
const known = MACHINES.flatMap((machine) => machine.parts);
const unknown = names.filter((name) => !known.includes(name));
if (unknown.length > 0) {
  console.error(`There is no part named ${unknown.join(', ')}. The parts: ${known.join(', ')}.`);
  process.exit(2);
}
const machines = MACHINES.map((machine) => ({
  name: machine.name,
  mac: mac || MAC,
  parts: machine.parts.filter((part) => names.length === 0 || names.includes(part)).join(','),
})).filter((machine) => machine.parts);
const answer = `machines=${JSON.stringify(machines)}\nparts=${machines.map((machine) => machine.parts).join(',')}\n`;
if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, answer);
console.log(answer);
