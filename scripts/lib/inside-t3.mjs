/**
 * `scripts/inside-t3.sh`: T3 Code's own interface with this app in it, for the window of its desktop app. The server
 * runs this too, for the buttons in Settings, with options that the help leaves out:
 *   --for-page          says each thing as a line of JSON
 *   --look              only says what is here
 *   --ahead <versions>  only fetches the builds for these versions, unpacks the one that goes in place next, and
 *                       removes the archives of others
 *   --address           names the address of this copy in the build that is in place, and nothing else
 *   --saved             takes a build that was fetched ahead, and asks the network nothing
 *   --until <time>      changes nothing any more from then on, in milliseconds since 1970
 *   --t3 <folder>       T3's data folder
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { build, envFor, fetchSource, gitIn, T3 } from './inside-t3-build.mjs';
import { alone, buildIn, checkBuilds, checkSource, claim, isOurs, placesIn, publish, settle, takeAway } from './inside-t3-folder.mjs';
import { fingerprint, OWN, putIn, wordsFor } from './inside-t3-pieces.mjs';
import { checkFetched, COMPANION, fetchBuild, fetchList, isHere, isPrepared, isVersion, keepOnly, LISTING, newestFor, noneFor, prepare, savedList, stopFor, toDisk, waiting } from './inside-t3-ready.mjs';
import { megabytes, roomProblem } from './make.mjs';
import { again, APP, command, ROOT, systemProblem, typed, userProblem } from './product.mjs';
import { address } from './settings.mjs';
import { find, run, tail } from './shell.mjs';
import { agree, helpOf, main, options, say, step, Stop, stopped } from './talk.mjs';
import { isAlive, readJson, writeWhole } from './versions.mjs';

/** Where T3's desktop app serves its window. The same as `T3_WINDOW` in the shared package. */
const T3_WINDOW = 't3code://app';
/** What the first build on this computer needs on the disk at most: the source, its packages and the build. */
const ROOM = 5e9;
/** What a later one needs, which has most of that already. */
const ROOM_AGAIN = 2e9;

// ---- What this run says ----

/** Set when Settings started this run. */
let forPage = false;
const tell = (words) => console.log(JSON.stringify(words));
const line = (...lines) => { if (!forPage) say(...lines); };

/** Says how far a download is, now and then. */
function progress(version) {
  let last = 0;
  return (done, of) => {
    if (Date.now() - last < 250 && done < of) return;
    last = Date.now();
    if (forPage) tell({ getting: version, done, of });
  };
}

// ---- The address of this copy ----

/** Where T3's window reaches the page, as a browser writes the address. The same as `localUrl` in the server. */
export function urlHere({ host, port }) {
  const bare = host.trim().replace(/^\[|\]$/g, '');
  const reachable = ['', '0.0.0.0', '::'].includes(bare) ? '127.0.0.1' : bare;
  return new URL(`http://${reachable.includes(':') ? `[${reachable}]` : reachable}:${port}`).origin;
}

