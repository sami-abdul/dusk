/*
 * The rules behind the answer GitHub's machines give for a commit. No files, no processes and no
 * network in here, so server/src/__tests__/checks-on-github.test.ts can try every case.
 */

/** More failing files than this is a real fault, not a slow machine. They are not run again. */
const SECOND_TRY_LIMIT = 6;
/** What GitHub takes for the text of a commit status. */
const STATUS_LENGTH = 140;
/**
 * The status of a commit that was left out by look.mjs. It is green, so nobody waits for more, but it is no
 * pass. Whoever merges on a green answer looks for these first words.
 */
export const NOT_RUN = 'Not run: this only brings main in. The merge line tests the two together';

/**
 * The test files that take over 40 seconds on GitHub's machines, with the seconds. For most of them that is
 * far longer than their size says. The log of a share names its slowest files: one that is new there comes
 * in here.
 */
export const SLOW_FILES = {
  'server/src/__tests__/connect-machines.test.ts': 106,
  'server/src/__tests__/asks-read-on-cards.test.ts': 99,
  'server/src/__tests__/t3-host.test.ts': 94,
  'server/src/__tests__/plain-questions.test.ts': 70,
  'server/src/__tests__/update-command.test.ts': 61,
  'server/src/__tests__/asked-again-unread.test.ts': 56,
  'server/src/__tests__/stale-sends.test.ts': 50,
  'server/src/__tests__/move-and-remove.test.ts': 49,
  'server/src/__tests__/whole-projects.test.ts': 48,
  'server/src/__tests__/allow-what-t3-asks.test.ts': 47,
  'server/src/__tests__/linked-cards-stay-open.test.ts': 45,
};
/** How much of any other test file, in bytes, takes a second in the same run. */
const BYTES_PER_SECOND = 6_300;

/**
 * The files of one share. Every file is in exactly one share, whatever the count. The longest go first,
 * each to the share with the least so far, so the shares take about as long as each other. A file takes
 * its `seconds`, or, where nobody measured them, as long as its size says.
 */
export function share(files, index, count) {
  const shares = Array.from({ length: count }, () => ({ seconds: 0, files: [] }));
  const order = files
    .map(({ file, size, seconds = size / BYTES_PER_SECOND }) => ({ file, seconds }))
    .sort((a, b) => b.seconds - a.seconds || (a.file < b.file ? -1 : 1));
  for (const { file, seconds } of order) {
    const lightest = shares.reduce((least, next) => (next.seconds < least.seconds ? next : least));
    lightest.files.push(file);
    lightest.seconds += seconds;
  }
  return shares[index - 1].files;
}

