/** `scripts/update.sh`: puts the newest version in place of the one that runs, and goes back to that one. */
import fs from 'node:fs';
import path from 'node:path';
import {
  changedInArchive, changedInCheckout, copyFiles, describe, differs, filesOfCommit, isCheckout, moveOn, nameOf, newestArchive,
  newestOf, newsBetween, PARTS, removeFiles, sourceFiles, unpack, versionIn, versionOf, withChanges,
} from './code.mjs';
import { keepCopy, nameCopy, putBack, removeOldCopies } from './copies.mjs';
import { makeVersion, placeProblem } from './make.mjs';
import { again, APP, CODE, command, ROOT, systemProblem, typed, userProblem } from './product.mjs';
import { answers, canStart, howItRuns, howToStart, lastWords, letGo, start, stop, waitUntilItAnswers } from './running.mjs';
import { run, tail } from './shell.mjs';
import { agree, helpOf, main, options, say, step, Stop, toTheEnd } from './talk.mjs';
import { tryVersion } from './trial.mjs';
import {
  adoptOwnBuild, alone, buildOf, currentVersion, folderOf, hasHalfABuild, inPlace, places, pointTo, readState, removeFolder, removeOthers, writeState,
} from './versions.mjs';

/** What the command ends with when the old version could not be brought back either. */
const DOWN = 3;
/** A page that stays open shows the inbox of the version that runs, with the buttons of the one it came with. */
const PAGE = 'If its page is open in your browser, it follows by itself.';

// ---- The new version, and what a person changed in the files here ----

/** The newest version for a checkout, through git. */
async function fromGit(p) {
  const { version, inTheWay } = await newestOf(p.root);
  return {
    version, name: nameOf(version), words: describe(version), changes: '',
    put: (into) => filesOfCommit(p.root, version.commit, into),
    changed: await changedInCheckout(p.root), inTheWay, gone: [], unknown: false,
  };
}

/** A version in a folder, for a copy that was unpacked from an archive. */
async function fromFolder(p, folder, here) {
  const next = await versionIn(folder);
  if (!next.version) throw new Stop(`${folder} does not say which version it is. Use an archive from the page of the repository.`);
  const was = await changedInArchive(p.root, here);
  const came = new Set(was?.came);
  const inTheWay = next.files.filter((name) => was && !came.has(name) && fs.existsSync(path.join(p.root, name)) && differs(path.join(folder, name), path.join(p.root, name)));
  // Nothing says what a copy from before the version file came with, so all of its files are kept.
  const changed = was?.changed ?? sourceFiles(p.root, PARTS);
  return { ...next, changed, inTheWay, gone: [...came].filter((name) => !next.files.includes(name)), unknown: !was };
}

/** The file or folder a person named. Safari takes the .gz off a file that it saves, and the guide names it with that. */
function whatIsNamed(name) {
  const saved = name.replace(/\.gz$/i, '');
  if (fs.existsSync(name) || !fs.existsSync(saved)) return name;
  say(`There is no ${name}. This takes ${saved}, the name that Safari gives it.`);
  return saved;
}

/** Tells of a file that was saved after this one. While a name is taken, a browser saves dusk-2.tar or dusk (1).tar.gz. */
function savedLater(named) {
  if (!named || !fs.statSync(named).isFile()) return '';
  const folder = path.dirname(named);
  const plain = (name) => name.replace(/(?:-\d+| ?\(\d+\))?\.(?:tar\.gz|tgz|tar|zip)$/i, '');
  const saved = (name) => fs.statSync(path.join(folder, name), { throwIfNoEntry: false })?.mtimeMs ?? 0;
  const its = path.basename(named);
  const [last] = fs.readdirSync(folder).filter((name) => plain(name) !== name && plain(name) === plain(its)).toSorted((a, b) => saved(b) - saved(a));
  return last && saved(last) > saved(its) ? `\nA later file is there too: ${path.join(folder, last)}` : '';
}

async function findNext(p, named, given, here) {
  if (isCheckout(p.root)) {
    if (named || given.folder) throw new Stop(`${p.root} is a git checkout and gets a new version through git. Run:\n  cd ${typed(p.root)} && git pull && sh scripts/update.sh`);
    return fromGit(p);
  }
  return fromFolder(p, named ? await unpack(named) : given.folder ? CODE : await newestArchive(p.root), here);
}

/** Copies files that a person changed to `backups`, each under its own path. */
function setAside(p, files) {
  const folder = path.join(p.backups, nameCopy(p, 'your-files'));
  fs.mkdirSync(p.backups, { recursive: true, mode: 0o700 });
  copyFiles(p.root, folder, files.filter((name) => fs.existsSync(path.join(p.root, name))));
  return folder;
}

