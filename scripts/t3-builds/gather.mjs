#!/usr/bin/env node
/**
 * Shows what this run built and tried, writes both lists as they would be, and lets the public directory's own tool
 * take the result. It publishes nothing. In a workflow it reads the jobs of its run, and it needs no other right:
 *
 *   node scripts/t3-builds/gather.mjs <folder with the results> <folder for the lists>
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { ours } from './lib/github.mjs';
import { addressOf, OWNER, REPOSITORY, WORDS } from './lib/names.mjs';
import { planNow } from './lib/plan.mjs';
import { listOf } from './lib/publishing.mjs';
import { collect, listsAfter } from './lib/results.mjs';
import { plain, SLUG } from './lib/rules.mjs';

const [folder, out] = process.argv.slice(2);
const LISTING = `${SLUG}.json`;
const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
const gh = ours();
const before = await listOf(gh, await gh.release());
const plan = await planNow(before, process.env);
const results = collect(folder, plan, before.tried, now);
const { files } = listsAfter(before, results, plan, now);
fs.mkdirSync(out, { recursive: true });
for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(out, name), text);

const rows = [
  ...results.made.map((one) => `| ${one.t3} | built, ${plan.idle.includes('mac') ? 'tried on Linux, GitHub had no Mac' : 'tried'}, packed | ${(one.bytes / 1e6).toFixed(1)} MB, \`${one.sha256.slice(0, 12)}\` |`),
  ...results.missed.map((one) => `| ${one.t3} | left for the next look | GitHub had no machine for the step ${one.job} |`),
  ...results.failed.map((one) => `| ${one.t3} | ${one.misfit ? 'does not fit' : 'failed'} | \`${plain(one.why)}\` |`),
];
const lines = ['| T3 Code | | |', '| --- | --- | --- |', ...rows];
console.log(lines.join('\n'));
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`);

// ---- The directory's own tool ----

// The directory takes no more than its share, so the oldest nightlies can be in `builds.json` alone.
const { builds: described } = JSON.parse(files[LISTING] ?? '{"install":{"builds":{}}}').install;
const listed = results.made.filter((one) => described[one.t3]?.sha256 === one.sha256);
if (listed.length) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'directory-'));
  const tool = async (...args) => (await promisify(execFile)('node', [path.join(process.env.TOOLS, 'node_modules/t3extensions/bin/t3ext.mjs'), ...args], { cwd: home, env: { PATH: process.env.PATH, HOME: home, T3EXT_HOME: path.join(home, 'tool') } })).stdout;
  const at = Object.fromEntries(listed.map((one) => [one.file, path.join(folder, `built-${one.t3}`, one.file)]));
  // The addresses in the listing are not there before the first release. Here the same files come from this machine.
  const server = http.createServer((request, answer) => {
    const name = path.basename(request.url);
    const bytes = name === LISTING ? Buffer.from(files[name].replaceAll(addressOf(''), `http://127.0.0.1:${server.address().port}/`)) : at[name] && fs.readFileSync(at[name]);
    answer.writeHead(bytes ? 200 : 404).end(bytes);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = `http://127.0.0.1:${server.address().port}/${LISTING}`;
  try {
    const [first] = listed;
    console.log(await tool('init', path.resolve(at[first.file]), '--title', WORDS.title, '--summary', WORDS.tagline, '--description', WORDS.description, '--t3-version', first.t3, '--screenshot', 'https://example.com/none.webp', '--github', OWNER, '--repo', REPOSITORY, '--tags', WORDS.tags.join(','), '--dry-run'));
    console.log(await tool('info', address));
    for (const { t3 } of listed) {
      const said = await tool('install', address, '--t3-version', t3);
      const about = fs.readFileSync(path.join(home, 'tool', 'active', 'ABOUT-THIS-BUILD.txt'), 'utf8');
      if (!said.includes('Activated') || !about.includes(`T3 Code ${t3},`)) throw new Error(`The directory's tool did not take the build for ${t3}:\n${said}`);
      console.log(`The directory's tool installed the build for ${t3}.`);
    }
  } finally {
    server.close();
  }
}
