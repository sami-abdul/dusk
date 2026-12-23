/** `scripts/install.sh`: builds the copy in this folder, starts it, and starts it again at every login. */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PARTS, versionIn } from './code.mjs';
import { keepCopy, nameCopy } from './copies.mjs';
import { makeVersion, placeProblem } from './make.mjs';
import { APP, ROOT, systemProblem, userProblem } from './product.mjs';
import { howItRuns, lastWords, MAC, servedFolder, servicesOf, start, SYSTEMCTL, waitUntilItAnswers } from './running.mjs';
import { address, savePort } from './settings.mjs';
import { run, tail } from './shell.mjs';
import { agree, helpOf, main, options, say, step, Stop, toTheEnd } from './talk.mjs';
import { tryVersion } from './trial.mjs';
import { alone, buildOf, currentVersion, folderOf, places, pointTo, readState, removeOthers, writeState } from './versions.mjs';

/** What `keep-running.sh` calls the login service, and writes in its file. */
const NAME = 'command-inbox';
const MARK = 'Written by scripts/keep-running.sh';

/** macOS asks for permission when a program that runs in the background reads these folders. */
function folderProblem() {
  const inside = path.relative(os.homedir(), ROOT).split(path.sep)[0];
  if (!MAC || !['Desktop', 'Documents', 'Downloads'].includes(inside)) return null;
  const better = path.join(os.homedir(), path.basename(ROOT));
  return `macOS does not let ${APP} work in the background from your ${inside} folder. Move it first, then install it there:\n` +
    `  mv "${ROOT}" "${better}" && cd "${better}" && sh scripts/install.sh`;
}

const isFree = ({ host, port }) => new Promise((resolve) => {
  const probe = net.createServer();
  probe.once('error', (err) => resolve(err.code !== 'EADDRINUSE'));
  probe.listen({ host: host.replace(/^\[|\]$/g, ''), port }, () => probe.close(() => resolve(true)));
});

/** The line for a port that another program has, or null. Asked before a build that takes minutes. */
async function portProblem(where) {
  if (!Number.isInteger(where.port) || where.port < 1 || where.port > 65535) return 'The port must be a number from 1 to 65535.';
  if (await isFree(where)) return null;
  let free = where.port < 1024 || where.port > 65500 ? 8480 : where.port + 1;
  while (free < 65535 && !(await isFree({ ...where, port: free }))) free++;
  return `Another program already uses port ${where.port}. Stop it, or use another port: sh scripts/install.sh --port ${free}`;
}

/** Whether this computer starts a program at every login without an administrator. */
const canServe = () => MAC || run(SYSTEMCTL, ['--user', 'show-environment']).then(() => true, () => false);

/** On Linux the programs of a user end when they log out, unless this was said once. */
const endsAtLogout = () => !MAC && !fs.existsSync(path.join('/var/lib/systemd/linger', os.userInfo().username));

/** Starts it through its login service, which is made first unless someone made one by hand. */
async function serve(p, own) {
  if (own && !fs.readFileSync(own.file, 'utf8').includes(MARK)) return start(p, own);
  await run('bash', [path.join(p.root, 'scripts', 'keep-running.sh'), 'install', '--name', own?.name ?? NAME]);
}

async function install(p, given) {
  const running = await howItRuns(p);
  if (running) {
    return say(`${APP} is already installed here and runs${running.url ? ` at ${running.url}` : ''}.`,
      'Bring it to the newest version with: sh scripts/update.sh',
      ...(running.kind === 'terminal' && (await canServe()) ? ['To start it at every login, stop it with Ctrl+C in its terminal and run this again.'] : []));
  }
  // The files here can still be the old ones, and an old version must not open an inbox that a newer one changed.
  if (readState(p).pending && buildOf(folderOf(p, currentVersion(p) ?? ''))) {
    throw new Stop('The last update was cut off. End it first, with: sh scripts/update.sh');
  }
  const other = servedFolder(NAME);
  if (other && other !== p.root) {
    throw new Stop(`${APP} is already installed in ${other}. To bring that copy to the version in this folder, run:\n  sh scripts/update.sh --folder "${other}"`);
  }
  // A login service knows nothing of this terminal, so a port that is set only here is kept too.
  const port = given.port ?? process.env.COMMAND_INBOX_PORT;
  const where = { ...address(), ...(port && { port: Number(port) }) };
  const busy = await portProblem(where);
  if (busy) throw new Stop(busy);

  const next = await versionIn(p.root, PARTS);
  const service = !given['no-service'] && await canServe();
  say(
    `This installs ${APP} ${next.words} in ${p.root}`, '',
    '  1. fetch its packages and build it, which takes a few minutes and about 400 MB',
    service ? '  2. start it now, and again whenever you log in' : '  2. say how to start it in this terminal', '',
    `Your inbox will be in ${p.data}.`,
    `Outside this folder ${service ? 'it adds one file, which starts it at login, and ' : ''}pnpm keeps the packages it fetches for the next time.`, '',
  );
  if (!(await agree('Go on?', given.yes))) return say('Nothing was changed.');

  const folder = await makeVersion(p, next);
  const { url, problem, t3 } = await tryVersion(p, folder, { port });
  const at = await toTheEnd(async () => {
    if (port) savePort(where.port);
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
      await serve(p, servicesOf(p.root)[0]).catch((err) => {
        throw new Stop(`The login service could not be set up:\n${tail(err.output ?? err.message)}\nTo run ${APP} in this terminal instead: sh scripts/start.sh`);
      });
      const [made] = servicesOf(p.root);
      const answer = await waitUntilItAnswers(p, made, buildOf(folder).id, 60);
      if (!answer) throw new Stop(`${APP} does not answer yet. The last lines it wrote:\n${await lastWords(made)}`);
      return answer;
    });
  });
  say('', at ? `${APP} runs at ${at.url} and starts by itself whenever you log in. Open it in your browser.`
    : `${APP} is ready. Start it with: sh scripts/start.sh\nThen open ${url} in your browser.`);
  if (t3) say(t3);
  if (at && endsAtLogout()) say(`It ends when you log out. To let it go on then too, run: loginctl enable-linger`);
}

await main(async () => {
  const given = options({ '--yes': 'flag', '--no-service': 'flag', '--port': 'value' }, helpOf('install.sh'));
  const p = places(ROOT);
  const problem = systemProblem() ?? userProblem() ?? folderProblem() ?? placeProblem(p);
  if (problem) throw new Stop(problem);
  await alone(p, () => install(p, given));
});
