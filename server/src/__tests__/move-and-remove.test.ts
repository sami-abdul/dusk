import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it as test, type TestContext } from 'vitest';
import { SmallProduct, until } from './fixtures/small-product.js';

/** These start real programs and wait for them, so they run side by side and each gets a minute. */
const it = (name: string, run: (context: TestContext) => Promise<void>) => test.concurrent(name, { timeout: 60_000 }, run);

async function begin({ onTestFinished }: TestContext, system?: 'Linux' | 'Darwin'): Promise<SmallProduct> {
  const product = new SmallProduct(system);
  onTestFinished(() => product.end());
  await product.begin();
  return product;
}

const read = (...parts: string[]) => fs.readFileSync(path.join(...parts), 'utf8');
const copies = (folder: string) => (fs.existsSync(path.join(folder, 'backups')) ? fs.readdirSync(path.join(folder, 'backups')).sort() : []);
const git = (folder: string, ...args: string[]) => execFileSync('git', ['-C', folder, ...args], { encoding: 'utf8' }).trim();
const SETTINGS = '.config/command-inbox/workspaces.json';
const SERVICE = '.config/systemd/user/command-inbox.service';

/** Every file under a folder, by its path in it. */
const files = (folder: string) => fs.readdirSync(folder, { recursive: true, withFileTypes: true })
  .filter((entry) => !entry.isDirectory()).map((entry) => path.relative(folder, path.join(entry.parentPath, entry.name))).sort();

describe('Starting over', () => {
  it('gives an empty inbox, keeps the old one, and takes it back', async (t) => {
    const product = await begin(t, 'Linux');
    const folder = product.get('archive');
    await product.run(folder, 'install', '--yes');
    product.release(2);
    await product.run(folder, 'update', '--yes');
    const settings = read(product.home, SETTINGS);
    expect(product.used(folder)).toEqual([1, 2]);

    const asked = await product.run(folder, 'start-over');
    expect(asked).toMatchObject({ code: 2, out: expect.stringContaining('Nothing was changed. Run it again with --yes to go on.') });
    // A word that is no option could be the name of a copy, and must not empty the inbox.
    expect((await product.run(folder, 'start-over', 'my-copy', '--yes')).code).toBe(2);
    const wrong = await product.run(folder, 'start-over', '--with', 'my-copy', '--yes');
    expect(wrong).toEqual({ code: 1, out: `There is no inbox in my-copy. Nothing was changed.\nThese copies are in backups/:\n  ${copies(folder)[0]}\n` });
    expect(product.used(folder)).toEqual([1, 2]);

    const emptied = await product.run(folder, 'start-over', '--yes');
    expect(emptied.out).toContain(`Small has an empty inbox now. Open http://127.0.0.1:${product.port} in your browser.`);
    expect(product.used(folder)).toEqual([2]);
    expect(await product.answers()).toBe(true);
    const old = copies(folder).find((name) => name.endsWith('-before-starting-over'))!;
    expect(emptied.out).toContain(`To take it back, run: sh scripts/start-over.sh --with ${old}`);

    const back = await product.run(folder, 'start-over', '--with', old, '--yes');
    expect(back).toMatchObject({ code: 0, out: expect.stringContaining('Small has the inbox of that copy now.') });
    expect(product.used(folder)).toEqual([1, 2, 2]);
    expect(read(product.home, SETTINGS)).toBe(settings);

    // The version before must not open an inbox that the newer one used.
    await product.run(folder, 'update', '--back', '--yes');
    const newer = await product.run(folder, 'start-over', '--with', old, '--yes');
    expect(newer).toMatchObject({ code: 1, out: expect.stringContaining('is newer than the version here') });
    expect(product.used(folder)).toEqual([1, 1]);
  });

  it('goes on in the terminal it runs in', async (t) => {
    const product = await begin(t);
    const folder = product.get('git');
    await product.run(folder, 'install', '--yes');
    const terminal = product.open(folder, 'start');
    await terminal.says('version 1 is up');
    expect((await product.run(folder, 'start-over', '--yes')).code).toBe(0);
    expect(terminal.out()).toMatch(/Small was stopped for a moment\. It goes on here by itself\.\nversion 1 is up\n$/);
    expect(product.used(folder)).toEqual([1]);
  });

  it('mends a damaged inbox under a login service that starts the server again and again', async (t) => {
    const product = await begin(t, 'Darwin');
    const folder = product.get('archive');
    await product.run(folder, 'install', '--yes');
    const inbox = path.join(folder, 'data/command-inbox.sqlite');
    for (const end of ['-wal', '-shm']) fs.rmSync(inbox + end, { force: true });
    fs.writeFileSync(inbox, 'not an inbox');
    process.kill(product.running(folder)!.pid, 'SIGKILL');
    await until(async () => !(await product.answers()), () => 'the server did not end');
    // The way back when the copy a person names does not start either.
    fs.cpSync(path.join(folder, 'data'), path.join(product.home, 'broken/data'), { recursive: true });

    expect((await product.run(folder, 'start-over', '--yes')).out).toContain('Small has an empty inbox now. Open');
    expect(product.used(folder)).toEqual([1]);
    const failed = await product.run(folder, 'start-over', '--with', '../broken', '--yes');
    expect(failed).toMatchObject({ code: 1, out: expect.stringMatching(/That did not work, and your inbox is as it was\.[^]*file is not a database/) });
    expect(failed.out).not.toContain('does not run now');
    expect(product.used(folder)).toEqual([1, 1]);
    expect(await product.answers()).toBe(true);
  });
});

