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
    const folder = product.get('git');
    await product.works(folder, 'install', '--yes');
    const settings = read(product.home, SETTINGS);

    const asked = await product.run(folder, 'start-over');
    expect(asked).toMatchObject({ code: 2, out: expect.stringContaining('Nothing was changed. Run it again with --yes to go on.') });
    // A word that is no option could be the name of a copy, and must not empty the inbox.
    expect((await product.run(folder, 'start-over', 'my-copy', '--yes')).code).toBe(2);
    expect((await product.run(folder, 'start-over', '--with', '', '--yes')).code).toBe(2);
    expect(product.used(folder)).toEqual([1]);

    const emptied = await product.works(folder, 'start-over', '--yes');
    expect(emptied).toContain(`Small has an empty inbox now. Open http://127.0.0.1:${product.port} in your browser.`);
    expect(product.used(folder)).toEqual([1]);
    expect(await product.answers()).toBe(true);
    const [old] = copies(folder) as [string];
    expect(emptied).toContain(`To take it back, run: sh scripts/start-over.sh --with ${old}`);

    expect(await product.run(folder, 'start-over', '--with', 'my-copy', '--yes')).toEqual({
      code: 1, out: `There is no inbox in my-copy. Nothing was changed.\nThese copies are in backups/:\n  ${old}\n`,
    });
    expect(await product.works(folder, 'start-over', '--with', old, '--yes')).toContain('Small has the inbox of that copy now.');
    expect(product.used(folder)).toEqual([1, 1]);
    expect(read(product.home, SETTINGS)).toBe(settings);
  });

  it('refuses the inbox of a newer version, which an older one must not open', async (t) => {
    const product = await begin(t, 'Linux');
    const folder = product.get('archive');
    await product.works(folder, 'install', '--yes');
    product.release(2);
    await product.works(folder, 'update', '--yes');
    await product.works(folder, 'update', '--back', '--yes');
    const left = copies(folder).find((name) => name.endsWith('-before-going-back'))!;
    const refused = await product.run(folder, 'start-over', '--with', left, '--yes');
    expect(refused).toMatchObject({ code: 1, out: expect.stringMatching(/is newer than the version here.*Bring this one up to date first: sh scripts\/update\.sh/) });
    expect(copies(folder)).toHaveLength(2);
  });

  it('goes on in the terminal it runs in', async (t) => {
    const product = await begin(t);
    const folder = product.get('git');
    await product.works(folder, 'install', '--yes');
    const terminal = product.open(folder, 'start');
    await terminal.says('version 1 is up');
    await product.works(folder, 'start-over', '--yes');
    expect(terminal.out()).toMatch(/Small was stopped for a moment\. It goes on here by itself\.\nversion 1 is up\n$/);
    expect(product.used(folder)).toEqual([1]);
  });

  it('mends a damaged inbox under a login service that starts the server again and again', async (t) => {
    const product = await begin(t, 'Darwin');
    const folder = product.get('archive');
    await product.works(folder, 'install', '--yes');
    const inbox = path.join(folder, 'data/command-inbox.sqlite');
    for (const end of ['-wal', '-shm']) fs.rmSync(inbox + end, { force: true });
    fs.writeFileSync(inbox, 'not an inbox');
    process.kill(product.running(folder)!.pid, 'SIGKILL');
    await until(async () => !(await product.answers()), () => 'the server did not end');
    // The way back when the copy a person names does not start either.
    fs.cpSync(path.join(folder, 'data'), path.join(product.home, 'broken/data'), { recursive: true });

    // An inbox that this disk could not hold twice.
    fs.truncateSync(inbox, 1e13);
    expect(await product.works(folder, 'start-over', '--yes')).toContain('Small has an empty inbox now. Open');
    expect(product.used(folder)).toEqual([1]);
    const large = copies(folder)[0]!;
    expect(await product.run(folder, 'start-over', '--with', large, '--yes')).toMatchObject({ code: 1, out: expect.stringMatching(/^The disk is almost full: .* Make room, then run this again\.\n$/) });
    fs.rmSync(path.join(folder, 'backups', large), { recursive: true });
    const failed = await product.run(folder, 'start-over', '--with', '../broken', '--yes');
    expect(failed).toMatchObject({ code: 1, out: expect.stringMatching(/That did not work, and your inbox is as it was\.[^]*file is not a database/) });
    expect(failed.out).not.toContain('does not run now');
    expect(product.used(folder)).toEqual([1, 1]);
    expect(await product.answers()).toBe(true);
  });

  it('says where the inbox is when it cannot put it back', async (t) => {
    const product = await begin(t, 'Linux');
    const folder = product.get('archive');
    await product.works(folder, 'install', '--yes');
    fs.mkdirSync(path.join(product.home, 'broken/data'), { recursive: true });
    fs.writeFileSync(path.join(product.home, 'broken/data/command-inbox.sqlite'), 'not an inbox');
    const full = path.join(product.dir, 'bin/cp');
    fs.writeFileSync(full, '#!/bin/sh\ncase "$2" in *-before-starting-over/*) echo "cp: No space left on device" >&2; exit 1 ;; esac\nexec /bin/cp "$@"\n', { mode: 0o755 });
    const failed = await product.run(folder, 'start-over', '--with', '../broken', '--yes');
    const [old] = copies(folder) as [string];
    expect(failed).toMatchObject({ code: 3, out: expect.stringContaining(`your inbox could not be put back. It is in ${path.join(folder, 'backups', old)}.`) });
    expect(failed.out).toContain(`Take it back with: sh scripts/start-over.sh --with ${old}\n`);
    fs.rmSync(full);
    await product.works(folder, 'start-over', '--with', old, '--yes');
    expect(product.used(folder)).toEqual([1]);
  });
});