/** The address that T3's window may open: http on this computer alone, https anywhere. The same as `readAddress` in `scripts/inside-t3/companion-link.ts`. */
export function addressFor({ outside = '', ...listens }) {
  const here = urlHere(listens);
  if (['127.0.0.1', 'localhost', '[::1]'].includes(new URL(here).hostname)) return here;
  if (/^https:\/\//i.test(outside) && URL.canParse(outside)) return new URL(outside).origin;
  throw new Stop(`${APP} listens only at ${here}. T3's window opens it on this computer, or over https. Set "host" to 127.0.0.1 in the settings file, start ${APP} again, then try again.`);
}

// ---- The T3 Code on this computer ----

/** The T3 Code apps that a person put on this Mac. */
function appsHere() {
  if (process.platform !== 'darwin') return [];
  const folders = ['/Applications', path.join(os.homedir(), 'Applications')];
  return folders.flatMap((folder) => fs.existsSync(folder) ? fs.readdirSync(folder).filter((name) => /^T3 Code\b.*\.app$/i.test(name)).map((name) => path.join(folder, name)) : []);
}

/** The programs of T3's apps that are open now, each once, however many helpers it has. */
async function openPrograms() {
  if (process.platform === 'darwin') {
    const programs = await run('/bin/ps', ['-axo', 'command=']).catch(() => '');
    return appsHere().filter((app) => programs.split('\n').some((line) => line.startsWith(`${app}/Contents/MacOS/`)));
  }
  const programs = new Set();
  for (const pid of fs.existsSync('/proc') ? fs.readdirSync('/proc').filter((name) => /^\d+$/.test(name)) : []) {
    try {
      // The name of the program in every package of T3's desktop app for Linux. Its helpers are the same one.
      const program = fs.readlinkSync(`/proc/${pid}/exe`);
      if (path.basename(program) === 't3code') programs.add(program);
    } catch {
      // It ended, or it is somebody else's.
    }
  }
  return [...programs];
}

const versionOfApp = (app) => run('/usr/bin/defaults', ['read', path.join(path.resolve(app), 'Contents', 'Info'), 'CFBundleShortVersionString'])
  .then((said) => said.trim(), () => { throw new Stop(`${app} does not say which version it is. Name it yourself: ${command(ROOT, 'inside-t3.sh --version <version>')}`); });

/** The version that the T3 that runs here says of itself, or null. T3 removes the file as it ends. */
function versionThatRuns(folder) {
  const { pid, serverVersion } = readJson(path.join(folder ?? path.join(process.env.T3CODE_HOME?.trim() || path.join(os.homedir(), '.t3'), 'userdata'), 'server-runtime.json')) ?? {};
  return isVersion(serverVersion) && Number.isSafeInteger(pid) && isAlive(pid) ? serverVersion : null;
}

/** The version to build for, and the app that has it. With several apps the one that is open counts. */
async function findT3(given) {
  if (given.version) return { version: given.version.replace(/^v/, '') };
  if (given.app) return { app: given.app, version: await versionOfApp(given.app) };
  if (process.platform !== 'darwin') {
    const version = versionThatRuns(given.t3);
    if (version) return { version };
    throw Object.assign(new Stop(`Open T3 Code, then run this again. Or name the version that T3 Code shows under Settings > About:\n  ${command(ROOT, 'inside-t3.sh --version <version>')}`), { short: 'Open T3 Code first, so that it says which version it is. Then try again.' });
  }
  const apps = appsHere();
  if (!apps.length) throw new Stop('There is no T3 Code app in Applications.');
  const open = apps.length > 1 ? await openPrograms() : [];
  const [app, second] = open.length ? open : apps;
  if (second) {
    throw Object.assign(new Stop(`There are several T3 Code apps. Name the one to build for:\n${(open.length ? open : apps).map((one) => `  ${command(ROOT, 'inside-t3.sh')} --app ${typed(one)}`).join('\n')}`),
      { short: 'There are several T3 Code apps on this Mac. Open only the one you use, then try again.' });
  }
  return { app, version: await versionOfApp(app) };
}

async function whichT3(given) {
  const t3 = await findT3(given);
  if (!isVersion(t3.version)) throw new Stop(`"${t3.version}" is no version of T3 Code, such as 0.1.18.`);
  return t3;
}

// ---- The copy that runs ----

/** Whether the copy that runs lets T3 show it, as one line when it does not. */
async function frameProblem(url) {
  // Without the proxy that this shell may name, which cannot reach this computer.
  const ask = (route) => new Promise((resolve) => {
    http.get(url + route, { agent: false, signal: AbortSignal.any([stopped, AbortSignal.timeout(5_000)]) }, (response) => {
      response.on('error', () => {}).resume();
      resolve(response);
    }).on('error', () => resolve(null));
  });
  const page = await ask('/');
  if (!page) return `${APP} does not answer at ${url} now. Start it before you open the entry.`;
  if (!page.headers['content-security-policy']?.includes(T3_WINDOW)) return `The ${APP} that runs at ${url} is too old to stand in T3's window. Update it: ${command(ROOT, 'update.sh')}`;
  return (await ask('/api/about'))?.statusCode === 401 ? `The ${APP} at ${url} asks for an access token, and T3's window cannot sign in with one yet. It shows the sign-in page there.` : null;
}

// ---- What is in place ----

/** Puts a whole build in place that is on the disk, with the address of this copy in it. The word in it stays the same for the life of the folder. */
function putInPlace(p, made, about, url, until) {
  const key = buildIn(p)?.key ?? crypto.randomBytes(16).toString('hex');
  fs.writeFileSync(path.join(made, COMPANION), JSON.stringify({ address: url, key }), { flush: true });
  publish(p, made, { ...about, address: url, key }, () => {
    // T3 loads its window again now, and by then somebody may type in it.
    if (until !== undefined && !(Date.now() < Number(until))) throw stopFor('late', 'It goes in place when T3 Code opens the next time.');
  });
}

/** Names another address in the build that is in place. T3 loads its window again only for a new index.html, so it reads this at its next start. */
function nameAddress(p, url) {
  const receipt = buildIn(p);
  if (receipt.address === url) return;
  fs.writeFileSync(path.join(p.ready, COMPANION), JSON.stringify({ address: url, key: receipt.key }));
  writeWhole(p.receipt, JSON.stringify({ ...receipt, address: url }));
}

/** Puts the ready build for a version in place. False when there is none and the person may build one here. */
async function takeReady(p, version, url, { again: anyway, saved, until }) {
  fs.mkdirSync(p.archives, { recursive: true });
  const list = saved ? savedList(p) : await fetchList(p);
  const one = newestFor(list, version);
  const before = buildIn(p);
  // One that was made here for this version is what the person wanted, until T3 is another version.
  if (before?.key && before.version === version && !anyway && (!before.n || !one || before.n >= one.n)) {
    nameAddress(p, url);
    line('It is in place already.');
    return;
  }
  if (!one) throw noneFor(list ?? { unfit: [] }, version);
  const isReady = isPrepared(p, one);
  if (saved && !isReady && !isHere(p, one)) {
    // One with the right size and other bytes would count as fetched for ever.
    fs.rmSync(path.join(p.archives, one.file), { force: true });
    throw stopFor('none', `The build for T3 Code ${version} is not here yet.`);
  }
  checkBuilds(p);
  checkFetched(p);
  if (!isReady) {
    const fetching = () => fetchBuild(p, one, progress(version));
    await (forPage || isHere(p, one) ? fetching() : step(`Fetching the ready build, ${megabytes(one.bytes)}`, fetching));
    await prepare(p, one);
  }
  putInPlace(p, p.unpacked, { version, n: one.n, commit: one.commit, added: one.parts }, url, until);
  fs.rmSync(p.prepared, { force: true });
  // One that was fetched ahead stays, and so does the one for T3's other app.
  keepOnly(p, [one], 2);
}

/** Fetches the builds for these versions, for when T3 runs in one of them. The last one is the one that T3 runs in next. */
async function fetchAhead(p, versions) {
  fs.mkdirSync(p.archives, { recursive: true });
  const list = await fetchList(p);
  const builds = versions.map((version) => newestFor(list, version));
  for (const one of builds) if (one) await fetchBuild(p, one, progress(one.t3));
  const inPlace = buildIn(p);
  keepOnly(p, [...builds, inPlace && newestFor(list, inPlace.version)], 1);
  const next = builds.findLast((one) => one && !(inPlace?.version === one.t3 && (!inPlace.n || inPlace.n >= one.n)));
  if (next) await prepare(p, next);
}

/** All that the server wants to know of this computer, without the network. */
async function look(p, given) {
  // A change of builds that was cut off. While another run is in the folder, that one ends it.
  if (isOurs(p) && !buildIn(p)) await alone(p, async () => settle(p)).catch(() => {});
  const apps = await Promise.all(appsHere().map(async (app) => ({ app, name: path.basename(app, '.app'), version: await versionOfApp(app).catch(() => null) })));
  const open = await openPrograms();
  const receipt = isOurs(p) ? buildIn(p) : null;
  const list = isOurs(p) ? savedList(p) : null;
  const size = (one) => fs.statSync(path.join(p.archives, one.file), { throwIfNoEntry: false })?.size;
  tell({
    look: {
      listing: LISTING, path: p.ready, ours: isOurs(p), openApps: open.length,
      apps: apps.map((one) => ({ ...one, open: open.includes(one.app) })), runs: process.platform === 'darwin' ? null : versionThatRuns(given.t3),
      inPlace: receipt && { version: receipt.version, n: receipt.n ?? null, key: receipt.key ?? null, address: receipt.address ?? null },
      prepared: isOurs(p) ? waiting(p) : null,
      fetched: list ? list.builds.filter((one) => size(one) === one.bytes).map(({ t3, n }) => ({ version: t3, n })) : [],
      newest: list ? list.builds.map(({ t3, n }) => ({ version: t3, n })) : [],
      unfit: list ? list.unfit.map(({ t3, why }) => ({ version: t3, why: why.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 200) })) : [],
    },
  });
}

