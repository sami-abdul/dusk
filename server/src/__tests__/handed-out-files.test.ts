import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { afterAll, describe, expect, it } from 'vitest';

/* What people get when they download this repository, which GitHub makes with `git archive`. */

const REPO = path.resolve(import.meta.dirname, '../../..');
const git = (...args: string[]) => execFileSync('git', ['-C', REPO, ...args], { maxBuffer: 1e9 });
const lines = (out: Buffer) => out.toString().split('\n').filter(Boolean);
const { MADE, PARTS, sourceFiles, touchedFiles, versionOf } = await import(path.join(REPO, 'scripts/lib/code.mjs'));

/** The newest commit as a person has it after they unpacked it. */
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'handed-out-'));
afterAll(() => fs.rmSync(folder, { recursive: true, force: true }));
execFileSync('tar', ['-xf', '-', '-C', folder], { input: git('archive', '--format=tar', 'HEAD') });
const files: string[] = sourceFiles(folder);

describe('The file that people get', () => {
  it('holds what a person needs to use and change it, and nothing of how it was made', () => {
    expect(fs.readdirSync(folder).sort()).toEqual([...PARTS].sort());
    expect(fs.readdirSync(path.join(folder, 'openspec'))).toEqual(['specs']);
  });

  // To mend it, say it without the path, or move the text to the part it leads to.
  it('leads to no file, folder or command of this repository that is not in it', () => {
    const withFolders = (names: string[]) => new Set(names.flatMap((name) => name.split('/').map((_, i, parts) => parts.slice(0, i + 1).join('/'))));
    const [here, all] = [withFolders(files), withFolders(lines(git('ls-files')))];
    const { scripts } = JSON.parse(fs.readFileSync(path.join(folder, 'package.json'), 'utf8')) as { scripts: object };
    const workflows = [...all].filter((name) => name.endsWith('.yml') && !here.has(name)).map((name) => path.basename(name));

    const leadOut = files.flatMap((file) => {
      const text = fs.readFileSync(path.join(folder, file), 'utf8');
      // A picture, a font or a database.
      if (text.includes('\0')) return [];
      // They name files and commands that they make up themselves.
      const isTest = file.includes('__tests__');
      const paths = [...text.matchAll(/(?<![\w~/.@$}-])(?:\.{1,2}\/)*[\w.@-]+(?:\/[\w.@-]*\w)+/g)].map(([name]) => name).filter((name) => {
        const places = [path.normalize(name), path.join(path.dirname(file), name)];
        if (places.some((at) => here.has(at))) return false;
        return places.some((at) => all.has(at)) || (!isTest && !/\/(dist|node_modules)\//.test(name)
          && /^(docs|openspec|packages|scripts|server|voice|web)\/.+\.(md|[mc]?[jt]sx?|json|sh|py|css|html)$/.test(name));
      });
      const commands = isTest ? [] : [...text.matchAll(/\bpnpm (\w+:[\w:-]+)/g)].filter(([, name]) => !(name! in scripts)).map(([command]) => command);
      return [...paths, ...commands, ...workflows.filter((name) => text.includes(name))].map((name) => `${file}: ${name}`);
    });
    expect(leadOut).toEqual([]);
  });

  it('says which version it is, and tells a changed file from what a person keeps next to it', async () => {
    const [commit, time] = lines(git('log', '-1', '--format=%H%n%ct'));
    expect(await versionOf(folder)).toMatchObject({ commit, time: Number(time) });
    for (const file of ['data/command-inbox.sqlite', 'server/dist/start.js', 'web/node_modules/a.js', 'my own notes.txt', '.claude/settings.local.json']) {
      fs.mkdirSync(path.dirname(path.join(folder, file)), { recursive: true });
      fs.writeFileSync(path.join(folder, file), 'mine');
    }
    const touched = () => touchedFiles(folder, sourceFiles(folder, PARTS));
    expect(await touched()).toEqual([]);
    fs.appendFileSync(path.join(folder, 'README.md'), 'mine');
    expect(await touched()).toEqual(['README.md']);
  });

  it('builds no tests', () => {
    for (const name of ['packages/shared', 'server', 'web']) {
      const at = path.join(folder, name);
      const read = (file: string) => ts.readConfigFile(path.join(at, file), ts.sys.readFile).config;
      expect(read('package.json').scripts.build, name).toContain('tsc -p tsconfig.build.json');
      const { fileNames } = ts.parseJsonConfigFileContent(read('tsconfig.build.json'), ts.sys, at);
      expect(fileNames.length, name).toBeGreaterThan(5);
      expect(fileNames.filter((file) => file.includes('__tests__') || file.includes('.test.')), name).toEqual([]);
    }
  });

  it('knows what a build makes in every package', () => {
    const packages = files.filter((name) => /^(packages\/[^/]+|server|web)\/package\.json$/.test(name)).map((name) => path.dirname(name));
    expect(packages.length).toBeGreaterThan(2);
    expect(MADE).toEqual(expect.arrayContaining(packages.flatMap((name) => [`${name}/node_modules`, `${name}/dist`])));
  });
});