describe('Moving', () => {
  it('runs from the new folder with the same inbox, and refuses a place that cannot be', async (t) => {
    const product = await begin(t, 'Linux');
    const folder = product.get('git');
    await product.works(folder, 'install', '--yes');
    const other = path.join(product.home, 'other work');
    git(folder, 'worktree', 'add', '--quiet', '-b', 'other', other);
    fs.mkdirSync(path.join(product.home, 'apps'));
    fs.symlinkSync('apps', path.join(product.home, 'linked'));
    const refused = async (to: string) => (await product.run(folder, 'move', to, '--yes')).out;
    expect(await refused('../apps')).toContain(`is there already. Name a folder that is not, such as ${product.home}/apps/my clone. Nothing was changed.`);
    expect(await refused('server/inside')).toContain('is in the folder that moves.');
    expect(await refused('../nowhere/small')).toBe(`There is no folder ${product.home}/nowhere. Make it first, or name another one.\n`);
    expect(await product.run(other, 'move', '../third', '--yes')).toMatchObject({ code: 1, out: expect.stringContaining('is not installed here yet') });

    const to = path.join(product.home, 'apps/my small');
    expect(await product.works(folder, 'move', '../linked/my small', '--yes')).toContain(`Small is in ${to} now and runs at http://127.0.0.1:${product.port}.`);
    expect(fs.existsSync(folder)).toBe(false);
    expect(product.used(to)).toEqual([1, 1]);
    expect(read(product.home, SERVICE)).toContain(`WorkingDirectory=${to}\n`);
    expect(git(other, 'rev-parse', 'HEAD')).toBe(git(to, 'rev-parse', 'HEAD'));
    product.release(2);
    await product.works(to, 'update', '--yes');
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
    await product.works(folder, 'install', '--yes');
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

  it('deletes nothing when something else makes the old folder again', async (t) => {
    const product = await begin(t, 'Linux');
    product.commit({ 'server/src/config.js': `
      import fs from 'node:fs';
      if (import.meta.url.includes('/bad/')) {
        fs.mkdirSync(process.env.HOME + '/my copy/backups/nightly', { recursive: true });
        throw new Error('I do not like it here');
      }
      export const loadConfig = () => ({ host: '127.0.0.1', ...JSON.parse(fs.readFileSync(process.env.HOME + '/${SETTINGS}', 'utf8')) });
    ` }, 'One that only works in some places');
    const folder = product.get('archive');
    await product.works(folder, 'install', '--yes');
    const to = path.join(product.home, 'bad/small');
    fs.mkdirSync(path.dirname(to));
    const moved = await product.run(folder, 'move', to, '--yes');
    expect(moved).toMatchObject({ code: 3, out: expect.stringMatching(/Small is in \S+\/bad\/small\. [^]*To start it, run in that folder: sh scripts\/install\.sh/) });
    expect(product.used(to)).toEqual([1]);
    expect(files(folder)).toEqual([]);
  });

  it('ends it in the terminal it runs in, and says how to go on', async (t) => {
    const product = await begin(t);
    const folder = product.get('archive');
    await product.works(folder, 'install', '--yes');
    const terminal = product.open(folder, 'start');
    await terminal.says('version 1 is up');
    const failed = await product.run(folder, 'move', `../${'long'.repeat(100)}`, '--yes');
    expect(failed).toMatchObject({ code: 3, out: expect.stringMatching(/That did not work\. Small is in .*, as before\.[^]*Small does not run now\. To start it, run in that folder: sh scripts\/start\.sh\n$/) });
    expect(await terminal.ended).toBe(0);

    const again = product.open(folder, 'start');
    await again.says('version 1 is up');
    const to = path.join(product.home, 'new place');
    expect(await product.works(folder, 'move', to, '--yes')).toContain(`  cd "${to}" && sh scripts/start.sh\n`);
    expect(await again.ended).toBe(0);
    await product.open(to, 'start').says('version 1 is up');
    expect(product.used(to)).toEqual([1, 1, 1]);
  });
});

describe('Removing', () => {
  it('leaves nothing but the copy and what is not its own, and that copy can be used again', async (t) => {
    const product = await begin(t, 'Linux');
    const folder = product.get('archive');
    await product.works(folder, 'install', '--yes');
    await product.works(folder, 'start-over', '--yes');
    await product.works(folder, 'start-over', '--with', copies(folder)[0]!, '--yes');
    fs.writeFileSync(path.join(folder, 'README.md'), 'My own words.\n');
    const own = ['my notes.txt', 'scripts/mine/dist/tool.js', 'scripts/mine/package.json', 'server/my plan.txt'];
    for (const name of own) {
      fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
      fs.writeFileSync(path.join(folder, name), 'mine');
    }
    const settings = read(product.home, SETTINGS);
    fs.writeFileSync(path.join(product.home, '.config/command-inbox/linear.env'), 'LINEAR_API_KEY=made-up\n');
    const older = copies(folder);

    expect(await product.run(folder, 'remove')).toMatchObject({ code: 2, out: expect.stringContaining('Nothing was changed. Run it again with --yes to go on.') });
    expect(await product.works(folder, 'remove', '--yes')).toContain(`These files did not come with Small and are still in ${folder}:\n  ${own.join('\n  ')}\n`);
    const copy = fs.readdirSync(product.home).find((name) => name.startsWith('small-copy-'))!;
    expect(files(product.home).filter((name) => !name.startsWith(`${copy}/`))).toEqual(own.map((name) => `my copy/${name}`));
    expect(await product.answers()).toBe(false);
    expect(fs.statSync(path.join(product.home, copy)).mode & 0o777).toBe(0o700);
    expect(read(product.home, copy, 'your-files/README.md')).toBe('My own words.\n');
    expect(fs.readdirSync(path.join(product.home, copy, 'backups')).sort()).toEqual(older);

    fs.rmSync(folder, { recursive: true });
    const again = product.get('archive');
    await product.works(again, 'install', '--yes', '--no-service', '--port', String(product.port));
    fs.rmSync(path.join(product.home, SETTINGS));
    // Half of the settings would keep the other half from ever coming back.
    fs.chmodSync(path.join(product.home, copy, 'settings-command-inbox/workspaces.json'), 0);
    expect((await product.run(again, 'start-over', '--with', path.join(product.home, copy), '--yes')).out).toMatch(/your inbox is as it was\.[^]*workspaces\.json/);
    expect(files(path.join(product.home, '.config')).filter((name) => /command-inbox\//.test(name))).toEqual([]);
    fs.chmodSync(path.join(product.home, copy, 'settings-command-inbox/workspaces.json'), 0o600);
    expect(await product.works(again, 'start-over', '--with', path.join(product.home, copy), '--yes')).toContain('Your settings from that copy are back in');
    expect(read(product.home, SETTINGS)).toBe(settings);
    await product.open(again, 'start').says('version 1 is up');
    expect(product.used(again)).toEqual([1, 1, 1]);
  });

  it('takes a checkout away whole, unless something in it is nowhere else', async (t) => {
    const product = await begin(t, 'Darwin');
    const folder = product.get('git');
    await product.works(folder, 'install', '--yes');
    const log = path.join(product.home, 'Library/Logs/command-inbox.log');
    fs.writeFileSync(log, 'a line');
    // A commit that only a tag still holds.
    git(folder, '-c', 'user.name=Dana Reyes', '-c', 'user.email=dana@example.test', 'commit', '--quiet', '--allow-empty', '-m', 'Mine');
    git(folder, 'tag', 'mine');
    git(folder, 'reset', '--quiet', '--hard', 'origin/main');
    fs.writeFileSync(path.join(folder, 'my notes.txt'), 'mine');
    const removed = await product.works(folder, 'remove', '--yes', '--keep-nothing');
    const why = 'because it holds 1 file that is changed or new and 1 commit that is on no other computer.';
    for (const line of [`  your inbox and what was built in ${folder}\n`, `The code in that folder stays, ${why}\n`, `The code is still in ${folder}, ${why}\n`,
      'It keeps no copy of your inbox and your settings. What it deletes is gone for good.\n']) expect(removed).toContain(line);
    fs.rmSync(path.join(folder, 'my notes.txt'));
    expect(git(folder, 'status', '--porcelain')).toBe('');
    expect(files(product.home).filter((name) => !name.startsWith('my clone/'))).toEqual([]);
    expect(fs.readdirSync(folder)).not.toEqual(expect.arrayContaining(['data']));
    expect(fs.existsSync(path.join(folder, '.versions'))).toBe(false);

    git(folder, 'tag', '--delete', 'mine');
    expect(await product.works(folder, 'remove', '--yes')).toContain('Small is removed.');
    expect(fs.readdirSync(product.home).filter((name) => !name.startsWith('.'))).toEqual(['Library']);
  });

  it('keeps an inbox that is only in backups, and settings that another copy uses', async (t) => {
    const product = await begin(t, 'Linux');
    const folder = product.get('archive');
    await product.works(folder, 'install', '--yes');
    await product.works(folder, 'keep-running', 'uninstall');
    await product.works(folder, 'start-over', '--yes');
    const [old] = copies(folder) as [string];
    // Another copy, under a login service with a name of its own.
    const other = product.get('git');
    await product.works(other, 'install', '--yes', '--no-service');
    await product.works(other, 'keep-running', 'install', '--name', 'my-second');
    await until(() => product.answers(), () => 'the other copy did not start');

    const removed = await product.works(folder, 'remove', '--yes');
    expect(removed).toContain(`Your settings stay, because Small in ${other} uses them.`);
    const kept = /sh scripts\/start-over\.sh --with "(.*)"/.exec(removed)![1]!;
    expect(kept.endsWith(`/backups/${old}`)).toBe(true);
    expect(fs.existsSync(folder)).toBe(false);
    expect(fs.existsSync(path.join(product.home, SETTINGS))).toBe(true);
    expect(await product.answers()).toBe(true);
    // That copy holds no settings, so nothing is said about them.
    expect(await product.works(other, 'start-over', '--with', kept, '--yes')).not.toContain('Those of the copy');

    await product.works(other, 'keep-running', 'install');
    expect(await product.run(other, 'move', '../elsewhere', '--yes')).toMatchObject({ code: 1, out: expect.stringContaining('Remove one first: sh scripts/keep-running.sh uninstall --name ') });
  });

  it('ends it in a terminal, and leaves a login service alone that someone made by hand', async (t) => {
    const product = await begin(t, 'Linux');
    const folder = product.get('archive');
    await product.works(folder, 'install', '--yes', '--no-service');
    const byHand = path.join(product.home, '.config/systemd/user/my-own.service');
    fs.mkdirSync(path.dirname(byHand), { recursive: true });
    fs.writeFileSync(byHand, `[Service]\nExecStart=node "${folder}/server/dist/start.js"\n`);
    for (const command of [['remove'], ['move', '../elsewhere']]) {
      expect(await product.run(folder, command[0]!, ...command.slice(1), '--yes')).toEqual({
        code: 1, out: 'The login service my-own starts Small from this folder, and someone made it by hand. Nothing was changed. ' +
          `Remove that service first, then run this again. Its file is\n  ${byHand}\n`,
      });
    }
    const other = product.get('git');
    fs.writeFileSync(byHand, `[Service]\nExecStart=/usr/bin/node ${other}/server/dist/start.js\n`);
    const terminal = product.open(folder, 'start');
    await terminal.says('version 1 is up');
    expect(await product.works(folder, 'remove', '--yes', '--keep-nothing')).toContain(`Your settings stay, because Small in ${other} uses them.`);
    expect(await terminal.ended).toBe(0);
    expect(fs.existsSync(folder)).toBe(false);
    expect(fs.existsSync(path.join(product.home, SETTINGS))).toBe(true);
  });

  it('changes nothing when it may not delete a folder, and goes on where something stopped it', async (t) => {
    const product = await begin(t);
    const folder = product.get('archive');
    await product.works(folder, 'install', '--yes');
    const web = path.join(folder, 'web/src');
    fs.chmodSync(web, 0o555);
    expect(await product.run(folder, 'remove', '--yes')).toMatchObject({ code: 1, out: expect.stringContaining(`You cannot write to ${web}.`) });
    expect(fs.existsSync(path.join(product.home, SETTINGS))).toBe(true);
    fs.chmodSync(web, 0o755);

    const cp = path.join(product.dir, 'bin/cp');
    fs.writeFileSync(cp, `#!/bin/sh\nchmod 555 "${web}"\nexec /bin/cp "$@"\n`, { mode: 0o755 });
    const stopped = await product.run(folder, 'remove', '--yes');
    expect(stopped).toMatchObject({ code: 1, out: expect.stringMatching(/Small is not removed whole:\n.*web\/src[^]*\nWhat is yours is in .*\/small-copy-\S+\nRun it again when that is mended\.\n$/) });
    fs.rmSync(cp);
    fs.chmodSync(web, 0o755);
    // Without the internet too.
    Object.assign(product.terminal, { HTTP_PROXY: 'http://127.0.0.1:1', http_proxy: 'http://127.0.0.1:1' });
    expect(await product.works(folder, 'remove', '--yes')).toContain('Small is removed.');
    expect(fs.existsSync(folder)).toBe(false);
  });
});
