/**
 * What the check gets from outside. A Mac of GitHub's finds no site at all for a minute now and then. That is no
 * fault of the program, so everything here is tried again before a point fails. Every try that failed is printed:
 * the log then shows it, and a part that prints nothing for 20 minutes is stopped.
 */
import { said } from './commands.mjs';
import { check } from './report.mjs';
import { sleep } from './terminal.mjs';

const TRIES = 4;
const PAUSE_MS = 20_000;
/** No try begins later than this after the first, so that a slow one still ends within those 20 minutes. */
const LAST_START_MS = 4 * 60_000;
/** Shorter than that, so that a download that stands still is begun once more. */
const FILE_MS = 3 * 60_000;

/** A fault that another try does not change. */
class Settled extends Error {}

/** Throws what was wrong when that was the last try. Before that it prints it. */
function goOnAfter(err, tried, from, pauseMs) {
  if (err instanceof Settled || tried === TRIES || Date.now() + pauseMs - from > LAST_START_MS) throw err;
  console.log(`Trying again in ${pauseMs / 1000} seconds: ${err.message}`);
}

/** Does the work until it succeeds, with a pause in between. */
async function patiently(work, pauseMs) {
  const from = Date.now();
  for (let tried = 1; ; tried++) {
    try {
      return await work();
    } catch (err) {
      goOnAfter(err, tried, from, pauseMs);
    }
    await sleep(pauseMs);
  }
}

/** The same for a program that is waited for on the spot, such as npm or git, which gives up at once when it finds no site. */
export function insist(work, { pauseMs = PAUSE_MS } = {}) {
  const from = Date.now();
  for (let tried = 1; ; tried++) {
    try {
      return work();
    } catch (err) {
      goOnAfter(err, tried, from, pauseMs);
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, pauseMs);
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
 * curl does not get the script, that line still ends with 0, because the shell behind it had nothing to do. Then
 * curl's complaint is the last that shows: an installer that got around one by itself says more after it.
 */
export const installWith = (terminal, line, { pauseMs = PAUSE_MS, ...options } = {}) => patiently(async () => {
  const answer = await terminal.run(line, options);
  // It was stopped because its time was up, and another try would take as long.
  if (answer.status === null) throw new Settled(`$ ${line}\n${said(answer)}`);
  const lost = /(^|\n)curl: \(\d+\) .*\s*$/.test(answer.output);
  check(answer.status === 0 && !lost, `$ ${line}\n${said(answer)}`);
  return answer;
}, pauseMs);

/** Types the lines of a guide, one after the other, with the `type` of a part. One that downloads is typed again when it fails. */
export async function typeLines(type, lines, { pauseMs = PAUSE_MS } = {}) {
  const seen = [];
  for (const line of lines) seen.push(await (line.startsWith('curl ') ? patiently(() => type(line), pauseMs) : type(line)));
  return seen;
}