// ---- The change from one version to the other ----

/** Where a version that was started answers, or null when its terminal was closed meanwhile. */
async function wait(p, runner, version, seconds) {
  const at = await waitUntilItAnswers(p, runner, buildOf(folderOf(p, version))?.id, seconds);
  if (!at && canStart(runner)) throw new Error('It does not answer.');
  return at;
}

/**
 * Stops the old version, copies the inbox and starts the new one. Until `current` names the new one a
 * start finds the old one with its inbox, and after that the new one. So wherever this is cut off,
 * something whole starts, and the next run of this command goes on from `pending`.
 */
async function takeOver(p, pending, seconds) {
  const { to, copy, runner } = pending;
  writeState(p, { pending });
  let at = null;
  try {
    if (runner) await step(`Stopping ${APP}`, () => stop(p, runner));
    await step('Copying your inbox and settings', () => keepCopy(p, copy));
    await pointTo(p, to);
    if (runner) at = await step('Starting the new version', () => start(p, runner).then(() => wait(p, runner, to, seconds)));
  } catch (err) {
    const started = currentVersion(p) === to && !err.output;
    const words = started ? await lastWords(runner) : tail(err.output ?? err.message);
    const old = await goBack(p, { ...pending, reason: 'failed-update' }, seconds);
    throw new Stop(`\nThe new version did not start, so the old one ${old?.url ? `runs again at ${old.url}` : 'is back'}. Your inbox is as it was. ` +
      `${started ? 'The last lines of the new one were' : 'This went wrong'}:\n${words}`);
  }
  await tidyUp(p, pending);
  return at;
}

/** Returns to the version `from` with the inbox of `copy`. The inbox it had until now is kept as a copy of its own. */
async function goBack(p, pending, seconds) {
  const { from, to, copy, reason } = pending;
  const runner = pending.runner && canStart(pending.runner) ? pending.runner : null;
  let left = null;
  writeState(p, { pending });
  try {
    return await step('Going back to the version before', async () => {
      if (currentVersion(p) === to) {
        if (runner) await stop(p, runner);
        if (fs.existsSync(path.join(p.backups, copy))) left = await putBack(p, copy, reason);
        await pointTo(p, from);
      }
      if (runner) await start(p, runner);
      const at = runner && await wait(p, runner, from, seconds);
      // After a failed update the one before the old version is still there to go back to.
      writeState(p, { pending: null, ...(reason !== 'failed-update' && { previous: null }) });
      if (to && to !== readState(p).previous?.version) removeFolder(folderOf(p, to));
      return at;
    });
  } catch (err) {
    if (err instanceof Stop) throw err;
    const words = runner && !err.output ? await lastWords(runner) : tail(err.output ?? err.message);
    // The version a person wanted to leave still works, and it may open either inbox.
    if (runner && reason === 'before-going-back') {
      const goOn = async () => {
        if (to && currentVersion(p) === from) {
          await stop(p, runner);
          await pointTo(p, to);
          if (left) await putBack(p, left, 'did-not-start');
        }
        await start(p, runner);
        return currentVersion(p) === to && wait(p, runner, to ?? '', seconds);
      };
      if (await step(`Starting ${APP} as it was`, goOn).catch(() => null)) {
        writeState(p, { pending: null });
        throw new Stop(`\nGoing back did not work, so ${APP} goes on as it was, with your inbox as it was. The last lines were:\n${words}`);
      }
    }
    throw new Stop(`\n${APP} does not run now. ${err.message} The last lines were:\n${words}\n` +
      `Your inbox from before is in ${path.join(p.backups, copy)}. To try once more, run: ${command(p.root, 'update.sh')}`, DOWN);
  }
}

/** What is left once the new version runs: the files a person sees, and what nothing needs any more. */
async function tidyUp(p, { from, to, copy, gone, dropped, looked }) {
  writeState(p, { previous: { version: from, copy }, pending: { onlyFiles: true, from, to, copy, gone, looked } });
  const next = folderOf(p, to);
  // A person can have changed some after they were looked at: during the build, or since this was cut off.
  // The time of the last change of any kind, because a file that is moved or copied here keeps its older date.
  const keepNewer = (names) => {
    const since = names.filter((name) => fs.statSync(path.join(p.root, name), { throwIfNoEntry: false })?.ctimeMs > looked);
    if (since.length) say(`The files you changed meanwhile are copied to ${setAside(p, since)}`);
  };
  try {
    if (isCheckout(p.root)) {
      keepNewer([...(dropped?.changed ?? []), ...(dropped?.inTheWay ?? [])]);
      await moveOn(p.root, (await versionOf(next)).commit, dropped);
    } else {
      const files = sourceFiles(next);
      keepNewer([...files.filter((name) => differs(path.join(next, name), path.join(p.root, name))), ...gone]);
      fs.writeFileSync(p.replacing, '');
      // Also those that are the same, because the time of a file says with which version it came.
      copyFiles(next, p.root, files);
      removeFiles(p.root, gone);
      // Until they are on the disk a power cut can leave them empty, and the commands here are among them.
      await run('sync', []).catch(() => {});
      fs.rmSync(p.replacing);
    }
    writeState(p, { pending: null });
  } catch (err) {
    say(`The new version is in use. The files in ${p.root} are still the old ones, because this went wrong:\n${err.message}`);
  }
  removeOthers(p, [to, from, currentVersion(p)]);
  removeOldCopies(p, [copy]);
}

