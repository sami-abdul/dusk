/** `scripts/move.sh`: moves this copy with its inbox to another folder, and starts it from there. */
import fs from 'node:fs';
import path from 'node:path';
import { sizeOf } from './copies.mjs';
import { rightsProblem, roomProblem } from './make.mjs';
import { APP, command, ROOT, systemProblem, typed, userProblem } from './product.mjs';
import { canStart, closedFolder, howItRuns, keepRunning, lastWords, otherCopyAt, quit, refuseServiceByHand, servicesOf, waitUntilItAnswers } from './running.mjs';
import { address } from './settings.mjs';
import { run, tail } from './shell.mjs';
import { agree, helpOf, main, options, say, step, Stop, toTheEnd } from './talk.mjs';
import { alone, fill, inPlace, places, refuseHalfAnUpdate } from './versions.mjs';

/** What the command ends with when the copy does not run in its old place either. */
const DOWN = 3;

/** The folder a person named, written as a login service has it, which knows no links. */
function target(from, named) {
  const wanted = path.resolve(named);
  const above = path.dirname(wanted);
  if (!fs.existsSync(above)) throw new Stop(`There is no folder ${above}. Make it first, or name another one.`);
  const to = path.join(fs.realpathSync(above), path.basename(wanted));
  const refuse = (line) => {
    throw new Stop(`${line} Nothing was changed.`);
  };
  if (`${to}/`.startsWith(`${from}/`)) refuse(`${to} is in the folder that moves. Name one outside it.`);
  if (fs.existsSync(to)) refuse(`${to} is there already. Name a folder that is not, such as ${path.join(to, path.basename(from))}.`);
  const closed = closedFolder(to);
  if (closed) refuse(`macOS does not let ${APP} work in the background from your ${closed} folder. Name a folder outside it.`);
  for (const folder of [above, path.dirname(from)]) {
    try {
      fs.accessSync(folder, fs.constants.W_OK);
    } catch {
      refuse(`You may not change what is in ${folder}.`);
    }
  }
  const full = fs.statSync(from).dev !== fs.statSync(above).dev && roomProblem(above, sizeOf(from));
  if (full) throw new Stop(full);
  return to;
}

/** Puts the folder in its new place, whole or not at all. To another disk it makes a copy, says so, and the old one stays. */
async function bring(from, to) {
  try {
    fs.renameSync(from, to);
    return false;
  } catch (err) {
    if (err.code !== 'EXDEV') throw err;
  }
  await fill([to], async () => {
    await run('cp', ['-RPp', from, to]);
    await run('sync', []);
  });
  return true;
}

/** Moves it and starts it from there. When it does not answer, everything goes back to the old place. */
async function takeAway(p, to, runner, service) {
  const next = places(to);
  const begin = (place) => keepRunning(place.root, 'install', service.name).then(() => waitUntilItAnswers(place, servicesOf(place.root)[0], inPlace(place).id, 60));
  let isThere = false;
  let isCopy = false;
  try {
    if (runner ?? service) await step(`Stopping ${APP}`, () => quit(p, runner ?? service));
    isCopy = await step('Moving the folder', () => bring(p.root, to));
    isThere = true;
    const at = service && await step(`Starting ${APP}`, () => begin(next));
    if (service && !at) throw new Error('It does not answer.');
    return { at, isCopy };
  } catch (err) {
    const [made] = isThere ? servicesOf(to) : [];
    const words = made && !err.output ? await lastWords(made) : tail(err.output ?? err.message);
    const at = await step('Putting everything back as it was', async () => {
      if (made) await quit(next, made);
      if (isThere && isCopy) fs.rmSync(to, { recursive: true, force: true });
      else if (isThere) fs.renameSync(to, p.root);
      isThere = false;
      return service && begin(p);
    }).catch(() => null);
    const isDown = service ? !at : runner && !canStart(runner);
    const down = isDown ? `\n${APP} does not run now. Start it with: ${command(isThere ? to : p.root, service ? 'install.sh' : 'start.sh')}` : '';
    throw new Stop(`\nThat did not work. ${APP} is in ${isThere ? to : `${p.root}, as before`}. The last lines were:\n${words}${down}`, isDown ? DOWN : 1);
  }
}

async function move(p, named, given) {
  const to = target(p.root, named);
  const [from, there] = [p.root, to].map(typed);
  if (fs.statSync(path.join(p.root, '.git'), { throwIfNoEntry: false })?.isFile()) {
    throw new Stop(`${p.root} is a second work folder of another git checkout. Git moves it:\n  git -C ${from} worktree move ${from} ${there}`);
  }
  if (!inPlace(p)) throw new Stop(`${APP} is not installed here yet. Move the folder and install it there:\n  mv ${from} ${there} && ${command(to, 'install.sh')}`);
  refuseHalfAnUpdate(p);
  const services = servicesOf(p.root);
  refuseServiceByHand(services);
  const [service, second] = services;
  if (second) {
    throw new Stop(`Two login services start ${APP} from this folder, ${service.name} and ${second.name}. Nothing was changed. ` +
      `Remove one first: ${command(p.root, `keep-running.sh uninstall --name ${second.name}`)}`);
  }
  const runner = await howItRuns(p);
  // `keep-running.sh` would refuse the service in the new folder, and then in the old one too, and it would be gone.
  const other = service && await otherCopyAt(address().port, p.root, 'this copy could not start from its new folder', 'To move this one');
  if (other) throw new Stop(other);

  say(`This moves ${APP} with your inbox`, `  from ${p.root}`, `  to   ${to}`, '',
    service ? `${APP} stops for a few seconds and starts again from there, also whenever you log in.`
      : runner ? `${APP} ends in the terminal it runs in. You start it again from the new folder.` : `${APP} does not run now.`, '');
  if (!(await agree('Go on?', given.yes))) return say('Nothing was changed.');

  // A folder that is gone cannot be the one this works in.
  process.chdir(path.dirname(to));
  const { at, isCopy } = await toTheEnd(() => takeAway(p, to, runner, service));
  fs.rmSync(places(to).lock, { force: true });
  say('', `${APP} is in ${to} now${at ? ` and runs at ${at.url}` : ''}.`);
  // The other work folders of a checkout know only its old place.
  if (fs.existsSync(path.join(to, '.git', 'worktrees'))) {
    await run('git', ['-C', to, 'worktree', 'repair'])
      .catch((err) => say(`Its other work folders do not know the new place yet, because git said:\n${tail(err.output ?? err.message, 3)}`));
  }
  try {
    if (isCopy) fs.rmSync(p.root, { recursive: true, force: true });
  } catch (err) {
    say(`The old folder could not be deleted whole, and may still hold your inbox. Delete it yourself: ${p.root}\n${tail(err.message)}`);
  }
  say('To go on in this terminal, run:', `  cd ${there}${at ? '' : ' && sh scripts/start.sh'}`);
}

await main(async () => {
  const given = options({ '--yes': 'flag' }, helpOf('move.sh'), 1);
  const [named] = given.rest;
  if (!named) throw new Stop(`Name the new folder.\n\n${helpOf('move.sh')}`, 2);
  const p = places(ROOT);
  const problem = systemProblem() ?? userProblem() ?? rightsProblem(p.root);
  if (problem) throw new Stop(problem);
  await alone(p, () => move(p, named, given));
});
