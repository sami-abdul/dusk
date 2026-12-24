import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BRAND } from '@dusk/shared/brand';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
let root: string;

/** A copy of the scripts in a folder with a space in its name. */
beforeEach(() => {
  root = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'start-command-')), 'my apps');
  for (const part of ['package.json', 'packages/shared/src/brand.ts', 'scripts']) fs.cpSync(path.join(REPO, part), path.join(root, part), { recursive: true });
  for (const part of ['packages/shared', 'server', 'web']) fs.mkdirSync(path.join(root, part, 'node_modules'), { recursive: true });
  fs.mkdirSync(path.join(root, 'server', 'dist'));
});
afterEach(() => fs.rmSync(path.dirname(root), { recursive: true, force: true }));

/** What a finished build leaves, with a stand-in for the server. */
function built(server: string): void {
  fs.writeFileSync(path.join(root, 'server', 'dist', 'start.js'), server);
  fs.writeFileSync(path.join(root, 'server', 'dist', 'build.json'), JSON.stringify({ id: 'one' }));
}

function run(...args: string[]): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    execFile(process.execPath, args, { cwd: root, encoding: 'utf8' }, (err, stdout, stderr) => {
      resolve({ code: err ? Number(err.code) : 0, out: stdout + stderr });
    });
  });
}
const start = () => run('scripts/start.mjs');

describe('pnpm start', () => {
  it('tells the server which process started it, and ends with its code', async () => {
    built("console.log(Number(process.env.COMMAND_INBOX_PARENT) === process.ppid); process.exit(7);");
    expect(await start()).toEqual({ code: 7, out: 'true\n' });
  });

  it('waits for the server to close when it is told to stop', async () => {
    built(`
      process.on('SIGTERM', () => setTimeout(() => { console.log('closed'); process.exit(3); }, 100));
      setInterval(() => {}, 1000);
      console.log('up');
    `);
    const parent = spawn(process.execPath, ['scripts/start.mjs'], { cwd: root });
    let out = '';
    parent.stdout.on('data', (part) => {
      out += part;
      if (String(part).includes('up')) parent.kill('SIGTERM');
    });
    const code = await new Promise((resolve) => parent.once('exit', resolve));
    expect({ code, out }).toEqual({ code: 3, out: 'up\nclosed\n' });
  });

  it('says what to do in one line when there is no build', async () => {
    expect(await start()).toEqual({ code: 1, out: `${BRAND.name} is not built yet. Run: sh scripts/install.sh\n` });
  });

  it('names the command with its folder to somebody who is in another one', async () => {
    const home = fs.realpathSync(path.dirname(root));
    const said = (folder: string) => new Promise<string>((resolve) => {
      execFile(process.execPath, [path.join(home, folder, 'scripts', 'start.mjs')], { cwd: home, env: { ...process.env, HOME: home } }, (_err, _out, stderr) => resolve(stderr));
    });
    expect(await said('my apps')).toBe(`${BRAND.name} is not built yet. Run: sh "${home}/my apps/scripts/install.sh"\n`);
    fs.renameSync(root, path.join(home, 'apps'));
    expect(await said('apps')).toBe(`${BRAND.name} is not built yet. Run: sh ~/apps/scripts/install.sh\n`);
  });

  it('says so when the last build did not finish', async () => {
    built('');
    await run('scripts/build-stamp.mjs', 'begin');
    expect(await start()).toEqual({ code: 1, out: `The last build of ${BRAND.name} did not finish. Run pnpm build, then start it again.\n` });
  });

  it('says so when the packages are not installed, before a build and before a start', async () => {
    built('');
    fs.rmSync(path.join(root, 'web', 'node_modules'), { recursive: true });
    const line = `The packages ${BRAND.name} needs are not installed. Run pnpm install, then pnpm build.\n`;
    expect(await start()).toEqual({ code: 1, out: line });
    expect(await run('scripts/build-stamp.mjs', 'begin')).toEqual({ code: 1, out: line });
  });

  it('names the Node.js version it needs, and a system it does not run on', async () => {
    const { out } = await run('--input-type=module', '-e', `
      import { nodeProblem, systemProblem } from './scripts/lib/product.mjs';
      console.log(JSON.stringify([
        nodeProblem('pnpm start', '24.0.0'), nodeProblem('pnpm start', '22.21.1'), systemProblem('linux'), systemProblem('win32'),
      ]));
    `);
    expect(JSON.parse(out)).toEqual([
      null,
      `${BRAND.name} needs Node.js 24 or newer, and this is Node.js 22.21.1. Install Node.js 24 or newer, then run pnpm start again.`,
      null,
      `${BRAND.name} runs on macOS and Linux. On Windows, run it inside WSL.`,
    ]);
  });

  it('gives every build its own id', async () => {
    const build = async () => {
      await run('scripts/build-stamp.mjs', 'done');
      return JSON.parse(fs.readFileSync(path.join(root, 'server', 'dist', 'build.json'), 'utf8')).id;
    };
    expect(await build()).not.toBe(await build());
  });
});
