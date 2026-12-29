#!/usr/bin/env node
/** Says for the workflow which versions of T3 need a build. With nothing to do it ends in seconds. */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { fingerprint } from '../lib/inside-t3-pieces.mjs';
import { ours, listNow, t3Files } from './lib/github.mjs';
import { T3 } from './lib/names.mjs';
import { isInOrder } from './lib/publishing.mjs';
import { candidates, FIRST, isNightly, isVersion, NIGHTLIES, readList, versionsIn, whatToBuild } from './lib/rules.mjs';

const { GITHUB_OUTPUT, GITHUB_SHA, VERSIONS = '' } = process.env;
/** The files a try downloads. T3 puts them up one after the other, and a version without them comes with the next look. */
const NEEDS = { 'latest-linux.yml': /^T3-Code-x86_64\.AppImage$/, 'latest-mac.yml': /-arm64\.dmg$/ };
const NEEDS_NIGHTLY = { 'nightly-linux.yml': /^T3-Code-Nightly-x86_64\.AppImage$/ };

const commits = versionsIn(execFileSync('git', ['ls-remote', '--tags', `https://github.com/${T3}.git`], { encoding: 'utf8', maxBuffer: 1e8, timeout: 60_000 }));
const gh = ours();
const release = await gh.release();
const list = readList(await listNow(gh, release));
const parts = fingerprint();

const has = new Set(list.builds.map((one) => one.t3));
async function isOut(version) {
  if (has.has(version)) return true;
  const files = await t3Files(version);
  return Boolean(files) && Object.entries(isNightly(version) ? NEEDS_NIGHTLY : NEEDS).every(([sums, app]) => files.includes(sums) && files.some((name) => app.test(name)));
}
/** The newest ones that T3 has published, and no more questions to GitHub than that takes. */
async function firstOut(versions, most = Infinity) {
  const out = [];
  for (const version of versions) {
    if (out.length === most) break;
    if (await isOut(version)) out.push(version);
  }
  return out;
}
const all = candidates(commits.keys());
const [stable, nightlies] = [all.filter((one) => !isNightly(one)), all.filter(isNightly)];
const released = [...await firstOut(stable), ...await firstOut(nightlies, NIGHTLIES)];

/** What a person typed: versions, and `stable:3` or `nightly:10` for that many of the newest. */
const words = VERSIONS.split(/[\s,]+/).filter(Boolean);
const asked = words.length ? [...new Set(words.flatMap((word) => {
  const [, kind, count] = /^(stable|nightly):(\d+)$/.exec(word) ?? [];
  if (kind) return released.filter((one) => isNightly(one) === (kind === 'nightly')).slice(0, Number(count));
  const version = word.replace(/^v/, '');
  if (!isVersion(version) || !all.includes(version)) throw new Error(`T3 Code has no such version from ${FIRST} on. Name them as "0.1.18", "stable:3" or "nightly:10".`);
  if (isNightly(version) && !released.includes(version)) throw new Error(`Only the ${NIGHTLIES} newest nightlies have a build, once T3 has put up their apps.`);
  return version;
}))] : null;

const { builds, stay } = whatToBuild({ list, released, parts, asked, now: new Date().toISOString() });
const plan = { parts, dusk: GITHUB_SHA, stay, builds: builds.map((one) => ({ ...one, commit: commits.get(one.t3) })) };
const mend = !await isInOrder(gh, release, plan);
if (GITHUB_OUTPUT) {
  fs.appendFileSync(GITHUB_OUTPUT, `mend=${mend ? 'yes' : ''}\n`);
  const lists = { plan, builds: plan.builds, macs: plan.builds.filter((one) => one.mac) };
  fs.appendFileSync(GITHUB_OUTPUT, Object.entries(lists).map(([name, value]) => `${name}=${name !== 'plan' && !value.length ? '' : JSON.stringify(value)}\n`).join(''));
}
console.log(`T3 Code has ${released.length} versions that get a build, and ${list.builds.length} are there.`);
console.log(plan.builds.length ? `This run builds:\n${plan.builds.map((one) => `  ${one.t3}, number ${one.n}`).join('\n')}` : 'Nothing to do.');
if (mend) console.log('The lists in the release are not what they should be. Publishing puts them right.');
