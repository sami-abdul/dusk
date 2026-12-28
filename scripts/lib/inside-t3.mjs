/** `scripts/inside-t3.sh`: T3 Code's own interface with one more entry, for the window of its desktop app. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { rightsProblem, roomProblem } from './make.mjs';
import { again, APP, CODE, command, ROOT, systemProblem, typed, userProblem } from './product.mjs';
import { address } from './settings.mjs';
import { find, run, tail } from './shell.mjs';
import { helpOf, main, options, say, step, Stop, stopped } from './talk.mjs';
import { readJson, writeWhole } from './versions.mjs';

const T3 = 'https://github.com/pingdotgg/t3code.git';
/** Where T3's desktop app serves its window. The same as `T3_WINDOW` in the shared package. */
const T3_WINDOW = 't3code://app';
/** What the first run needs on the disk at most: the source, its packages and the build. */
const ROOM = 5e9;
/** What a later run needs, which has most of that already. */
const ROOM_AGAIN = 2e9;
/** The file that marks a folder as one of this command, which replaces and removes files in it. */
const OURS = '.made-by-inside-t3';
/** Large parts of T3's repository that its interface is built without. */
const LEFT_OUT = ['/*', '!/.repos/', '!/apps/mobile/*', '/apps/mobile/package.json', '/apps/mobile/deps/', '!/docs/*', '/docs/user/custom-frontends.md'];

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
async function whichT3(given) {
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

// ---- The build ----

/** For programs that ask nothing, and for nothing of this terminal that would change what T3 builds. */
function cleanEnv(folder) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(VITE_|T3|npm_|pnpm_|GITHUB_|GIT_|NODE_ENV$|PORT$|HOST$|APP_VERSION$)/i.test(name)));
  return {
    ...env, CI: 'true', GIT_TERMINAL_PROMPT: '0', npm_config_cache: path.join(folder, 'packages', 'npm'),
    pnpm_config_cache_dir: path.join(folder, 'packages', 'cache'), pnpm_config_store_dir: path.join(folder, 'packages', 'store'),
    PATH: [path.dirname(process.execPath), process.env.PATH].join(path.delimiter),
  };
}

