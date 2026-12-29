#!/usr/bin/env node
/**
 * Builds T3's interface with ours in it for one version, and packs it:
 *
 *   node scripts/t3-builds/build.mjs <version> <number> <folder for the result> [commit]
 *
 * This runs T3's build and its packages, so the machine has no right and no secret. What went wrong is in
 * `result.json`, and the program ends well all the same: a version that does not fit is an answer.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build, envFor, fetchSource, gitIn } from '../lib/inside-t3-build.mjs';
import { placesIn } from '../lib/inside-t3-folder.mjs';
import { putIn, wordsFor } from '../lib/inside-t3-pieces.mjs';
import { CODE } from '../lib/product.mjs';
import { tail } from '../lib/shell.mjs';
import { step } from '../lib/talk.mjs';
import { naming, OUR_LICENSE, pack, PAPERS, problemOf } from './lib/archive.mjs';
import { about } from './lib/names.mjs';
import { isVersion, nameOf, plain } from './lib/rules.mjs';

const [t3, n, out, planned] = process.argv.slice(2);
if (!isVersion(t3) || !/^\d+$/.test(n) || !out) throw new Error('Name a version, a number and a folder.');
fs.mkdirSync(out, { recursive: true });
const ended = (result) => fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify(result));
ended({ ok: false, why: 'The build did not finish.' });

/** Something about this version that another try does not change. */
class Misfit extends Error {}

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 't3-build-'));
try {
  const p = placesIn(folder);
  const env = envFor(folder);
  const git = gitIn(p, env);
  fs.mkdirSync(p.source);
  const commit = await step(`Fetching T3 Code ${t3}`, () => fetchSource(p, `v${t3}`, git));
  if (planned && planned !== commit) throw new Error('T3 moved the tag of this version while the run was on its way.');
  const seconds = (await git('log', '-1', '--format=%ct')).trim();
  if (!fs.existsSync(path.join(p.source, 'apps/desktop/src/app/DesktopCustomFrontend.ts'))) throw new Misfit('This version takes no interface of your own yet.');
  const misfit = putIn(p.source, wordsFor({ version: t3, commit }));
  if (misfit) throw new Misfit(`The entry has no place: ${misfit}.`);
  const made = await build(p.source, t3, env);

  for (const [from, to] of [[path.join(p.source, 'LICENSE'), 'LICENSE-T3-CODE.txt'], [path.join(CODE, 'LICENSE'), OUR_LICENSE]]) fs.copyFileSync(from, path.join(made, to));
  fs.writeFileSync(path.join(made, 'ABOUT-THIS-BUILD.txt'), about({ t3, commit, dusk: process.env.GITHUB_SHA ?? 'main' }));
  const { entries } = JSON.parse(fs.readFileSync(path.join(made, PAPERS[0]), 'utf8'));
  const bare = entries.filter((one) => !one.noticeText?.trim());
  if (!entries.length || bare.length) throw new Error(`The licenses of the packages are not all there. ${bare.map((one) => one.name).join(', ')}`);
  // Not the home folder: packages bring parts that their makers built on a machine of GitHub's too, with that name in them.
  const tells = naming(made, [folder, CODE]);
  if (tells.length) throw new Error(`A path of the machine is in ${tells.slice(0, 5).join(', ')}.`);

  const file = path.join(out, nameOf(t3, n));
  await step('Packing it', () => pack(made, file, seconds));
  const problem = problemOf(fs.readFileSync(file));
  if (problem) throw new Error(`The archive is not right: ${problem}.`);
  ended({ ok: true, commit });
  console.log(`${path.basename(file)}: ${(fs.statSync(file).size / 1e6).toFixed(1)} MB, ${entries.length} licenses, from commit ${commit}`);
} catch (err) {
  console.log(tail(err.output ?? err.stack, 60));
  const last = String(err.output ?? err.message).split('\n').filter((line) => line.trim()).at(-1);
  ended({ ok: false, misfit: err instanceof Misfit, why: plain(err.output ? `Building it went wrong: ${last}` : err.message) });
} finally {
  fs.rmSync(folder, { recursive: true, force: true });
}
