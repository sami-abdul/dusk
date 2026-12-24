/** `scripts/install.sh`: builds the copy in this folder, starts it, and starts it again at every login. */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PARTS, versionIn } from './code.mjs';
import { keepCopy, nameCopy } from './copies.mjs';
import { makeVersion, placeProblem } from './make.mjs';
import { again, APP, command, ROOT, systemProblem, typed, userProblem } from './product.mjs';
import { answers, closedFolder, howItRuns, keepRunning, lastWords, MAC, otherCopy, otherCopyAt, servicesOf, start, stop, SYSTEMCTL, waitUntilItAnswers } from './running.mjs';
import { address, saveSettings } from './settings.mjs';
import { run, tail } from './shell.mjs';
import { agree, helpOf, main, options, say, step, Stop, toTheEnd } from './talk.mjs';
import { tryVersion } from './trial.mjs';
import { alone, buildOf, currentVersion, folderOf, inPlace, places, pointTo, readState, refuseHalfAnUpdate, removeOthers, writeState } from './versions.mjs';

/** What a person chose for this install, to type again with another command. */
const chosen = ({ 'no-service': byHand, port }) => `${byHand ? ' --no-service' : ''}${port ? ` --port ${typed(String(port))}` : ''}`;

function folderProblem(given) {
  const inside = closedFolder(ROOT);
  if (!inside) return null;
  const better = path.join(os.homedir(), path.basename(ROOT));
  return `macOS does not let ${APP} work in the background from your ${inside} folder. Move it first, then install it there:\n` +
    `  mv ${typed(ROOT)} ${typed(better)} && cd ${typed(better)} && sh scripts/install.sh${chosen(given)}`;
}

const urlOf = ({ host, port }) => `http://${host.includes(':') && !host.startsWith('[') ? `[${host}]` : host}:${port}`;

const isFree = ({ host, port }) => new Promise((resolve) => {
  const probe = net.createServer();
  probe.once('error', (err) => resolve(err.code !== 'EADDRINUSE'));
  probe.listen({ host: host.replace(/^\[|\]$/g, ''), port }, () => probe.close(() => resolve(true)));
});

/** The line for a port that another program has, or null. Asked before a build that takes minutes. */
async function portProblem(where, given) {
  if (!Number.isInteger(where.port) || where.port < 1 || where.port > 65535) return 'The port must be a number from 1 to 65535.';
  if (await isFree(where)) return null;
  // Not another port then: it would go into the settings, which that copy reads too.
  const other = await otherCopyAt(where.port, ROOT);
  if (other) return other;
  let free = where.port < 1024 || where.port > 65500 ? 8480 : where.port + 1;
  while (free < 65535 && !(await isFree({ ...where, port: free }))) free++;
  return `Another program already uses port ${where.port}. Stop it, or use another port: ${command(ROOT, `install.sh${chosen({ ...given, port: free })}`)}`;
}

/** Whether this computer starts a program at every login without an administrator. */
const canServe = () => MAC || run(SYSTEMCTL, ['--user', 'show-environment']).then(() => true, () => false);

/** On Linux the programs of a user end when they log out, unless this was said once. */
const endsAtLogout = () => !MAC && !fs.existsSync(path.join('/var/lib/systemd/linger', os.userInfo().username));

