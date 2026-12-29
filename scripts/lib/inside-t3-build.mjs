/** T3 Code's source at a version and the build of its interface, for `inside-t3.mjs` and for the ready builds. */
import fs from 'node:fs';
import path from 'node:path';
import { changeSource } from './inside-t3-folder.mjs';
import { isModel } from './inside-t3-models.mjs';
import { find, run } from './shell.mjs';
import { step, Stop } from './talk.mjs';
import { readJson } from './versions.mjs';

export const T3 = 'https://github.com/pingdotgg/t3code.git';
/** Large parts of T3's repository that its interface is built without. */
const LEFT_OUT = ['/*', '!/.repos/', '!/apps/mobile/*', '/apps/mobile/package.json', '/apps/mobile/deps/', '!/docs/*', '/docs/user/custom-frontends.md'];

/** All that a build learns of this terminal. T3's build takes some other names into the interface, so nothing else goes. */
const FROM_HERE = /^(HOME|USER|LOGNAME|TMPDIR|TMP|TEMP|LANG|LANGUAGE|LC_\w+|(https?|all|no)_proxy|NODE_USE_ENV_PROXY|NODE_USE_SYSTEM_CA|NODE_EXTRA_CA_CERTS|SSL_CERT_(FILE|DIR)|GIT_SSL_(CAINFO|CAPATH))$/i;

export function envFor(folder) {
  const packages = (name) => path.join(folder, 'packages', name);
  return {
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => FROM_HERE.test(name))),
    PATH: [path.dirname(process.execPath), process.env.PATH].join(path.delimiter),
    CI: 'true', npm_config_cache: packages('npm'), pnpm_config_cache_dir: packages('cache'), pnpm_config_store_dir: packages('store'),
  };
}

/**
 * Runs the person's own git in the source, and never in a repository around it. Another one can lie beside Node.js.
 * The key agent is for a git that is set to fetch over SSH.
 */
export const gitIn = ({ folder, source }, env) => (...args) => run('git', args, {
  cwd: source, env: { ...env, PATH: process.env.PATH, GIT_TERMINAL_PROMPT: '0', GIT_CEILING_DIRECTORIES: folder, SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK },
});

/** T3's source at a tag, as its maker's repository has it. Gives back the commit. */
export async function fetchSource(p, tag, git) {
  const { source } = p;
  const config = path.join(source, '.git', 'config');
  // The remote comes last, so a run that was cut off before it begins again here.
  if (!fs.existsSync(config) || !fs.readFileSync(config, 'utf8').includes(T3)) {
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
  await changeSource(p, git, `refs/tags/${tag}`);
  return (await git('rev-parse', 'HEAD')).trim();
}

/** Builds in `source` and gives back the folder of the result. */
export async function build(source, version, env) {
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
  const model = fs.readdirSync(made, { recursive: true }).find(isModel);
  if (model) throw new Error(`A 3D model that nobody may hand on got into the build: ${model}`);
  return made;
}