/** The first line of a text without colours, cut to a length. */
export function shortText(text, length = 200) {
  const line = String(text).replace(/\u001b\[[0-9;]*m/g, '').trim().split('\n')[0];
  return line.length > length ? `${line.slice(0, length - 1)}…` : line;
}

/**
 * Everything that went wrong in a report of reporter.mjs, one entry for each: tests that failed or
 * never ended, setup and cleanup, files that did not load, and errors thrown outside any test.
 */
export function faults(report, root) {
  const found = [];
  const inside = (text) => text.replaceAll(`${root}/`, '');
  const add = (file, name, { message, stack }) => {
    const line = stack?.split(`${file}:`)[1]?.match(/^\d+/)?.[0];
    const short = inside(file);
    found.push({ file: short, where: line ? `${short}:${line}` : short || '(unknown file)', name, message: shortText(inside(message || 'no message')) });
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
  for (const error of report.stray) add(error.file ?? '', '(outside any test)', error);
  return found;
}

/** What went wrong in a failed run of scripts/e2e-smoke.mjs, from what it printed. */
export function uiFaults(output, file) {
  const name = output.match(/^FAILED +(.+)$/m)?.[1] ?? '(outside any flow)';
  const message = output.match(/^E2E_UI_SMOKE_FAILED: (.+)$/m)?.[1] ?? output.match(/^\w*Error\b.*$/m)?.[0] ?? 'no message';
  return [{ file, where: file, name: `the app in a browser > ${name}`, message: shortText(message) }];
}

/**
 * Runs test files, then the ones with a fault once more, one at a time: some tests have a time limit,
 * and a slow machine misses it. What fails twice has failed, and so has an error that names no file,
 * since nothing can be run again to clear it.
 *
 * `run(files, alone)` returns `{ faults, trouble, ... }`. `trouble` says why the tests could not be run.
 */
export function withSecondTry(files, run) {
  const first = run(files, false);
  const again = [...new Set(first.faults.map((fault) => fault.file))].filter(Boolean);
  if (first.trouble || again.length === 0 || again.length > SECOND_TRY_LIMIT) return { ...first, secondTry: [] };
  const second = run(again, true);
  if (second.trouble) return { ...first, trouble: `second try: ${second.trouble}`, secondTry: [] };
  const faults = [...first.faults.filter((fault) => !fault.file), ...second.faults];
  // A test counts as passed on the second try only when its whole file did.
  const failed = new Set(faults.map((fault) => fault.file));
  return { ...first, faults, secondTry: first.faults.filter((fault) => !failed.has(fault.file)) };
}

/** The parts that must be there when each of these machines runs all of them. Without machines, the parts. */
export function onEach(machines, parts) {
  return machines.length === 0 ? parts : machines.flatMap((machine) => parts.map((part) => `${machine} ${part}`));
}

/**
 * Which artifact groups actually ran in this attempt (or were cancelled), judged from the run attempt's
 * jobs list and `run_started_at`. Reused jobs from an earlier attempt keep their earlier `started_at`.
 * A job missing from the list is treated as having run in this attempt so stale results are never trusted.
 */
export function ranInAttempt(jobs, runStartedAt, groups) {
  const startedMs = Date.parse(runStartedAt);
  const byName = new Map(jobs.map((job) => [job.name, job]));
  const ran = new Set();
  const cancelled = [];
  for (const [jobName, group] of Object.entries(groups)) {
    const job = byName.get(jobName);
    const jobStartMs = job?.started_at ? Date.parse(job.started_at) : NaN;
    const isCancelled = job?.conclusion === 'cancelled';
    if (!job || !Number.isFinite(startedMs) || !Number.isFinite(jobStartMs) || jobStartMs >= startedMs || isCancelled) {
      ran.add(group);
    }
    if (isCancelled) cancelled.push(jobName);
  }
  return { ran, cancelled };
}

/**
 * Picks the JSON result files from the newest attempt of each uploaded artifact folder.
 * Artifact folders follow `<prefix>-<attempt>-<group>` (or `<prefix>-<attempt>`), such as `result-2-rest`.
 * A newer attempt folder for a group replaces all older ones for that group, even when the newer attempt
 * wrote fewer or no JSON files. Groups listed in `ran` must come from `attempt`, so a re-run job that
 * crashed or lost its runner before uploading can never inherit passing results from an earlier attempt.
 * Flat JSON files outside an attempt folder are always kept.
 */
export function newestResults(entries, { attempt = 0, ran = new Set() } = {}) {
  const latest = new Map();
  const parsed = entries.map((raw) => {
    const entry = String(raw).replaceAll('\\', '/');
    const slash = entry.indexOf('/');
    const top = slash === -1 ? entry : entry.slice(0, slash);
    const match = slash === -1 && entry.endsWith('.json') ? null : top.match(/^([a-z]+)-(\d+)(?:-(.+))?$/);
    if (!match) return { entry, key: null, group: '', attempt: 0 };
    const group = match[3] ?? '';
    const key = `${match[1]}:${group}`;
    const num = Number(match[2]);
    if (num > (latest.get(key) ?? 0)) latest.set(key, num);
    return { entry, key, group, attempt: num };
  });
  return parsed
    .filter(({ entry, key, group, attempt: num }) =>
      entry.endsWith('.json') &&
      (key === null || (num === latest.get(key) && (!ran.has(group) || num >= attempt)))
    )
    .map(({ entry }) => entry);
}

/**
 * The answer for one commit, from the results of run-part.mjs. It is a pass only when every part in
 * `needs` is there, every part passed and every test file ran. Anything missing is a failure. A package
 * may come in shares, such as `server:1/3` for `server`, and a share that is not there is named.
 */
export function decide(results, needs, { cancelled = [] } = {}) {
  const failed = results.flatMap((result) => result.failed ?? []);
  const secondTry = results.flatMap((result) => result.secondTry ?? []);
  const details = results.flatMap((result) => (result.details ?? []).map((text) => `${result.part}: ${text}`));
  const tests = results.reduce((sum, result) => sum + (result.tests ?? 0), 0);
  const trouble = [];
  for (const name of cancelled) trouble.push(`${name}: cancelled`);
  let interrupted;
  for (const { part, ok, trouble: text, failed: tests, retrying } of results) {
    if (retrying) {
      interrupted = plain(`${part}: second try did not finish. First failure: ${retrying.name}`);
      trouble.push(interrupted);
      details.push(`${part}: ${retrying.message}`);
    } else if (text) trouble.push(`${part}: ${plain(text)}`);
    else if (!ok && !tests?.length) trouble.push(`${part}: failed without a reason`);
  }
  for (const need of needs) {
    const shares = results.filter(({ part }) => part === need || part.startsWith(`${need}:`));
    const all = new Set(shares.flatMap((result) => result.files?.all ?? []));
    const ran = new Set(shares.flatMap((result) => result.files?.ran ?? []));
    const missing = [...all].filter((file) => !ran.has(file));
    const [, count = 0] = shares[0]?.part.match(/:\d+\/(\d+)$/) ?? [];
    const absent = Array.from({ length: Number(count) }, (_, i) => `${need}:${i + 1}/${count}`).filter((name) => !shares.some(({ part }) => part === name));
    if (shares.length === 0) trouble.push(`${need}: did not finish`);
    trouble.push(...absent.map((name) => `${name}: did not finish`));
    if (missing.length > 0) trouble.push(`${need}: ${missing.length} of ${all.size} test files did not run`);
  }
  const ok = needs.length > 0 && trouble.length === 0 && failed.length === 0;
  const line = interrupted ? shortText(interrupted, STATUS_LENGTH) : statusLine({ ok, trouble, failed, secondTry, tests });
  return { ok, line, trouble, details, failed, secondTry, tests };
}

/** Whether a commit status says that this very commit, or one with the same files, was tested and has passed. */
export function isPass(status) {
  return status?.state === 'success' && !status.description?.startsWith(NOT_RUN.split(':')[0]);
}

/** GitHub refuses a status with an emoji in it. */
function plain(text) {
  return text.replace(/[\u{10000}-\u{10ffff}]/gu, '?');
}

function statusLine({ ok, trouble, failed, secondTry, tests }) {
  const count = (number, word) => `${number} ${word}${number === 1 ? '' : 's'}`;
  const parts = [];
  if (ok) {
    parts.push(`${count(tests, 'test')} passed`);
    const again = new Set(secondTry.map((fault) => fault.file)).size;
    if (again > 0) parts.push(`${count(again, 'file')} on the second try`);
  } else {
    if (failed.length > 0) parts.push(`${count(failed.length, 'test')} failed: ${shortText(plain(failed[0].name), 60)}`);
    parts.push(...trouble);
  }
  return shortText(parts.join(ok ? ', ' : '; '), STATUS_LENGTH);
}