// ---- A build made here ----

/** Builds for one version of T3, unless that build is there already. */
async function buildFor(p, version, url, anyway) {
  const tag = `v${version}`;
  // The address is no part of the build. It lies beside it.
  const added = fingerprint();
  const before = buildIn(p);
  const kept = before ? ` Your build for ${before.version} is as it was.` : '';

  if (before?.key && before.version === version && before.added === added && !anyway) {
    nameAddress(p, url);
    return say(`It was built already, from commit ${before.commit}.`);
  }
  checkBuilds(p);
  const problem = roomProblem(p.folder, fs.existsSync(path.join(p.source, 'node_modules')) ? ROOM_AGAIN : ROOM);
  if (problem) throw new Stop(problem);
  if (!find('git')) throw new Stop('This needs git, and there is none on this computer. Install it, then run this again.');
  const env = envFor(p.folder);
  const git = gitIn(p, env);
  try {
    fs.mkdirSync(p.source, { recursive: true });
    await checkSource(p, git, T3, OWN);
    const commit = await step(`Fetching T3 Code ${tag} from github.com/pingdotgg/t3code`, () => fetchSource(p, tag, git));
    say(`  commit ${commit}`);
    if (!fs.existsSync(path.join(p.source, 'apps/desktop/src/app/DesktopCustomFrontend.ts'))) {
      throw new Stop(`T3 Code ${version} cannot use an interface of your own yet. That came with 0.1.16. Update T3 Code, then run this again:${again()}`);
    }
    const misfit = putIn(p.source, wordsFor({ version, commit }));
    if (misfit) throw new Stop(`The entry does not fit T3 Code ${version}: ${misfit}.${kept || ' Nothing was built.'}`);
    const made = await build(p.source, version, env);
    await toDisk();
    putInPlace(p, made, { version, commit, added }, url);
  } catch (err) {
    if (err instanceof Stop) throw err;
    let where = '';
    try {
      fs.writeFileSync(p.log, String(err.output ?? err.stack));
      where = `\nAll of it is in ${p.log}`;
    } catch {
      // The disk is full, and the lines below say that.
    }
    throw new Stop(`T3 Code ${version} could not be built.${kept} The last lines were:\n${tail(err.output ?? err.message)}${where}`);
  }
}

