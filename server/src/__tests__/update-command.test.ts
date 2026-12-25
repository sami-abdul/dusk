import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it as test, type TestContext } from 'vitest';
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
const versions = (folder: string) => fs.readdirSync(path.join(folder, '.versions'), { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && entry.name !== 'packages').map(({ name }) => name);
const copies = (folder: string) => (fs.existsSync(path.join(folder, 'backups')) ? fs.readdirSync(path.join(folder, 'backups')) : []);
const git = (folder: string, ...args: string[]) => execFileSync('git', ['-C', folder, ...args], { encoding: 'utf8' }).trim();

/** What the version that runs says about its build. */
const built = (folder: string) => JSON.parse(read(folder, '.versions/current/server/dist/build.json')) as { commit: string; changes: string };

/** A version that opens the inbox and then ends with an error. */
const FALLS_OVER = {
  'server/src/index.js': `
    import { Store } from './db.js';
    export function start() {
      new Store(new URL('../../data/command-inbox.sqlite', import.meta.url).pathname.replaceAll('%20', ' ')).db.close();
      console.error('the new version fell over');
      process.exit(1);
    }
  `,
};

describe('Installing', () => {
  it('names a port that is taken before it builds, and keeps another one', async (t) => {
    const product = await begin(t);
    const folder = product.get('archive');
    const other = http.createServer();
    t.onTestFinished(() => void other.close());
    await new Promise<void>((resolve) => other.listen(product.port, '127.0.0.1', resolve));
    const refused = await product.run(folder, 'install', '--yes', '--no-service');
    expect(refused.code).toBe(1);
    const free = / --port (\d+)\n$/.exec(refused.out)?.[1];
    expect(refused.out).toBe(`Another program already uses port ${product.port}. Stop it, or use another port: ${line(folder, `install.sh --no-service --port ${free}`)}\n`);
    expect(versions(folder)).toEqual([]);
    // A pnpm in the folder of its installer, which only a new terminal knows.
    const theirs = path.join(product.home, '.local/bin/pnpm');
    fs.mkdirSync(path.dirname(theirs), { recursive: true });
    fs.renameSync(path.join(product.dir, 'bin/pnpm'), theirs);
    expect((await product.run(folder, 'install', '--yes', '--port', free!)).out).toContain(`Then open http://127.0.0.1:${free} in your browser.`);
    expect(JSON.parse(read(product.home, '.config/command-inbox/workspaces.json'))).toEqual({ port: Number(free) });
  });

  it('says so when it runs already, here or in another folder', async (t) => {
    const product = await begin(t, 'Linux');
    const folder = product.get('git');
    expect((await product.run(folder, 'install', '--yes')).code).toBe(0);
    expect(await product.run(folder, 'install', '--yes')).toMatchObject({ code: 0, out: expect.stringContaining('is already installed here and runs at') });
    const second = product.get('archive');
    expect(await product.run(second, 'install', '--yes')).toEqual({
      code: 1, out: `Small is already installed in ${folder}. To bring that copy to the version in this folder, run:\n  ${line(second, 'update.sh')} --folder "${folder}"\n`,
    });
    // A login service would find the port taken at each start. It stops before it writes one.
    fs.mkdirSync(path.join(second, 'server/dist'));
    fs.writeFileSync(path.join(second, 'server/dist/start.js'), '');
    const keep = () => product.run(second, 'keep-running', 'install', '--name', 'second');
    const taken = `Small already runs from ${folder}, at port ${product.port}, so the copy in this folder could not start. Nothing was changed.\nTo use this one instead, first `;
    expect(await keep()).toEqual({ code: 1, out: `${taken}run: ${line(folder, 'keep-running.sh uninstall')}\n` });
    expect(fs.existsSync(path.join(product.home, '.config/systemd/user/second.service'))).toBe(false);
    // That command leaves a service alone that somebody else wrote, so it is no help there.
    const unit = path.join(product.home, '.config/systemd/user/command-inbox.service');
    const written = fs.readFileSync(unit, 'utf8');
    fs.writeFileSync(unit, written.replace('Written by scripts/keep-running.sh', 'Mine'));
    expect(await keep()).toEqual({ code: 1, out: `${taken}stop the login service command-inbox, which someone made by hand. Its file is\n  ${unit}\n` });
    fs.writeFileSync(unit, written);
    // It can run in a terminal although it has a login service, and then both have to go.
    const note = path.join(folder, 'data/running.json');
    const noted = read(note);
    fs.writeFileSync(note, JSON.stringify({ ...JSON.parse(noted), parent: process.pid }));
    expect(await keep()).toEqual({ code: 1, out: `${taken}run: ${line(folder, 'keep-running.sh uninstall')}\nThen press Ctrl+C in the terminal the other one runs in.\n` });
    fs.writeFileSync(note, noted);
    // Something of the same name that answers at the address of the settings is not this copy.
    const service = (action: string) => execFileSync(path.join(product.dir, 'bin/systemctl'), ['--user', action, 'command-inbox.service'], { env: product.env });
    service('stop');
    const other = http.createServer((request, response) => void response.end(request.url === '/api/health' ? '{"ok":true,"build":"another"}' : '<script src="/a.js"></script>'));
    t.onTestFinished(() => void other.close());
    await new Promise<void>((resolve) => other.listen(product.port, '127.0.0.1', resolve));
    service('start');
    expect(await product.run(folder, 'install', '--yes')).toMatchObject({ code: 1, out: expect.stringContaining(`Another program already uses port ${product.port}.`) });
  });

  it('says after the build what is in the way of the first start', async (t) => {
    const product = await begin(t, 'Linux');
    const folder = product.get('archive');
    const settings = path.join(product.home, '.config/command-inbox/workspaces.json');
    fs.writeFileSync(settings, JSON.stringify({ host: 'nowhere', port: product.port }));
    const installed = await product.run(folder, 'install', '--yes');
    expect(installed).toMatchObject({ code: 1, out: expect.stringContaining('Small is built and cannot start yet. This computer has no address nowhere.') });
    fs.writeFileSync(settings, JSON.stringify({ port: product.port }));
    expect((await product.run(folder, 'install', '--yes')).out).toContain(`Small runs at http://127.0.0.1:${product.port} and starts by itself`);
  });

  it('keeps for the login service a port that is set only in the terminal', async (t) => {
    const product = await begin(t, 'Linux');
    const folder = product.get('archive');
    const settings = path.join(product.home, '.config/command-inbox/workspaces.json');
    fs.writeFileSync(settings, JSON.stringify({ theme: 'mine' }));
    product.terminal.COMMAND_INBOX_PORT = String(product.port);
    expect((await product.run(folder, 'install', '--yes')).out).toContain(`Small runs at http://127.0.0.1:${product.port} and`);
    expect(JSON.parse(read(settings))).toEqual({ theme: 'mine', port: product.port });
  });

  it('mends a login service that runs and does not answer', async (t) => {
    const product = await begin(t, 'Linux');
    const folder = product.get('archive');
    await product.works(folder, 'install', '--yes');
    process.kill(product.running(folder)!.pid, 'SIGSTOP');
    // From where the service is stopped for the trial, Ctrl+C waits for the end.
    const install = product.open(folder, 'install', '--yes');
    await install.says('Outside this folder it adds one file, which starts it at login.');
    install.child.kill('SIGINT');
    expect(await install.ended).toBe(0);
    expect(install.out()).toMatch(/One moment\. This has to finish first\.[^]*Small runs at \S+ and starts by itself/);
    expect(product.used(folder)).toEqual([1, 1]);
  });

  it('mends a login service whose Node.js is gone', async (t) => {
    const product = await begin(t, 'Linux');
    const folder = product.get('archive');
    await product.works(folder, 'install', '--yes');
    const service = path.join(product.home, '.config/systemd/user/command-inbox.service');
    fs.writeFileSync(service, read(service).replace(/^ExecStart="[^"]*"/m, `ExecStart="${product.home}/gone/node"`));
    // That another copy has a login service too does not matter here.
    fs.writeFileSync(path.join(path.dirname(service), 'another.service'), `[Service]\nExecStart=node "${product.get('git')}/server/dist/start.js"\n`);
    execFileSync(path.join(product.dir, 'bin/systemctl'), ['--user', 'restart', 'command-inbox.service'], { env: product.env });
    expect(await product.answers()).toBe(false);
    expect(await product.works(folder, 'install', '--yes')).toContain(`Small runs at http://127.0.0.1:${product.port} and starts by itself`);
    expect(product.used(folder)).toEqual([1, 1]);
  });

  it('keeps the version in place when its trial fails on a second install', async (t) => {
    const product = await begin(t);
    const folder = product.get('archive');
    await product.run(folder, 'install', '--yes');
    fs.writeFileSync(path.join(folder, 'data/command-inbox.sqlite'), 'not an inbox');
    expect(await product.run(folder, 'install', '--yes')).toMatchObject({ code: 1, out: expect.stringMatching(/\nYour inbox in .* is damaged\. Nothing was changed\. .* run: sh ".*\/scripts\/start-over\.sh"\n$/) });
    expect(versions(folder)).toEqual([fs.readlinkSync(path.join(folder, '.versions/current'))]);
  });

  it('keeps the version to go back to, when it is run again and when it puts another version in place', async (t) => {
    const product = await begin(t);
    const folder = product.get('archive');
    await product.run(folder, 'install', '--yes');
    const first = product.open(folder, 'start');
    await first.says('version 1 is up');
    first.child.kill('SIGINT');
    await first.ended;
    product.release(2);
    expect((await product.run(folder, 'update', '--yes')).code).toBe(0);
    const both = versions(folder).sort();
    expect(both).toHaveLength(2);
    expect((await product.run(folder, 'install', '--yes')).code).toBe(0);
    expect(versions(folder).sort()).toEqual(both);
    expect((await product.run(folder, 'update', '--back', '--yes')).out).toContain('The version before is back.');

    // The files in the folder are still those of the second version, so an install puts that one in place again.
    const back = fs.readlinkSync(path.join(folder, '.versions/current'));
    expect((await product.run(folder, 'install', '--yes')).code).toBe(0);
    expect(versions(folder).sort()).toEqual(both);
    expect((await product.run(folder, 'update', '--back', '--yes')).code).toBe(0);
    expect(fs.readlinkSync(path.join(folder, '.versions/current'))).toBe(back);
  });

  it('starts it in the terminal, with what to do, when the login service cannot be set up', async (t) => {
    const product = await begin(t, 'Linux');
    const folder = product.get('archive');
    const service = path.join(product.home, '.config/systemd/user/command-inbox.service');
    fs.mkdirSync(path.dirname(service), { recursive: true });
    fs.writeFileSync(service, '[Service]\nExecStart=/bin/true\n');
    const installed = await product.run(folder, 'install', '--yes');
    expect(installed.code).toBe(1);
    expect(installed.out).toContain('was not written by this script, so it is left alone.');
    expect(installed.out).toContain(`in this terminal instead: ${line(folder, 'start.sh')}`);
    const terminal = product.open(folder, 'start');
    await terminal.says('version 1 is up');
    // How to have it started at every login is said to those who did not turn that down.
    expect(await product.works(folder, 'install', '--yes')).toContain(`To start it at every login, stop it with Ctrl+C in its terminal and run:\n  ${line(folder, 'install.sh --yes')}\n`);
    expect(await product.works(folder, 'install', '--yes', '--no-service')).not.toContain('at every login');
  });
});

describe('Updating under a login service', () => {
  it('installs a checkout, updates it, and goes back, with the inbox that belongs to each', async (t) => {
    const product = await begin(t, 'Linux');
    const folder = product.get('git');
    // A proxy cannot reach this computer, and a service that only names the folder is not one of ours.
    product.terminal.HTTP_PROXY = 'http://127.0.0.1:9';
    const backup = path.join(product.home, '.config/systemd/user/backup.service');
    fs.mkdirSync(path.dirname(backup), { recursive: true });
    fs.writeFileSync(backup, `[Service]\nExecStart=/bin/true "${folder}/data"\n`);
    const installed = await product.run(folder, 'install', '--yes');
    expect(installed.out).toContain(`Small runs at http://127.0.0.1:${product.port}`);
    expect(installed.code).toBe(0);
    const service = path.join(product.home, '.config/systemd/user/command-inbox.service');
    const written = read(service);
    const oldest = git(folder, 'rev-parse', 'HEAD');
    const newest = product.release(2);

    const updated = await product.run(folder, 'update', '--yes');
    expect(updated.out).toContain('What is new:\n  Version 2\n');
    expect(updated.out).toContain(` runs at http://127.0.0.1:${product.port}\nIf its page is open in your browser, it follows by itself.`);
    expect(updated.code).toBe(0);
    expect(product.used(folder)).toEqual([1, 2]);
    expect(await product.answers()).toBe(true);
    expect(git(folder, 'rev-parse', 'HEAD')).toBe(newest);
    expect(git(folder, 'status', '--porcelain')).toBe('');
    expect(read(service)).toBe(written);
    const [copy] = copies(folder);
    expect(read(folder, 'backups', copy!, 'settings-command-inbox', 'workspaces.json')).toContain(String(product.port));
    expect(fs.statSync(path.join(folder, 'backups')).mode & 0o777).toBe(0o700);

    expect((await product.run(folder, 'update', '--yes')).out).toContain('already the newest version');

    const back = await product.run(folder, 'update', '--back', '--yes');
    expect(back.code).toBe(0);
    // A page that stayed open still has the buttons of the version that was left.
    expect(back.out).toContain(`The version before runs again at http://127.0.0.1:${product.port}\nIf its page is open in your browser, it follows by itself.`);
    expect(product.used(folder)).toEqual([1, 1]);
    expect(copies(folder)).toEqual([copy, expect.stringMatching(/-before-going-back$/)]);
    // Each copy names the version that used it last.
    expect(copies(folder).map((name) => JSON.parse(read(folder, 'backups', name, 'version.json')).commit)).toEqual([oldest, newest]);
    expect((await product.run(folder, 'update', '--back', '--yes')).out).toContain('There is no version to go back to.');

    await product.works(folder, 'keep-running', 'stop');
    // By the update, by the way back, and by a person.
    expect(product.stops()).toEqual([true, true, false]);
  });

  it('goes back by itself when the new version falls over, and shows why', async (t) => {
    const product = await begin(t, 'Linux');
    const folder = product.get('git');
    await product.run(folder, 'install', '--yes');
    const before = versions(folder);
    const head = git(folder, 'rev-parse', 'HEAD');
    product.release(2, FALLS_OVER);
    const updated = await product.run(folder, 'update', '--yes');
    expect(updated.code).toBe(1);
    expect(updated.out).toContain('the new version fell over');
    expect(updated.out).toContain(`so the old one runs again at http://127.0.0.1:${product.port}. Your inbox is as it was.`);
    expect(product.used(folder)).toEqual([1, 1]);
    expect(versions(folder)).toEqual(before);
    expect(git(folder, 'rev-parse', 'HEAD')).toBe(head);
  });

  it('goes on with the new version and its inbox when the one before does not start any more', async (t) => {
    const product = await begin(t, 'Linux');
    const folder = product.get('archive');
    await product.run(folder, 'install', '--yes');
    product.release(2);
    await product.run(folder, 'update', '--yes');
    const file = path.join(folder, '.versions/state.json');
    const { previous } = JSON.parse(read(file));
    fs.writeFileSync(path.join(folder, '.versions', previous.version, 'server/dist/index.js'), FALLS_OVER['server/src/index.js']);
    const back = await product.run(folder, 'update', '--back', '--yes');
    expect(back).toMatchObject({ code: 1, out: expect.stringMatching(/Going back did not work, so Small goes on as it was[^]*the new version fell over/) });
    expect(await product.answers()).toBe(true);
    expect(product.used(folder)).toEqual([1, 2, 2]);
    expect(JSON.parse(read(file))).toEqual({ previous, pending: null });
  });

  it('never stops the old version when the new one cannot be built or cannot open the inbox', async (t) => {
    const product = await begin(t, 'Linux');
    const folder = product.get('git');
    await product.run(folder, 'install', '--yes');
    const { pid } = product.running(folder)!;
    const before = versions(folder);
    const attempt = async (version: number, files: Record<string, string | null>) => {
      product.release(version, files);
      const { code, out } = await product.run(folder, 'update', '--yes');
      expect(code).toBe(1);
      expect(product.running(folder)?.pid).toBe(pid);
      expect(versions(folder)).toEqual(before);
      return out;
    };
    expect(await attempt(2, { 'fails-to-install': '' })).toContain(`Check the internet connection, then run this again:\n  ${line(folder, 'update.sh --yes')}\n`);
    expect(await attempt(3, { 'fails-to-install': null, 'fails-to-build': '' })).toContain("error TS1005: ';' expected.");
    const opens = "export class Store { constructor() { throw new Error('this inbox is too old for me'); } }";
    expect(await attempt(4, { 'fails-to-build': null, 'server/src/db.js': opens })).toContain('this inbox is too old for me');
    expect(copies(folder)).toEqual([]);
  });

  it('works the same under launchd, which lets a service go only after a moment', async (t) => {
    const product = await begin(t, 'Darwin');
    const folder = product.get('archive');
    expect((await product.run(folder, 'install', '--yes')).code).toBe(0);
    product.release(2);
    expect((await product.run(folder, 'update', '--yes')).out).toContain(`runs at http://127.0.0.1:${product.port}`);
    expect(product.used(folder)).toEqual([1, 2]);
    product.release(3, FALLS_OVER);
    expect((await product.run(folder, 'update', '--yes')).code).toBe(1);
    expect(product.used(folder)).toEqual([1, 2, 2]);
    expect(await product.answers()).toBe(true);
  });

  it('brings a copy from before this command along, with its own service, and can go back to it', async (t) => {
    const product = await begin(t, 'Linux');
    // It was built by hand, notes nothing about itself, and its service runs the server file directly.
    const folder = product.get('archive');
    execFileSync('pnpm', ['install'], { cwd: folder, env: product.env });
    execFileSync('pnpm', ['build'], { cwd: folder, env: product.env });
    for (const file of ['scripts', 'server/dist/build.json', 'server/dist/start.js']) fs.rmSync(path.join(folder, file), { recursive: true });
    const old = read(folder, 'server/dist/index.js')
      .replace(/const \{ id \} = .*/, 'const id = undefined;').replace(/fs\.writeFileSync\(note.*/, '')
      .concat("\nimport { fileURLToPath } from 'node:url';\nif (process.argv[1] === fileURLToPath(import.meta.url)) start();\n");
    fs.writeFileSync(path.join(folder, 'server/dist/index.js'), old);
    fs.mkdirSync(path.join(folder, 'data'));
    fs.writeFileSync(path.join(folder, 'my notes.txt'), 'mine');
    fs.writeFileSync(path.join(folder, 'LICENSE'), 'The words it came with.\n');
    fs.mkdirSync(path.join(product.home, '.config/systemd/user'), { recursive: true });
    const service = path.join(product.home, '.config/systemd/user/inbox-by-hand.service');
    fs.writeFileSync(service, `[Service]\nExecStart=node "%h/my copy/server/dist/index.js"\n`.replace('%h', product.home));
    execFileSync('systemctl', ['--user', 'start', 'inbox-by-hand.service'], { env: product.env });
    await until(() => product.answers(), () => 'the old copy did not start');

    product.release(2);
    const fresh = path.join(product.dir, 'fresh');
    fs.renameSync(product.unpack(), fresh);
    const updated = await product.run(fresh, 'update', '--folder', folder, '--yes');
    expect(updated.out).toContain('Nothing says what this copy came with, so its files are copied to backups/ too.');
    expect(updated.code).toBe(0);
    expect(product.used(folder)).toEqual([1, 2]);
    expect(product.running(folder)?.url).toBe(`http://127.0.0.1:${product.port}`);
    expect(read(folder, 'README.md')).toBe('Version 2.\n');
    expect(read(folder, 'my notes.txt')).toBe('mine');
    const kept = versions(folder).find((name) => name.endsWith('-built-here'))!;
    expect(read(folder, '.versions', kept, 'LICENSE')).toBe('The words it came with.\n');

    const back = await product.run(folder, 'update', '--back', '--yes');
    expect(back.code).toBe(0);
    expect(product.used(folder)).toEqual([1, 1]);
    expect(await product.answers()).toBe(true);
    // The old build says nothing about its age, and must not open the inbox that the newer one used either.
    const newer = copies(folder).find((name) => name.endsWith('-before-going-back'))!;
    expect(await product.run(folder, 'start-over', '--with', newer, '--yes'))
      .toMatchObject({ code: 1, out: expect.stringContaining('which is newer than the version here. Nothing was changed.') });
  });
});

describe('Updating in a terminal', () => {
  it('goes on in the same terminal with the new version, or with the old one when the new one fails', async (t) => {
    const product = await begin(t);
    product.commit({ 'server/src/only-in-the-first.js': '' }, 'A file that goes');
    const folder = product.get('archive');
    fs.writeFileSync(path.join(folder, 'my notes.txt'), 'mine');
    fs.writeFileSync(path.join(folder, 'server/my notes.txt'), 'mine too');
    const installed = await product.run(folder, 'install', '--yes');
    expect(installed.out).toContain(`Start it with: ${line(folder, 'start.sh')}\n`);
    const terminal = product.open(folder, 'start');
    await terminal.says('version 1 is up');
    expect(await product.run(folder, 'install', '--yes')).toEqual({
      code: 0, out: `Small is already installed here and runs at http://127.0.0.1:${product.port}.\nBring it to the newest version with: ${line(folder, 'update.sh')}\n`,
    });
    expect((await product.run(product.get('git'), 'install', '--yes')).out).toContain(`Small already runs from ${folder}, at port ${product.port}, so the copy in this folder could not start. Nothing was changed.\n` +
      'To use this one instead, first press Ctrl+C in the terminal the other one runs in.');
    // What an update leaves behind when a power cut ends it after it asked this terminal for a start.
    fs.writeFileSync(path.join(folder, '.versions/hold.json'), JSON.stringify({ pid: 2 ** 30, run: 1 }));
    fs.writeFileSync(path.join(folder, '.versions/ended.json'), JSON.stringify({ run: 1 }));

    product.release(2, { 'server/src/only-in-the-first.js': null });
    const updated = await product.run(folder, 'update', '--yes');
    expect(updated.out).toContain(`runs at http://127.0.0.1:${product.port}`);
    expect(terminal.out()).toContain('It goes on here by itself.\nversion 2 is up');
    expect(read(folder, 'README.md')).toBe('Version 2.\n');
    expect(fs.existsSync(path.join(folder, 'server/src/only-in-the-first.js'))).toBe(false);
    expect([read(folder, 'my notes.txt'), read(folder, 'server/my notes.txt')]).toEqual(['mine', 'mine too']);

    product.release(3, FALLS_OVER);
    expect((await product.run(folder, 'update', '--yes')).code).toBe(1);
    expect(terminal.out()).toMatch(/the new version fell over\nversion 2 is up\n$/);
    expect(product.used(folder)).toEqual([1, 2, 2]);
    terminal.child.kill('SIGINT');
    expect(await terminal.ended).toBe(0);
    expect(product.running(folder)).toBeNull();
  });

  it('does not start a copy that does not run, and leaves one alone that something else runs', async (t) => {
    const product = await begin(t);
    const folder = product.get('git');
    await product.run(folder, 'install', '--yes');
    const own = spawn('node', ['server/dist/start.js'], { cwd: folder, env: product.env, stdio: 'ignore' });
    t.onTestFinished(() => void own.kill('SIGKILL'));
    await until(() => product.answers(), () => 'it did not start');
    product.release(2);
    const refused = await product.run(folder, 'update', '--yes');
    expect(refused).toMatchObject({ code: 1, out: expect.stringContaining('Small runs, but not in a way this command can stop and start.') });
    own.kill('SIGTERM');
    await new Promise((resolve) => own.once('exit', resolve));
    // After a power cut the numbers in the note can belong to other programs.
    fs.writeFileSync(path.join(folder, 'data/running.json'), JSON.stringify({ pid: process.pid, parent: process.pid, url: `http://127.0.0.1:${product.port}` }));

    const updated = await product.run(folder, 'update', '--yes');
    // This computer can keep no login service, so none is offered.
    expect(updated).toMatchObject({ code: 0, out: expect.stringContaining(`Start it with: ${line(folder, 'start.sh')}\nYour inbox and settings`) });
    expect(await product.answers()).toBe(false);
    expect(product.used(folder)).toEqual([1]);
  });
});

describe('What is new', () => {
  for (const how of ['archive', 'git'] as const) {
    it(`is said in four lines for a copy from ${how === 'git' ? 'git' : 'an archive'}, with the address of the rest`, async (t) => {
      const product = await begin(t);
      const folder = product.get(how);
      await product.works(folder, 'install', '--yes');
      const all = `${(JSON.parse(read(folder, 'package.json')) as { repository: string }).repository}/compare/${built(folder).commit.slice(0, 7)}...`;
      product.release(2);
      // It asks before it goes on, and nobody answers here.
      expect((await product.run(folder, 'update')).out).toContain('What is new:\n  Version 2\n\n');
      for (const version of [3, 4, 5]) product.release(version);
      const newest = product.commit({ 'README.md': 'Six.\n' }, 'Say what is new (#12)').slice(0, 7);
      expect((await product.run(folder, 'update')).out).toContain(`What is new:\n  Say what is new\n  Version 5\n  Version 4\n  Version 3\n  More: ${all}${newest}\n\n`);
      if (how === 'git') return;
      const file = product.receive();
      product.goOffline();
      expect((await product.run(folder, 'update', file)).out).toContain(`What is new:\n  ${all}${newest}\n\n`);
    });
  }

  it('is not taken from an archive that broke off', async (t) => {
    const product = await begin(t);
    const folder = product.get('archive');
    await product.run(folder, 'install', '--yes');
    product.release(2);
    product.answer = 'part';
    expect(await product.run(folder, 'update', '--yes')).toMatchObject({ code: 1, out: expect.stringMatching(/The new version could not be fetched from \S+\. Nothing was changed\. Check the internet connection/) });
  });

  it('is nothing when only the changes of a person make way', async (t) => {
    const product = await begin(t);
    const folder = product.get('archive');
    fs.writeFileSync(path.join(folder, 'README.md'), 'My own words.\n');
    await product.run(folder, 'install', '--yes');
    const file = product.receive();
    product.goOffline();
    const { out } = await product.run(folder, 'update', file);
    expect(out).toContain('This updates Small');
    expect(out).not.toContain('What is new');
  });

  it('stops without touching the network when an empty archive path is passed', async (t) => {
    const product = await begin(t);
    const folder = product.get('archive');
    await product.run(folder, 'install', '--yes');
    const fetchedBefore = product.fetched.length;
    const stopped = await product.run(folder, 'update', '');
    expect(stopped.code).toBe(1);
    expect(stopped.out).toContain('No archive file was found. Check ~/Downloads or name the file directly.');
    expect(product.fetched.length).toBe(fetchedBefore);
  });
});

describe('What a person changed', () => {
  it('stops at changed files and names them, and copies them first when asked to', async (t) => {
    const product = await begin(t);
    const folder = product.get('archive');
    await product.run(folder, 'install', '--yes');
    product.release(2, { 'new.txt': 'theirs' });
    fs.writeFileSync(path.join(folder, 'README.md'), 'My own words.\n');
    fs.writeFileSync(path.join(folder, 'new.txt'), 'mine');
    fs.rmSync(path.join(folder, 'voice/uv.lock'));
    const stopped = await product.run(folder, 'update', '--yes');
    expect(stopped.code).toBe(1);
    expect(stopped.out).toContain('would replace them:\n  README.md\n  voice/uv.lock\n  new.txt\nNothing was changed. ' +
      `To copy them to backups/ first and go on, run:\n  ${line(folder, 'update.sh --yes --set-aside')}\n`);
    expect(versions(folder)).toHaveLength(1);
    expect(read(folder, 'README.md')).toBe('My own words.\n');

    expect((await product.run(folder, 'update', '--yes', '--set-aside')).code).toBe(0);
    expect([read(folder, 'README.md'), read(folder, 'new.txt')]).toEqual(['Version 2.\n', 'theirs']);
    const kept = copies(folder).find((name) => name.endsWith('-your-files'))!;
    expect([read(folder, 'backups', kept, 'README.md'), read(folder, 'backups', kept, 'new.txt')]).toEqual(['My own words.\n', 'mine']);
  });

  it('does the same in a checkout, and leaves a branch with commits of its own alone', async (t) => {
    const product = await begin(t);
    const folder = product.get('git');
    await product.run(folder, 'install', '--yes');
    product.release(2, { 'new.txt': 'theirs' });
    fs.writeFileSync(path.join(folder, 'README.md'), 'My own words.\n');
    fs.writeFileSync(path.join(folder, 'new.txt'), 'mine');
    expect((await product.run(folder, 'update', '--yes')).out).toContain('would replace them:\n  README.md\n  new.txt\n');
    expect((await product.run(folder, 'update', '--yes', '--set-aside')).code).toBe(0);
    expect(git(folder, 'status', '--porcelain')).toBe('');
    expect(read(folder, 'new.txt')).toBe('theirs');

    git(folder, '-c', 'user.name=Dana Reyes', '-c', 'user.email=dana@example.test', 'commit', '--quiet', '--allow-empty', '-m', 'Mine');
    product.release(3);
    expect(await product.run(folder, 'update', '--yes')).toMatchObject({ code: 1, out: expect.stringContaining('has 1 commit of your own') });
  });

  for (const how of ['archive', 'git'] as const) {
    it(`says so when a copy from ${how === 'git' ? 'git' : 'an archive'} was changed before it was installed, and names the file later`, async (t) => {
      const product = await begin(t);
      const folder = product.get(how);
      fs.writeFileSync(path.join(folder, 'README.md'), 'My own words.\n');
      expect(await product.works(folder, 'install', '--yes')).toMatch(/^This installs Small \S+ \(\w{7}\) in .+, with changes in README\.md$/m);
      expect(built(folder).changes).toBe('README.md');
      product.release(2);
      expect(await product.run(folder, 'update', '--yes')).toMatchObject({ code: 1, out: expect.stringContaining('would replace them:\n  README.md\nNothing was changed.') });
    });
  }

  it('counts only when it is not as it came, and is named with at most two others', async (t) => {
    const product = await begin(t);
    const folder = product.get('archive');
    fs.utimesSync(path.join(folder, 'README.md'), new Date(), new Date());
    expect(await product.works(folder, 'install', '--yes')).toContain(`in ${folder}\n`);
    expect(built(folder).changes).toBe('');
    expect(versions(folder)).toEqual([expect.stringMatching(/^[\d-]{10}-\w{7}$/)]);

    // One that is gone counts too, and one that never came with it does not.
    fs.mkdirSync(path.join(folder, 'docs'));
    for (const name of ['docs/mine.md', 'server/src/config.js', 'web/package.json', 'web/src/index.html']) fs.appendFileSync(path.join(folder, name), '\n');
    fs.rmSync(path.join(folder, 'voice/uv.lock'));
    const four = 'server/src/config.js, voice/uv.lock, web/package.json and 1 more';
    expect(await product.works(folder, 'install', '--yes')).toContain(`in ${folder}, with changes in ${four}\n`);
    expect(built(folder).changes).toBe(four);
    // Put back as it came, one no longer counts.
    const config = path.join(folder, 'server/src/config.js');
    fs.writeFileSync(config, read(config).slice(0, -1));
    expect(await product.works(folder, 'install', '--yes')).toContain(`in ${folder}, with changes in voice/uv.lock, web/package.json and web/src/index.html\n`);
    // Without the original only the time of a file can tell.
    product.goOffline();
    expect(await product.works(folder, 'install', '--yes')).toContain(', with changes in README.md, docs/mine.md, server/src/config.js and 2 more\n');
  });

  it('is named when a file of a checkout is gone, which the same version brings back', async (t) => {
    const product = await begin(t);
    const folder = product.get('git');
    fs.rmSync(path.join(folder, 'voice/uv.lock'));
    expect(await product.works(folder, 'install', '--yes')).toContain(`in ${folder}, with changes in voice/uv.lock\n`);
    expect(built(folder).changes).toBe('voice/uv.lock');
    git(folder, 'restore', 'voice/uv.lock');
    await product.works(folder, 'update', '--yes');
    expect(built(folder).changes).toBe('');
    expect(read(folder, '.versions/current/voice/uv.lock')).toBe('one\n');
  });

  it('stops the command when a person saves a file after it has looked at it', async (t) => {
    const product = await begin(t);
    const folder = product.get('archive');
    // The command asks pnpm which version it is right before it copies the files.
    const pnpm = path.join(product.dir, 'bin/pnpm');
    fs.writeFileSync(pnpm, read(pnpm).replace('\n', `\n[ "$1" = --version ] && echo 'My own words.' > '${folder}/README.md'\n`));
    const { code, out } = await product.run(folder, 'install', '--yes');
    expect([code, out]).toEqual([1, expect.stringMatching(/were changed after this had looked at them, so it stopped\. [^\n]+ run it again:\n {2}sh .+install\.sh" --yes\n$/)]);
    expect(versions(folder)).toEqual([]);
    expect(await product.works(folder, 'install', '--yes')).toContain(`in ${folder}, with changes in README.md\n`);
  });

  it('stays a file of the person in a copy that a checkout with changes was brought into', async (t) => {
    const product = await begin(t);
    const folder = product.get('archive');
    await product.run(folder, 'install', '--yes');
    product.release(2);
    const checkout = product.get('git');
    fs.writeFileSync(path.join(checkout, 'README.md'), 'My own words.\n');
    fs.writeFileSync(path.join(checkout, 'voice/notes.md'), 'Not in git.\n');
    expect(await product.works(checkout, 'update', '--folder', folder, '--yes')).toContain(', with changes in README.md\n');
    // Its files have the times of the checkout now, so only the original can tell.
    expect(await product.works(folder, 'install', '--yes')).toContain(`in ${folder}, with changes in README.md\n`);
    expect(built(folder).changes).toBe('README.md');
    fs.writeFileSync(path.join(folder, 'README.md'), 'Version 2.\n');
    expect(await product.works(folder, 'install', '--yes')).toContain(`in ${folder}\n`);
    product.release(3);
    await product.works(folder, 'update', '--yes');
    expect([read(folder, 'README.md'), read(folder, 'voice/notes.md')]).toEqual(['Version 3.\n', 'Not in git.\n']);
  });

  it('is known by the times of the files, and by the original only when a copy lost them', async (t) => {
    const product = await begin(t);
    const folder = path.join(product.home, 'my copy');
    // Unlike a move, this gives every file a new time.
    execFileSync('cp', ['-R', product.unpack(), folder]);
    expect(await product.works(folder, 'install', '--yes')).toMatch(/^This installs Small \S+ \(\w{7}\) in /m);
    expect(built(folder).changes).toBe('');
    const first = built(folder).commit;
    expect(versions(folder)).toEqual([expect.stringMatching(/^[\d-]{10}-\w{7}$/)]);
    expect(await product.works(folder, 'update', '--yes')).toContain('already the newest version');
    product.release(2, { 'docs/old/plan.md': 'A plan.\n' });
    await product.works(folder, 'update', '--yes');
    // The first install gave them the time of the version they came with, so nothing has to ask again.
    expect(product.fetched).toEqual([first, 'main', 'main']);
    expect(read(folder, 'docs/old/plan.md')).toBe('A plan.\n');
    product.release(3, { 'docs/old/plan.md': null });
    await product.works(folder, 'update', '--yes');
    expect(product.fetched.slice(3)).toEqual(['main']);
    expect(built(folder).changes).toBe('');
    expect(fs.existsSync(path.join(folder, 'docs'))).toBe(false);
    fs.writeFileSync(path.join(folder, 'voice/uv.lock'), 'mine\n');
    product.release(4);
    expect((await product.run(folder, 'update', '--yes')).out).toContain('would replace them:\n  voice/uv.lock\nNothing was changed.');
    expect(product.fetched.slice(4)).toEqual(['main']);
  });

  it('is known to the next update when a file is gone and the others had lost their times', async (t) => {
    const product = await begin(t);
    const folder = path.join(product.home, 'my copy');
    execFileSync('cp', ['-R', product.unpack(), folder]);
    fs.rmSync(path.join(folder, 'voice/uv.lock'));
    expect(await product.works(folder, 'install', '--yes')).toContain(`in ${folder}, with changes in voice/uv.lock\n`);
    product.release(2);
    expect(await product.run(folder, 'update', '--yes')).toMatchObject({ code: 1, out: expect.stringContaining('would replace them:\n  voice/uv.lock\nNothing was changed.') });
    // There is nothing to copy first.
    expect(await product.works(folder, 'update', '--yes', '--set-aside')).not.toMatch(/backups\/ too|Your own files/);
    expect(read(folder, 'voice/uv.lock')).toBe('one\n');
  });

  it('names a build by hand that did not finish', async (t) => {
    const product = await begin(t);
    const folder = product.get('git');
    await product.run(folder, 'install', '--yes');
    fs.writeFileSync(path.join(folder, 'server/dist/start.js'), '');
    fs.writeFileSync(path.join(folder, 'server/dist/build.json'), '{ "unfinished": true }');
    expect(await product.run(folder, 'update', '--yes')).toEqual({
      code: 1, out: `The last build in ${folder} did not finish. Run these two again:\n  cd "${folder}" && pnpm build\n  ${line(folder, 'update.sh --yes')}\n`,
    });
  });

  it('changes nothing without a terminal to ask in, and refuses an older version', async (t) => {
    const product = await begin(t);
    const first = product.get('archive');
    const asked = await product.run(first, 'install');
    expect(asked).toMatchObject({ code: 2, out: expect.stringContaining('This installs Small') });
    expect(asked.out.endsWith(`Nothing was changed. To go on without this question, run:\n  ${line(first, 'install.sh --yes')}\n`)).toBe(true);
    expect(versions(first)).toEqual([]);
    await product.run(first, 'install', '--yes');
    product.release(2);
    expect((await product.run(first, 'update')).code).toBe(2);
    expect(versions(first)).toHaveLength(1);
    const file = product.receive();
    const older = [product.unpack(), file];
    product.release(3);
    expect((await product.run(first, 'update', '--yes')).code).toBe(0);
    for (const one of older) expect(await product.run(first, 'update', one, '--yes')).toMatchObject({ code: 1, out: expect.stringContaining('is older than the one in use') });
    expect(await product.run(first, 'update', 'gone.tar.gz', '--yes')).toMatchObject({ code: 1, out: expect.stringContaining(`There is no ${first}/gone.tar.gz.\n`) });

    // The guide names the file as it was sent, and the older one still lies where the browser puts them.
    const later = product.receive();
    const named = (await product.run(first, 'update', `${file}.gz`, '--yes')).out;
    expect(named).toContain(`There is no ${file}.gz. This takes ${file}, the name that Safari gives it.\n`);
    expect(named).toContain(`\nA later file is there too: ${later}\n`);
    const again = await product.run(first, 'update', later, '--yes');
    expect(again).toMatchObject({ code: 0, out: expect.stringContaining(`${later} holds the version in use, `) });
    expect(again.out).not.toContain('A later file');
  });
});

describe('The version before', () => {
  it('stays when the same folder with changes is brought in twice, and is not used without its inbox', async (t) => {
    const product = await begin(t);
    const folder = product.get('archive');
    await product.run(folder, 'install', '--yes');
    product.release(2);
    const fresh = product.unpack();
    fs.writeFileSync(path.join(fresh, 'README.md'), 'My own words.\n');
    expect((await product.run(fresh, 'update', '--folder', folder, '--yes')).code).toBe(0);
    const both = versions(folder);
    expect(both).toHaveLength(2);
    expect(await product.run(fresh, 'update', '--folder', folder, '--yes')).toMatchObject({ code: 0, out: expect.stringContaining('is already at that version') });
    expect(versions(folder)).toEqual(both);

    fs.rmSync(path.join(folder, 'backups'), { recursive: true });
    const current = fs.readlinkSync(path.join(folder, '.versions/current'));
    expect(await product.run(folder, 'update', '--back', '--yes')).toMatchObject({ code: 1, out: expect.stringContaining('that copy is no longer in backups/') });
    expect(fs.readlinkSync(path.join(folder, '.versions/current'))).toBe(current);
  });
});

describe('Trying a version', () => {
  it('copies an inbox that a server writes to all the time', async ({ onTestFinished }) => {
    const { copyInbox } = await import(path.resolve(import.meta.dirname, '../../../scripts/lib/trial.mjs'));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'busy-inbox-'));
    onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }));
    const inbox = path.join(dir, 'inbox.sqlite');
    const server = spawn(process.execPath, ['--no-warnings', '-e', `
      const db = new (require('node:sqlite').DatabaseSync)(process.argv[1]);
      db.exec("PRAGMA journal_mode = WAL; CREATE TABLE t (text); WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 4000) INSERT INTO t SELECT printf('%.4000c', 'x') FROM n");
      console.log('ready');
      setInterval(() => db.exec("INSERT INTO t VALUES ('more')"), 1);
    `, inbox], { stdio: ['ignore', 'pipe', 'inherit'] });
    onTestFinished(() => void server.kill('SIGKILL'));
    await new Promise((resolve) => server.stdout.once('data', resolve));
    await copyInbox(inbox, path.join(dir, 'copy.sqlite'));
    const copy = new DatabaseSync(path.join(dir, 'copy.sqlite'));
    onTestFinished(() => copy.close());
    expect(copy.prepare('SELECT count(*) AS lines FROM t').get()!.lines).toBeGreaterThanOrEqual(4000);
  });
});

describe('An update that is cut off', () => {
  for (const line of ['✓ Trying', '✓ Stopping', '✓ Copying']) {
    it(`starts a whole version and can be run again after a power cut at "${line}"`, async (t) => {
      const product = await begin(t);
      const folder = product.get('archive');
      await product.run(folder, 'install', '--yes');
      const terminal = product.open(folder, 'start');
      await terminal.says('version 1 is up');
      product.release(2);
      const update = product.open(folder, 'update', '--yes');
      await update.says(line);
      product.cutPower();
      await until(async () => !(await product.answers()), () => 'the server did not end');
      // The other cuts are too late for this one, which comes between the two halves of the switch.
      const current = path.join(folder, '.versions/current');
      if (line === '✓ Trying') fs.symlinkSync(fs.readlinkSync(current), `${current}.new`);

      const again = product.open(folder, 'start');
      await again.says('is up');
      expect([1, 2]).toContain(product.used(folder).at(-1));
      const finished = await product.run(folder, 'update', '--yes');
      expect(finished.code).toBe(0);
      expect(product.used(folder)[0]).toBe(1);
      expect(product.used(folder).at(-1)).toBe(2);
      expect(read(folder, 'README.md')).toBe('Version 2.\n');
      expect(versions(folder)).toHaveLength(2);
    });
  }

  it('ends a cut off return to the version before, and installs nothing over it', async (t) => {
    const product = await begin(t);
    const folder = product.get('archive');
    await product.run(folder, 'install', '--yes');
    product.release(2);
    await product.run(folder, 'update', '--yes');
    const file = path.join(folder, '.versions/state.json');
    const { previous } = JSON.parse(read(file));
    const to = fs.readlinkSync(path.join(folder, '.versions/current'));
    // What a power cut leaves before the version before is in place again.
    fs.writeFileSync(file, JSON.stringify({ previous, pending: { from: previous.version, to, copy: previous.copy, runner: null, reason: 'before-going-back' } }));
    expect(await product.run(folder, 'install', '--yes')).toEqual({ code: 1, out: `The last update was cut off. End it first, with: ${line(folder, 'update.sh')}\n` });
    const ended = await product.run(folder, 'update', '--yes');
    expect(ended).toMatchObject({ code: 0, out: expect.stringContaining('already the newest version') });
    expect(ended.out).not.toContain('this went wrong');
    expect(JSON.parse(read(file))).toEqual({ previous, pending: null });
    expect(versions(folder)).toHaveLength(2);

    // What one leaves after that, when the version before is in place and was not seen to answer yet.
    expect((await product.run(folder, 'update', '--back', '--yes')).code).toBe(0);
    fs.writeFileSync(file, JSON.stringify({ previous, pending: { from: previous.version, to, copy: previous.copy, runner: null, reason: 'before-going-back' } }));
    expect(await product.run(folder, 'update', '--back', '--yes')).toMatchObject({ code: 0, out: expect.stringContaining('is already back in place') });
    expect(versions(folder)).toEqual([previous.version]);
    expect(fs.readlinkSync(path.join(folder, '.versions/current'))).toBe(previous.version);
  });

  it('keeps a file that a person changed after the update was cut off between its files', async (t) => {
    const product = await begin(t);
    const folder = product.get('archive');
    await product.run(folder, 'install', '--yes');
    product.release(2);
    await product.run(folder, 'update', '--yes');
    const file = path.join(folder, '.versions/state.json');
    const { previous } = JSON.parse(read(file));
    const to = fs.readlinkSync(path.join(folder, '.versions/current'));
    fs.writeFileSync(file, JSON.stringify({ previous, pending: { onlyFiles: true, from: previous.version, to, copy: previous.copy, gone: [], looked: Date.now() - 1000 } }));
    fs.writeFileSync(path.join(folder, 'README.md'), 'My own words.\n');
    expect((await product.run(folder, 'update', '--yes')).code).toBe(0);
    expect(read(folder, 'README.md')).toBe('Version 2.\n');
    const kept = copies(folder).find((name) => name.endsWith('-your-files'))!;
    expect(read(folder, 'backups', kept, 'README.md')).toBe('My own words.\n');
  });

  it('keeps a file of a checkout that a person changed again after the update was cut off', async (t) => {
    const product = await begin(t);
    const folder = product.get('git');
    await product.run(folder, 'install', '--yes');
    const old = git(folder, 'rev-parse', 'HEAD');
    const newest = product.release(2);
    await product.run(folder, 'update', '--yes');
    const file = path.join(folder, '.versions/state.json');
    const { previous } = JSON.parse(read(file));
    const to = fs.readlinkSync(path.join(folder, '.versions/current'));
    // What a power cut leaves right after the switch, when README.md was set aside before it.
    git(folder, 'reset', '--quiet', '--hard', old);
    const dropped = { changed: ['README.md'], inTheWay: [] };
    fs.writeFileSync(file, JSON.stringify({ previous: null, pending: { from: previous.version, to, copy: previous.copy, runner: null, gone: [], dropped, looked: Date.now() - 1000 } }));
    fs.writeFileSync(path.join(folder, 'README.md'), 'My newer words.\n');
    expect((await product.run(folder, 'update', '--yes')).code).toBe(0);
    expect(git(folder, 'rev-parse', 'HEAD')).toBe(newest);
    const kept = copies(folder).find((name) => name.endsWith('-your-files'))!;
    expect(read(folder, 'backups', kept, 'README.md')).toBe('My newer words.\n');
  });

  it('deletes half a version when a person stops it with Ctrl+C', async (t) => {
    const product = await begin(t);
    const folder = product.get('archive');
    await product.run(folder, 'install', '--yes');
    const before = versions(folder);
    product.release(2, { 'waits-in-the-build': '' });
    const update = product.open(folder, 'update', '--yes');
    await update.says('✓ Fetching its packages');
    update.child.kill('SIGINT');
    expect(await update.ended).toBe(130);
    expect(update.out()).toContain('Stopped. Nothing was changed.');
    expect(versions(folder)).toEqual(before);
    expect(fs.readdirSync(path.join(folder, '.versions'))).not.toContain('lock');

    // Also while it waits for the internet, for something that it could do without.
    product.answer = 'none';
    fs.appendFileSync(path.join(folder, 'README.md'), '\n');
    const install = product.open(folder, 'install', '--yes');
    const asked = product.fetched.length;
    await until(() => product.fetched.length > asked, () => `it asked for nothing, but said:\n${install.out()}`);
    install.child.kill('SIGINT');
    expect(await install.ended).toBe(130);
    expect(install.out()).not.toContain('This installs');
  });
});
