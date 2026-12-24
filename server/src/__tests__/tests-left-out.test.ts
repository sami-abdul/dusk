import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/* Which pushes GitHub's machines leave out: scripts/ci/look.mjs in a repository of its own, with a made-up GitHub. */

const script = fileURLToPath(new URL('../../../scripts/ci/look.mjs', import.meta.url));
const { isPass, NOT_RUN } = await import(new URL('../../../scripts/ci/answer.mjs', import.meta.url).href);
const [major, minor] = execFileSync('git', ['version'], { encoding: 'utf8' }).match(/\d+/g)!.map(Number);

type Status = { context: string; state: string; description: string; target_url: string };
type Run = { id: number; head_sha: string; head_branch: string; head_commit: { tree_id: string } };

const OWN = 50; // the number of the run that looks
let home: string;
let repository: string;
let server: http.Server;
let github: { down: boolean; statuses: Record<string, Status[]>; runs: Record<string, Run[]>; stores: string[]; published: Array<Status & { commit: string }> };

const env = () => ({
  PATH: process.env.PATH,
  HOME: home,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_SYSTEM: '/dev/null',
  ...Object.fromEntries(['AUTHOR', 'COMMITTER'].flatMap((who) => [[`GIT_${who}_NAME`, 'Test'], [`GIT_${who}_EMAIL`, 'test@example.invalid']])),
});
const git = (...args: string[]) => execFileSync('git', args, { cwd: repository, env: env(), encoding: 'utf8' }).trim();
const filesOf = (commit: string) => git('rev-parse', `${commit}^{tree}`);
const short = (commit: string) => commit.slice(0, 7);

/** A commit that holds these files, each a list of lines, on top of others. */
function commit(files: Record<string, string>, ...parents: string[]) {
  git('read-tree', '--empty');
  for (const [name, text] of Object.entries(files)) {
    fs.writeFileSync(path.join(repository, name), text.replaceAll(' ', '\n'));
    git('add', name);
  }
  return git('commit-tree', git('write-tree'), ...parents.flatMap((parent) => ['-p', parent]), '-m', 'made up');
}

const says = (commit: string, state: string, description: string, name = 'tests') =>
  (github.statuses[commit] = [{ context: `dusk/${name}`, state, description, target_url: `https://example.invalid/${name}/${short(commit)}` }, ...(github.statuses[commit] ?? [])]);
const ran = (id: number, commit: string, name = 'tests') =>
  github.runs[name].unshift({ id, head_sha: commit, head_branch: 'feat/x', head_commit: { tree_id: filesOf(commit) } });

/** What the script decides about a push: nothing when everything runs. */
async function leftOut(commit: string, { branch = 'feat/x', name = 'tests', store = '' } = {}) {
  const folder = fs.mkdtempSync(path.join(home, 'run-'));
  const [output, answer] = ['output', 'answer.json'].map((file) => path.join(folder, file));
  const { port } = server.address() as AddressInfo;
  const { stdout } = await promisify(execFile)(process.execPath, [script, answer], {
    cwd: repository,
    env: {
      ...env(), GITHUB_API_URL: `http://127.0.0.1:${port}`, GITHUB_REPOSITORY: 'made/up', GITHUB_SERVER_URL: 'https://example.invalid', GITHUB_TOKEN: 'none', GITHUB_OUTPUT: output,
      GITHUB_RUN_ID: String(OWN), GITHUB_REF_NAME: branch, GITHUB_SHA: commit, STATUS_NAME: `dusk/${name}`, STORE: store,
    },
  });
  if (fs.existsSync(output)) {
    expect(fs.readFileSync(output, 'utf8')).toBe('needed=no\n');
    return JSON.parse(fs.readFileSync(answer, 'utf8'));
  }
  expect(fs.existsSync(answer)).toBe(false);
  expect(github.published).toEqual([]);
  return { because: stdout.match(/Because (.+)\./)?.[1] };
}

// The branch stands on `start` and changes one file. Meanwhile main changes the other.
const start = { ours: 'one two three', theirs: 'one two three' };
let commits: Record<'start' | 'main' | 'newer' | 'work' | 'merge' | 'solved' | 'aside' | 'withAside' | 'backwards' | 'three' | 'landed', string>;

