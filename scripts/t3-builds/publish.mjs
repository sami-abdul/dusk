#!/usr/bin/env node
/**
 * Publishes what this run built and tried: `node scripts/t3-builds/publish.mjs <folder with the results>`. It runs
 * nothing of it. Without a version it puts the lists of the release right.
 */
import { ours } from './lib/github.mjs';
import { planNow } from './lib/plan.mjs';
import { listOf, publish } from './lib/publishing.mjs';

const gh = ours();
const plan = await planNow(await listOf(gh, await gh.release()), process.env);
const { added, failed, missed } = await publish(gh, process.argv[2], plan, new Date().toISOString().replace(/\.\d+Z$/, 'Z'));
for (const { file } of added) console.log(`published  ${file}`);
for (const { t3 } of failed) console.log(`failed     ${t3}`);
for (const { t3, job } of missed) console.log(`left       ${t3}: GitHub had no machine for the step ${job}, so the next look starts it again`);