/** T3's source at a tag, as its maker's repository has it. Gives back the commit. */
async function fetchSource(source, tag, env) {
  const git = (...args) => run('git', args, { cwd: source, env });
  const config = path.join(source, '.git', 'config');
  // The remote comes last, so a run that was cut off before it begins again here.
  if (!fs.existsSync(config) || !fs.readFileSync(config, 'utf8').includes(T3)) {
    fs.mkdirSync(source, { recursive: true });
    await git('init', '--quiet');
    await git('config', 'core.sparseCheckout', 'true');
    await git('remote', 'add', 'origin', T3);
  }
  fs.mkdirSync(path.join(source, '.git', 'info'), { recursive: true });
  fs.writeFileSync(path.join(source, '.git', 'info', 'sparse-checkout'), `${LEFT_OUT.join('\n')}\n`);
  await git('fetch', '--quiet', '--depth=1', '--filter=blob:none', '--no-tags', 'origin', `+refs/tags/${tag}:refs/tags/${tag}`).catch((err) => {
    if (/couldn't find remote ref/i.test(err.output ?? '')) throw new Stop(`T3 Code has published no source for ${tag}. Nothing was changed.`);
    throw err;
  });
  await git('checkout', '--quiet', '--force', '--detach', `refs/tags/${tag}`);
  // What an earlier run added goes. The packages stay, since git ignores them.
  await git('clean', '-fdq');
  return (await git('rev-parse', 'HEAD')).trim();
}

/** Builds in `source` and gives back the folder of the result. */
async function build(source, version, env) {
  const { packageManager } = readJson(path.join(source, 'package.json')) ?? {};
  const npm = find('npm', [path.dirname(process.execPath)]);
  if (!npm) throw new Stop('This needs npm, which comes with Node.js. Get Node.js from https://nodejs.org, then run this again.');
  const pnpm = (...args) => run(npm, ['exec', '--yes', `--package=${packageManager.split('+')[0]}`, '--', 'pnpm', ...args], { cwd: source, env });
  // Without the scripts of the packages: the interface needs none, and T3's own would set up git here.
  await step('Fetching its packages', () => pnpm('install', '--frozen-lockfile', '--ignore-scripts', '--filter', '@t3tools/web...', '--filter', '@t3tools/monorepo'));
  const web = path.join(source, 'apps', 'web');
  const made = path.join(web, 'dist');
  fs.rmSync(made, { recursive: true, force: true });
  await step('Building it', () => run(process.execPath, [path.join(source, 'node_modules', 'vite-plus', 'bin', 'vp'), 'build'], {
    // The version and the place of its updates, as T3's own build of the app has them.
    cwd: web, env: { ...env, APP_VERSION: version, T3CODE_DESKTOP_UPDATE_REPOSITORY: 'pingdotgg/t3code', T3CODE_WEB_SOURCEMAP: 'false' },
  }));
  if (!fs.existsSync(path.join(made, 'index.html'))) throw new Error('The build ended without a result.');
  return made;
}

/** Puts a whole build in place of the one before. T3 keeps the folder, not what is in it, and loads the new one by itself. */
export function replace(made, ready) {
  const old = `${ready}.old`;
  fs.rmSync(old, { recursive: true, force: true });
  if (fs.existsSync(ready)) fs.renameSync(ready, old);
  try {
    fs.renameSync(made, ready);
  } catch (err) {
    if (fs.existsSync(old)) fs.renameSync(old, ready);
    throw err;
  }
  fs.rmSync(old, { recursive: true, force: true });
}

/** The line for a folder with files of someone else in it, which a build would replace or remove, or null. */
function foreignProblem(folder, state) {
  const mark = path.join(folder, OURS);
  if (fs.existsSync(mark) || readJson(state)?.added) return null;
  // Finder leaves its own file in a folder that a person only looked at.
  if (fs.readdirSync(folder).some((name) => name !== '.DS_Store')) return `${folder} has other files in it. Name an empty or a new folder with --folder.`;
  fs.writeFileSync(mark, '');
  return null;
}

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
  const { app, version } = await whichT3(given);
  if (!/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(version)) throw new Stop(`"${version}" is no version of T3 Code, such as 0.1.18.`);
  const tag = `v${version}`;
  const url = urlHere(address());
  const folder = path.resolve(given.folder ?? path.join(os.homedir(), `.${APP.toLowerCase()}-inside-t3`));
  const [ready, source, state] = ['interface', 'source', 'made.json'].map((name) => path.join(folder, name));

  const words = await wordsFor(url);
  const added = crypto.createHash('sha256').update(JSON.stringify([words, PIECES, ...Object.keys(NEW_FILES).map((name) => fs.readFileSync(path.join(CODE, 'scripts', 'inside-t3', name), 'utf8'))])).digest('hex');
  const before = fs.existsSync(path.join(ready, 'index.html')) ? readJson(state) : null;
  const kept = before ? ` Your build for ${before.version} is as it was.` : '';

  say(`${app ? `${app} is` : 'This is for'} version ${version}.`);
  if (before?.version === version && before.added === added && !given.again) say(`It was built already, from commit ${before.commit}.`);
  else {
    try {
      fs.mkdirSync(folder, { recursive: true });
    } catch (err) {
      throw new Stop(`${folder} cannot be made: ${err.message}. Name another folder with --folder.`);
    }
    const problem = rightsProblem(folder) ?? roomProblem(folder, fs.existsSync(path.join(source, 'node_modules')) ? ROOM_AGAIN : ROOM) ?? foreignProblem(folder, state);
    if (problem) throw new Stop(problem);
    if (!find('git')) throw new Stop('This needs git, and there is none on this computer. Install it, then run this again.');
    const env = cleanEnv(folder);
    try {
      const commit = await step(`Fetching T3 Code ${tag} from github.com/pingdotgg/t3code`, () => fetchSource(source, tag, env));
      say(`  commit ${commit}`);
      if (!fs.existsSync(path.join(source, 'apps/desktop/src/app/DesktopCustomFrontend.ts'))) {
        throw new Stop(`T3 Code ${version} cannot use an interface of your own yet. That came with 0.1.16. Update T3 Code, then run this again:${again()}`);
      }
      const misfit = putIn(source, words);
      if (misfit) throw new Stop(`The entry does not fit T3 Code ${version}: ${misfit}.${kept || ' Nothing was built.'}`);
      const made = await build(source, version, env);
      // Gone until the new one is there: a run that is cut off between the two must not take one build for the other.
      fs.rmSync(state, { force: true });
      replace(made, ready);
      writeWhole(state, JSON.stringify({ version, commit, added }, null, 2));
    } catch (err) {
      if (err instanceof Stop) throw err;
      const log = path.join(folder, 'last-build.log');
      fs.writeFileSync(log, String(err.output ?? err.stack));
      throw new Stop(`T3 Code ${version} could not be built.${kept} The last lines were:\n${tail(err.output ?? err.message)}\nAll of it is in ${log}`);
    }
  }

  const problem = await frameProblem(url);
  say('', ...(problem ? [problem, ''] : []),
    'In T3 Code open View > Use Custom Frontend, paste this and press "Trust and Use":', `  ${ready}`,
    '', 'If you did that before, T3 Code loads the new one by itself. View > Restore Bundled Frontend brings back its own.');
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === import.meta.filename) await main(async () => {
  const given = options({ '--app': 'value', '--version': 'value', '--folder': 'value', '--again': true }, helpOf('inside-t3.sh'));
  const problem = systemProblem() ?? userProblem();
  if (problem) throw new Stop(problem);
  await make(given);
});
