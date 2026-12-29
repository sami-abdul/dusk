#!/usr/bin/env node
/** Looks which versions of T3 need a build, and starts a run of `t3-build.yml` for each. With nothing to do it ends in seconds. */
import fs from 'node:fs';
import { fingerprint } from '../lib/inside-t3-pieces.mjs';
import { ours, startRun, underWay } from './lib/github.mjs';
import { versionsOfT3 } from './lib/plan.mjs';
import { isInOrder, listOf, Lost } from './lib/publishing.mjs';
import { EMPTY, FIRST, isNightly, isVersion, NIGHTLIES, whatToBuild } from './lib/rules.mjs';

const { GITHUB_REF_NAME, GITHUB_STEP_SUMMARY, PUBLISHES, VERSIONS = '' } = process.env;
const say = (...lines) => {
  console.log(lines.join('\n'));
  if (GITHUB_STEP_SUMMARY) fs.appendFileSync(GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`);
};

const gh = ours();
const release = await gh.release();
const active = await underWay(GITHUB_REF_NAME);
let lost = null;
const list = await listOf(gh, release).catch((err) => {
  if (!(err instanceof Lost)) throw err;
  lost = err.message;
  return EMPTY;
});
const { all, released } = await versionsOfT3(list);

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

const files = release ? (await gh.files(release.id)).map((one) => one.name) : [];
const parts = fingerprint();
const { builds, stay } = whatToBuild({ list, released, parts, asked, active, files, now: new Date().toISOString() });
say(`T3 Code has ${released.length} versions that get a build. ${list.builds.length} are there, and ${active.length} on their way.`);
for (const { t3 } of active.filter((one) => asked?.includes(one.t3))) say(`- ${t3} is on its way already`);
if (lost) say(`Nothing is built: ${lost}.`);
else for (const { t3, n, line } of builds) {
  await startRun(GITHUB_REF_NAME, { version: t3, number: String(n), line: String(line) });
  say(`- started ${t3}, number ${n}`);
}
// A run of a version puts the lists right too, so this is for when there is none.
const isIdle = !active.length && (lost || !builds.length);
if (isIdle && PUBLISHES === 'true' && (lost || !await isInOrder(gh, release, { parts, stay }))) {
  await startRun(GITHUB_REF_NAME, {});
  say('- started a run for the lists in the release, which are not what they should be');
} else if (isIdle && !lost) say('Nothing to do.');