describe('Moving', () => {
  it('runs from the new folder with the same inbox, and refuses a place that cannot be', async (t) => {
    const product = await begin(t, 'Linux');
    const folder = product.get('git');
    await product.run(folder, 'install', '--yes');
    const other = path.join(product.home, 'other work');
    git(folder, 'worktree', 'add', '--quiet', '-b', 'other', other);
    fs.mkdirSync(path.join(product.home, 'apps'));
    fs.symlinkSync('apps', path.join(product.home, 'linked'));
    const refused = async (to: string) => (await product.run(folder, 'move', to, '--yes')).out;
    expect(await refused('../apps')).toContain(`is there already. Name a folder that is not, such as ${product.home}/apps/my clone. Nothing was changed.`);
    expect(await refused('server/inside')).toContain('is in the folder that moves.');
    expect(await refused('../nowhere/small')).toBe(`There is no folder ${product.home}/nowhere. Make it first, or name another one.\n`);
    expect(await product.run(other, 'move', '../third', '--yes')).toMatchObject({ code: 1, out: expect.stringContaining('is not installed here yet') });

    const moved = await product.run(folder, 'move', '../linked/my small', '--yes');
    const to = path.join(product.home, 'apps/my small');
    expect(moved).toMatchObject({ code: 0, out: expect.stringContaining(`Small is in ${to} now and runs at http://127.0.0.1:${product.port}.`) });
    expect(fs.existsSync(folder)).toBe(false);
    expect(product.used(to)).toEqual([1, 1]);
    expect(read(product.home, SERVICE)).toContain(`WorkingDirectory=${to}\n`);
    expect(git(other, 'rev-parse', 'HEAD')).toBe(git(to, 'rev-parse', 'HEAD'));
    product.release(2);
    expect((await product.run(to, 'update', '--yes')).code).toBe(0);
    expect(product.used(to)).toEqual([1, 1, 2]);
  });

  it('goes back when it does not answer from there', async (t) => {
    const product = await begin(t, 'Darwin');
    product.commit({ 'server/src/config.js': `
      import fs from 'node:fs';
      if (import.meta.url.includes('/bad/')) throw new Error('I do not like it here');
      export const loadConfig = () => ({ host: '127.0.0.1', ...JSON.parse(fs.readFileSync(process.env.HOME + '/${SETTINGS}', 'utf8')) });
    ` }, 'One that only works in some places');
    const folder = product.get('archive');
    await product.run(folder, 'install', '--yes');
    fs.mkdirSync(path.join(product.home, 'bad'));
    const moved = await product.run(folder, 'move', '../bad/small', '--yes');
    expect(moved).toMatchObject({ code: 1, out: expect.stringContaining(`That did not work. Small is in ${folder}, as before.`) });
    expect(fs.readdirSync(path.join(product.home, 'bad'))).toEqual([]);
    expect(product.used(folder)).toEqual([1, 1]);
    expect(await product.answers()).toBe(true);
    // macOS keeps programs in the background out of these.
    fs.mkdirSync(path.join(product.home, 'Desktop'));
    expect((await product.run(folder, 'move', '../Desktop/small', '--yes')).out).toContain('from your Desktop folder.');
  });

  it('ends it in the terminal it runs in, and says how to go on', async (t) => {
    const product = await begin(t);
    const folder = product.get('archive');
    await product.run(folder, 'install', '--yes');
    const terminal = product.open(folder, 'start');
    await terminal.says('version 1 is up');
    const to = path.join(product.home, 'new place');
    expect((await product.run(folder, 'move', to, '--yes')).out).toContain(`  cd "${to}" && sh scripts/start.sh\n`);
    expect(await terminal.ended).toBe(0);
    await product.open(to, 'start').says('version 1 is up');
    expect(product.used(to)).toEqual([1, 1]);
  });
});