async function install(p, given) {
  const running = await howItRuns(p);
  // A login service whose program ends after each start is what this is there to mend. The address in the
  // settings can be that of another copy, so there only the build that is in place here counts.
  if (running && (running.kind === 'terminal' || await (running.url ? answers(running.url) : answers(urlOf(address()), inPlace(p)?.id)))) {
    return say(`${APP} is already installed here and runs${running.url ? ` at ${running.url}` : ''}.`,
      `Bring it to the newest version with: ${command(p.root, 'update.sh')}`,
      ...(running.kind === 'terminal' && !given['no-service'] && (await canServe()) ? [`To start it at every login, stop it with Ctrl+C in its terminal and run:${again()}`] : []));
  }
  // The files here can still be the old ones, and an old version must not open an inbox that a newer one changed.
  refuseHalfAnUpdate(p);
  // A copy with a login service of its own is one that this mends, whatever else is installed.
  const other = servicesOf(p.root).length ? null : otherCopy(p.root);
  if (other) {
    throw new Stop(`${APP} is already installed in ${other}. To bring that copy to the version in this folder, run:\n  ${command(p.root, `update.sh --folder ${typed(other)}`)}`);
  }
  // A login service knows nothing of this terminal, so a port that is set only here is kept too.
  const port = given.port ?? process.env.COMMAND_INBOX_PORT;
  const now = address();
  const where = { ...now, ...(port && { port: Number(port) }) };
  // A server that runs and does not answer holds its own port until it is stopped below.
  const busy = running?.url && where.port === now.port ? null : await portProblem(where, given);
  if (busy) throw new Stop(busy);

  const next = await versionIn(p.root, PARTS);
  const service = !given['no-service'] && await canServe();
  say(
    `This installs ${APP} ${next.words} in ${p.root}`, '',
    '  1. fetch its packages and build it, which takes a few minutes and about 400 MB',
    service ? '  2. start it now, and again whenever you log in' : '  2. say how to start it in this terminal', '',
    `Your inbox will be in ${p.data}.`,
    `Outside this folder it ${service ? 'adds one file, which starts it at login, and ' : ''}keeps the packages it fetches, so the next update is quicker.`,
    `When you remove ${APP}, they stay, about 250 MB, and it tells you where to delete them.`, '',
  );
  if (!(await agree('Go on?', given.yes))) return say('Nothing was changed.');

  const folder = await makeVersion(p, next);
  const tryIt = () => tryVersion(p, folder, { port });
  const { url, problem, t3 } = !running ? await tryIt() : await toTheEnd(() => stop(p, running).then(tryIt).catch(async (err) => {
    await start(p, running).catch(() => {});
    throw err instanceof Stop ? err : new Stop(`${APP} could not be stopped, and nothing was changed. The last lines were:\n${tail(err.output ?? err.message)}`);
  }));
  const at = await toTheEnd(async () => {
    if (port) saveSettings({ port: where.port });
    const before = currentVersion(p);
    const copy = fs.existsSync(p.inbox) ? nameCopy(p, 'before-update') : null;
    if (copy) await keepCopy(p, copy);
    // The same version again leaves the one before it as it was. Another one can be gone back from, like an update.
    const previous = before === next.name ? readState(p).previous
      : before && copy && buildOf(folderOf(p, before)) ? { version: before, copy } : null;
    await pointTo(p, next.name);
    writeState(p, { pending: null, previous });
    removeOthers(p, [next.name, previous?.version]);
    if (problem) throw new Stop(`${APP} is built and cannot start yet. ${problem}`);
    if (!service) return null;
    return step('Starting it', async () => {
      // One that someone made by hand stays as it is.
      const [own] = servicesOf(p.root);
      await (own && !own.ours ? start(p, own) : keepRunning(p.root, 'install', own?.name)).catch((err) => {
        throw new Stop(`The login service could not be set up:\n${tail(err.output ?? err.message)}\nTo run ${APP} in this terminal instead: ${command(p.root, 'start.sh')}`);
      });
      const [made] = servicesOf(p.root);
      const answer = await waitUntilItAnswers(p, made, buildOf(folder).id, 60);
      if (!answer) throw new Stop(`${APP} does not answer yet. The last lines it wrote:\n${await lastWords(made)}`);
      return answer;
    });
  });
  say('', at ? `${APP} runs at ${at.url} and starts by itself whenever you log in. Open it in your browser.`
    : `${APP} is ready. Start it with: ${command(p.root, 'start.sh')}\nThen open ${url} in your browser.`);
  if (t3) say(t3);
  if (at && endsAtLogout()) say(`It ends when you log out. To let it go on then too, run: loginctl enable-linger`);
}

await main(async () => {
  const given = options({ '--yes': 'flag', '--no-service': 'flag', '--port': 'value' }, helpOf('install.sh'));
  const p = places(ROOT);
  const problem = systemProblem() ?? userProblem() ?? folderProblem(given) ?? placeProblem(p);
  if (problem) throw new Stop(problem);
  await alone(p, () => install(p, given));
});
