/**
 * What the check gets from outside. A Mac of GitHub's finds no site at all for a minute now and then. That is no
 * fault of the program, so everything here is tried again before a point fails.
 */
import { execFileSync } from 'node:child_process';
import { said } from './commands.mjs';
import { check } from './report.mjs';
import { sleep } from './terminal.mjs';

const TRIES = 4;
const PAUSE_MS = 20_000;
/** A part that says nothing for 20 minutes is stopped, so no try begins later than this. */
const LAST_START_MS = 4 * 60_000;
const FILE_MS = 5 * 60_000;

/** A fault that another try does not change. */
class Settled extends Error {}

const mayTryAgain = (tried, from, pauseMs) => tried < TRIES && Date.now() + pauseMs - from <= LAST_START_MS;

/** Does the work until it succeeds, with a pause in between. At last it throws what was wrong. */
async function patiently(work, pauseMs) {
  const from = Date.now();
  for (let tried = 1; ; tried++) {
    try {
      return await work();
    } catch (err) {
      if (err instanceof Settled || !mayTryAgain(tried, from, pauseMs)) throw err;
    }
    await sleep(pauseMs);
  }
}

/** Gets a file, whole. */
export const download = (url, { pauseMs = PAUSE_MS, ...init } = {}) => patiently(async () => {
  let response;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(FILE_MS), ...init });
    if (response.ok) return Buffer.from(await response.arrayBuffer());
  } catch (err) {
    // The cause has no message of its own when a site has several addresses and none answered.
    throw new Error(`${url}: ${err.cause?.message || err.cause?.code || err.message}`);
  }
  const busy = response.status >= 500 || response.status === 429 || response.status === 408;
  throw new (busy ? Error : Settled)(`${url} answered ${response.status}`);
}, pauseMs);

/**
 * Types the line a maker gives for installing its program, such as `curl … | sh`, into a Terminal window. When
 * curl does not get the script, that line still ends with 0, because the shell behind it had nothing to do.
 */
export const installWith = (terminal, line, { pauseMs = PAUSE_MS, ...options } = {}) => patiently(async () => {
  const answer = await terminal.run(line, options);
  // Without a status it still runs, and the next line would be typed into it.
  if (answer.status === null) throw new Settled(`$ ${line}\n${said(answer)}`);
  const lost = line.startsWith('curl ') && /^curl: \(\d+\) /m.test(answer.output);
  check(answer.status === 0 && !lost, `$ ${line}\n${said(answer)}`);
  return answer;
}, pauseMs);

/** Runs a program that installs something, such as npm, which gives up at once when it finds no site. */
export function installBy(program, args, { pauseMs = PAUSE_MS, ...options } = {}) {
  const from = Date.now();
  for (let tried = 1; ; tried++) {
    try {
      return execFileSync(program, args, options);
    } catch (err) {
      if (!mayTryAgain(tried, from, pauseMs)) throw err;
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, pauseMs);
  }
}
