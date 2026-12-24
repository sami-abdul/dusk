/**
 * What the check gets from outside. A Mac of GitHub's finds no site at all for a minute now and then. That is no
 * fault of the program, so everything here is tried again before a point fails.
 */
import { said } from './commands.mjs';
import { check } from './report.mjs';
import { sleep } from './terminal.mjs';

const TRIES = 4;
const PAUSE_MS = 20_000;

/** Does the work until it succeeds, with a pause in between. At last it throws what was wrong. */
async function patiently(work, pauseMs) {
  for (let left = TRIES - 1; ; left--) {
    try {
      return await work();
    } catch (err) {
      if (left === 0) throw err;
      await sleep(pauseMs);
    }
  }
}

/** Gets a file, whole. */
export const download = (url, { pauseMs = PAUSE_MS, ...init } = {}) => patiently(async () => {
  try {
    const response = await fetch(url, init);
    if (!response.ok) throw new Error(`answered ${response.status}`);
    return Buffer.from(await response.arrayBuffer());
  } catch (err) {
    throw new Error(`${url}: ${err.cause?.message ?? err.message}`);
  }
}, pauseMs);

/**
 * Types the line a maker gives for installing its program, such as `curl … | sh`, into a Terminal window. When
 * curl does not get the script, the line still ends with 0, because the shell behind it had nothing to do.
 */
export const installWith = (terminal, line, { pauseMs = PAUSE_MS, ...options } = {}) => patiently(async () => {
  const answer = await terminal.run(line, options);
  check(answer.status === 0 && !/^curl: \(\d+\) /m.test(answer.output), `$ ${line}\n${said(answer)}`);
  return answer;
}, pauseMs);
