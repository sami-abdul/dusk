/** What the jobs of a run left behind, checked. Every word and file in there comes from a machine that ran other people's code. */
import fs from 'node:fs';
import path from 'node:path';
import { problemOf, sha256 } from './archive.mjs';
import { addressOf, OWNER, pictures, REPOSITORY, WORDS } from './names.mjs';
import { afterRun, isNightly, listing, nameOf, SLUG } from './rules.mjs';

function answerIn(folder) {
  try {
    const { ok, why, misfit, commit, sha256: tried } = JSON.parse(fs.readFileSync(path.join(folder, 'result.json'), 'utf8'));
    return { ok: ok === true, why: typeof why === 'string' ? why : undefined, misfit: misfit === true, commit, tried };
  } catch {
    return { ok: false, why: 'The machine gave no answer.' };
  }
}

/**
 * Sorts the versions of the plan, which is one in a run, into builds that passed everything and those that did not.
 * A Mac that GitHub does not give holds no build back, unless `tried`, from the list before, says that the version
 * failed on one. `missed` are those that lack a machine they need: nothing is known of them, so they count as if
 * there had been no run. Whatever is not in the plan is not looked at.
 */
export function collect(folder, { builds, parts, dusk, idle = [] }, tried, now) {
  const made = [];
  const failed = [];
  const missed = [];
  for (const { t3, n, commit } of builds) {
    const needsMac = !isNightly(t3) && (!idle.includes('mac') || tried.some((one) => one.t3 === t3 && one.parts === parts && one.mac === true));
    const steps = [`built-${t3}`, `tried-${t3}-linux`, ...(needsMac ? [`tried-${t3}-mac`] : [])];
    const answers = steps.map((name) => answerIn(path.join(folder, name)));
    // The first that is wrong tells: without a build there is nothing to try either.
    const job = ['build', 'linux', 'mac'][answers.findIndex((one) => !one.ok)];
    if (idle.includes(job)) {
      missed.push({ t3, job });
      continue;
    }
    const wrong = answers.find((one) => !one.ok) ?? (commit && answers[0].commit === commit ? undefined : { why: "It was built from another commit than the one that T3's tag names now." });
    const file = nameOf(t3, n);
    const at = path.join(folder, steps[0], file);
    const isFile = !wrong && fs.lstatSync(at, { throwIfNoEntry: false })?.isFile();
    const bytes = isFile ? fs.readFileSync(at) : null;
    // The machine that built it could show another one to the tries.
    const isTried = bytes && answers.slice(1).every((one) => one.tried === sha256(bytes));
    const problem = wrong ? null : !bytes ? 'it is not there' : isTried ? problemOf(bytes) : 'it is not the one that was tried';
    if (wrong || problem) failed.push({ t3, why: wrong ? wrong.why : `The archive is not right: ${problem}.`, misfit: wrong?.misfit, mac: job === 'mac' });
    else made.push({ t3, n, commit, dusk, parts, file, sha256: sha256(bytes), bytes: bytes.length, made: now });
  }
  return { made, failed, missed };
}

/** Both lists of the release after a run, as the text of each file, in the order they are put in force: the description names nothing that `builds.json` does not. */
export function listsAfter(before, results, plan, now) {
  const list = afterRun(before, { ...results, stay: plan.stay, parts: plan.parts, now });
  const about = listing(list, { words: { ...WORDS, screenshots: pictures() }, repository: REPOSITORY, owner: OWNER, addressOf });
  const text = (value) => `${JSON.stringify(value, null, 2)}\n`;
  return { list, files: { 'builds.json': text(list), ...(about ? { [`${SLUG}.json`]: text(about) } : {}) } };
}