// ---- The command ----

/** Whether to build here, when there is no ready build. Without a terminal to ask in, only `--build` does. */
async function wantsToBuild(none, version) {
  if (forPage || !['none', 'unfit'].includes(none.why)) return false;
  say(none.message);
  if (process.stdin.isTTY) {
    if (await agree(`Build one here? That fetches T3 Code's source and needs ${ROOM / 1e9} GB and some minutes.`, false, 'no')) return true;
    throw new Stop('Nothing was changed.');
  }
  throw new Stop(`Nothing was changed. To build one here, run:\n  ${command(ROOT, `inside-t3.sh --version ${version} --build`)}`);
}

async function make(p, given) {
  let t3;
  if (!isOurs(p)) {
    t3 = await whichT3(given);
    claim(p);
  }
  const url = addressFor(address());
  await alone(p, async () => {
    // First, so that whatever stops this run leaves T3 a build.
    settle(p);
    const { app, version } = t3 ?? await whichT3(given);
    line(`${app ? `${app} is` : 'This is for'} version ${version}.`);
    if (given.build) return buildFor(p, version, url, given.again);
    try {
      await takeReady(p, version, url, given);
    } catch (err) {
      if (!(err instanceof Stop)) throw stopFor(err.code === 'ENOSPC' ? 'disk' : 'bad', err.code === 'ENOSPC' ? 'The disk is full. Make room, then try again.' : `It could not be put in place: ${err.message}`);
      if (!await wantsToBuild(err, version)) throw err;
      await buildFor(p, version, url, given.again);
    }
  });
  if (forPage) return;

  const problem = await frameProblem(urlHere(address()));
  const itself = !given.folder && !given.app && !given.version;
  say('', ...(problem ? [problem, ''] : []),
    'In T3 Code open View > Use Custom Frontend…, paste this and choose "Trust and Use":', `  ${p.ready}`,
    ...(process.platform === 'darwin' ? [] : ['Tap Alt there to show the menu.']),
    '', 'If you did that before, T3 Code loads the new one by itself.',
    ...(itself ? [`After an update of T3 Code, ${APP} puts the next one in place by itself.`]
      : ['After each update of T3 Code run this again:', `  ${command(ROOT, 'inside-t3.sh')}${['app', 'folder'].map((name) => (given[name] ? ` --${name} ${typed(path.resolve(given[name]))}` : '')).join('')}`]),
    'View > Restore Bundled Frontend always brings back T3 Code\'s own.',
    '', `This is unofficial: it is not affiliated with, endorsed by or maintained by T3 Tools, Inc.`);
}

