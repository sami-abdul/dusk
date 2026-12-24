import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { folderOf, isBeingUpdated, quote, readVersion } from '../build-info.js';

const code = await import(path.resolve(import.meta.dirname, '../../../scripts/lib/code.mjs'));

describe('What "About" says of the copy that runs', () => {
  const stamp = { id: 'a-build', commit: '0123456789abcdef0123456789abcdef01234567', time: 1_798_050_000, changed: false };

  it('names the version in the words of the update command', () => {
    expect(readVersion(stamp)).toEqual({ name: code.describe(stamp), changed: false });
    expect(readVersion({ ...stamp, changed: true })?.changed).toBe(true);
    expect(readVersion({ id: 'a-build' })).toBeNull();
  });

  it('names the folder a person knows, ready for a terminal', () => {
    expect(quote(folderOf("/Users/me/Dana's apps/inbox/.versions/2026-12-23-0123456"))).toBe("'/Users/me/Dana'\\''s apps/inbox'");
    expect(quote(folderOf('/home/me/inbox'))).toBe('/home/me/inbox');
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
