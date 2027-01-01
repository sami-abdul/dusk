#!/usr/bin/env node
/*
 * Runs parts of the checks on the folder it is called in, which can be an unpacked archive, and writes
 * what happened to another folder, one small file per part.
 *
 *   [MACHINE=<name>] node scripts/ci/run-part.mjs <folder> <part> [<part> ...]
 *
 * A part is `types`, `build`, a package with tests (`packages/shared`, `web`, `server`), a share of a
 * package's test files, such as `server:1/3`, `ui`, the look at the built app in a real browser, or
 * `install` and `start`, the commands of the README. Ends with 1 when a part failed, after running them
 * all. Only a failed install ends it at once. MACHINE is the name in front of every result, for when
 * several machines run the same parts.
 *
 * The log on GitHub is public. It gets test names, counts and short error messages. What the program
 * under test prints goes to a file on the machine and stays there, except a few lines of a failed `start`.
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { faults, share, shortText, SLOW_FILES, uiFaults, withSecondTry } from './answer.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = process.cwd();
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'checks-'));
const { MACHINE } = process.env;

const [folder, ...rest] = process.argv.slice(2);
const parts = rest.join(' ').split(' ').filter(Boolean);
if (!folder || parts.length === 0) {
  console.error('usage: run-part.mjs <folder> <part> [<part> ...]');
  process.exit(2);
}
fs.mkdirSync(folder, { recursive: true });

const commands = { types: () => command('typecheck'), build: () => command('build'), install, start, ui };
const notBuilt = { ok: false, trouble: 'not tried, because the build failed' };
let built = true;
for (const part of parts) {
  const started = Date.now();
  const result = save(part, started, await (commands[part]?.(started) ?? testPackage(part)));
  if (!result.ok) process.exitCode = 1;
  print(result);
  if (part === 'install' && !result.ok) break;
  if (part === 'build') built = result.ok;
}
fs.rmSync(scratch, { recursive: true, force: true });

/** A timeout while writing the final answer must leave the first failure intact. */
function save(part, started, answer) {
  const result = { part: MACHINE ? `${MACHINE} ${part}` : part, ...answer };
  if (MACHINE) for (const list of ['failed', 'secondTry']) result[list] = result[list]?.map((fault) => ({ ...fault, name: `${MACHINE}: ${fault.name}` }));
  result.seconds = Math.round((Date.now() - started) / 1000);
  const file = path.join(folder, `${result.part.replace(/[^a-z0-9]+/gi, '-')}.json`);
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(result));
  fs.renameSync(`${file}.tmp`, file);
  return result;
}

/** `pnpm install` as a person types it. On a machine for tests pnpm is stricter, unless CI is `false`. */
function install() {
  const { code, output } = quietly('pnpm', ['install'], root, { CI: 'false' });
  // pnpm 11 warns about a setting for pnpm 12 before it says its version.
  const versions = `Node ${process.version} and pnpm ${quietly('pnpm', ['--version'], root).output.trim().split('\n').at(-1)}`;
  return code === 0 ? { ok: true, details: [versions] } : { ok: false, trouble: 'pnpm install failed', details: [versions, ...errorsIn(output)] };
}

/** Try a newcomer's first start without settings, then a separate start with a Flow list. */
async function start() {
  if (!built) return notBuilt;
  const first = await startOnce();
  if (!first.ok) return first;
  return startOnce({ version: 1, made: new Date().toISOString(), from: 'Northwind' });
}