/**
 * Ends a change that was cut off, by a power cut or a closed computer, before anything else happens.
 * Whichever version is in place stays when it answers, because it may have been used since.
 */
async function finishTheLast(p) {
  const { pending } = readState(p);
  if (!pending) return;
  if (pending.onlyFiles) return tidyUp(p, pending);
  say('The last change of the version was cut off. Ending it first.');
  await toTheEnd(async () => {
    // A terminal starts what is in place by itself. When nothing runs, its number belongs to another program now.
    const there = pending.runner && canStart(pending.runner) && (pending.runner.kind !== 'terminal' || await howItRuns(p));
    const runner = there ? pending.runner : null;
    const now = currentVersion(p) === pending.to ? pending.to : pending.from;
    if (runner) {
      if (!(await howItRuns(p))) await start(p, runner);
      const at = await step(`Starting ${APP}`, () => wait(p, runner, now, 60)).catch(() => null);
      if (!at && now === pending.to) return goBack(p, { ...pending, reason: 'before-going-back' }, 45);
    }
    // Going back leaves the files here alone, so there is nothing to tidy when that was cut off.
    if (now === pending.to && pending.gone) await tidyUp(p, pending);
    else writeState(p, { pending: null });
  });
}

// ---- The two commands ----

const list = (files) => [...files.slice(0, 12).map((name) => `  ${name}`), ...(files.length > 12 ? [`  and ${files.length - 12} more`] : [])];

