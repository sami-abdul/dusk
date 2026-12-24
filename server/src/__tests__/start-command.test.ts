import { execFile, execFileSync, spawn } from 'node:child_process';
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

describe('A command in a terminal whose Node.js', () => {
  const MISSING = 'node: error while loading shared libraries: libatomic.so.1: cannot open shared object file: No such file or directory';
  let bin: string;

  /** A PATH with the few tools that every system has. */
  beforeEach(() => {
    bin = path.join(path.dirname(root), 'bin');
    fs.mkdirSync(bin);
    for (const tool of ['basename', 'dirname', 'head', 'sed', 'sh']) {
      fs.symlinkSync(execFileSync('/bin/sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).trim(), path.join(bin, tool));
    }
  });
  const program = (name: string, script: string) => fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  /** A Node.js that only says this. */
  const broken = (words: string) => program('node', `printf '%s\\n' '${words.replaceAll("'", `'\\''`)}' >&2\nexit 127`);
  /** What a command says, and the code it ends with. */
  const type = (name: string, ...args: string[]) => new Promise<string>((resolve) => {
    execFile('/bin/sh', [path.join('scripts', name), ...args], { cwd: root, env: { PATH: bin, HOME: path.dirname(root) } }, (err, stdout, stderr) => resolve(`${stdout}${stderr}(${err ? err.code : 0})`));
  });
  /** The command as it works in a new terminal, in a folder whose name needs quotes. */
  const again = (name: string) => `\n  sh "${fs.realpathSync(root)}/scripts/${name}"\n(1)`;

  it('is missing or too old names the one it needs', async () => {
    expect(await type('install.sh')).toBe(`${BRAND.name} needs Node.js 24 or newer, and there is none on this computer. Get it from https://nodejs.org. Then open a new terminal and run:${again('install.sh')}`);
    program('node', 'echo v22.21.1');
    expect(await type('install.sh')).toBe(`${BRAND.name} needs Node.js 24 or newer, and this is Node.js 22.21.1. Get the new one from https://nodejs.org. Then open a new terminal and run:${again('install.sh')}`);
  });

  it('does not start says why, and what to type on this system', async () => {
    broken(MISSING);
    program('apt', '');
    const commands = fs.readdirSync(path.join(root, 'scripts')).filter((name) => name.endsWith('.sh') && name !== 'keep-running.sh');
    expect(commands).toContain('update.sh');
    for (const name of commands) {
      expect(await type(name), name).toBe(`The Node.js at ${bin}/node does not start. It says:\n  ${MISSING}\nRun this first:\n  sudo apt install libatomic1\nThen run your command again:${again(name)}`);
    }
  });

  it.each([
    ['with another package manager', MISSING, 'Run this first:\n  sudo dnf install libatomic\nThen run your command again:'],
    ['after Homebrew replaced a library', 'dyld[4711]: Library not loaded: /opt/homebrew/opt/llhttp/lib/libllhttp.9.3.dylib\n  Referenced from: <2A5C> /opt/homebrew/Cellar/node@24/24.9.0/bin/node\n  Reason: tried: nothing', 'Run this first:\n  brew reinstall node@24\nThen run your command again:'],
    ['on a system that is too old', "node: /lib/libc.so.6: version `GLIBC_2.28' not found (required by node)", 'It is made for a newer system than this one. Update the system, then run this again:'],
    ['for a reason that only its own words tell', 'node: --fast is not allowed in NODE_OPTIONS', 'Put that right, or get one made for this computer from https://nodejs.org. When node --version prints a number, run this again:'],
    ['without a word', '', 'Put that right, or get one made for this computer from https://nodejs.org. When node --version prints a number, run this again:'],
  ])('does not start %s says what helps', async (_, words, help) => {
    broken(words);
    program('dnf', '');
    expect(await type('install.sh')).toBe(`The Node.js at ${bin}/node does not start. It says:\n  ${words.split('\n')[0] || 'nothing'}\n${help}${again('install.sh')}`);
  });

  it('is missing ends with a line to copy that does the same as the one that was typed', async () => {
    const home = fs.realpathSync(path.dirname(root));
    fs.renameSync(root, path.join(home, 'apps'));
    root = path.join(home, 'apps');
    // Typed in the folder itself, which a new terminal is not in.
    const words = ['--folder', path.join(home, 'my "old" $copy'), '../new.tar.gz', 'package.json', 'gone.tar.gz', path.join(home, "it's new!"), '--yes'];
    const line = (await type('update.sh', ...words)).split('\n').at(-2)!;
    expect(line).toBe(`  sh ~/apps/scripts/update.sh --folder "${home}/my \\"old\\" \\$copy" ~/apps/../new.tar.gz ~/apps/package.json ~/apps/gone.tar.gz '${home}/it'\\''s new!' --yes`);
    // The shell of a person makes the same words of it.
    expect(execFileSync('/bin/sh', ['-c', line.replace('sh', "printf '%s\\n'")], { encoding: 'utf8', env: { HOME: home } }).trim().split('\n'))
      .toEqual([`${root}/scripts/update.sh`, '--folder', `${home}/my "old" $copy`, `${root}/../new.tar.gz`, `${root}/package.json`, `${root}/gone.tar.gz`, `${home}/it's new!`, '--yes']);
    // What the commands print once they run is the same line.
    const { out } = await run('--input-type=module', '-e', `
      import { again } from './scripts/lib/product.mjs';
      process.env.HOME = ${JSON.stringify(home)};
      process.argv = ['node', 'update.mjs', ...${JSON.stringify(words)}];
      console.log(again());
    `);
    expect(out).toBe(`\n${line.replace('apps/../', '')}\n`);
  });

  it('says more than its number is used all the same', async () => {
    program('node', `[ "$1" != -v ] || printf '%s\\n' 'A new release is out:' 'v1.2.3 of the wrapper'\nexec '${process.execPath}' "$@"`);
    expect(await type('start.sh')).toBe(`${BRAND.name} is not built yet. Run: sh "${fs.realpathSync(root)}/scripts/install.sh"\n(1)`);
  });
});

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

  it('says what to do in one line when there is no build, and names the command with its folder', async () => {
    const home = fs.realpathSync(path.dirname(root));
    expect(await start()).toEqual({ code: 1, out: `${BRAND.name} is not built yet. Run: sh "${home}/my apps/scripts/install.sh"\n` });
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
    expect(await start()).toEqual({ code: 1, out: `The last build of ${BRAND.name} did not finish. Run:\n  cd "${fs.realpathSync(root)}" && pnpm build && sh scripts/start.sh\n` });
  });

  it('says so when the packages are not installed, before a build and before a start', async () => {
    built('');
    fs.rmSync(path.join(root, 'web', 'node_modules'), { recursive: true });
    const line = `The packages ${BRAND.name} needs are not installed. Run:\n  cd "${fs.realpathSync(root)}" && pnpm install && pnpm build\n`;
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