describe('Removing', () => {
  it('leaves nothing but the copy and what is not its own, and that copy can be used again', async (t) => {
    const product = await begin(t, 'Linux');
    const folder = product.get('archive');
    await product.run(folder, 'install', '--yes');
    await product.run(folder, 'start-over', '--yes');
    await product.run(folder, 'start-over', '--with', copies(folder)[0]!, '--yes');
    fs.writeFileSync(path.join(folder, 'README.md'), 'My own words.\n');
    fs.writeFileSync(path.join(folder, 'my notes.txt'), 'mine');
    fs.writeFileSync(path.join(folder, 'server/my plan.txt'), 'mine too');
    const settings = read(product.home, SETTINGS);
    const older = copies(folder);

    expect(await product.run(folder, 'remove')).toMatchObject({ code: 2, out: expect.stringContaining('Nothing was changed. Run it again with --yes to go on.') });
    const removed = await product.run(folder, 'remove', '--yes');
    expect(removed.code).toBe(0);
    expect(removed.out).toContain(`These files did not come with Small and are still in ${folder}:\n  my notes.txt\n  server/my plan.txt\n`);
    const copy = fs.readdirSync(product.home).find((name) => name.startsWith('small-copy-'))!;
    expect(files(product.home).filter((name) => !name.startsWith(`${copy}/`))).toEqual(['my copy/my notes.txt', 'my copy/server/my plan.txt']);
    expect(await product.answers()).toBe(false);
    expect(fs.statSync(path.join(product.home, copy)).mode & 0o777).toBe(0o700);
    expect(read(product.home, copy, 'your-files/README.md')).toBe('My own words.\n');
    expect(fs.readdirSync(path.join(product.home, copy, 'backups')).sort()).toEqual(older);

    fs.rmSync(folder, { recursive: true });
    const again = product.get('archive');
    await product.run(again, 'install', '--yes', '--port', String(product.port));
    fs.rmSync(path.join(product.home, SETTINGS));
    const back = await product.run(again, 'start-over', '--with', path.join(product.home, copy), '--yes');
    expect(back.out).toContain('Your settings from that copy are back in');
    expect(product.used(again)).toEqual([1, 1, 1]);
    expect(read(product.home, SETTINGS)).toBe(settings);
  });

  it('takes a checkout away whole, unless something in it is nowhere else', async (t) => {
    const product = await begin(t, 'Darwin');
    const folder = product.get('git');
    await product.run(folder, 'install', '--yes');
    const log = path.join(product.home, 'Library/Logs/command-inbox.log');
    fs.writeFileSync(log, 'a line');
    git(folder, '-c', 'user.name=Dana Reyes', '-c', 'user.email=dana@example.test', 'commit', '--quiet', '--allow-empty', '-m', 'Mine');
    const kept = await product.run(folder, 'remove', '--yes', '--keep-nothing');
    expect(kept).toMatchObject({ code: 0, out: expect.stringContaining(`The code is still in ${folder}, because it holds 1 commit that is on no other computer.`) });
    expect(git(folder, 'status', '--porcelain')).toBe('');
    expect(files(product.home).filter((name) => !name.startsWith('my clone/'))).toEqual([]);
    expect(fs.readdirSync(folder)).not.toEqual(expect.arrayContaining(['data']));
    expect(fs.existsSync(path.join(folder, '.versions'))).toBe(false);

    git(folder, 'reset', '--quiet', '--hard', 'origin/main');
    expect((await product.run(folder, 'remove', '--yes')).out).toContain('Small is removed.');
    expect(fs.readdirSync(product.home).filter((name) => !name.startsWith('.'))).toEqual(['Library']);
  });

  it('ends it in a terminal, and leaves a login service alone that someone made by hand', async (t) => {
    const product = await begin(t, 'Linux');
    const folder = product.get('archive');
    await product.run(folder, 'install', '--yes', '--no-service');
    const byHand = path.join(product.home, '.config/systemd/user/my-own.service');
    fs.mkdirSync(path.dirname(byHand), { recursive: true });
    fs.writeFileSync(byHand, `[Service]\nExecStart=node "${folder}/server/dist/start.js"\n`);
    for (const command of [['remove'], ['move', '../elsewhere']]) {
      expect(await product.run(folder, command[0]!, ...command.slice(1), '--yes')).toEqual({
        code: 1, out: 'The login service my-own starts Small from this folder, and someone made it by hand. Nothing was changed. ' +
          `Remove that service first, then run this again. Its file is\n  ${byHand}\n`,
      });
    }
    fs.rmSync(byHand);
    const terminal = product.open(folder, 'start');
    await terminal.says('version 1 is up');
    expect((await product.run(folder, 'remove', '--yes', '--keep-nothing')).code).toBe(0);
    expect(await terminal.ended).toBe(0);
    expect(fs.existsSync(folder)).toBe(false);
  });
});