async function startOnce(sample) {
  const home = fs.mkdtempSync(path.join(scratch, 'home-'));
  const port = await freePort();
  const env = { PATH: process.env.PATH, HOME: home, COMMAND_INBOX_PORT: String(port) };
  if (sample) {
    const flowFile = path.join(home, 'flow.json');
    env.COMMAND_INBOX_CONFIG = path.join(home, 'workspaces.json');
    fs.writeFileSync(flowFile, JSON.stringify(sample));
    fs.writeFileSync(env.COMMAND_INBOX_CONFIG, JSON.stringify({ flowFile }));
  }
  const file = path.join(scratch, 'start.log');
  const out = fs.openSync(file, 'w');
  // In a process group of its own, as a terminal does it. Ctrl+C reaches all of them.
  const program = spawn('pnpm', ['start'], { cwd: root, detached: true, stdio: ['ignore', out, out], env });
  fs.closeSync(out);
  let ended = false;
  program.on('error', () => (ended = true)).on('exit', () => (ended = true));
  const failed = (trouble) => ({ ok: false, trouble, details: errorsIn(fs.readFileSync(file, 'utf8')) });
  const get = (route) => fetch(`http://127.0.0.1:${port}${route}`, { signal: AbortSignal.timeout(5_000) }).catch(() => null);
  const open = async (route) => (await get(route))?.ok;
  try {
    for (const end = Date.now() + 60_000; !(await open('/api/health')); await pause(250)) {
      if (ended) return failed('pnpm start ended by itself');
      if (Date.now() > end) return failed('pnpm start did not answer within a minute');
    }
    if (!sample) {
      if (!(await open('/'))) return failed('the page does not open');
    } else {
      // The server can answer before the worker finishes its first read.
      for (const end = Date.now() + 60_000; ; await pause(250)) {
        const response = await get('/api/flow');
        const reading = await response?.json().catch(() => null);
        if (response?.ok && reading?.list?.made === sample.made && reading.list.from === sample.from) break;
        if (ended || Date.now() > end) return failed('Flow did not read the sample list');
      }
    }
    if (!tell(program, 'SIGINT')) return failed('pnpm start ended by itself');
    for (const end = Date.now() + 20_000; !ended || (await open('/api/health')); await pause(100)) {
      if (Date.now() > end) return failed('Ctrl+C did not end it within 20 seconds');
    }
    return { ok: true };
  } finally {
    tell(program, 'SIGKILL');
  }
}

/** Sends a signal to a program and all it started. Says whether anything of it still ran. */
function tell(program, signal) {
  try {
    return process.kill(-program.pid, signal);
  } catch {
    return false;
  }
}

function freePort() {
  return new Promise((resolve) => {
    const server = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/** One of the commands the README names, such as `pnpm build`. */
function command(script) {
  const { code, output } = quietly('pnpm', ['run', script], root);
  return code === 0 ? { ok: true } : { ok: false, trouble: `pnpm ${script} failed`, details: errorsIn(output) };
}

/** `pnpm test:ui`. It gets a second try, as a test file does, and leaves a picture of where it failed. */
function ui(started) {
  if (!built) return notBuilt;
  const file = 'scripts/e2e-smoke.mjs';
  let tries = 0;
  const { faults: failed, secondTry } = withSecondTry([file], () => {
    const picture = path.resolve(folder, `screen-where-try-${++tries}-failed.png`);
    const { code, output } = quietly('pnpm', ['run', 'test:ui'], root, { E2E_FAILED_PICTURE: picture });
    const faults = code === 0 ? [] : uiFaults(inside(output), file);
    if (tries === 1 && faults.length) {
      const [retrying] = faults;
      save('ui', started, { ok: false, retrying });
      fs.writeSync(1, `Retrying ${retrying.name}: ${retrying.message}\n`);
    }
    return { faults };
  });
  return { ok: failed.length === 0, failed, secondTry };
}

/** The lines that name an error, and the last ones, because Dusk says a known fault in a plain sentence. */
function errorsIn(output) {
  const lines = output.split('\n').filter((line) => line.trim());
  const errors = lines.filter((line) => /error|ERR_/i.test(line)).slice(0, 10);
  return [...new Set([...errors, ...lines.slice(-5)])].map((line) => shortText(inside(line)));
}

function testPackage(part) {
  const [name, which = '1/1'] = part.split(':');
  const [index, count] = which.split('/').map(Number);
  const cwd = path.join(root, name);
  const vitest = path.join(cwd, 'node_modules/.bin/vitest');

  const list = quietly(vitest, ['list', '--filesOnly', `--json=${path.join(scratch, 'files.json')}`], cwd);
  if (list.code !== 0) return { ok: false, trouble: 'the list of test files could not be read' };
  const all = JSON.parse(fs.readFileSync(path.join(scratch, 'files.json'), 'utf8')).map((entry) => entry.file);

  // vitest loads a reporter only from the folder it tests, and an archive does not hold this one.
  const reporter = path.join(root, 'node_modules/.checks-reporter.mjs');
  fs.copyFileSync(path.join(here, 'reporter.mjs'), reporter);
  const run = (files, alone) => {
    const report = path.join(scratch, 'report.json');
    fs.rmSync(report, { force: true });
    const flags = ['--silent', `--reporter=${reporter}`, ...(alone ? ['--no-file-parallelism'] : [])];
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
  const mine = share(all.map((file) => ({ file, size: fs.statSync(file).size, seconds: SLOW_FILES[relative(file)] })), index, count);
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
