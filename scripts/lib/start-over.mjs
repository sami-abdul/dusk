/** `scripts/start-over.sh`: gives this copy an empty inbox, or the one of a kept copy. */
import fs from 'node:fs';
import path from 'node:path';
import { describe } from './code.mjs';
import { holdsInbox, putBack, sizeOf, undo, usedBy } from './copies.mjs';
import { rightsProblem, roomProblem } from './make.mjs';
import { APP, command, ROOT, systemProblem, userProblem } from './product.mjs';
import { canStart, howItRuns, lastWords, letGo, start, stop, waitUntilItAnswers } from './running.mjs';
import { settingsIn, takeSettings } from './settings.mjs';
import { tail } from './shell.mjs';
import { agree, helpOf, main, options, say, step, Stop, toTheEnd } from './talk.mjs';
import { alone, inPlace, places, refuseHalfAnUpdate } from './versions.mjs';

/** What the command ends with when it could not start the inbox from before either. */
const DOWN = 3;

/** The folder of the copy a person named. */
function findCopy(p, named) {
  const found = [path.join(p.backups, named), path.resolve(named)].find(holdsInbox);
  if (found) return fs.realpathSync(found);
  const names = fs.existsSync(p.backups) ? fs.readdirSync(p.backups).filter((name) => holdsInbox(path.join(p.backups, name))) : [];
  throw new Stop([`There is no inbox in ${named}. Nothing was changed.`, ...(names.length ? ['These copies are in backups/:', ...names.map((name) => `  ${name}`)] : [])].join('\n'));
}

/** Changes one inbox for the other. When the server does not start with it, the one from before comes back. */
async function exchange(p, runner, copy) {
  const wait = () => waitUntilItAnswers(p, runner, inPlace(p).id, 60);
  let before = null;
  let settings = [];
  let isStarted = false;
  try {
    if (runner) await step(`Stopping ${APP}`, () => stop(p, runner));
    before = await step(copy ? 'Taking the inbox of the copy' : 'Moving your inbox to backups/', () => putBack(p, copy, 'before-starting-over'));
    if (copy) settings = await takeSettings(copy);
    isStarted = Boolean(runner);
    const at = runner && await step(`Starting ${APP}`, () => start(p, runner).then(wait));
    if (runner && !at && canStart(runner)) throw new Error('It does not answer.');
    return { before, settings, at };
  } catch (err) {
    const words = isStarted && !err.output ? await lastWords(runner) : tail(err.output ?? err.message);
    let isBack = !before;
    const at = await step('Putting everything back as it was', async () => {
      if (before && runner) await stop(p, runner);
      if (before) undo(p, before);
      for (const folder of settings) fs.rmSync(folder, { recursive: true });
      isBack = true;
      return runner && start(p, runner).then(wait);
    }).catch(() => null);
    if (!isBack) {
      throw new Stop(`\nThat did not work, and your inbox could not be put back. It is in ${before}. The last lines were:\n${words}\n` +
        `Take it back with: ${command(p.root, `start-over.sh --with ${path.basename(before)}`)}`, DOWN);
    }
    throw new Stop(`\nThat did not work, and your inbox is as it was. The last lines were:\n${words}` +
      (runner && !at ? `\n${APP} does not run now. Start it, or see why it does not, with: ${command(p.root, 'start.sh')}` : ''), runner && !at ? DOWN : 1);
  }
}

async function startOver(p, given) {
  const now = inPlace(p);
  if (!now) throw new Stop(`${APP} is not installed in ${p.root} yet. Run: ${command(p.root, 'install.sh')}`);
  refuseHalfAnUpdate(p);
  const copy = given.with ? findCopy(p, given.with) : null;
  const used = copy && usedBy(copy);
  // A build from before versions had a time is older than any that has one.
  if (used?.time && !(now.time >= used.time)) {
    throw new Stop(`That inbox was last used by ${APP} ${describe(used)}, which is newer than the version here${now.time ? `, ${describe(now)}` : ''}. ` +
      `Nothing was changed. Bring this one up to date first: ${command(p.root, 'update.sh')}`);
  }
  // The inbox from before only gets another name, so an empty one needs no room.
  const full = copy && roomProblem(p.root, sizeOf(path.join(copy, 'data')));
  if (full) throw new Stop(full);
  const runner = await howItRuns(p);
  say(copy ? `This gives ${APP} in ${p.root} the inbox of\n  ${copy}` : `This gives ${APP} in ${p.root} an empty inbox.`, '',
    `The inbox it has now goes to backups/ and stays there.${runner ? ` ${APP} stops for a few seconds.` : ''}`,
    ...(copy ? [] : [`${APP} then knows none of your cards, rules, accounts and connected computers, and starts with its setup.`]),
    'Your settings stay as they are, and nothing changes in T3 Code.', '');
  if (!(await agree('Go on?', given.yes))) return say('Nothing was changed.');
  const { before, settings, at } = await toTheEnd(() => exchange(p, runner, copy));
  say('', `${APP} ${copy ? 'has the inbox of that copy' : 'has an empty inbox'} now. ${at?.url ? `Open ${at.url} in your browser, or reload its page there.` : `Start it with: ${command(p.root, 'start.sh')}`}`);
  if (settings.length) say(`Your settings from that copy are back in ${settings.join(' and ')}`);
  else if (copy && path.dirname(copy) !== p.backups && settingsIn(copy).length) say(`The settings on this computer stay as they are. Those of the copy are in ${copy}`);
  say(`The inbox from before is in ${before}`, `To take it back, run: ${command(p.root, `start-over.sh --with ${path.basename(before)}`)}`);
}

await main(async () => {
  const given = options({ '--yes': 'flag', '--with': 'value' }, helpOf('start-over.sh'));
  const p = places(ROOT);
  const problem = systemProblem() ?? userProblem() ?? rightsProblem(p.root);
  if (problem) throw new Stop(problem);
  await alone(p, async () => {
    // Notes to a terminal from a command that was cut off would count as said now.
    letGo(p);
    try {
      await startOver(p, given);
    } finally {
      letGo(p);
    }
  });
});
