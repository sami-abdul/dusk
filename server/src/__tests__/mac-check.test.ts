import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BRAND } from '@dusk/shared/brand';
import { describe, expect, it } from 'vitest';

/* What scripts/mac-check can get wrong without a Mac: the README it follows, its parts and its answer. */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const folder = path.join(root, 'scripts', 'mac-check');
const load = (file: string) => import(new URL(`../../../scripts/mac-check/lib/${file}`, import.meta.url).href);
const { commands, readme } = await load('readme.mjs');
const { PARTS } = await load('machines.mjs');
const { readResults, statusName } = await load('results.mjs');
const plan = (...args: string[]) => execFileSync(process.execPath, [path.join(folder, 'plan.mjs'), ...args], { encoding: 'utf8', env: {} });

describe('the README the Mac check types', () => {
  const text = readme(path.join(root, 'README.md'));

  it('has the sections and blocks the check follows', () => {
    expect(text.commandsOf('Build and run on either system')[0]).toEqual(['pnpm install', 'pnpm build', 'pnpm start']);
    const [tools, pnpm, unpack] = text.commandsOf('On a Mac');
    expect(tools).toEqual(['node --version', 'pnpm --version']);
    expect(pnpm.at(-1)).toBe('pnpm --version');
    expect(unpack).toHaveLength(1);
    const [, back] = text.commandsOf(`Update ${BRAND.name}`);
    expect(back).toEqual(['sh scripts/update.sh --back']);
    expect(text.commandsOf('A copy from before this command')[0]).toHaveLength(2);
  });

  it('names the two commands the check looks for in its text', () => {
    const says = (title: string) => text.all.find((section: { title: string }) => section.title === title).text;
    expect(says(`Update ${BRAND.name}`)).toMatch(/`sh scripts\/update\.sh ~[^`]+`/);
    expect(says('A copy from before this command')).toMatch(/`git pull[^`]+`/);
  });

  it('names what is gone when a section was renamed', () => {
    expect(() => text.commandsOf('On a toaster')).toThrow('0 sections named "On a toaster"');
  });

  it('is typed command by command, and a command that goes on in the next line stays one', () => {
    expect(commands('cd "$HOME" &&\nmkdir new\n\npnpm start')).toEqual(['cd "$HOME" &&\nmkdir new', 'pnpm start']);
  });
});

describe('the answer of the Mac check', () => {
  const ok = { title: 'pnpm install', state: 'ok', saw: '' };
  /** The answer when each file holds what a Mac left: `{ '1/readme': { … } }`. */
  const answer = (left: Record<string, unknown>, expected: string[], attempt?: string) => {
    const results = fs.mkdtempSync(path.join(os.tmpdir(), 'mac-check-'));
    for (const [part, result] of Object.entries(left)) {
      fs.mkdirSync(path.join(results, part), { recursive: true });
      fs.writeFileSync(path.join(results, part, 'result.json'), typeof result === 'string' ? result : JSON.stringify(result));
    }
    const { line, failed, unfinished } = readResults(results, expected, attempt);
    fs.rmSync(results, { recursive: true });
    return { line, unfinished, failed: failed.map((point: { part: string; title: string }) => `${point.part}: ${point.title}`) };
  };

  it('counts a part that left nothing as failed, and names every failed point', () => {
    const points = [{ title: 'pnpm build', state: 'failed', saw: 'no' }, { title: 'pnpm start', state: 'not reached', saw: '' }];
    expect(answer({ readme: { finished: true, points } }, ['readme', 'tests'])).toEqual({
      line: '2 of 3 points failed: readme, tests',
      failed: ['readme: pnpm build', 'tests: it left no result'],
      unfinished: ['tests'],
    });
  });

  it('counts a part that was cut off as failed, also when every point so far was ok', () => {
    expect(answer({ readme: { points: [ok] } }, ['readme'])).toEqual({
      line: '1 of 2 points failed: readme',
      failed: ['readme: it broke off after 1 points'],
      unfinished: ['readme'],
    });
    expect(answer({ readme: '{"finished": true, "poi' }, ['readme'])).toMatchObject({ failed: ['readme: it left no result'] });
  });

  it('says how many points could not be tried', () => {
    const points = [ok, { title: 'Install with nvm', state: 'skipped', saw: '' }];
    expect(answer({ readme: { finished: true, points } }, ['readme'])).toMatchObject({ line: '1 points are ok, 1 could not be tried: readme', failed: [] });
    expect(answer({ readme: { finished: true, points: [ok] } }, ['readme'])).toMatchObject({ line: 'All 1 points are ok: readme', failed: [] });
  });

  it('takes the later round of a part that ran twice', () => {
    const left = { '1/readme': { points: [ok] }, '2/readme': { finished: true, points: [ok, ok] }, '1/tests': { finished: true, points: [ok] } };
    expect(answer(left, ['readme', 'tests'])).toEqual({ line: 'All 3 points are ok: readme, tests', failed: [], unfinished: [] });
  });

  it('takes nothing an earlier attempt left when it is told which one counts', () => {
    const left = { readme: { finished: true, attempt: '1', points: [ok] }, tests: { finished: true, attempt: '2', points: [ok] } };
    expect(answer(left, ['readme', 'tests'], '2')).toMatchObject({ failed: ['readme: it left no result'], unfinished: ['readme'] });
    expect(answer(left, ['readme', 'tests'])).toMatchObject({ failed: [] });
  });

  it('speaks for the commit as a whole only after every part', () => {
    const name = `${BRAND.name.toLowerCase()}/mac`;
    expect(statusName(PARTS)).toBe(name);
    expect(statusName(['tests'])).toBe(`${name} (tests)`);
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
