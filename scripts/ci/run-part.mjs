#!/usr/bin/env node
/*
 * Runs parts of the checks and writes what happened to a folder, one small file per part.
 *
 *   node scripts/ci/run-part.mjs <folder> <part> [<part> ...]
 *
 * A part is `types`, `build`, a package with tests (`packages/shared`, `web`, `server`), or a share of
 * a package's test files, such as `server:1/2`. Ends with 1 when a part failed, after running them all.
 *
 * The log on GitHub is public. It gets test names, counts and short error messages. What the program
 * under test prints goes to a file on the machine and stays there.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { faults, share, shortText, withSecondTry } from './answer.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'checks-'));

const [folder, ...rest] = process.argv.slice(2);
const parts = rest.join(' ').split(' ').filter(Boolean);
if (!folder || parts.length === 0) {
  console.error('usage: run-part.mjs <folder> <part> [<part> ...]');
  process.exit(2);
}
fs.mkdirSync(folder, { recursive: true });

for (const part of parts) {
  const started = Date.now();
  const result = { part, ...(part === 'types' ? command('typecheck') : part === 'build' ? command('build') : testPackage(part)) };
  result.seconds = Math.round((Date.now() - started) / 1000);
  fs.writeFileSync(path.join(folder, `${part.replace(/[^a-z0-9]+/gi, '-')}.json`), JSON.stringify(result));
  if (!result.ok) process.exitCode = 1;
  print(result);
}
fs.rmSync(scratch, { recursive: true, force: true });

/** One of the commands the README names, such as `pnpm build`. */
function command(script) {
  const { code, output } = quietly('pnpm', ['run', script], root);
  if (code === 0) return { ok: true };
  const details = output.split('\n').filter((line) => /error|ERR_/i.test(line)).slice(0, 10).map((line) => shortText(inside(line)));
  return { ok: false, trouble: `pnpm ${script} failed`, details };
}

function testPackage(part) {
  const [name, which = '1/1'] = part.split(':');
  const [index, count] = which.split('/').map(Number);
  const cwd = path.join(root, name);
  const vitest = path.join(cwd, 'node_modules/.bin/vitest');

  const list = quietly(vitest, ['list', '--filesOnly', `--json=${path.join(scratch, 'files.json')}`], cwd);
  if (list.code !== 0) return { ok: false, trouble: 'the list of test files could not be read' };
  const all = JSON.parse(fs.readFileSync(path.join(scratch, 'files.json'), 'utf8')).map((entry) => entry.file);

  const run = (files, alone) => {
    const report = path.join(scratch, 'report.json');
    fs.rmSync(report, { force: true });
    const flags = ['--silent', `--reporter=${path.join(here, 'reporter.mjs')}`, ...(alone ? ['--no-file-parallelism'] : [])];
    const { code, output } = quietly(vitest, ['run', ...flags, ...files.map((file) => path.join(root, file))], cwd, { CHECKS_REPORT: report });
    const why = `vitest ended with code ${code} and named no test: ${shortText(inside(output.match(/^.*(Error|No test).*$/m)?.[0] ?? 'no reason given'))}`;
    if (!fs.existsSync(report)) return { faults: [], ran: [], tests: 0, slowFiles: [], slowTests: [], trouble: why };
    const seen = JSON.parse(fs.readFileSync(report, 'utf8'));
    const found = faults(seen, root);
    return {
      faults: found,
      ran: seen.files.map((entry) => relative(entry.file)),
      tests: seen.files.flatMap((entry) => entry.tests).filter((test) => test.state !== 'skipped').length,
      ...slow(seen),
      trouble: code !== 0 && found.length === 0 ? why : undefined,
    };
  };
  const mine = share(all.map((file) => ({ file, size: fs.statSync(file).size })), index, count);
  const { faults: failed, ran, ...rest } = withSecondTry(mine.map(relative), run);
  return { ok: failed.length === 0 && !rest.trouble, ...rest, failed, files: { all: all.map(relative), ran } };
}

/** Files and tests that took over a second, the slowest first. */
function slow(report) {
  const over = (list) => list.filter((entry) => entry.seconds > 1).sort((a, b) => b.seconds - a.seconds);
  return {
    slowFiles: over(report.files.map(({ file, seconds }) => ({ file: relative(file), seconds }))),
    slowTests: over(report.files.flatMap(({ file, tests }) => tests.map(({ name, seconds }) => ({ file: relative(file), name, seconds })))),
  };
}

function quietly(program, args, cwd, env = {}) {
  const file = path.join(scratch, 'output.log');
  const out = fs.openSync(file, 'w');
  const { status } = spawnSync(program, args, { cwd, stdio: ['ignore', out, out], env: { ...process.env, ...env } });
  fs.closeSync(out);
  return { code: status ?? 1, output: fs.readFileSync(file, 'utf8') };
}

function relative(file) {
  return path.relative(root, file);
}

/** A text without the folder of the checkout. */
function inside(text) {
  return text.replaceAll(`${root}/`, '');
}

function print(result) {
  const count = result.files ? `, ${result.tests} tests in ${result.files.ran.length} files` : '';
  console.log(`${result.ok ? 'passed' : 'FAILED'}: ${result.part}${count}, ${result.seconds} s`);
  if (result.trouble) console.log(`  ${result.trouble}`);
  for (const line of result.details ?? []) console.log(`  ${line}`);
  for (const fault of result.failed ?? []) console.log(`  failed: ${fault.where} ${fault.name}\n    ${fault.message}`);
  for (const fault of result.secondTry ?? []) console.log(`  passed on the second try: ${fault.where} ${fault.name}\n    ${fault.message}`);
  for (const { file, seconds } of (result.slowFiles ?? []).slice(0, 5)) console.log(`  ${seconds} s ${file}`);
}
