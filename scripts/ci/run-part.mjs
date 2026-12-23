#!/usr/bin/env node
/*
 * Runs parts of the checks and writes what happened to a folder, one small file per part.
 *
 *   node scripts/ci/run-part.mjs <folder> <part> [<part> ...]
 *
 * A part is `types`, `build`, a package with tests (`packages/shared`, `web`, `server`), or a share of
 * a package's test files, such as `server:2/4`.
 *
 * The log on GitHub is public. It gets test names, counts and short error messages. What the program
 * under test prints goes to a file on the machine and stays there.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { brokenTests, share, shortText, strayError } from './answer.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
/** More failing files than this is a real fault, not a slow machine. They are not run again. */
const SECOND_TRY_LIMIT = 6;

const [folder, ...parts] = process.argv.slice(2);
if (!folder || parts.length === 0) {
  console.error('usage: run-part.mjs <folder> <part> [<part> ...]');
  process.exit(2);
}
fs.mkdirSync(folder, { recursive: true });

let allPassed = true;
for (const part of parts) {
  const started = Date.now();
  const result = { part, ...run(part) };
  result.seconds = Math.round((Date.now() - started) / 1000);
  fs.writeFileSync(path.join(folder, `${part.replace(/[^a-z0-9]+/gi, '-')}.json`), JSON.stringify(result));
  allPassed &&= result.ok;
  report(result);
}
process.exit(allPassed ? 0 : 1);

function run(part) {
  if (part === 'types') return command('typecheck');
  if (part === 'build') return command('build');
  const [dir, which = '1/1'] = part.split(':');
  const [index, count] = which.split('/').map(Number);
  const cwd = path.join(root, dir);
  const listed = capture(cwd, ['list', '--filesOnly', '--json']);
  if (listed.code !== 0) return { ok: false, trouble: 'the list of test files could not be read' };
  const all = JSON.parse(listed.out).map((entry) => entry.file);
  const sized = all.map((file) => ({ file, size: fs.statSync(file).size }));
  const mine = share(sized, index, count);
  const first = tests(cwd, mine);
  let failed = first.failed;
  let secondTry = [];
  let trouble = first.trouble;
  const again = [...new Set(failed.map((test) => test.file))];
  if (failed.length > 0 && !trouble && again.length <= SECOND_TRY_LIMIT) {
    const second = tests(cwd, again.map((file) => path.join(root, file)), ['--no-file-parallelism']);
    if (second.failed.length === 0 && !second.trouble) secondTry = failed;
    failed = second.failed;
    trouble = second.trouble;
  }
  return {
    ok: failed.length === 0 && !trouble,
    trouble,
    failed,
    secondTry,
    tests: first.tests,
    files: { all: all.map(relative), ran: first.ran },
    slowFiles: first.slowFiles,
    slowTests: first.slowTests,
  };
}

/** One of the commands the README names, such as `pnpm build`. */
function command(script) {
  const { code, log } = quietly('pnpm', ['run', script], root);
  if (code === 0) return { ok: true };
  const lines = log.split('\n').filter((line) => /error|ERR_/i.test(line)).slice(0, 10).map((line) => shortText(line, root));
  return { ok: false, trouble: `pnpm ${script} failed`, details: lines };
}

/** Runs the given test files and returns what each did. */
function tests(cwd, files, flags = []) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dusk-ci-')), 'report.json');
  const { code, log } = quietly(
    path.join(cwd, 'node_modules/.bin/vitest'),
    ['run', '--silent', '--reporter=dot', '--reporter=json', `--outputFile.json=${file}`, ...flags, ...files],
    cwd,
  );
  if (!fs.existsSync(file)) {
    return { failed: [], tests: 0, ran: [], slowFiles: [], slowTests: [], trouble: `the tests ended with code ${code} and no report` };
  }
  const report = JSON.parse(fs.readFileSync(file, 'utf8'));
  const failed = brokenTests(report, root);
  return {
    failed,
    tests: report.numTotalTests,
    ran: report.testResults.map((entry) => relative(entry.name)),
    ...slow(report),
    trouble: code !== 0 && failed.length === 0 ? strayError(log, root) : undefined,
  };
}

/** Files and tests that took over a second, the slowest first. */
function slow(report) {
  const over = (list) => list.filter((entry) => entry.seconds > 1).sort((a, b) => b.seconds - a.seconds);
  const seconds = (ms) => Math.round((ms ?? 0) / 100) / 10;
  return {
    slowFiles: over(report.testResults.map((file) => ({ file: relative(file.name), seconds: seconds(file.endTime - file.startTime) }))),
    slowTests: over(
      report.testResults.flatMap((file) =>
        file.assertionResults.map((test) => ({ file: relative(file.name), name: test.fullName, seconds: seconds(test.duration) })),
      ),
    ),
  };
}

function capture(cwd, args) {
  const done = spawnSync(path.join(cwd, 'node_modules/.bin/vitest'), args, { cwd, encoding: 'utf8', maxBuffer: 1 << 26 });
  return { code: done.status, out: done.stdout };
}

function quietly(program, args, cwd) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dusk-ci-')), 'output.log');
  const out = fs.openSync(file, 'w');
  const done = spawnSync(program, args, { cwd, stdio: ['ignore', out, out] });
  fs.closeSync(out);
  return { code: done.status ?? 1, log: fs.readFileSync(file, 'utf8') };
}

function relative(file) {
  return path.relative(root, file);
}

function report(result) {
  const count = result.tests === undefined ? '' : `, ${result.tests} tests in ${result.files.ran.length} files`;
  console.log(`${result.ok ? 'passed' : 'FAILED'}: ${result.part}${count}, ${result.seconds} s`);
  if (result.trouble) console.log(`  ${result.trouble}`);
  for (const line of result.details ?? []) console.log(`  ${line}`);
  for (const test of result.failed ?? []) console.log(`  failed: ${test.where} ${test.name}\n    ${test.message}`);
  for (const test of result.secondTry ?? []) console.log(`  passed on the second try: ${test.where} ${test.name}\n    ${test.message}`);
  for (const { file, seconds } of (result.slowFiles ?? []).slice(0, 5)) console.log(`  ${seconds} s ${file}`);
}
