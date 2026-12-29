/** Puts the builds of a run into the release. `gh` is what `ours` in github.mjs gives, or a stand-in in a test. */
import fs from 'node:fs';
import path from 'node:path';
import { sha256 } from './archive.mjs';
import { listNow } from './github.mjs';
import { APP } from '../../lib/product.mjs';
import { UNOFFICIAL } from './names.mjs';
import { issueText, leftOver, readList } from './rules.mjs';
import { collect, listsAfter } from './results.mjs';

const MARK = '<!-- t3-builds -->';
const TITLE = 'Versions of T3 Code without a new build';
const NOTES = `Builds of T3 Code's interface with one more entry, for each version of its desktop app. A workflow makes and replaces them, and \`builds.json\` names them all.\n\n${UNOFFICIAL}`;

/** Uploads a file, and says whether GitHub holds exactly that. */
async function put(gh, release, name, bytes, type) {
  const { size, digest, id } = await gh.upload(release, name, bytes, type);
  if (size !== bytes.length || (digest && digest !== `sha256:${sha256(bytes)}`)) {
    await gh.remove({ id });
    throw new Error(`GitHub holds something else as ${name}.`);
  }
  return { id };
}

/** Changes a list. The new one is whole at GitHub before the old one goes, so a reader misses it for a moment at most. */
async function replace(gh, release, name, text) {
  const old = (await gh.files(release.id)).find((one) => one.name === name);
  const next = await put(gh, release, `${name}.new`, Buffer.from(text), 'application/json');
  if (old) await gh.remove(old);
  await gh.rename(next, name);
}

async function tell(gh, list) {
  const text = issueText(list);
  const issue = (await gh.issues()).find((one) => one.body?.startsWith(MARK) && !one.pull_request);
  const body = `${MARK}\n${text}`;
  if (!text) {
    if (issue?.state === 'open') await gh.changeIssue(issue, { state: 'closed', state_reason: 'completed' });
  } else if (!issue) await gh.openIssue(TITLE, body);
  else if (issue.state !== 'open' || issue.body !== body) await gh.changeIssue(issue, { state: 'open', body });
}

/** An upload that broke off leaves a file with nothing in it. */
const isBroken = (one) => one.state !== 'uploaded' && one.uploader?.login === 'github-actions[bot]';

/** Ends a change of lists that was cut off. While the old list is there, the new one was not whole or not yet in force. */
async function settle(gh, release) {
  const all = [];
  for (const one of await gh.files(release.id)) {
    if (isBroken(one)) await gh.remove(one);
    else all.push(one);
  }
  for (const next of all.filter((one) => one.name.endsWith('.json.new'))) {
    const name = next.name.slice(0, -'.new'.length);
    if (all.some((one) => one.name === name)) await gh.remove(next);
    else await gh.rename(next, name);
  }
}

/** Whether both lists are whole and say what they would say after a run without builds. If not, a run without builds mends them. */
export async function isInOrder(gh, release, plan) {
  if (!release) return true;
  const there = await gh.files(release.id);
  if (there.some((one) => isBroken(one) || one.name.endsWith('.json.new'))) return false;
  const { files } = listsAfter(readList(await listNow(gh, release)), { made: [], failed: [] }, plan, '');
  for (const [name, text] of Object.entries(files)) {
    const file = there.find((one) => one.name === name);
    // One that another run takes away at this moment is not in order either.
    if (!file || await gh.read(file).catch(() => null) !== text) return false;
  }
  return true;
}

/** One run at a time comes here, which the workflow sees to. It goes by the list as it is now, not as the run found it at its start. */
export async function publish(gh, folder, plan, now) {
  let release = await gh.release();
  if (release) await settle(gh, release);
  const before = readList(await listNow(gh, release));
  const results = collect(folder, plan, now);
  const { list, files } = listsAfter(before, results, plan, now);
  const added = list.builds.filter((one) => one.made === now && results.made.some((made) => made.file === one.file));
  if (!release && added.length) release = await gh.makeRelease(`${APP} in T3's window: the builds`, NOTES);
  if (release) {
    const there = await gh.files(release.id);
    for (const { t3, file } of added) {
      // Of a run that was cut off before its list was written, so nobody was told of it.
      const orphan = there.find((one) => one.name === file);
      if (orphan) await gh.remove(orphan);
      await put(gh, release, file, fs.readFileSync(path.join(folder, `built-${t3}`, file)), 'application/gzip');
    }
    for (const [name, text] of Object.entries(files)) await replace(gh, release, name, text);
    for (const one of leftOver(await gh.files(release.id), before, list)) await gh.remove(one);
  }
  // Without a release there is nowhere to count, and the next look tries all of them again.
  await tell(gh, list);
  return { list, added, failed: results.failed };
}
