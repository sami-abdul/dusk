/*
 * The rules behind the answer GitHub's machines give for a commit. No files, no processes and no
 * network in here, so server/src/__tests__/checks-on-github.test.ts can try every case.
 */

/** What every commit needs. A package may come in shares, such as `server:1/2`. */
export const PACKAGES = ['packages/shared', 'server', 'web'];
export const COMMANDS = ['types', 'build'];

/** More failing files than this is a real fault, not a slow machine. They are not run again. */
const SECOND_TRY_LIMIT = 6;
/** What GitHub takes for the text of a commit status. */
const STATUS_LENGTH = 140;

/**
 * The files of one share. Every file is in exactly one share, whatever the count. Big files go first,
 * each to the share with the least so far, so the shares take about as long as each other.
 */
export function share(files, index, count) {
  const shares = Array.from({ length: count }, () => ({ size: 0, files: [] }));
  const order = [...files].sort((a, b) => b.size - a.size || (a.file < b.file ? -1 : 1));
  for (const { file, size } of order) {
    const lightest = shares.reduce((least, next) => (next.size < least.size ? next : least));
    lightest.files.push(file);
    lightest.size += size;
  }
  return shares[index - 1].files;
}

/** The first line of a text without colours, without the folder of the checkout, and cut to a length. */
export function shortText(text, root, length = 200) {
  const line = String(text)
    .replace(/\u001b\[[0-9;]*m/g, '')
    .replaceAll(`${root}/`, '')
    .trim()
    .split('\n')[0];
  return line.length > length ? `${line.slice(0, length - 1)}…` : line;
}

/**
 * Everything that went wrong in a report of reporter.mjs, one entry for each: tests that failed or
 * never ended, setup and cleanup, files that did not load, and errors thrown outside any test.
 */
export function faults(report, root) {
  const found = [];
  const add = (file, name, { message, stack }) => {
    const line = stack?.split(`${file}:`)[1]?.match(/^\d+/)?.[0];
    const short = file.replace(`${root}/`, '');
    found.push({ file: short, where: line ? `${short}:${line}` : short, name, message: shortText(message || 'no message', root) });
  };
  for (const { file, passed, tests, setup } of report.files) {
    const before = found.length;
    for (const test of tests) {
      if (test.state === 'failed') add(file, test.name, test);
      if (test.state === 'pending') add(file, test.name, { message: 'never ended' });
    }
    for (const suite of setup) add(file, suite.name ? `${suite.name} (setup or cleanup)` : '(the whole file)', suite);
    if (!passed && found.length === before) add(file, '(the whole file)', { message: 'failed without a message' });
  }
  for (const error of report.stray) add(error.file ?? '(unknown file)', '(outside any test)', error);
  return found;
}

/**
 * Runs test files, then the ones with a fault once more, one at a time: some tests have a time limit,
 * and a slow machine misses it. What fails twice has failed.
 *
 * `run(files, alone)` returns `{ faults, trouble, ... }`. `trouble` means the tests could not be run at
 * all, or ended badly without naming a file, so there is nothing to try again.
 */
export function withSecondTry(files, run) {
  const first = run(files, false);
  const again = [...new Set(first.faults.map((fault) => fault.file))];
  if (first.trouble || again.length === 0 || again.length > SECOND_TRY_LIMIT) return { ...first, secondTry: [] };
  const second = run(again, true);
  const same = (a) => (b) => a.file === b.file && a.name === b.name;
  return {
    ...first,
    faults: second.faults,
    trouble: second.trouble,
    secondTry: second.trouble ? [] : first.faults.filter((fault) => !second.faults.some(same(fault))),
  };
}

/**
 * The answer for one commit, from the results of run-part.mjs. It is a pass only when every part is
 * there, every part passed and every test file ran. Anything missing is a failure.
 */
export function decide(results) {
  const failed = results.flatMap((result) => result.failed ?? []);
  const secondTry = results.flatMap((result) => result.secondTry ?? []);
  const tests = results.reduce((sum, result) => sum + (result.tests ?? 0), 0);
  const trouble = results.filter((result) => result.trouble).map((result) => `${result.part}: ${result.trouble}`);
  for (const result of results) {
    if (!result.ok && !result.trouble && !result.failed?.length) trouble.push(`${result.part}: failed without a reason`);
  }
  for (const name of COMMANDS) {
    if (!results.some((result) => result.part === name)) trouble.push(`${name}: did not finish`);
  }
  for (const name of PACKAGES) {
    const shares = results.filter((result) => result.part === name || result.part.startsWith(`${name}:`));
    const all = new Set(shares.flatMap((result) => result.files?.all ?? []));
    const ran = new Set(shares.flatMap((result) => result.files?.ran ?? []));
    const missing = [...all].filter((file) => !ran.has(file));
    if (all.size === 0) trouble.push(`${name}: did not finish`);
    else if (missing.length > 0) trouble.push(`${name}: ${missing.length} of ${all.size} test files did not run`);
  }
  const ok = trouble.length === 0 && failed.length === 0;
  return { ok, line: statusLine({ ok, trouble, failed, secondTry, tests }), trouble, failed, secondTry, tests };
}

function statusLine({ ok, trouble, failed, secondTry, tests }) {
  const count = (number, word) => `${number} ${word}${number === 1 ? '' : 's'}`;
  const parts = [];
  if (ok) {
    parts.push(`${count(tests, 'test')} passed, types and build fine`);
    if (secondTry.length > 0) parts.push(`${secondTry.length} passed on the second try`);
  } else {
    parts.push(...trouble);
    if (failed.length > 0) parts.push(`${count(failed.length, 'test')} failed: ${failed[0].name}`);
  }
  const line = parts.join('; ');
  return line.length > STATUS_LENGTH ? `${line.slice(0, STATUS_LENGTH - 1)}…` : line;
}
