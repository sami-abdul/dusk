import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { commandOf, folderOf, isBeingUpdated, readVersion, typed } from '../build-info.js';

const code = await import(path.resolve(import.meta.dirname, '../../../scripts/lib/code.mjs'));
const product = await import(path.resolve(import.meta.dirname, '../../../scripts/lib/product.mjs'));

describe('What "About" says of the copy that runs', () => {
  const stamp = { id: 'a-build', commit: '0123456789abcdef0123456789abcdef01234567', time: 1_798_050_000, changes: '' };

  it('names the version in the words of the update command', () => {
    expect(readVersion(stamp)).toEqual({ name: code.describe(stamp), changes: '', versionAt: stamp.time * 1000 });
    expect(readVersion({ ...stamp, changes: 'README.md' })?.changes).toBe('README.md');
    expect(readVersion({ id: 'a-build' })).toBeNull();
  });

  it('uses the time the current version was put in place, even after a restart', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'about-version-'));
    onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }));
    const build = path.join(root, '.versions', 'version-one');
    const link = path.join(root, '.versions', 'current');
    fs.mkdirSync(build, { recursive: true });
    fs.symlinkSync('version-one', link);
    expect(readVersion(stamp, build)?.installedAt).toBe(fs.lstatSync(link).mtimeMs);
    expect(readVersion(stamp, path.join(root, '.versions', 'version-two'))?.installedAt).toBeUndefined();
    expect(readVersion(stamp, root)?.installedAt).toBeUndefined();
  });

  it('names the commands of the folder a person knows as the scripts do, short in the home folder', () => {
    const home = os.homedir();
    expect(commandOf(folderOf(`${home}/dusk/.versions/2026-12-23-0123456`), 'update.sh')).toBe('sh ~/dusk/scripts/update.sh');
    expect(commandOf('/srv/dusk', 'update.sh')).toBe('sh /srv/dusk/scripts/update.sh');
    for (const file of ['/srv/dusk', `${home}/dusk`, `${home}/my inbox`, `${home}/Dana's "$apps"`, '/srv/really!/dusk', `${home}er/dusk`, 'command-inbox']) {
      expect(typed(file)).toBe(product.typed(file));
    }
  });
});

describe('Whether the server stops for an update', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'being-updated-'));
  const { state, lock, versions } = { versions: path.join(folder, '.versions'), state: path.join(folder, '.versions/state.json'), lock: path.join(folder, '.versions/lock') };
  const change = { from: '2026-12-23-0123456', to: '2026-12-24-89abcde' };

  it.each<[string, { pending: object | null } | null, string | null, boolean]>([
    ['the command changes over', { pending: change }, 'update.mjs', true],
    ['the command only builds the new version', { pending: null }, 'update.mjs', false],
    ['the new version runs, and the files in the folder are next', { pending: { ...change, onlyFiles: true } }, 'update.mjs', false],
    ['a power cut ended the command, and another one removes this copy', { pending: change }, 'remove.mjs', false],
    ['no command runs', { pending: change }, null, false],
    ['no command ever ran', null, null, false],
  ])('knows it when %s', async (_, says, command, expected) => {
    const program = command && spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', `/dusk/scripts/lib/${command}`], { stdio: 'ignore' });
    onTestFinished(() => {
      if (program) program.kill();
      fs.rmSync(folder, { recursive: true, force: true });
    });
    fs.mkdirSync(versions, { recursive: true });
    if (says) fs.writeFileSync(state, JSON.stringify({ previous: null, ...says }));
    if (program) {
      await once(program, 'spawn');
      fs.writeFileSync(lock, String(program.pid));
    }
    expect(isBeingUpdated(folder)).toBe(expected);
    if (!program) return;
    program.kill();
    await once(program, 'exit');
    expect(isBeingUpdated(folder)).toBe(false);
  });
});
