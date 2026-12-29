/** What T3 has published, asked of T3's own repository, and from it what a run is to make. */
import { execFileSync } from 'node:child_process';
import { fingerprint } from '../../lib/inside-t3-pieces.mjs';
import { t3Files, withoutMachine } from './github.mjs';
import { T3 } from './names.mjs';
import { candidates, isNightly, isVersion, NIGHTLIES, versionsIn } from './rules.mjs';

/** The files a try downloads. T3 puts them up one after the other, and a version without them comes with the next look. */
const NEEDS = { 'latest-linux.yml': /^T3-Code-x86_64\.AppImage$/, 'latest-mac.yml': /-arm64\.dmg$/ };
const NEEDS_NIGHTLY = { 'nightly-linux.yml': /^T3-Code-Nightly-x86_64\.AppImage$/ };

/** T3's versions with the commit of each tag, and those that are out, the newest first. */
export async function versionsOfT3(list) {
  const commits = versionsIn(execFileSync('git', ['ls-remote', '--tags', `https://github.com/${T3}.git`], { encoding: 'utf8', maxBuffer: 1e8, timeout: 60_000 }));
  const has = new Set(list.builds.map((one) => one.t3));
  const isOut = async (version) => {
    if (has.has(version)) return true;
    const files = await t3Files(version);
    return Boolean(files) && Object.entries(isNightly(version) ? NEEDS_NIGHTLY : NEEDS).every(([sums, app]) => files.includes(sums) && files.some((name) => app.test(name)));
  };
  /** The newest ones that T3 has published, and no more questions to GitHub than that takes. */
  const firstOut = async (versions, most = Infinity) => {
    const out = [];
    for (const version of versions) {
      if (out.length === most) break;
      if (await isOut(version)) out.push(version);
    }
    return out;
  };
  const all = candidates(commits.keys());
  const released = [...await firstOut(all.filter((one) => !isNightly(one))), ...await firstOut(all.filter(isNightly), NIGHTLIES)];
  return { commits, all, released };
}

/** What the run of one version is to make, by T3's tags as they are now. Without a version it is nothing, and the lists alone are put right. */
export async function planNow(list, { VERSION, NUMBER, GITHUB_SHA }) {
  if (VERSION && (!isVersion(VERSION) || !/^\d{1,6}$/.test(NUMBER))) throw new Error('Name a version and a number.');
  const { commits, released } = await versionsOfT3(list);
  return {
    parts: fingerprint(), dusk: GITHUB_SHA, stay: released.filter(isNightly),
    builds: VERSION ? [{ t3: VERSION, n: Number(NUMBER), commit: commits.get(VERSION) }] : [],
    idle: VERSION ? await withoutMachine() : [],
  };
}
