import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BRAND } from '@dusk/shared/brand';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
let root: string;

/** A copy of the scripts in a folder with a space in its name, with a stand-in for the built server. */
beforeEach(() => {
  root = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'start-command-')), 'my apps');
  for (const file of ['package.json', 'packages/shared/src/brand.ts', 'scripts/start.mjs', 'scripts/build-stamp.mjs', 'scripts/lib/product.mjs']) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.copyFileSync(path.join(REPO, file), path.join(root, file));
  }
  for (const part of ['packages/shared', 'server', 'web']) fs.mkdirSync(path.join(root, part, 'node_modules'), { recursive: true });
  fs.mkdirSync(path.join(root, 'server', 'dist'));
});
afterEach(() => fs.rmSync(path.dirname(root), { recursive: true, force: true }));

const server = (code: string) => fs.writeFileSync(path.join(root, 'server', 'dist', 'start.js'), code);

function run(...args: string[]): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    execFile(process.execPath, args, { cwd: root, encoding: 'utf8' }, (err, stdout, stderr) => {
      resolve({ code: err ? Number(err.code) : 0, out: stdout + stderr });
    });
  });
}
const build = async () => {
  await run('scripts/build-stamp.mjs', 'begin');
  await run('scripts/build-stamp.mjs', 'done');
};
const start = () => run('scripts/start.mjs');

describe('pnpm start', () => {
  it('starts the server again on exit code 75, and ends with the code of any other end', async () => {
    const counter = path.join(root, 'runs');
    server(`
      import fs from 'node:fs';
      fs.appendFileSync(${JSON.stringify(counter)}, process.env.COMMAND_INBOX_RESTARTS);
      process.exit(fs.readFileSync(${JSON.stringify(counter)}, 'utf8').length < 3 ? 75 : 7);
    `);
    await build();
    expect(await start()).toEqual({ code: 7, out: '' });
    expect(fs.readFileSync(counter, 'utf8')).toBe('111');
  });

  it('waits for the server to close when it is told to stop, and does not start it again', async () => {
    server(`
      process.on('SIGTERM', () => setTimeout(() => { console.log('closed'); process.exit(75); }, 100));
      setInterval(() => {}, 1000);
      console.log('up');
    `);
    await build();
    const parent = spawn(process.execPath, ['scripts/start.mjs'], { cwd: root });
    let out = '';
    parent.stdout.on('data', (part) => {
      out += part;
      if (String(part).includes('up')) parent.kill('SIGTERM');
    });
    const code = await new Promise((resolve) => parent.once('exit', resolve));
    expect({ code, out }).toEqual({ code: 75, out: 'up\nclosed\n' });
  });

  it('says what to do in one line when there is no build, or one that did not finish', async () => {
    expect(await start()).toEqual({ code: 1, out: `${BRAND.name} is not built yet. Run pnpm build, then pnpm start.\n` });
    server('');
    await build();
    expect(await start()).toEqual({ code: 0, out: '' });
    await run('scripts/build-stamp.mjs', 'begin');
    expect(await start()).toEqual({ code: 1, out: `The last build of ${BRAND.name} did not finish. Run pnpm build, then pnpm start.\n` });
  });

  it('says so when the packages are not installed, before a build and before a start', async () => {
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
    const id = () => JSON.parse(fs.readFileSync(path.join(root, 'server', 'dist', 'build.json'), 'utf8')).id;
    await build();
    const first = id();
    await build();
    expect(id()).not.toBe(first);
  });
});
