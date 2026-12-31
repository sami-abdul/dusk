import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

/* The rules in scripts/ci and .github/workflows: what counts as a pass, and what a public repository must never do. */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const { faults, newestResults, onEach, ranInAttempt, share, shortText, SLOW_FILES, uiFaults, withSecondTry, ...rules } = await import(new URL('../../../scripts/ci/answer.mjs', import.meta.url).href);
const decide = (results: object[]) => rules.decide(results, ['types', 'build', 'packages/shared', 'server', 'web']);

const passed = (part: string, files?: string[]) => ({ part, ok: true, ...(files ? { tests: files.length, files: { all: files, ran: files } } : {}) });
const everything = () => [passed('types'), passed('build'), passed('web', ['w']), passed('packages/shared', ['p']), passed('server', ['a', 'b'])];
const fault = (file: string, name = 'does it') => ({ file, where: `${file}:1`, name, message: 'no' });

describe('a failed look at the app in a browser', () => {
  it.each(['pass', 'fail'])('keeps the first failure until the second try ends in a %s', (outcome) => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-result-'));
    try {
      // Stand in for pnpm. At the start of the retry, copy what GitHub would upload if the step ended here.
      fs.writeFileSync(path.join(cwd, 'pnpm'), `#!/bin/sh
case "$E2E_FAILED_PICTURE" in
  *try-1-failed.png)
    echo 'FAILED  open the inbox'
    echo 'E2E_UI_SMOKE_FAILED: Error: missing button'
    echo 'other output'
    exit 1 ;;
esac
/bin/cp results/ui.json interrupted.json
if [ "$OUTCOME" = pass ]; then exit 0; fi
echo 'FAILED  open settings'
echo 'E2E_UI_SMOKE_FAILED: Error: missing heading'
exit 1
`, { mode: 0o755 });
      const run = spawnSync(process.execPath, [path.join(root, 'scripts/ci/run-part.mjs'), 'results', 'ui'], {
        cwd, env: { PATH: cwd, TMPDIR: cwd, OUTCOME: outcome }, encoding: 'utf8',
      });
      expect(run.status).toBe(outcome === 'pass' ? 0 : 1);
      expect(run.stdout.split('\n')[0]).toBe('Retrying the app in a browser > open the inbox: Error: missing button');
      expect(run.stdout).not.toContain('other output');
      const answer = (file: string) => rules.decide([JSON.parse(fs.readFileSync(path.join(cwd, file), 'utf8'))], ['ui']);
      const interrupted = answer('interrupted.json');
      expect(interrupted).toMatchObject({
        ok: false, line: 'ui: second try did not finish. First failure: the app in a browser > open the inbox',
        details: ['ui: Error: missing button'],
      });
      expect(JSON.stringify(interrupted)).not.toContain('other output');
      const final = answer('results/ui.json');
      expect(final.trouble).toEqual([]);
      if (outcome === 'pass') expect(final).toMatchObject({ ok: true, secondTry: [{ message: 'Error: missing button' }] });
      else expect(final).toMatchObject({ ok: false, failed: [{ name: 'the app in a browser > open settings', message: 'Error: missing heading' }] });
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  it('names the flow and the check that failed', () => {
    const output = 'ok  inbox (812 ms)\nFAILED  comms on a phone\nPage errors: []\nE2E_UI_SMOKE_FAILED: Error: Timed out: the list\n    at waitFor (x.mjs:1)\n';
    expect(uiFaults(output, 'ui.mjs')).toEqual([
      { file: 'ui.mjs', where: 'ui.mjs', name: 'the app in a browser > comms on a phone', message: 'Error: Timed out: the list' },
    ]);
  });

  it('is a failure too when it never came to a flow', () => {
    const unloaded = 'file:///x.mjs:3\n  throw new Error(said);\n  ^\n\nTypeError: it cannot be loaded\n    at x.mjs:3\n';
    expect(uiFaults(unloaded, 'ui.mjs')).toMatchObject([{ message: 'TypeError: it cannot be loaded' }]);
    expect(uiFaults('', 'ui.mjs')).toMatchObject([{ file: 'ui.mjs', message: 'no message' }]);
  });
});

describe('the shares of a package', () => {
  const files = Array.from({ length: 23 }, (_, i) => ({ file: `f${i}`, size: (i * 37) % 90 }));

  it('hold every test file exactly once, however many there are', () => {
    for (const count of [1, 2, 3, 7, 30]) {
      const all = Array.from({ length: count }, (_, i) => share(files, i + 1, count)).flat();
      expect(all.sort()).toEqual(files.map(({ file }) => file).sort());
    }
  });

  it('are the same on every machine, whatever order the files are listed in', () => {
    expect(share([...files].reverse(), 2, 3)).toEqual(share(files, 2, 3));
  });

  it('carry about the same load', () => {
    const load = (index: number) => files.filter(({ file }) => share(files, index, 3).includes(file)).reduce((sum, { size }) => sum + size, 0);
    expect(Math.max(load(1), load(2), load(3)) - Math.min(load(1), load(2), load(3))).toBeLessThan(90);
  });

  it('go by the measured seconds of a file before its size', () => {
    const slow = [90, 80, 70].map((seconds, i) => ({ file: `slow${i}`, size: 1, seconds }));
    const shares = [1, 2, 3].map((index) => share([...files, ...slow], index, 3));
    expect(shares.map((list) => list.filter((file: string) => file.startsWith('slow')))).toEqual([['slow0'], ['slow1'], ['slow2']]);
  });

  it('keep the slowest test files of the server apart', () => {
    const listed = Object.keys(SLOW_FILES);
    // A file that is gone or has another name leaves the list.
    expect(listed.filter((file) => !fs.existsSync(path.join(root, file)))).toEqual([]);
    const all = fs.readdirSync(path.join(root, 'server'), { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.test.ts') && !file.includes('node_modules'))
      .map((file) => path.posix.join('server', file.replaceAll(path.sep, '/')))
      .map((file) => ({ file, size: fs.statSync(path.join(root, file)).size, seconds: SLOW_FILES[file] }));
    const slowest = listed.sort((a, b) => SLOW_FILES[b] - SLOW_FILES[a]).slice(0, 3);
    expect(slowest.map((file) => [1, 2, 3].find((index) => share(all, index, 3).includes(file))).sort()).toEqual([1, 2, 3]);
  });
});

describe('the answer for a commit', () => {
  it('is a pass when every part passed and every test file ran', () => {
    expect(decide(everything())).toMatchObject({ ok: true, line: '4 tests passed' });
  });

  it.each(['types', 'build', 'web', 'packages/shared', 'server'])('is a failure when %s never reported', (part) => {
    const answer = decide(everything().filter((result) => result.part !== part));
    expect(answer.ok).toBe(false);
    expect(answer.trouble).toEqual([`${part}: did not finish`]);
  });

  it('is a failure when no part reported, or nobody said which parts are needed', () => {
    expect(decide([]).ok).toBe(false);
    expect(rules.decide(everything(), []).ok).toBe(false);
  });

  it('counts every test once when the server tests come in shares', () => {
    const shares = ['a', 'b', 'c'].map((file, i) => ({ part: `server:${i + 1}/3`, ok: true, tests: 5, files: { all: ['a', 'b', 'c'], ran: [file] } }));
    const others = everything().slice(0, 4);
    expect(decide([...others, ...shares])).toMatchObject({ ok: true, tests: 17 });
    // Whichever is missing is named, and so is each of two.
    expect(decide([...others, shares[0], shares[2]])).toMatchObject({ ok: false, line: 'server:2/3: did not finish; server: 1 of 3 test files did not run' });
    expect(decide([...others, shares[1]]).trouble).toEqual(['server:1/3: did not finish', 'server:3/3: did not finish', 'server: 2 of 3 test files did not run']);
    const onOldest = shares.slice(1).map((result) => ({ ...result, part: `oldest-node ${result.part}` }));
    expect(rules.decide(onOldest, ['oldest-node server']).trouble).toEqual(['oldest-node server:1/3: did not finish', 'oldest-node server: 1 of 3 test files did not run']);
  });

  it('is a failure when a part left out some of its test files', () => {
    const some = { part: 'server', ok: true, tests: 1, files: { all: ['a', 'b', 'c'], ran: ['a'] } };
    expect(decide([...everything().slice(0, 4), some])).toMatchObject({ ok: false, trouble: ['server: 2 of 3 test files did not run'] });
  });

  it('needs every part from every machine when several run the same parts', () => {
    const needs = onEach(['oldest-node', 'archive'], ['build', 'server']);
    const results = ['oldest-node build', 'oldest-node server', 'archive build'].map((part) => passed(part, ['a']));
    expect(rules.decide([...results, passed('archive server', ['a'])], needs).ok).toBe(true);
    expect(rules.decide(results, needs)).toMatchObject({ ok: false, trouble: ['archive server: did not finish'] });
    expect(onEach([], ['build', 'server'])).toEqual(['build', 'server']);
  });

  it('names the first failing test in the status and all of them in the list', () => {
    const failed = [fault('b', 'keeps the draft'), fault('b', 'sends it once')];
    const answer = decide([...everything().slice(0, 4), { ...passed('server', ['a', 'b']), ok: false, failed }]);
    expect(answer).toMatchObject({ ok: false, line: '2 tests failed: keeps the draft', failed });
  });

  it('says what broke when the types fail, and still names a failing test next to it', () => {
    const types = { part: 'types', ok: false, trouble: 'pnpm typecheck failed', details: ['src/a.ts(1,14): error TS2322'] };
    const web = { ...passed('web', ['w']), ok: false, failed: [fault('w', 'keeps the draft')] };
    const answer = decide([types, everything()[1], web, ...everything().slice(3)]);
    expect(answer).toMatchObject({ ok: false, line: '1 test failed: keeps the draft; types: pnpm typecheck failed' });
    expect(answer.details).toEqual(['types: src/a.ts(1,14): error TS2322']);
  });

  it('is a failure when a part failed and gave no reason', () => {
    expect(decide([{ part: 'types', ok: false }, ...everything().slice(1)])).toMatchObject({ ok: false, trouble: ['types: failed without a reason'] });
  });

  it('stays a pass and counts the tests that needed a second try', () => {
    const answer = decide([...everything().slice(0, 4), { ...passed('server', ['a']), secondTry: [fault('a')] }]);
    expect(answer).toMatchObject({ ok: true, line: '3 tests passed, 1 file on the second try', secondTry: [fault('a')] });
  });

  it('keeps slashes and leaves out emoji, which GitHub refuses in a status', () => {
    const failed = [fault('a', 'GET /api/cards takes a "Yes 👍"')];
    const answer = decide([...everything().slice(0, 3), { part: 'server', ok: false, failed }]);
    expect(answer.line).toBe('1 test failed: GET /api/cards takes a "Yes ?"; packages/shared: did not finish');
    expect(answer.failed).toEqual(failed);
  });

  it('never cuts an emoji in half', () => {
    const name = `${'x'.repeat(58)}👍 and more`;
    expect(decide([{ part: 'server', ok: false, failed: [fault('a', name)], trouble: '👍' }]).line).toMatch(/^[\u0000-\ud7ff\ue000-\uffff]+$/);
  });

  it('fits in a commit status', () => {
    const parts = everything().map((result) => ({ ...result, ok: false, trouble: 'x'.repeat(50) }));
    expect(decide([...parts, { part: 'more', ok: false, failed: [fault('a', 'x'.repeat(300))] }]).line).toHaveLength(140);
  });

  it('is a failure when a job was cancelled, even if older results are present', () => {
    const answer = rules.decide(everything(), ['types', 'build', 'packages/shared', 'server', 'web'], { cancelled: ['server 1 of 3'] });
    expect(answer).toMatchObject({ ok: false, trouble: ['server 1 of 3: cancelled'] });
  });
});

describe('results across attempts of a run', () => {
  const groups = {
    'server 1 of 3': 'server-1',
    'server 2 of 3': 'server-2',
    'server 3 of 3': 'server-3',
    'types, build, start, web, shared, ui': 'rest',
  };

  it('takes the newest attempt of each part group and keeps passing groups from earlier attempts', () => {
    const entries = [
      'result-1-server-1',
      'result-1-server-1/server-1-3.json',
      'result-1-server-2',
      'result-1-server-2/server-2-3.json',
      'result-1-server-3',
      'result-1-server-3/server-3-3.json',
      'result-1-rest',
      'result-1-rest/types.json',
      'result-1-rest/ui.json',
      'result-1-rest/screen-where-try-1-failed.png',
      'result-2-rest',
      'result-2-rest/types.json',
      'result-2-rest/ui.json',
      'result-2-rest/attempt',
    ];
    expect(newestResults(entries, { attempt: 2, ran: new Set(['rest']) })).toEqual([
      'result-1-server-1/server-1-3.json',
      'result-1-server-2/server-2-3.json',
      'result-1-server-3/server-3-3.json',
      'result-2-rest/types.json',
      'result-2-rest/ui.json',
    ]);
  });

  it('drops older results of any job that ran in this attempt and failed or timed out before uploading', () => {
    const { ran, cancelled } = ranInAttempt([
      { name: 'server 1 of 3', started_at: '2026-12-24T22:53:24Z', conclusion: 'success' },
      { name: 'server 2 of 3', started_at: '2026-12-24T22:58:05Z', conclusion: 'cancelled' },
      { name: 'server 3 of 3', started_at: '2026-12-24T22:53:25Z', conclusion: 'success' },
      { name: 'types, build, start, web, shared, ui', started_at: '2026-12-24T22:58:02Z', conclusion: 'failure' },
    ], '2026-12-24T22:58:00Z', groups);
    expect([...ran].sort()).toEqual(['rest', 'server-2']);
    expect(cancelled).toEqual(['server 2 of 3']);

    // Neither server-2 nor rest uploaded in attempt 2 (lost runner / job timeout), while attempt 1 results remain.
    const entries = [
      'result-1-server-1/server-1-3.json',
      'result-1-server-2/server-2-3.json',
      'result-1-server-3/server-3-3.json',
      'result-1-rest/types.json',
      'result-1-rest/ui.json',
    ];
    expect(newestResults(entries, { attempt: 2, ran })).toEqual([
      'result-1-server-1/server-1-3.json',
      'result-1-server-3/server-3-3.json',
    ]);
  });

  it('treats a missing job in the API response as having run in this attempt', () => {
    const { ran, cancelled } = ranInAttempt([
      { name: 'server 1 of 3', started_at: '2026-12-24T22:53:24Z', conclusion: 'success' },
    ], '2026-12-24T22:58:00Z', groups);
    expect([...ran].sort()).toEqual(['rest', 'server-2', 'server-3']);
    expect(cancelled).toEqual([]);
  });

  it('drops all older files of a group when a newer attempt finished fewer parts or none', () => {
    const partial = [
      'result-1-rest/types.json',
      'result-1-rest/ui.json',
      'result-2-rest/types.json',
    ];
    expect(newestResults(partial)).toEqual(['result-2-rest/types.json']);

    const failedEarly = [
      'result-1-rest',
      'result-1-rest/types.json',
      'result-1-rest/ui.json',
      'result-2-rest',
      'result-2-rest/attempt',
    ];
    expect(newestResults(failedEarly)).toEqual([]);
  });

  it('compares attempt numbers numerically and keeps flat JSON files', () => {
    const entries = [
      'commands.json',
      'versions-2-oldest-node/oldest-node-install.json',
      'versions-10-oldest-node/oldest-node-install.json',
      'result-1-server-1\\server-1-3.json',
    ];
    expect(newestResults(entries)).toEqual([
      'commands.json',
      'versions-10-oldest-node/oldest-node-install.json',
      'result-1-server-1/server-1-3.json',
    ]);
  });
});

describe('a second try', () => {
  it('runs only the failing files again, alone, and keeps the names of what passed then', () => {
    const run = vi.fn().mockReturnValueOnce({ faults: [fault('b', 'one'), fault('b', 'two'), fault('c')], tests: 9 }).mockReturnValueOnce({ faults: [fault('c')], tests: 3 });
    expect(withSecondTry(['a', 'b', 'c'], run)).toEqual({ faults: [fault('c')], secondTry: [fault('b', 'one'), fault('b', 'two')], tests: 9 });
    expect(run.mock.calls).toEqual([[['a', 'b', 'c'], false], [['b', 'c'], true]]);
  });

  it('claims no pass for a test whose file did not load the second time', () => {
    const run = vi.fn().mockReturnValueOnce({ faults: [fault('b', 'one')] }).mockReturnValueOnce({ faults: [fault('b', '(the whole file)')] });
    expect(withSecondTry(['a', 'b'], run)).toEqual({ faults: [fault('b', '(the whole file)')], secondTry: [] });
  });

  it('is not needed when nothing failed', () => {
    const run = vi.fn().mockReturnValue({ faults: [], tests: 9 });
    expect(withSecondTry(['a'], run)).toEqual({ faults: [], secondTry: [], tests: 9 });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('is not given to more than six failing files', () => {
    const seven = Array.from({ length: 7 }, (_, i) => fault(`f${i}`));
    const run = vi.fn().mockReturnValue({ faults: seven });
    expect(withSecondTry(['a'], run).faults).toHaveLength(7);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('is not given when the tests could not run', () => {
    const run = vi.fn().mockReturnValue({ faults: [], trouble: 'no report' });
    expect(withSecondTry(['a'], run).trouble).toBe('no report');
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('that cannot run keeps the names from the first one', () => {
    const run = vi.fn().mockReturnValueOnce({ faults: [fault('a')] }).mockReturnValueOnce({ faults: [], trouble: 'no report' });
    expect(withSecondTry(['a'], run)).toEqual({ faults: [fault('a')], trouble: 'second try: no report', secondTry: [] });
  });

  it('never clears an error that names no file', () => {
    const run = vi.fn().mockReturnValueOnce({ faults: [fault('', 'stray'), fault('a')] }).mockReturnValueOnce({ faults: [] });
    expect(withSecondTry(['a', 'b'], run)).toMatchObject({ faults: [fault('', 'stray')], secondTry: [fault('a')] });
    expect(run.mock.calls[1]).toEqual([['a'], true]);
    const only = vi.fn().mockReturnValue({ faults: [fault('', 'stray')] });
    expect(withSecondTry(['a'], only)).toMatchObject({ faults: [fault('', 'stray')], secondTry: [] });
    expect(only).toHaveBeenCalledTimes(1);
  });
});

describe('what went wrong in a test run', () => {
  const file = '/work/dusk/server/src/a.test.ts';
  const entry = (more: object) => ({ files: [{ file, passed: false, seconds: 1, tests: [], setup: [], ...more }], stray: [] });

  it('names a failing test with its line, and no folder of the machine', () => {
    const error = { message: 'expected 1 to be 2', stack: `Error: expected 1 to be 2\n    at lib.js:3:1\n    at ${file}:41:7` };
    expect(faults(entry({ tests: [{ name: 'sums > adds', state: 'failed', ...error }, { name: 'fine', state: 'passed' }] }), '/work/dusk')).toEqual([
      { file: 'server/src/a.test.ts', where: 'server/src/a.test.ts:41', name: 'sums > adds', message: 'expected 1 to be 2' },
    ]);
  });

  it('covers a test that never ended, cleanup, a file that did not load, and an error outside any test', () => {
    const names = (report: object) => faults(report, '/work/dusk').map(({ name, message }: { name: string; message: string }) => `${name}: ${message}`);
    expect(names(entry({ tests: [{ name: 'waits', state: 'pending' }] }))).toEqual(['waits: never ended']);
    expect(names(entry({ setup: [{ name: 'sums', message: 'boom', stack: '' }] }))).toEqual(['sums (setup or cleanup): boom']);
    expect(names(entry({ setup: [{ name: '', message: 'Cannot find x', stack: '' }] }))).toEqual(['(the whole file): Cannot find x']);
    expect(names(entry({}))).toEqual(['(the whole file): failed without a message']);
    expect(names({ files: [], stray: [{ file, message: 'nobody caught this', stack: '' }] })).toEqual(['(outside any test): nobody caught this']);
    expect(faults({ files: [], stray: [{ message: 'a worker ended' }] }, '/work/dusk')).toEqual([
      { file: '', where: '(unknown file)', name: '(outside any test)', message: 'a worker ended' },
    ]);
  });

  it('is one short line without the folder of the machine', () => {
    const message = `\u001b[31mfirst\u001b[39m in /work/dusk/web/a.ts and /work/dusk/web/b.ts\nsecond`;
    expect(faults(entry({ tests: [{ name: 'x', state: 'failed', message, stack: '' }] }), '/work/dusk')[0].message).toBe('first in web/a.ts and web/b.ts');
    expect(shortText('y'.repeat(500))).toHaveLength(200);
  });
});

const workflowFolder = path.join(root, '.github/workflows');
describe.skipIf(!fs.existsSync(workflowFolder))('the workflows of a public repository', () => {
  const names = fs.existsSync(workflowFolder) ? fs.readdirSync(workflowFolder) : [];
  const workflows = names.map((name) => [name, fs.readFileSync(path.join(workflowFolder, name), 'utf8').replace(/(^|\s)#.*$/gm, '')]);
  const jobsOf = (text: string) => text.slice(text.search(/^jobs:$/m)).split(/^ {2}(?=[\w-]+:$)/m).slice(1);

  it.each(workflows)('%s uses only GitHub\'s own actions, each at a full commit hash', (_name, text) => {
    const uses = [...text.matchAll(/^[ -]*uses:\s*(\S+)/gm)].map((match) => match[1]);
    expect(uses.length).toBeGreaterThan(0);
    for (const action of uses) expect(action).toMatch(/^actions\/[\w./-]+@[0-9a-f]{40}$/);
  });

  it.each(workflows)('%s holds no secret and never runs a fork\'s code with our rights', (_name, text) => {
    expect(text).not.toMatch(/\bsecrets\b|pull_request|workflow_run|issue_comment/);
  });

  it.each(workflows)('%s starts from no permissions and gives every job a time limit', (name, text) => {
    expect(text).toMatch(/^permissions: \{\}$/m);
    expect(jobsOf(text).length).toBeGreaterThan(0);
    for (const job of jobsOf(text)) {
      if (name === 'tests.yml' && job.startsWith('part:')) {
        const lines = job.split('\n');
        expect(lines).toContain("    timeout-minutes: ${{ matrix.id == 'rest' && 16 || 10 }}");
        expect(lines).toContain("        timeout-minutes: ${{ matrix.id == 'rest' && 13 || 7 }}");
      } else expect(job).toMatch(/^ {4}timeout-minutes: \d+$/m);
      const granted = job.match(/^ {4}permissions:\n((?: {6}.*\n)*)/m)?.[1].trim().split(/\s*\n\s*/) ?? [];
      // The one job that puts a build of T3's interface into a release, and the one that sees which are missing.
      const publishes = name === 't3-build.yml' && job.startsWith('publish:') ? ['contents: write', 'issues: write'] : name === 't3-builds.yml' ? ['issues: read'] : [];
      expect(['actions: read', 'contents: read', 'statuses: read', 'statuses: write', 'actions: write', ...publishes]).toEqual(expect.arrayContaining(granted));
      expect(job).not.toMatch(/permissions: \S/);
      // Only a job that installs nothing may write.
      if (granted.some((right) => right.endsWith(': write'))) expect(job).not.toMatch(/(?<![\w-])(?:pnpm|npm|npx|corepack)(?![\w-])/);
    }
  });

  // Every job can write one, also a job without rights that runs other people's code. Whoever reads it later runs that.
  it.each(workflows)('%s keeps and takes no cache', (_name, text) => {
    expect(text).not.toMatch(/actions\/cache|^\s*(?:cache|cache-dependency-path|restore-keys):|package-manager-cache: (?!false$)/m);
    expect(text.match(/actions\/setup-node@/g)?.length ?? 0).toBe(text.match(/package-manager-cache: false$/gm)?.length ?? 0);
  });

  const jobsIn = (name: string) => new Map(jobsOf(workflows.find(([file]) => file === name)?.[1] ?? '').map((job) => [job.slice(0, job.indexOf(':')), job]));

  it('t3-builds.yml looks with every push to main, since GitHub can leave out what the clock should start', () => {
    const text = workflows.find(([name]) => name === 't3-builds.yml')?.[1] ?? '';
    // No filter by paths or anything else under the push.
    expect(text).toMatch(/^on:\n\s+schedule:\n\s+- cron: .+\n {2}push:\n {4}branches: \[main\]\n {2}workflow_dispatch:$/m);
  });

  it('t3-builds.yml only looks and starts runs, by itself only when it was switched on', () => {
    const jobs = jobsIn('t3-builds.yml');
    expect([...jobs.keys()]).toEqual(['look']);
    expect(jobs.get('look')).toContain("(vars.T3_BUILDS == 'on' || github.event_name == 'workflow_dispatch')");
    expect(jobs.get('look')!.match(/^ +(?:- )?run: .*$/gm)?.map((line) => line.trim())).toEqual(['run: node scripts/t3-builds/look.mjs']);
  });

  it('t3-build.yml makes one version, gives other people\'s code no rights, and publishes only on main and only when it was switched on', () => {
    const text = workflows.find(([name]) => name === 't3-build.yml')?.[1] ?? '';
    const jobs = jobsIn('t3-build.yml');
    for (const name of ['build', 'linux', 'mac']) {
      expect(jobs.get(name)).toMatch(/steps:/);
      expect(jobs.get(name)).not.toMatch(/permissions:|github\.token/);
    }
    // The files of a run can be written by the code it built, so a second version in it, or a file of another run, would be at its mercy.
    expect(text).not.toMatch(/matrix|run-id:|github-token:/);
    expect(jobs.get('publish')).toContain("vars.T3_BUILDS == 'on' && github.ref == 'refs/heads/main'");
    expect(jobs.get('publish')!.match(/^ +(?:- )?run: .*$/gm)?.map((line) => line.trim())).toEqual(['run: node scripts/t3-builds/publish.mjs results']);
    expect(text).toMatch(/^ {2}group: t3-build-\$\{\{ inputs\.version && inputs\.line \|\| 'lists' \}\}\n {2}queue: max$/m);
    expect(text).toContain("options: ['1', '2', '3', '4']");
  });

  it.each(workflows.filter(([name]) => ['tests.yml', 'commands.yml'].includes(name)))('%s runs everything unless its look says that nothing is needed', (name, text) => {
    const [look, ...others] = jobsOf(text);
    // It never looks at a run that somebody starts again, and on a branch only at a merge that the merge line did not push.
    const when = look.replace(/\s+/g, ' ');
    expect(when).toMatch(/^look: if: /);
    expect(when).toContain(
      "github.run_attempt == 1 && (github.ref == 'refs/heads/main' || vars.MERGE_LINE == 'true' && startsWith(github.event.head_commit.message, 'Merge ') && !contains(github.event.head_commit.message, 'for the merge line'))",
    );
    if (name === 'commands.yml') expect(when).toContain("github.event_name == 'push' && ");
    expect(others.length).toBeGreaterThan(1);
    for (const job of others) {
      expect(job).toMatch(/^ {4}needs: (?:look|\[look, \w+\])$/m);
      expect(job).toMatch(/^ {4}if: \$\{\{ !cancelled\(\) && needs\.look\.outputs\.needed != 'no' && /m);
    }
  });

  it.each([
    ['tests.yml', 'result-*', 'types, build, start, web, shared, ui=rest'],
    ['versions.yml', 'versions-*', 'oldest-node=oldest-node'],
  ])('%s loads all attempts for its answer and maps its jobs', (name, pattern, jobEntry) => {
    const text = workflows.find(([file]) => file === name)?.[1] ?? '';
    expect(text).toContain(`pattern: ${pattern}`);
    expect(text).not.toContain(`pattern: ${pattern.replace('*', '${{ github.run_attempt }}-*')}`);
    expect(text).toContain('actions: read');
    expect(text).toContain(jobEntry);
  });

  it('tests.yml runs every share of the server tests, and its answer knows each job', () => {
    const text = workflows.find(([file]) => file === 'tests.yml')?.[1] ?? '';
    const jobs = [...text.matchAll(/\{ name: (?:'([^']+)'|([^,]+)), id: ([\w-]+), parts: (.+?) \}/g)].map(([, quoted, bare, id, parts]) => ({ name: quoted ?? bare, id, parts }));
    const shares = jobs.map(({ parts }) => parts.match(/server:(\d+)\/(\d+)/)).filter((match) => match !== null);
    expect(shares.length).toBeGreaterThan(1);
    expect(shares.map(([, index, count]) => `${index}/${count}`)).toEqual(shares.map((_, i) => `${i + 1}/${shares.length}`));
    const known = text.match(/^ +JOBS: \|\n((?: {12}\S.*\n)+)/m)?.[1].trim().split(/\n\s*/);
    expect(known).toEqual(jobs.map(({ name, id }) => `${name}=${id}`));
  });
});
