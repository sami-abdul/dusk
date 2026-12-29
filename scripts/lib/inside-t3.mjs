/** `scripts/inside-t3.sh`: T3 Code's own interface with one more entry, for the window of its desktop app. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { build, envFor, fetchSource, gitIn, T3 } from './inside-t3-build.mjs';
import { alone, buildIn, checkBuilds, checkSource, claim, isOurs, placesIn, publish, settle } from './inside-t3-folder.mjs';
import { roomProblem } from './make.mjs';
import { again, APP, CODE, command, ROOT, systemProblem, typed, userProblem } from './product.mjs';
import { address } from './settings.mjs';
import { find, run, tail } from './shell.mjs';
import { helpOf, main, options, say, step, Stop, stopped } from './talk.mjs';

/** Where T3's desktop app serves its window. The same as `T3_WINDOW` in the shared package. */
const T3_WINDOW = 't3code://app';
/** What the first run needs on the disk at most: the source, its packages and the build. */
const ROOM = 5e9;
/** What a later run needs, which has most of that already. */
const ROOM_AGAIN = 2e9;

// ---- What goes into T3's interface ----

/** The only file of T3's that changes. Each piece goes in after a text that stands there once. */
const SIDEBAR = 'apps/web/src/components/sidebar/SidebarChrome.tsx';
const PIECES = [
  ['import { isSidebarUtilityPage, useNavigateToMainApp } from "./mainAppLocation";\n',
    'import { COMPANION, CompanionMark } from "../companion";\n'],
  ['            onClick={handleSettingsClick}\n          />\n', `          <SidebarUtilityItem
            icon={<CompanionMark />}
            label={COMPANION}
            onClick={() => {
              closeMobileSidebar();
              void navigate({ to: "/companion" });
            }}
          />
`],
];
const NEW_FILES = { 'companion.tsx': 'apps/web/src/components/companion.tsx', 'route.tsx': 'apps/web/src/routes/_chat.companion.tsx' };
/** All that differs from T3's source after a build. The last two are written by the build. */
const OWN = [SIDEBAR, ...Object.values(NEW_FILES), 'apps/web/src/routeTree.gen.ts', 'apps/web/dist/'];

/** Puts the entry into T3's source. Returns why it does not fit, or null. */
export function putIn(source, words) {
  const sidebar = path.join(source, SIDEBAR);
  if (!fs.existsSync(sidebar)) return `${SIDEBAR} is gone`;
  let text = fs.readFileSync(sidebar, 'utf8');
  for (const [after, piece] of PIECES) {
    const parts = text.split(after);
    if (parts.length !== 2) return `${SIDEBAR} no longer has the place where the entry goes`;
    text = parts.join(after + piece);
  }
  for (const [name, target] of Object.entries(NEW_FILES)) {
    const file = path.join(source, target);
    if (fs.existsSync(file)) return `T3 Code has a file ${target} of its own now`;
    const filled = fs.readFileSync(path.join(CODE, 'scripts', 'inside-t3', name), 'utf8').replace(/@(NAME|ADDRESS|MARK)@/g, (_, word) => words[word]);
    fs.writeFileSync(file, filled);
  }
  fs.writeFileSync(sidebar, text);
  return null;
}

/** Where T3's window reaches the page, as a browser writes the address. The same as `localUrl` in the server. */
export function urlHere({ host, port }) {
  const bare = host.trim().replace(/^\[|\]$/g, '');
  const reachable = ['', '0.0.0.0', '::'].includes(bare) ? '127.0.0.1' : bare;
  return new URL(`http://${reachable.includes(':') ? `[${reachable}]` : reachable}:${port}`).origin;
}

async function wordsFor(url) {
  const { renderLogoSvg } = await import(path.join(CODE, 'packages/shared/src/brand.ts'));
  return { NAME: APP, ADDRESS: url, MARK: `data:image/svg+xml;base64,${Buffer.from(renderLogoSvg()).toString('base64')}` };
}

// ---- The T3 Code on this computer ----

async function appsHere() {
  const folders = ['/Applications', path.join(os.homedir(), 'Applications')];
  return folders.flatMap((folder) => fs.existsSync(folder) ? fs.readdirSync(folder).filter((name) => /^T3 Code\b.*\.app$/i.test(name)).map((name) => path.join(folder, name)) : []);
}