describe.skipIf(major * 100 + minor < 238)('a push that would only repeat tests', () => {
  beforeAll(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'dusk-left-out-'));
    repository = path.join(home, 'repository');
    fs.mkdirSync(repository);
    git('init', '-q');
    const first = commit(start);
    const main = commit({ ...start, theirs: 'one two four' }, first);
    const newer = commit({ ...start, theirs: 'one two four', more: 'five' }, main);
    const work = commit({ ...start, ours: 'zero one two three' }, first);
    const both = { ours: 'zero one two three', theirs: 'one two four' };
    const aside = commit({ ...start, theirs: 'one two six' }, first);
    commits = {
      start: first, main, newer, work, aside,
      merge: commit(both, work, main),
      solved: commit({ ...both, ours: 'zero one two' }, work, main),
      withAside: commit({ ...both, theirs: 'one two six' }, work, aside),
      backwards: commit(both, main, work),
      three: commit(both, work, main, aside),
      landed: commit(both, main),
    };
    git('update-ref', 'refs/remotes/origin/main', newer);
    server = http.createServer((request, response) => {
      const answer = (status: number, body: object) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      const { pathname, searchParams } = new URL(request.url!, 'http://made.up');
      const at = pathname.replace('/repos/made/up/', '').split('/');
      if (github.down) return answer(503, {});
      if (at[0] === 'commits') return answer(200, { statuses: github.statuses[at[1]] ?? [] });
      if (at[1] === 'caches') return answer(200, { actions_caches: github.stores.filter((key) => key === `${searchParams.get('ref')} ${searchParams.get('key')}`) });
      if (at[1] === 'workflows') return answer(200, { workflow_runs: github.runs[at[2].replace('.yml', '')].filter((run) => [null, run.head_branch].includes(searchParams.get('branch'))) });
      let sent = '';
      request.on('data', (part) => (sent += part)).on('end', () => {
        github.published.push({ commit: at[1], ...JSON.parse(sent) });
        answer(201, {});
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  });
  afterAll(() => {
    server?.close();
    fs.rmSync(home, { recursive: true, force: true });
  });
  beforeEach(() => {
    github = { down: false, statuses: {}, runs: { tests: [], commands: [] }, stores: [], published: [] };
  });

  describe('to a branch', () => {
    it('is one that brings main into a branch that has passed, and says who tests the two together', async () => {
      says(commits.work, 'success', '12 tests passed');
      expect(await leftOut(commits.merge)).toMatchObject({ commit: commits.merge, ok: true, line: NOT_RUN, failed: [], secondTry: [], details: [] });
      expect(github.published).toEqual([{ commit: commits.merge, context: 'dusk/tests', state: 'success', description: NOT_RUN, target_url: `https://example.invalid/made/up/actions/runs/${OWN}` }]);
      expect(NOT_RUN.length).toBeLessThanOrEqual(140);
    });

    it('is the next one of these too', async () => {
      says(commits.merge, 'success', NOT_RUN);
      const next = git('commit-tree', git('merge-tree', '--write-tree', commits.merge, commits.newer), '-p', commits.merge, '-p', commits.newer, '-m', 'made up');
      expect(await leftOut(next)).toMatchObject({ line: NOT_RUN });
    });

    it.each([
      ['main comes into a branch that failed', 'merge', 'failure', /has not passed$/],
      ['main comes into a branch that was never tested', 'merge', undefined, /has not passed$/],
      ['somebody solved or changed something in the merge', 'solved', 'success', /^somebody solved or changed something/],
      ['the merge brings something that is not on main', 'withAside', 'success', /is not on main$/],
      ['the branch is merged into main, not main into the branch', 'backwards', 'success', /is not on main$/],
      ['the merge has three parents', 'three', 'success', /no merge of two commits$/],
      ['it is no merge', 'work', undefined, /no merge of two commits$/],
    ] as const)('is none when %s', async (_when, what, state, why) => {
      if (state) for (const one of [commits.work, commits.main]) says(one, state, 'said before');
      expect(await leftOut(commits[what])).toEqual({ because: expect.stringMatching(why) });
    });

    it('is none when two changed the same line and somebody chose one of them', async () => {
      const other = commit({ ...start, theirs: 'one two five' }, commits.start);
      says(other, 'success', '12 tests passed');
      expect(await leftOut(commit({ ...start, theirs: 'one two five' }, other, commits.main))).toEqual({ because: expect.stringMatching(/^somebody solved/) });
    });

    it('is one that comes again after it has passed, and that answer stays', async () => {
      says(commits.merge, 'success', '14 tests passed');
      expect(await leftOut(commits.merge)).toMatchObject({ line: '14 tests passed' });
      expect(github.published).toEqual([]);
    });

    it('is none when it comes again after it has failed', async () => {
      says(commits.work, 'success', '12 tests passed');
      says(commits.merge, 'success', NOT_RUN);
      says(commits.merge, 'failure', '1 test failed: sums');
      expect(await leftOut(commits.merge)).toEqual({ because: 'this commit did not pass before' });
    });

    it('is none while GitHub does not answer', async () => {
      says(commits.work, 'success', '12 tests passed');
      github.down = true;
      expect(await leftOut(commits.merge)).toEqual({ because: expect.stringMatching(/^GitHub answered 503/) });
    });

    it('is none when git itself fails, and that is the reason it gives', async () => {
      says(commits.work, 'success', '12 tests passed');
      git('update-ref', '-d', 'refs/remotes/origin/main');
      try {
        expect(await leftOut(commits.merge)).toEqual({ because: expect.stringMatching(/^git merge-base gave no answer: fatal: /) });
      } finally {
        git('update-ref', 'refs/remotes/origin/main', commits.newer);
      }
    });

    it('leaves the commands out when their last try there has passed, or when there was none', async () => {
      says(commits.work, 'success', '12 tests passed');
      expect(await leftOut(commits.merge, { name: 'commands' })).toMatchObject({ line: NOT_RUN });
      expect(github.published).toMatchObject([{ context: 'dusk/commands', description: NOT_RUN }]);
      github.published = [];
      ran(OWN - 9, commits.start, 'commands');
      says(commits.start, 'failure', '1 test failed: updates', 'commands');
      expect(await leftOut(commits.merge, { name: 'commands' })).toEqual({ because: `the last try, on ${short(commits.start)}, has not passed` });
      ran(OWN - 1, commits.work, 'commands');
      says(commits.work, 'success', '9 tests passed', 'commands');
      ran(OWN, commits.merge, 'commands');
      expect(await leftOut(commits.merge, { name: 'commands' })).toMatchObject({ line: NOT_RUN });
    });

    it('tries the commands when they failed before on a branch with another name', async () => {
      says(commits.work, 'success', '12 tests passed');
      says(commits.work, 'failure', '1 test failed: updates', 'commands');
      expect(await leftOut(commits.merge, { name: 'commands' })).toEqual({ because: `the last try, on ${short(commits.work)}, has not passed` });
    });
  });

  describe('to main', () => {
    const main = { branch: 'main' };

    it('is one with the files of a commit that has passed, whatever ran since', async () => {
      says(commits.merge, 'success', '12 tests passed');
      ran(7, commits.merge);
      ran(8, commits.newer);
      expect(await leftOut(commits.landed, main)).toMatchObject({ ok: true, line: `The same files as the tested ${short(commits.merge)}` });
      expect(github.published).toMatchObject([
        { commit: commits.landed, state: 'success', description: `The same files as the tested ${short(commits.merge)}`, target_url: `https://example.invalid/tests/${short(commits.merge)}` },
      ]);
    });

    it('is one for which somebody has said so already, and that stays as it is', async () => {
      says(commits.landed, 'success', 'The same files as the tested abc1234');
      expect(await leftOut(commits.landed, main)).toMatchObject({ line: 'The same files as the tested abc1234' });
      expect(github.published).toEqual([]);
    });

    it.each([
      ['nothing with these files was tested', 'newer', '12 tests passed', 'success'],
      ['what was tested has failed', 'merge', '1 test failed: sums', 'failure'],
      ['what holds these files was left out itself', 'merge', NOT_RUN, 'success'],
    ] as const)('is none when %s', async (_when, what, description, state) => {
      says(commits[what], state, description);
      says(commits.landed, 'success', NOT_RUN);
      ran(7, commits[what]);
      expect(await leftOut(commits.landed, main)).toEqual({ because: 'no commit with these files has passed' });
    });

    it('is none when the packages are new, because every branch takes them from a run on main', async () => {
      says(commits.landed, 'success', 'The same files as the tested abc1234');
      github.stores = ['refs/heads/main store-1', 'refs/heads/feat/x store-2'];
      expect(await leftOut(commits.landed, { ...main, store: 'store-2' })).toEqual({ because: 'no run on main has put these packages aside' });
      expect(await leftOut(commits.landed, { ...main, store: 'store-1' })).toMatchObject({ ok: true });
    });
  });
});

describe('a green status', () => {
  it('is a pass, except on a commit that was left out', () => {
    expect(isPass({ state: 'success', description: '12 tests passed' })).toBe(true);
    expect(isPass({ state: 'success', description: 'The same files as the tested abc1234' })).toBe(true);
    expect(isPass({ state: 'success', description: null })).toBe(true);
    expect(isPass({ state: 'success', description: NOT_RUN })).toBe(false);
    expect(isPass({ state: 'failure', description: '1 test failed: sums' })).toBe(false);
    expect(isPass(undefined)).toBe(false);
  });
});
