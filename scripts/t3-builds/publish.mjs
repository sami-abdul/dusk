#!/usr/bin/env node
/** Publishes what a run built and tried: `node scripts/t3-builds/publish.mjs <folder with the results>`. It runs nothing of it. */
import { ours } from './lib/github.mjs';
import { publish } from './lib/publishing.mjs';

const { added, failed } = await publish(ours(), process.argv[2], JSON.parse(process.env.PLAN), new Date().toISOString().replace(/\.\d+Z$/, 'Z'));
for (const { file } of added) console.log(`published  ${file}`);
for (const { t3 } of failed) console.log(`failed     ${t3}`);
