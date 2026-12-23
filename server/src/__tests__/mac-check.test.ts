import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/* What scripts/mac-check can get wrong without a Mac: the README it follows, its parts and its answer. */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const folder = path.join(root, 'scripts', 'mac-check');
const load = (file: string) => import(new URL(`../../../scripts/mac-check/lib/${file}`, import.meta.url).href);
const { commands, readme } = await load('readme.mjs');
const { readResults } = await load('results.mjs');
const plan = (...args: string[]) => execFileSync(process.execPath, [path.join(folder, 'plan.mjs'), ...args], { encoding: 'utf8', env: {} });

describe('the README the Mac check types', () => {
  const text = readme(path.join(root, 'README.md'));

  it('has the sections and blocks the check follows', () => {
    expect(text.commandsOf('Build and run on either system')[0]).toEqual(['pnpm install', 'pnpm build', 'pnpm start']);
    const [tools, pnpm, unpack] = text.commandsOf('On a Mac');
    expect(tools).toEqual(['node --version', 'pnpm --version']);
    expect(pnpm.at(-1)).toBe('pnpm --version');
    expect(unpack).toHaveLength(1);
  });

  it('names what is gone when a section was renamed', () => {
    expect(() => text.commandsOf('On a toaster')).toThrow('0 sections named "On a toaster"');
  });

  it('is typed command by command, and a command that goes on in the next line stays one', () => {
    expect(commands('cd "$HOME" &&\nmkdir new\n\npnpm start')).toEqual(['cd "$HOME" &&\nmkdir new', 'pnpm start']);
  });
});

describe('the answer of the Mac check', () => {
  it('counts a part that left nothing as failed, and names every failed point', () => {
    const results = fs.mkdtempSync(path.join(os.tmpdir(), 'mac-check-'));
    fs.mkdirSync(path.join(results, 'readme'));
    const points = [{ title: 'pnpm build', state: 'failed', saw: 'no' }, { title: 'pnpm start', state: 'not reached', saw: '' }];
    fs.writeFileSync(path.join(results, 'readme', 'result.json'), JSON.stringify({ part: 'The README', points }));
    expect(readResults(results, ['readme', 'tests'])).toMatchObject({
      line: '2 of 3 points failed: readme, tests',
      failed: [{ part: 'readme', title: 'pnpm build' }, { part: 'tests', title: 'it left no result' }],
    });
    fs.rmSync(results, { recursive: true });
  });
});

describe('the parts of the Mac check', () => {
  const parts = fs.readdirSync(path.join(folder, 'parts')).map((file) => path.basename(file, '.mjs')).sort();

  it('all have a machine and a row in the guide', () => {
    expect(/^parts=(.*)$/m.exec(plan())![1].split(',').sort()).toEqual(parts);
    const guide = fs.readFileSync(path.join(folder, 'README.md'), 'utf8');
    expect([...guide.matchAll(/^\| `([\w-]+)` \|/gm)].map((match) => match[1]).sort()).toEqual(parts);
  });

  it('run on the kind of Mac that was asked for, and an unknown one is refused by name', () => {
    expect(JSON.parse(/^machines=(.*)$/m.exec(plan('readme', 'macos-26'))![1])).toEqual([{ name: 'readme', mac: 'macos-26', parts: 'readme' }]);
    const wrong = spawnSync(process.execPath, [path.join(folder, 'plan.mjs'), 'toaster'], { encoding: 'utf8', env: {} });
    expect(wrong).toMatchObject({ status: 2, stderr: expect.stringContaining('no part named toaster') });
  });
});
