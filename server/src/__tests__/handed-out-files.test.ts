import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';

const REPO = path.resolve(import.meta.dirname, '../../..');
const git = (...args: string[]) => execFileSync('git', ['-C', REPO, ...args], { maxBuffer: 1e9 });
const lines = (out: Buffer) => out.toString().split('\n').filter(Boolean);
const { PARTS, sourceFiles, treeHash, versionOf } = await import(path.join(REPO, 'scripts/lib/code.mjs'));

/** About the repository itself, so an unpacked archive, which has no history, skips them. */
describe.skipIf(!fs.existsSync(path.join(REPO, '.git')))('An archive of this repository', () => {
  it('says which version it is, and that nothing in it was changed', async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'handed-out-'));
    onTestFinished(() => fs.rmSync(folder, { recursive: true, force: true }));
    execFileSync('tar', ['-xf', '-', '-C', folder], { input: git('archive', '--format=tar', 'HEAD') });
    const [commit, tree] = lines(git('log', '-1', '--format=%H%n%T'));
    expect(await versionOf(folder)).toMatchObject({ commit, tree });
    // What a person builds and keeps in the folder does not count, and neither do lost file modes.
    for (const file of ['data/command-inbox.sqlite', 'server/dist/start.js', 'web/node_modules/a.js', 'my own notes.txt']) {
      fs.mkdirSync(path.dirname(path.join(folder, file)), { recursive: true });
      fs.writeFileSync(path.join(folder, file), 'mine');
    }
    fs.chmodSync(path.join(folder, 'scripts/update.sh'), 0o644);
    expect(treeHash(folder, sourceFiles(folder, PARTS))).toBe(tree);
    fs.appendFileSync(path.join(folder, 'README.md'), 'mine');
    expect(treeHash(folder, sourceFiles(folder, PARTS))).not.toBe(tree);
  });

  it('holds nothing at its top that the update command does not know', () => {
    expect(PARTS).toEqual([...new Set(lines(git('ls-files')).map((name) => name.split('/')[0]))].sort((a, b) => PARTS.indexOf(a!) - PARTS.indexOf(b!)));
  });

  it('marks the scripts for a shell as programs, and nothing else', () => {
    const programs = lines(git('ls-files', '--stage')).filter((line) => !line.startsWith('100644 ')).map((line) => line.split('\t')[1]);
    expect(programs).toEqual(lines(git('ls-files', '*.sh')));
  });
});
