/*
 * The rules behind the answer GitHub's machines give for a commit. No input or output in here, so the
 * tests in server/src/__tests__/tests-on-github.test.ts can try every case.
 */

/** The parts every commit needs. A package may come in shares, such as `server:1/4`. */
export const PACKAGES = ['packages/shared', 'server', 'web'];
export const COMMANDS = ['types', 'build'];

/** A commit status takes 140 characters. */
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

/** One line without colours, without the folders of the machine, and cut to a length. */
export function shortText(text, root, length = 200) {
  const line = String(text)
    // eslint-disable-next-line no-control-regex
    .replace(/\u001b\[[0-9;]*m/g, '')
    .split('\n')[0]
    .replaceAll(`${root}/`, '')
    .trim();
  return line.length > length ? `${line.slice(0, length - 1)}…` : line;
}

/** The failing tests in vitest's JSON report. A file that did not load counts as one failing test. */
export function brokenTests(report, root) {
  const found = [];
  for (const file of report.testResults) {
    const name = file.name.replace(`${root}/`, '');
    const failed = file.assertionResults.filter((test) => test.status === 'failed');
    for (const test of failed) {
      const text = test.failureMessages[0] ?? '';
      const line = text.match(new RegExp(`${escape(file.name)}:(\\d+)`))?.[1];
      found.push({ file: name, where: line ? `${name}:${line}` : name, name: test.fullName, message: shortText(text, root) });
    }
    if (failed.length === 0 && file.status !== 'passed') {
      found.push({ file: name, where: name, name: '(the whole file)', message: shortText(file.message, root) });
    }
  }
  return found;
}

function escape(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Why vitest failed although every test passed: an error thrown outside any test. */
export function strayError(log, root) {
  const after = log.slice(Math.max(0, log.indexOf('Unhandled')));
  const error = after.match(/^\s*\w*Error: .*$/m)?.[0];
  const file = after.match(/originated in "([^"]+)"/)?.[1];
  const what = error ? shortText(error, root) : 'vitest gave no reason';
  return `every test passed, but the run failed: ${what}${file ? ` (while ${file} ran)` : ''}`;
}

/**
 * The answer for one commit. It is a pass only when every part is there, every part passed and every
 * test file ran. Anything missing is a failure.
 */
export function decide(results) {
  const trouble = [];
  const failed = [];
  const secondTry = [];
  let tests = 0;
  for (const result of results) {
    if (result.trouble) trouble.push(`${result.part}: ${result.trouble}`);
    failed.push(...(result.failed ?? []));
    secondTry.push(...(result.secondTry ?? []));
    tests += result.tests ?? 0;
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
  return { ok, line: line({ ok, trouble, failed, secondTry, tests }), trouble, failed, secondTry, tests };
}

function line({ ok, trouble, failed, secondTry, tests }) {
  const some = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
  const cut = (text) => (text.length > STATUS_LENGTH ? `${text.slice(0, STATUS_LENGTH - 1)}…` : text);
  if (ok) {
    const again = secondTry.length > 0 ? `, ${secondTry.length} on the second try` : '';
    return cut(`${some(tests, 'test')} passed${again}, types and build fine`);
  }
  const parts = [];
  if (failed.length > 0) parts.push(`${some(failed.length, 'test')} failed: ${failed[0].name}`);
  parts.push(...trouble);
  return cut(parts.join('; '));
}