const versionOfApp = (app) => run('/usr/bin/defaults', ['read', path.join(path.resolve(app), 'Contents', 'Info'), 'CFBundleShortVersionString'])
  .then((said) => said.trim(), () => { throw new Stop(`${app} does not say which version it is. Name it yourself: ${command(ROOT, 'inside-t3.sh --version <version>')}`); });

/** The version to build for, and the app that has it. With several apps the one that is open counts. */
async function findT3(given) {
  if (given.version) return { version: given.version.replace(/^v/, '') };
  if (given.app) return { app: given.app, version: await versionOfApp(given.app) };
  if (process.platform !== 'darwin') throw new Stop(`Name the version that T3 Code shows under Settings > About:\n  ${command(ROOT, 'inside-t3.sh --version <version>')}`);
  const apps = await appsHere();
  if (!apps.length) throw new Stop('There is no T3 Code app in Applications.');
  const programs = apps.length > 1 ? await run('/bin/ps', ['-axo', 'command=']) : '';
  const open = apps.filter((app) => programs.includes(`${app}/Contents/MacOS/`));
  const [app, second] = open.length ? open : apps;
  if (second) throw new Stop(`There are several T3 Code apps. Name the one to build for:\n${(open.length ? open : apps).map((one) => `  ${command(ROOT, 'inside-t3.sh')} --app ${typed(one)}`).join('\n')}`);
  return { app, version: await versionOfApp(app) };
}

async function whichT3(given) {
  const t3 = await findT3(given);
  if (!/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(t3.version)) throw new Stop(`"${t3.version}" is no version of T3 Code, such as 0.1.18.`);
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

// ---- The command ----

async function make(given) {
  const p = placesIn(path.resolve(given.folder ?? path.join(os.homedir(), `.${APP.toLowerCase()}-inside-t3`)));
  let t3;
  if (!isOurs(p)) {
    t3 = await whichT3(given);
    claim(p);
  }
  const url = urlHere(address());
  await alone(p, async () => {
    // First, so that whatever stops this run leaves T3 a build.
    settle(p);
    await buildFor(p, t3 ?? await whichT3(given), url, given.again);
  });

  const problem = await frameProblem(url);
  say('', ...(problem ? [problem, ''] : []),
    'In T3 Code open View > Use Custom Frontend, paste this and press "Trust and Use":', `  ${p.ready}`,
    '', 'If you did that before, T3 Code loads the new one by itself.',
    'After each update of T3 Code run this again:', `  ${command(ROOT, 'inside-t3.sh')}${['app', 'folder'].map((name) => (given[name] ? ` --${name} ${typed(path.resolve(given[name]))}` : '')).join('')}`,
    'View > Restore Bundled Frontend always brings back T3 Code\'s own.');
}

/** Builds for one version of T3, unless that build is there already. */
async function buildFor(p, { app, version }, url, anyway) {
  const tag = `v${version}`;
  const words = await wordsFor(url);
  const added = crypto.createHash('sha256').update(JSON.stringify([words, PIECES, ...Object.keys(NEW_FILES).map((name) => fs.readFileSync(path.join(CODE, 'scripts', 'inside-t3', name), 'utf8'))])).digest('hex');
  const before = buildIn(p);
  const kept = before ? ` Your build for ${before.version} is as it was.` : '';

  say(`${app ? `${app} is` : 'This is for'} version ${version}.`);
  if (before?.version === version && before.added === added && !anyway) return say(`It was built already, from commit ${before.commit}.`);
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
    const misfit = putIn(p.source, words);
    if (misfit) throw new Stop(`The entry does not fit T3 Code ${version}: ${misfit}.${kept || ' Nothing was built.'}`);
    publish(p, await build(p.source, version, env), { version, commit, added });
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

if (process.argv[1] && fs.realpathSync(process.argv[1]) === import.meta.filename) await main(async () => {
  const given = options({ '--app': 'value', '--version': 'value', '--folder': 'value', '--again': true }, helpOf('inside-t3.sh'));
  const problem = systemProblem() ?? userProblem();
  if (problem) throw new Stop(problem);
  await make(given);
});