async function update(p, given) {
  const here = currentVersion(p);
  const ran = here ? folderOf(p, here) : p.root;
  if (hasHalfABuild(p)) throw new Stop(`The last build in ${p.root} did not finish. Run these two again:\n  cd ${typed(p.root)} && pnpm build${again()}`);
  if (!inPlace(p)) throw new Stop(`${APP} is not installed in ${p.root} yet. Run: ${command(p.root, 'install.sh')}`);
  const build = buildOf(ran);
  const now = build?.commit ? build : here ? await versionOf(ran) : null;
  if (given.rest.length > 0 && !given.rest[0].trim()) {
    throw new Stop('No archive file was found. Check ~/Downloads or name the file directly.');
  }
  const named = given.rest[0] && whatIsNamed(path.resolve(given.rest[0]));
  const looked = Date.now();
  const next = await step('Looking for the newest version', () => findNext(p, named, given, here && ran));
  // A build from before the names were kept says only that something was changed.
  if (now && !build?.changes && !build?.changed && now.commit === next.version.commit) {
    return say(`${named ? `${named} holds the version in use` : `${APP} is already the newest version`}, ${describe(now)}. Nothing was changed.${savedLater(named)}`);
  }
  // One with changes of its own that is brought in twice cannot take over from itself.
  if (here === next.name) return say(`${APP} is already at that version, ${next.words}. Nothing was changed.`);
  if (now && next.version.time < now.time) {
    throw new Stop(`That version, ${next.words}, is older than the one in use, ${describe(now)}. Nothing was changed. ` +
      `To return to the version before the last update, run: ${command(p.root, 'update.sh --back')}${savedLater(named)}`);
  }
  const own = [...next.changed, ...next.inTheWay];
  if (own.length && !next.unknown && !given['set-aside']) {
    throw new Stop(['', 'You changed these files, and the new version would replace them:', ...list(own),
      `Nothing was changed. To copy them to backups/ first and go on, run:${again('--set-aside')}`].join('\n'));
  }
  const runner = await howItRuns(p);

  const news = now ? await newsBetween(p.root, now.commit, next.version.commit) : [];
  say('', `This updates ${APP} in ${p.root}`, `  from ${now ? describe(now) : 'a version that does not say its date'}`, `  to   ${next.words}${withChanges(next.changes)}`, '');
  if (news.length) say('What is new:', ...news.map((line) => `  ${line}`), '');
  say(
    '  1. fetch and build the new version next to the old one, which takes a few minutes',
    '  2. try it on a copy of your inbox',
    runner ? `  3. stop ${APP} for a few seconds, copy your inbox and settings to backups/, and start the new version`
      : `  3. copy your inbox and settings to backups/, and use the new version from the next start. ${APP} does not run now`, '',
    ...(runner ? ['If the new version does not start, the old one comes back by itself, with your inbox as it was.', ''] : []),
  );
  // One that is gone leaves nothing to copy.
  const there = own.filter((name) => fs.existsSync(path.join(p.root, name)));
  if (there.length) say(next.unknown ? 'Nothing says what this copy came with, so its files are copied to backups/ too.\n' : `${there.length === 1 ? 'The file you changed is' : 'The files you changed are'} copied to backups/ too.\n`);
  if (!(await agree('Go on?', given.yes))) return say('Nothing was changed.');

  const folder = await makeVersion(p, next);
  const began = Date.now();
  const { url } = await tryVersion(p, folder);
  const seconds = Math.max(45, 3 * (Date.now() - began) / 1000);
  const from = here ?? await step('Keeping the old version', () => adoptOwnBuild(p));
  if (runner && !runner.url && await answers(url)) runner.url = url;
  const kept = there.length ? setAside(p, there) : null;
  const copy = nameCopy(p, 'before-update');
  const dropped = { changed: next.changed, inTheWay: next.inTheWay };
  const at = await toTheEnd(() => takeOver(p, { from, to: next.name, copy, runner, gone: next.gone, dropped, looked }, seconds));

  say('', ...(at ? [`${APP} ${next.words} runs at ${at.url}`, PAGE] : [`${APP} is now ${next.words}. ${await howToStart(p.root)}`]),
    `Your inbox and settings from before are in ${path.join(p.backups, copy)}`);
  if (kept) say(`Your own files are in ${kept}`);
  if (fs.existsSync(path.join(p.root, 'voice', '.venv')) && differs(path.join(folder, 'voice', 'uv.lock'), path.join(folderOf(p, from), 'voice', 'uv.lock'))) {
    say(`Dictation needs newer packages. Run: cd ${typed(p.root)} && uv run --project voice voice/transcribe.py --prepare`);
  }
  say(`To return to the version before, run: ${command(p.root, 'update.sh --back')}`);
}

async function returnToPrevious(p, given) {
  const { previous } = readState(p);
  const to = currentVersion(p);
  // A return that was cut off after the switch has just been ended. Doing it again would delete the version in use.
  if (previous && previous.version === to) {
    writeState(p, { previous: null });
    return say('The version before the last update is already back in place.', PAGE);
  }
  if (!previous || !buildOf(folderOf(p, previous.version))) throw new Stop(`There is no version to go back to. ${APP} keeps the one before the last update.`);
  if (!fs.existsSync(path.join(p.backups, previous.copy))) {
    throw new Stop('The version before needs your inbox from before the last update, and that copy is no longer in backups/. Nothing was changed.');
  }
  const runner = await howItRuns(p);
  const version = await versionOf(folderOf(p, previous.version));
  say(`This takes ${APP} back to ${version ? describe(version) : 'the version before the last update'}, with your inbox as it was right before that update.`,
    'What changed in your inbox since then is not in it. It is kept in backups/.', '');
  if (!(await agree('Go on?', given.yes))) return say('Nothing was changed.');
  const pending = { from: previous.version, to, copy: previous.copy, runner, reason: 'before-going-back' };
  const at = await toTheEnd(() => goBack(p, pending, 60));
  say('', ...(at ? [`The version before runs again${at.url ? ` at ${at.url}` : '.'}`, PAGE] : [`The version before is back. ${await howToStart(p.root)}`]));
}

await main(async () => {
  const given = options({ '--yes': 'flag', '--back': 'flag', '--set-aside': 'flag', '--folder': 'value' }, helpOf('update.sh'), 1);
  const root = given.folder ? path.resolve(given.folder) : ROOT;
  if (!fs.existsSync(path.join(root, 'server'))) throw new Stop(`There is no copy of ${APP} in ${root}.`);
  const p = places(fs.realpathSync(root));
  const problem = systemProblem() ?? userProblem() ?? placeProblem(p, given.back);
  if (problem) throw new Stop(problem);
  await alone(p, async () => {
    // Notes to a terminal from an update that was cut off would count as said now.
    letGo(p);
    try {
      await finishTheLast(p);
      await (given.back ? returnToPrevious(p, given) : update(p, given));
    } finally {
      letGo(p);
    }
  });
});
