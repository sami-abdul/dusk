#!/usr/bin/env node
/**
 * Publishes what this run built and tried: `node scripts/t3-builds/publish.mjs <folder with the results> <folder for the
 * list>`. It runs nothing of it. Without a version it puts the lists of the release right, or says that they are lost.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ours } from './lib/github.mjs';
import { planNow } from './lib/plan.mjs';
import { listOf, Lost, publish } from './lib/publishing.mjs';
import { EMPTY } from './lib/rules.mjs';

const [results, out] = process.argv.slice(2);
const gh = ours();
const list = await listOf(gh, await gh.release()).catch((err) => {
  if (err instanceof Lost) return EMPTY;
  throw err;
});
const { added, failed, lost, files } = await publish(gh, results, await planNow(list, process.env), new Date().toISOString().replace(/\.\d+Z$/, 'Z'));
if (lost) console.log(`Nothing was changed: ${lost}.`);
else {
  fs.mkdirSync(out, { recursive: true });
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(out, name), text);
}
for (const { file } of added) console.log(`published  ${file}`);
for (const { t3 } of failed) console.log(`failed     ${t3}`);