async function remove(p) {
  if (!isOurs(p)) return line(`There is nothing of this command in ${p.folder}.`);
  line('If T3 Code still shows it, choose View > Restore Bundled Frontend there.');
  const gone = await takeAway(p, async () => {
    checkFetched(p);
    if (fs.existsSync(p.source)) await checkSource(p, gitIn(p, envFor(p.folder)), T3, OWN);
  });
  line(gone ? `${p.folder} is gone.` : `${p.folder} has other files in it, and those stay.`);
}

const KNOWN = {
  '--app': 'value', '--version': 'value', '--folder': 'value', '--again': true, '--build': true, '--take-away': true,
  '--for-page': true, '--look': true, '--address': true, '--ahead': 'value', '--saved': true, '--until': 'value', '--t3': 'value',
};

if (process.argv[1] && fs.realpathSync(process.argv[1]) === import.meta.filename) await main(async () => {
  const given = options(KNOWN, helpOf('inside-t3.sh'));
  forPage = Boolean(given['for-page']);
  try {
    const problem = systemProblem() ?? userProblem();
    if (problem) throw new Stop(problem);
    const p = placesIn(path.resolve(given.folder ?? path.join(os.homedir(), `.${APP.toLowerCase()}-inside-t3`)));
    if (given.look) return await look(p, given);
    if (given['take-away']) await remove(p);
    else if (given.address) {
      if (isOurs(p) && buildIn(p)?.key) await alone(p, async () => { settle(p); nameAddress(p, addressFor(address())); });
    } else if (given.ahead) await alone(p, () => fetchAhead(p, given.ahead.split(',').filter(isVersion)));
    else await make(p, given);
    if (forPage) tell({ done: true });
  } catch (err) {
    if (!forPage) throw err;
    const words = err instanceof Stop ? err.short ?? err.message : err.code === 'ENOSPC' ? 'The disk is full. Make room, then try again.' : `It did not work: ${err.message}`;
    tell({ stop: { why: err.why ?? 'other', words: words.trim() } });
    process.exitCode = 1;
  }
});
