/** Puts the builds of a run into the release. `gh` is what `ours` in github.mjs gives, or a stand-in in a test. */
import fs from 'node:fs';
import path from 'node:path';
import { sha256 } from './archive.mjs';
import { listNow } from './github.mjs';
import { APP } from '../../lib/product.mjs';
import { TAG, UNOFFICIAL } from './names.mjs';
import { EMPTY, isOurs, issueText, leftOver, lostText, readList, readName } from './rules.mjs';
import { collect, listsAfter } from './results.mjs';

const MARK = '<!-- t3-builds -->';
const TITLE = 'The ready builds for T3 Code: what does not work';
const NOTES = `Builds of T3 Code's interface with one more entry, for each version of its desktop app. A workflow makes and replaces them, and \`builds.json\` names them all.\n\n${UNOFFICIAL}`;

/** The list that says which archive belongs to which version is not to be had. */
export class Lost extends Error {}

/** The list of the release. The first one is there before the first archive, so archives without a list mean that somebody took it away. */
export async function listOf(gh, release) {
  let text;
  try {
    text = await listNow(gh, release);
  } catch (err) {
    // When GitHub is out for a while the run ends here, and the next one asks again.
    if (err.final) throw new Lost('GitHub does not give out `builds.json`');
    throw err;
  }
  if (text === null) {
    if (release && (await gh.files(release.id)).some((one) => readName(one.name))) throw new Lost('`builds.json` is gone, and the archives are still there');
    return EMPTY;
  }
  try {
    return readList(text);
  } catch {
    throw new Lost('`builds.json` cannot be read');
  }
}

/** Makes room for a file of ours. What a person put there stays, under another name. */
const clear = (gh, one) => (isOurs(one) ? gh.remove(one) : gh.rename(one, `${one.name}.kept-${one.id}`));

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
  const there = await gh.files(release.id);
  const [old, blocked] = [name, `${name}.new`].map((is) => there.find((one) => one.name === is));
  if (blocked) await clear(gh, blocked);
  const next = await put(gh, release, `${name}.new`, Buffer.from(text), 'application/json');
  if (old) await clear(gh, old);
  await gh.rename(next, name);
}

const issueOf = async (gh) => (await gh.issues()).find((one) => one.body?.startsWith(MARK) && !one.pull_request);
const bodyOf = (text) => `${MARK}\n${text}`;

async function tell(gh, text) {
  const issue = await issueOf(gh);
  const body = bodyOf(text);
  if (!text) {
    if (issue?.state === 'open') await gh.changeIssue(issue, { state: 'closed', state_reason: 'completed' });
  } else if (!issue) await gh.openIssue(TITLE, body);
  else if (issue.state !== 'open' || issue.body !== body) await gh.changeIssue(issue, { state: 'open', body });
}

/** An upload that broke off leaves a file with nothing in it. */
const isBroken = (one) => one.state !== 'uploaded' && isOurs(one);
const isHalfDone = (one) => one.name.endsWith('.json.new') && isOurs(one);

/** Ends a change of lists that was cut off. While the old list is there, the new one was not whole or not yet in force. */
async function settle(gh, release) {
  const all = [];
  for (const one of await gh.files(release.id)) {
    if (isBroken(one)) await gh.remove(one);
    else all.push(one);
  }
  for (const next of all.filter(isHalfDone)) {
    const name = next.name.slice(0, -'.new'.length);
    if (all.some((one) => one.name === name)) await gh.remove(next);
    else await gh.rename(next, name);
  }
}

/** Whether both lists, and the issue, are whole and say what they would say after a run without builds. If not, such a run mends them. */
export async function isInOrder(gh, release, plan) {
  if (!release) return true;
  const there = await gh.files(release.id);
  if (there.some((one) => isBroken(one) || isHalfDone(one))) return false;
  const { list, files } = listsAfter(await listOf(gh, release), { made: [], failed: [] }, plan, '');
  for (const [name, text] of Object.entries(files)) {
    const file = there.find((one) => one.name === name);
    // One that another run takes away at this moment is not in order either.
    if (!file || await gh.read(file).catch(() => null) !== text) return false;
  }
  const [issue, text] = [await issueOf(gh), issueText(list)];
  const lines = (body) => body.replaceAll('\r', '').trim();
  return text ? issue?.state === 'open' && lines(issue.body) === lines(bodyOf(text)) : issue?.state !== 'open';
}

/** One run at a time comes here, which the workflow sees to. It goes by the list as it is now, not as the run found it at its start. */
export async function publish(gh, folder, plan, now) {
  let release = await gh.release();
  let before;
  try {
    before = await listOf(gh, release);
  } catch (err) {
    if (!(err instanceof Lost)) throw err;
    await tell(gh, lostText(err.message, TAG));
    return { lost: err.message, added: [], failed: [] };
  }
  if (release) await settle(gh, release);
  // Also for a version that failed: what went wrong is counted in the list.
  else if (plan.builds.length) release = await gh.makeRelease(`${APP} in T3's window: the builds`, NOTES);
  const there = release ? await gh.files(release.id) : [];
  const { made, failed } = collect(folder, plan, now);
  const isTaken = ({ file }) => there.some((one) => one.name === file && !isOurs(one));
  const results = { made: made.filter((one) => !isTaken(one)), failed: [...failed, ...made.filter(isTaken).map(({ t3 }) => ({ t3, why: 'A person put a file with the name of this archive into the release.' }))] };
  const { list, files } = listsAfter(before, results, plan, now);
  const added = list.builds.filter((one) => one.made === now && results.made.some((made) => made.file === one.file));
  if (release) {
    if (!there.some((one) => one.name === 'builds.json')) await replace(gh, release, 'builds.json', `${JSON.stringify(before, null, 2)}\n`);
    for (const { t3, file } of added) {
      // Of a run that was cut off before its list was written, so nobody was told of it.
      const orphan = there.find((one) => one.name === file);
      if (orphan) await gh.remove(orphan);
      await put(gh, release, file, fs.readFileSync(path.join(folder, `built-${t3}`, file)), 'application/gzip');
    }
    for (const [name, text] of Object.entries(files)) await replace(gh, release, name, text);
    for (const one of leftOver(await gh.files(release.id), before, list, now)) await gh.remove(one);
  }
  await tell(gh, issueText(list));
  return { list, files, added, failed: results.failed };
}
