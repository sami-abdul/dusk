import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it as test, type TestContext } from 'vitest';
import { BRAND } from '@dusk/shared/brand';
import { clientName } from '../this-computer.js';
import { line, SmallProduct, until } from './fixtures/small-product.js';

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
    expect(asked).toMatchObject({ code: 2, out: expect.stringContaining(`Nothing was changed. To go on without this question, run:\n  ${line(folder, 'start-over.sh --yes')}\n`) });
    // A word that is no option could be the name of a copy, and must not empty the inbox.
    expect((await product.run(folder, 'start-over', 'my-copy', '--yes')).code).toBe(2);
    expect((await product.run(folder, 'start-over', '--with', '', '--yes')).code).toBe(2);
    expect(product.used(folder)).toEqual([1]);

    const emptied = await product.works(folder, 'start-over', '--yes');
    expect(emptied).toContain(`Small has an empty inbox now. Open http://127.0.0.1:${product.port} in your browser, or reload its page there.`);
    expect(product.used(folder)).toEqual([1]);
    expect(await product.answers()).toBe(true);
    const [old] = copies(folder) as [string];
    expect(emptied).toContain(`To take it back, run: ${line(folder, `start-over.sh --with ${old}`)}\n`);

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
    expect(refused).toMatchObject({ code: 1, out: expect.stringMatching(/is newer than the version here.*Bring this one up to date first: sh ".*\/scripts\/update\.sh"\n$/) });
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
    const full = await product.run(folder, 'start-over', '--with', large, '--yes');
    expect(full).toMatchObject({ code: 1, out: expect.stringMatching(/^The disk is almost full: /) });
    expect(full.out.endsWith(` Make room, then run this again:\n  ${line(folder, `start-over.sh --with ${large} --yes`)}\n`)).toBe(true);
    fs.rmSync(path.join(folder, 'backups', large), { recursive: true });
    const failed = await product.run(folder, 'start-over', '--with', '../broken', '--yes');
    expect(failed).toMatchObject({ code: 1, out: expect.stringMatching(/That did not work, and your inbox is as it was\.[^]*file is not a database/) });
    expect(failed.out).not.toContain('does not run now');
    expect(product.used(folder)).toEqual([1, 1]);
    expect(copies(folder)).toEqual([]);
    expect(fs.readdirSync(folder).filter((name) => name.startsWith('data'))).toEqual(['data']);
    expect(await product.answers()).toBe(true);
  });

  it('says where the inbox is when it cannot put it back', async (t) => {
    const product = await begin(t, 'Linux');
    const folder = product.get('archive');
    await product.works(folder, 'install', '--yes');
    fs.mkdirSync(path.join(product.home, 'broken/data'), { recursive: true });
    fs.writeFileSync(path.join(product.home, 'broken/data/command-inbox.sqlite'), 'not an inbox');
    const systemctl = path.join(product.dir, 'bin/systemctl');
    const works = read(systemctl);
    fs.writeFileSync(systemctl, works.replace('exec', 'case "$2$(ls "$HOME")" in stop*once*) echo "Connection timed out" >&2; exit 1 ;; stop*) : >"$HOME/once" ;; esac\nexec'));
    const failed = await product.run(folder, 'start-over', '--with', '../broken', '--yes');
    const [old] = copies(folder) as [string];
    expect(failed).toMatchObject({ code: 3, out: expect.stringContaining(`your inbox could not be put back. It is in ${path.join(folder, 'backups', old)}.`) });
    expect(failed.out).toContain(`Take it back with: ${line(folder, `start-over.sh --with ${old}`)}\n`);
    fs.writeFileSync(systemctl, works);
    await product.works(folder, 'start-over', '--with', old, '--yes');
    expect(product.used(folder)).toEqual([1, 1]);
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
    expect(await product.run(other, 'move', '../third', '--yes')).toEqual({
      code: 1, out: `${other} is a second work folder of another git checkout. Git moves it:\n  git -C "${other}" worktree move "${other}" ~/third\n`,
    });
    const unpacked = product.get('archive');
    expect(await product.run(unpacked, 'move', '../third', '--yes')).toEqual({
      code: 1, out: `Small is not installed here yet. Move the folder and install it there:\n  mv "${unpacked}" ~/third && sh ~/third/scripts/install.sh\n`,
    });
    // While another copy has the port, the login service could not start again, neither there nor here.
    const copy = path.join(product.home, 'copy');
    for (const part of ['server/dist', 'data']) fs.mkdirSync(path.join(copy, part), { recursive: true });
    const running = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', path.join(copy, 'server/dist/start.js')]);
    t.onTestFinished(() => void running.kill());
    fs.writeFileSync(path.join(copy, 'data/running.json'), JSON.stringify({ pid: running.pid, url: `http://127.0.0.1:${product.port}` }));
    expect(await refused('../moved')).toBe(`Small already runs from ${copy}, at port ${product.port}, so this copy could not start from its new folder. ` +
      'Nothing was changed.\nTo move this one, first stop the other one, with Ctrl+C in its terminal or in the program that started it.\n');
    running.kill();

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
    expect(moved).toMatchObject({ code: 3, out: expect.stringMatching(/Small is in \S+\/bad\/small\. [^]*Small does not run now\. Start it with: sh ~\/bad\/small\/scripts\/install\.sh\n$/) });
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
    expect(failed).toMatchObject({ code: 3, out: expect.stringMatching(/That did not work\. Small is in .*, as before\.[^]*\nSmall does not run now\. Start it with: .+\n$/) });
    expect(failed.out).toContain(` Start it with: ${line(folder, 'start.sh')}\n`);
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
  function withInterface(product: SmallProduct, data = path.join(product.home, '.t3', 'userdata')) {
    const inside = path.join(product.home, '.small-inside-t3');
    const ready = path.join(inside, 'interface');
    fs.mkdirSync(ready, { recursive: true });
    fs.writeFileSync(path.join(inside, '.made-by-inside-t3'), '');
    fs.writeFileSync(path.join(inside, 'made.json'), JSON.stringify({ files: ['index.html'] }));
    fs.writeFileSync(path.join(ready, 'index.html'), 'the interface');
    fs.mkdirSync(data, { recursive: true });
    const settings = path.join(data, 'desktop-settings.json');
    fs.writeFileSync(settings, '{}');
    return { inside, ready, settings };
  }

  it('names the size before asking and takes away the unused interface only after yes', async (t) => {
    const product = await begin(t);
    const folder = product.get('archive');
    const { inside, settings } = withInterface(product);
    const preview = await product.run(folder, 'remove');
    expect(preview.code).toBe(2);
    expect(preview.out).toMatch(/It deletes[^]*  ~\/\.small-inside-t3, 1 MB\n[^]*Nothing was changed/);
    expect(files(inside)).toEqual(['.made-by-inside-t3', 'interface/index.html', 'made.json']);
    const said = await product.works(folder, 'remove', '--yes');
    expect(said).not.toContain('Restore Bundled Frontend');
    expect(fs.existsSync(inside)).toBe(false);
    expect(read(settings)).toBe('{}');
  });

  it('checks again when T3 chooses the interface during the backup', async (t) => {
    const product = await begin(t);
    const { inside, ready, settings } = withInterface(product);
    fs.writeFileSync(path.join(product.home, 'choice'), JSON.stringify({ customFrontend: { directory: fs.realpathSync(ready) } }));
    fs.writeFileSync(path.join(product.dir, 'bin/cp'), `#!/bin/sh
/bin/cp "$HOME/choice" "$HOME/.t3/userdata/desktop-settings.json"
exec /bin/cp "$@"
`, { mode: 0o755 });
    const said = await product.works(product.get('archive'), 'remove', '--yes');
    expect(said).toContain('~/.small-inside-t3, 1 MB');
    expect(said).toContain('Restore Bundled Frontend');
    expect(read(settings)).toBe(read(product.home, 'choice'));
    expect(files(inside)).toEqual(['.made-by-inside-t3', 'interface/index.html', 'made.json']);
  });

  it('takes only the files in the receipt and leaves a personal file in the folder', async (t) => {
    const product = await begin(t);
    const { inside } = withInterface(product);
    fs.writeFileSync(path.join(inside, 'note'), 'mine');
    const said = await product.works(product.get('archive'), 'remove', '--yes', '--keep-nothing');
    expect(said).toContain('~/.small-inside-t3 has other files in it, and those stay.');
    expect(files(inside)).toEqual(['note']);
    expect(read(inside, 'note')).toBe('mine');
  });

  it('names a personal file inside the build and never tells the person to delete it', async (t) => {
    const product = await begin(t);
    const { ready } = withInterface(product);
    const folder = product.get('archive');
    fs.writeFileSync(path.join(ready, 'note.txt'), 'mine');
    const said = await product.works(folder, 'remove', '--yes', '--keep-nothing');
    expect(said).toContain('~/.small-inside-t3 stays because ~/.small-inside-t3/interface/note.txt did not come with Small.');
    expect(said).not.toMatch(/Delete it yourself|then delete|--folder|Nothing was changed/);
    expect(read(ready, 'note.txt')).toBe('mine');
    expect(read(ready, 'index.html')).toBe('the interface');
    expect(fs.existsSync(folder)).toBe(false);
  });

  it('checks the usual T3 even when a second profile uses its own interface', async (t) => {
    const product = await begin(t);
    const { inside, ready, settings } = withInterface(product);
    product.terminal.T3CODE_HOME = '~/second';
    const second = path.join(product.home, 'second', 'userdata');
    fs.mkdirSync(second, { recursive: true });
    fs.writeFileSync(path.join(second, 'desktop-settings.json'), '{}');
    fs.writeFileSync(settings, JSON.stringify({ customFrontend: { directory: fs.realpathSync(ready) } }));
    const remove = () => product.works(product.get('archive'), 'remove', '--yes', '--keep-nothing');
    expect(await remove()).toContain('Restore Bundled Frontend');
    expect(read(ready, 'index.html')).toBe('the interface');
    fs.chmodSync(settings, 0);
    try {
      expect(await remove()).toContain('Restore Bundled Frontend');
      expect(fs.existsSync(inside)).toBe(true);
    } finally {
      fs.chmodSync(settings, 0o600);
    }
    fs.unlinkSync(settings);
    expect(await remove()).not.toContain('Restore Bundled Frontend');
    expect(fs.existsSync(inside)).toBe(false);
  });

  it('keeps a different build in the same folder, including through a link, but a server needs no files', async (t) => {
    const product = await begin(t);
    const { inside, settings } = withInterface(product);
    const next = path.join(inside, 'interface.new');
    fs.mkdirSync(next);
    const alias = path.join(product.home, 'alias');
    fs.symlinkSync(next, alias);
    const remove = () => product.works(product.get('archive'), 'remove', '--yes', '--keep-nothing');
    for (const directory of [next, alias]) {
      fs.writeFileSync(settings, JSON.stringify({ customFrontend: { directory } }));
      expect(await remove()).toContain('Restore Bundled Frontend');
      expect(fs.existsSync(next)).toBe(true);
    }
    fs.writeFileSync(settings, JSON.stringify({ customFrontend: { server: 'https://studio.example.test', publicKey: 'example' } }));
    expect(await remove()).toContain('~/.small-inside-t3, 1 MB');
    expect(fs.existsSync(inside)).toBe(false);
  });

  it('checks both the saved T3 folder and the terminal overrides before removing settings', async (t) => {
    const product = await begin(t);
    const { inside, ready, settings } = withInterface(product, path.join(product.home, 'T3 data'));
    const chosen = JSON.stringify({ customFrontend: { directory: fs.realpathSync(ready) } });
    fs.writeFileSync(settings, chosen);
    const config = path.join(product.home, SETTINGS);
    fs.mkdirSync(path.dirname(config), { recursive: true });
    fs.writeFileSync(config, JSON.stringify({ t3DataDir: '~/T3 data' }));
    product.terminal.T3CODE_HOME = '~/other';
    const elsewhere = path.join(product.home, 'other', 'userdata');
    product.terminal.T3_DATA_DIR = elsewhere;
    fs.mkdirSync(elsewhere, { recursive: true });
    fs.writeFileSync(path.join(elsewhere, 'desktop-settings.json'), JSON.stringify({ customFrontend: { directory: elsewhere } }));
    const remove = () => product.works(product.get('archive'), 'remove', '--yes', '--keep-nothing');
    const kept = await remove();
    expect(kept).toContain('choose View > Restore Bundled Frontend, then delete ~/.small-inside-t3');
    expect(kept).not.toContain('~/.small-inside-t3,');
    expect(read(ready, 'index.html')).toBe('the interface');
    expect(read(settings)).toBe(chosen);
    expect(fs.existsSync(config)).toBe(false);

    product.terminal.T3_DATA_DIR = '~/T3 data';
    expect(await remove()).toContain('Restore Bundled Frontend');
    expect(fs.existsSync(inside)).toBe(true);
    delete product.terminal.T3_DATA_DIR;
    expect(await remove()).not.toContain('Restore Bundled Frontend');
    expect(fs.existsSync(inside)).toBe(false);
  });

  it('removes the unused build when T3 has never written desktop settings', async (t) => {
    const product = await begin(t);
    const { inside, settings } = withInterface(product);
    fs.unlinkSync(settings);
    const marker = path.join(path.dirname(settings), 'environment-id');
    fs.writeFileSync(marker, 'studio');
    const said = await product.works(product.get('archive'), 'remove', '--yes', '--keep-nothing');
    expect(said).toContain('~/.small-inside-t3, 1 MB');
    expect(fs.existsSync(inside)).toBe(false);
    expect(fs.existsSync(settings)).toBe(false);
    expect(read(marker)).toBe('studio');
  });

  it('keeps the build when a named folder has neither settings nor a T3 marker', async (t) => {
    const product = await begin(t);
    const { ready } = withInterface(product);
    const named = path.join(product.home, 'other');
    fs.mkdirSync(named);
    product.terminal.T3_DATA_DIR = named;
    const said = await product.works(product.get('archive'), 'remove', '--yes', '--keep-nothing');
    expect(said).toContain('Restore Bundled Frontend');
    expect(read(ready, 'index.html')).toBe('the interface');
    expect(files(named)).toEqual([]);
  });

  it('keeps the folder when T3 gives no usable answer', async (t) => {
    const product = await begin(t);
    const { ready, settings } = withInterface(product);
    fs.writeFileSync(path.join(path.dirname(settings), 'environment-id'), 'studio');
    for (const text of ['{', '{"customFrontend":{}}']) {
      fs.writeFileSync(settings, text);
      const said = await product.works(product.get('archive'), 'remove', '--yes', '--keep-nothing');
      expect(said).toContain('Restore Bundled Frontend');
      expect(read(ready, 'index.html')).toBe('the interface');
      expect(read(settings)).toBe(text);
    }
  });

  it('ignores a link and an unmarked folder even when T3 uses neither', async (t) => {
    const product = await begin(t);
    const { inside } = withInterface(product);
    const custom = path.join(product.home, 'custom');
    fs.renameSync(inside, custom);
    fs.symlinkSync(custom, inside);
    const remove = () => product.works(product.get('archive'), 'remove', '--yes', '--keep-nothing');
    expect(await remove()).not.toContain('.small-inside-t3');
    expect(fs.lstatSync(inside).isSymbolicLink()).toBe(true);
    fs.unlinkSync(inside);
    fs.mkdirSync(inside);
    fs.writeFileSync(path.join(inside, 'last-build.log'), 'mine');
    expect(await remove()).not.toContain('.small-inside-t3');
    expect(read(inside, 'last-build.log')).toBe('mine');
    expect(read(custom, 'interface/index.html')).toBe('the interface');
  });

  it('leaves a build in progress alone and names the folder', async (t) => {
    const product = await begin(t);
    const { inside, ready } = withInterface(product);
    const lock = new DatabaseSync(path.join(inside, '.running'));
    try {
      lock.exec('BEGIN EXCLUSIVE');
      const before = files(inside);
      const said = await product.works(product.get('archive'), 'remove', '--yes', '--keep-nothing');
      expect(said).toContain('~/.small-inside-t3');
      expect(said).not.toContain('~/.small-inside-t3,');
      expect(files(inside)).toEqual(before);
      expect(read(ready, 'index.html')).toBe('the interface');
    } finally {
      lock.close();
    }
  });

  it('names a failed deletion in the interface and still removes the rest of the app', async (t) => {
    const product = await begin(t);
    const folder = product.get('archive');
    const { inside, ready } = withInterface(product);
    fs.chmodSync(ready, 0o555);
    try {
      const result = await product.run(folder, 'remove', '--yes', '--keep-nothing');
      expect(result.code).toBe(1);
      expect(result.out).toContain(`Small is removed, but this could not be deleted:\n  ${inside}\nThe system says:`);
      expect(fs.existsSync(folder)).toBe(false);
      expect(read(ready, 'index.html')).toBe('the interface');
    } finally {
      fs.chmodSync(ready, 0o755);
    }
  });

  it('leaves the interface in T3 alone and names only its own folder', async (t) => {
    const product = await begin(t, 'Linux');
    const inside = path.join(product.home, '.small-inside-t3');
    const remove = () => product.works(product.get('archive'), 'remove', '--yes', '--keep-nothing');
    expect(await remove()).not.toContain('Restore Bundled Frontend');
    fs.mkdirSync(inside);
    fs.writeFileSync(path.join(inside, 'index.html'), 'in use');
    expect(await remove()).not.toContain('Restore Bundled Frontend');
    fs.writeFileSync(path.join(inside, '.made-by-inside-t3'), '');
    const said = await remove();
    expect(said).toContain('  In T3 Code on this computer: choose View > Restore Bundled Frontend, then delete ~/.small-inside-t3\n');
    expect(read(inside, 'index.html')).toBe('in use');
    expect(files(inside)).toEqual(['.made-by-inside-t3', 'index.html']);
  });

  it('warns before keeping sign-ins even with settings alone', async (t) => {
    const product = await begin(t, 'Linux');
    const folder = product.get('archive');
    const settings = path.join(product.home, '.config/command-inbox');
    fs.mkdirSync(settings, { recursive: true });
    fs.writeFileSync(path.join(settings, 'linear.env'), 'LINEAR_API_KEY=made-up\n');
    const preview = await product.run(folder, 'remove');
    expect(preview.out).toContain('First it copies your settings and the sign-ins of your connected tools to');
    expect(preview.out).not.toContain('your inbox');
  });

  it('leaves nothing but the copy and what is not its own, and that copy can be used again', async (t) => {
    const product = await begin(t, 'Linux');
    const folder = product.get('archive');
    await product.works(folder, 'install', '--yes');
    await product.works(folder, 'start-over', '--yes');
    await product.works(folder, 'start-over', '--with', copies(folder)[0]!, '--yes');
    fs.writeFileSync(path.join(folder, 'README.md'), 'My own words.\n');
    const own = ['dist/mine.js', 'my notes.txt', 'scripts/mine/dist/tool.js', 'scripts/mine/package.json', 'server/my plan.txt'];
    for (const name of own) {
      fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
      fs.writeFileSync(path.join(folder, name), 'mine');
    }
    const settings = read(product.home, SETTINGS);
    fs.writeFileSync(path.join(product.home, '.config/command-inbox/linear.env'), 'LINEAR_API_KEY=made-up\n');
    const older = copies(folder);
    const store = path.join(product.dir, 'elsewhere', 'v10');
    fs.mkdirSync(store, { recursive: true });
    fs.writeFileSync(path.join(folder, '.versions/current/node_modules/.modules.yaml'), JSON.stringify({ storeDir: store }, null, 2));

    const preview = await product.run(folder, 'remove');
    expect(preview.out).toMatch(/First it copies your inbox, your settings, the sign-ins of your connected tools[^]*small-copy-[^]*Nothing was changed/);
    expect(preview).toMatchObject({ code: 2, out: expect.stringContaining(`Nothing was changed. To go on without this question, run:\n  ${line(folder, 'remove.sh --yes')}\n`) });
    // Two folders of other programs in which it looks, and that another user owns.
    const closed = ['.npm/_npx', '.cache/huggingface/hub'].map((name) => path.join(product.home, name));
    for (const at of closed) fs.mkdirSync(at, { recursive: true });
    for (const at of closed) fs.chmodSync(at, 0);
    const { code, out: said } = await product.run(folder, 'remove', '--yes');
    for (const at of closed) fs.chmodSync(at, 0o700);
    expect(code, said).toBe(0);
    expect(said).toContain('Close the pages of Small that are still open in your browser.');
    expect(said).toContain(`These files did not come with Small and are still in ${folder}:\n  dist\n  ${own.slice(1).join('\n  ')}\n`);
    // This person has a pnpm of their own, so most of what is in there can be theirs.
    expect(said).toContain(`\n  The folders with the packages it fetched: ${store}\n    Small cannot tell whether other projects here use them too.\n`);
    // T3 lists the server under the name it gives itself, which is this one.
    expect(said).toContain(`every entry that says ${clientName().replace(BRAND.name, 'Small')} under Settings, Sharing & access\n` +
      '    An older one can say another name this computer had, or only Small, Inbox or t3 pair.\n');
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

  it('takes along what its builds fetched, also the pnpm of a person who has none', async (t) => {
    const product = await begin(t, 'Linux');
    product.hasOldPnpm();
    const first = product.get('archive');
    expect(await product.works(first, 'install', '--yes')).toContain('\nOutside this folder it adds one file, which starts it at login.\n');
    const folder = path.join(product.home, 'my inbox');
    await product.works(first, 'move', folder, '--yes');
    // The versions still name the packages of the old folder, where another copy can be by now.
    fs.mkdirSync(path.join(first, '.versions/packages/pnpm/v10'), { recursive: true });
    product.release(2);
    await product.works(folder, 'update', '--yes');
    expect(read(folder, '.versions/packages/pnpm/v10/files')).toBe('installed\ninstalled\n');
    expect(files(first)).toEqual([]);
    expect(await product.works(folder, 'remove', '--yes', '--keep-nothing')).not.toContain('packages it fetched');
    expect(files(product.home)).toEqual([]);
  });

  it('goes on where a version from before put its packages, and names those folders when it is removed', async (t) => {
    const product = await begin(t, 'Linux');
    product.hasOldPnpm();
    const folder = product.get('archive');
    await product.works(folder, 'install', '--yes', '--no-service');
    // Not where pnpm would put them by itself now.
    const store = path.join(product.home, 'my packages/v10');
    fs.mkdirSync(store, { recursive: true });
    fs.writeFileSync(path.join(store, 'big'), Buffer.alloc(1_500_000));
    fs.writeFileSync(path.join(folder, '.versions/current/node_modules/.modules.yaml'), JSON.stringify({ storeDir: store }, null, 2));
    fs.cpSync(path.join(folder, '.versions/packages/npm'), path.join(product.home, '.npm'), { recursive: true });
    fs.mkdirSync(path.join(product.home, '.npm/_npx/of-something-else'));
    const model = path.join(product.home, '.cache/huggingface/hub/models--one--faster-whisper-base');
    fs.mkdirSync(path.join(model, 'nobody may read this'), { recursive: true });
    fs.chmodSync(path.join(model, 'nobody may read this'), 0);
    t.onTestFinished(() => fs.chmodSync(path.join(model, 'nobody may read this'), 0o700));

    expect((await product.run(folder, 'install')).out).toContain('\nOutside this folder it adds one file, which starts it at login, and keeps the packages it fetches.\n');
    product.release(2);
    await product.works(folder, 'update', '--yes');
    expect(read(store, 'files')).toBe('installed\n');
    const said = await product.works(folder, 'remove', '--yes', '--keep-nothing');
    expect(said).toContain(`\n  The folders with the packages it fetched, 2 MB: "${store}" and ~/.npm/_npx/a1a38f5f0f780954\n` +
      '    Small cannot tell whether other projects here use them too.\n');
    expect(said).toContain(`\n  The speech model of dictation: ${model}\n`);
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
    git(folder, 'update-index', '--skip-worktree', 'README.md');
    fs.writeFileSync(path.join(folder, 'README.md'), 'My own words.\n');
    expect(git(folder, 'status', '--porcelain')).toBe('?? "my notes.txt"');
    const removed = await product.works(folder, 'remove', '--yes', '--keep-nothing');
    const why = 'because it holds 2 files that are changed or new and 1 commit that is on no other computer.';
    for (const line of [`  your inbox and what was built in ${folder}\n`, `The code in that folder stays, ${why}\n`, `The code is still in ${folder}, ${why}\n`,
      'It keeps no copy of your inbox and your settings. What it deletes is gone for good.\n']) expect(removed).toContain(line);
    expect(read(folder, 'README.md')).toBe('My own words.\n');
    fs.rmSync(path.join(folder, 'my notes.txt'));
    git(folder, 'update-index', '--no-skip-worktree', 'README.md');
    git(folder, 'checkout', '--quiet', 'README.md');
    expect(git(folder, 'status', '--porcelain')).toBe('');
    expect(files(product.home).filter((name) => !name.startsWith('my clone/'))).toEqual([]);
    expect(fs.readdirSync(folder)).not.toEqual(expect.arrayContaining(['data']));
    expect(fs.existsSync(path.join(folder, '.versions'))).toBe(false);

    git(folder, 'tag', '--delete', 'mine');
    expect(await product.works(folder, 'remove', '--yes')).toContain('Small is removed.');
    expect(fs.readdirSync(product.home).filter((name) => !name.startsWith('.'))).toEqual(['Library']);
  });

  it('leaves the git repository alone that a person made in an unpacked copy, which is updated like any other', async (t) => {
    const product = await begin(t);
    const folder = product.get('archive');
    const mine = (...args: string[]) => git(folder, '-c', 'user.name=Dana Reyes', '-c', 'user.email=dana@example.test', ...args);
    mine('init', '--quiet');
    mine('add', '--all');
    mine('commit', '--quiet', '-m', 'As it came');
    const commit = mine('rev-parse', 'HEAD');
    await product.works(folder, 'install', '--yes');
    product.release(2);
    await product.works(folder, 'update', '--yes');
    expect(read(folder, 'README.md')).toBe('Version 2.\n');
    expect(await product.works(folder, 'remove', '--yes', '--keep-nothing')).toContain(`These files did not come with Small and are still in ${folder}:\n  .git\n`);
    expect(fs.readdirSync(folder)).toEqual(['.git']);
    expect(mine('rev-parse', 'HEAD')).toBe(commit);
  });

  it('takes the empty folders along that the update command of an older version left', async (t) => {
    const product = await begin(t);
    const folder = product.get('archive');
    await product.works(folder, 'install', '--yes');
    for (const name of ['.claude/skills/old', '.github/old', 'openspec/changes/old/specs', 'scripts/old']) fs.mkdirSync(path.join(folder, name), { recursive: true });
    expect(await product.works(folder, 'remove', '--yes', '--keep-nothing')).not.toContain('did not come with Small');
    expect(fs.existsSync(folder)).toBe(false);
  });

  it('keeps an inbox that is only in backups, and settings that another copy uses', async (t) => {
    const product = await begin(t, 'Linux');
    const folder = product.get('archive');
    await product.works(folder, 'install', '--yes');
    await product.works(folder, 'keep-running', 'stop');
    expect(await product.works(folder, 'start-over', '--yes')).toContain(
      `Start it with: ${line(folder, 'start.sh')}\nTo start it whenever you log in, run: ${line(folder, 'keep-running.sh start')}\n`);
    const [old] = copies(folder) as [string];
    // Another copy, under a login service with a name of its own.
    const other = product.get('git');
    await product.works(other, 'install', '--yes', '--no-service');
    await product.works(other, 'keep-running', 'install', '--name', 'my-second');
    await until(() => product.answers(), () => 'the other copy did not start');

    const { ready } = withInterface(product);
    const removed = await product.works(folder, 'remove', '--yes');
    expect(removed).toContain(`Your settings stay, because Small in ${other} uses them.`);
    expect(removed).toContain(`~/.small-inside-t3 stays for Small in ${other}.`);
    expect(read(ready, 'index.html')).toBe('the interface');
    const [, back, kept] = /in the same folder and run: (sh .* --with (.*))\n/.exec(removed)!.map((words) => words.replace('~', product.home));
    expect(back).toBe(`${line(folder, 'start-over.sh --with')} ${kept}`);
    expect(kept!.endsWith(`/backups/${old}`)).toBe(true);
    expect(fs.existsSync(folder)).toBe(false);
    expect(fs.existsSync(path.join(product.home, SETTINGS))).toBe(true);
    expect(await product.answers()).toBe(true);
    // That copy holds no settings, so nothing is said about them.
    expect(await product.works(other, 'start-over', '--with', kept, '--yes')).not.toContain('Those of the copy');

    await product.works(other, 'keep-running', 'install');
    expect(await product.run(other, 'move', '../elsewhere', '--yes')).toMatchObject({ code: 1, out: expect.stringContaining(`Remove one first: ${line(other, 'keep-running.sh uninstall --name ')}`) });
  });

  it('ends it in a terminal, and leaves a login service alone that someone made by hand', async (t) => {
    const product = await begin(t, 'Linux');
    const folder = product.get('archive');
    await product.works(folder, 'install', '--yes', '--no-service');
    const byHand = path.join(product.home, '.config/systemd/user/my-own.service');
    fs.mkdirSync(path.dirname(byHand), { recursive: true });
    fs.writeFileSync(byHand, `[Service]\nExecStart=node "${folder}/server/dist/start.js"\n`);
    // A path that starts from this folder is written whole, because a new terminal is in another one.
    for (const [words, again] of [[['remove'], 'remove.sh --yes'], [['move', '../elsewhere'], 'move.sh ~/elsewhere --yes']] as const) {
      expect(await product.run(folder, words[0], ...words.slice(1), '--yes')).toEqual({
        code: 1, out: 'The login service my-own starts Small from this folder, and someone made it by hand. Nothing was changed. ' +
          `Its file is\n  ${byHand}\nRemove that service, then run this again:\n  ${line(folder, again)}\n`,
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

  it('goes on when it may not delete something, names it, and keeps settings that are links', async (t) => {
    const product = await begin(t);
    const folder = product.get('archive');
    await product.works(folder, 'install', '--yes');
    // The settings are in a folder of the person, and one of them is a link too.
    const [linked, theirs] = [path.join(product.home, '.config/command-inbox'), path.join(product.home, 'my settings')];
    fs.renameSync(linked, theirs);
    fs.symlinkSync('../my settings', linked);
    fs.writeFileSync(path.join(product.home, 'my keys'), 'LINEAR_API_KEY=made-up\n');
    fs.symlinkSync('../my keys', path.join(theirs, 'linear.env'));
    const settings = read(product.home, SETTINGS);
    const web = path.join(folder, 'web/src');
    fs.chmodSync(web, 0o555);

    const removed = await product.run(folder, 'remove', '--yes');
    fs.chmodSync(web, 0o755);
    expect(removed).toMatchObject({ code: 1, out: expect.stringContaining(`Small is removed, but this could not be deleted:\n  ${web}/index.html\nThe system says: EACCES`) });
    expect(removed.out).not.toContain('These files did not come with');
    const copy = fs.readdirSync(product.home).find((name) => name.startsWith('small-copy-'))!;
    expect(files(product.home).filter((name) => !name.startsWith(copy))).toEqual(['my copy/web/src/index.html', 'my keys']);
    expect(read(product.home, copy, 'settings-command-inbox/workspaces.json')).toBe(settings);
    expect(fs.lstatSync(path.join(product.home, copy, 'settings-command-inbox/linear.env')).isFile()).toBe(true);
    expect(read(product.home, copy, 'settings-command-inbox/linear.env')).toContain('made-up');
  });
});

describe('The address for other devices', () => {
  it('goes into the settings, and the server starts again with it', async (t) => {
    const product = await begin(t, 'Linux');
    const folder = product.get('archive');
    await product.works(folder, 'install', '--yes');
    const settings = () => JSON.parse(read(product.home, SETTINGS)) as object;
    const before = settings();
    const { pid } = product.running(folder)!;

    expect(await product.run(folder, 'address', 'ftp://laptop')).toMatchObject({ code: 2, out: expect.stringContaining('An address looks like this: https://laptop.example.ts.net') });
    expect((await product.run(folder, 'address')).code).toBe(2);
    expect(settings()).toEqual(before);

    // As Tailscale prints it, and as people type it.
    for (const typed of ['https://laptop.example.ts.net/', 'laptop.example.ts.net']) {
      expect(await product.works(folder, 'address', typed)).toContain('Small opens at https://laptop.example.ts.net now.');
      expect(settings()).toEqual({ ...before, tailscaleUrl: 'https://laptop.example.ts.net' });
    }
    // The server's own port, which has no certificate. This server listens on 127.0.0.1 alone, so nobody can open it there.
    expect(await product.run(folder, 'address', `laptop.example:${product.port}`))
      .toMatchObject({ code: 1, out: expect.stringContaining('but Small listens only on this computer') });
    expect(settings()).toEqual({ ...before, tailscaleUrl: `http://laptop.example:${product.port}` });
    expect(product.running(folder)!.pid).not.toBe(pid);
    expect(await product.answers()).toBe(true);

    // This terminal names settings that the login service knows nothing of.
    const mine = path.join(product.home, 'mine.json');
    fs.writeFileSync(mine, JSON.stringify(before));
    product.terminal.COMMAND_INBOX_CONFIG = mine;
    expect(await product.run(folder, 'address', 'https://studio.example.ts.net'))
      .toMatchObject({ code: 1, out: expect.stringContaining(`The address is saved in ${mine}, but Small does not use it.`) });
    expect(await product.answers()).toBe(true);
  });

  it('is kept for the next start when nothing runs', async (t) => {
    const product = await begin(t, 'Linux');
    const folder = product.get('git');
    await product.works(folder, 'install', '--yes', '--no-service');
    const howToStart = async () => (await product.works(folder, 'address', 'https://laptop.example.ts.net')).split('as soon as it runs. ')[1];
    const here = `Start it with: ${line(folder, 'start.sh')}\n`;
    const atLogin = (words: string) => `${here}To start it whenever you log in, run: ${line(folder, words)}\n`;
    expect(await howToStart()).toBe(atLogin('keep-running.sh start'));
    expect(read(product.home, SETTINGS)).toContain('"tailscaleUrl": "https://laptop.example.ts.net"');
    // A second login service would want the same inbox, so it names the one that is there.
    await product.works(folder, 'keep-running', 'start', '--name', 'mine');
    execFileSync(path.join(product.dir, 'bin/systemctl'), ['--user', 'stop', 'mine.service'], { env: product.env });
    expect(await howToStart()).toBe(atLogin('keep-running.sh start --name mine'));
    const unit = path.join(product.home, '.config/systemd/user/mine.service');
    fs.writeFileSync(unit, read(unit).replace('Written by scripts/keep-running.sh', 'Made by hand'));
    expect(await howToStart()).toBe(here);
  });
});
