/** Installing and updating as a person does it: typed into a Terminal window, with an answer to what is asked. */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { answers, api, listener, SERVICE } from './app.mjs';
import { signal } from './processes.mjs';
import { check, closes } from './report.mjs';
import { sleep } from './terminal.mjs';

/** A build takes two minutes on these Macs, and much longer on a slow one. */
const BUILD_MS = 15 * 60_000;

export const said = ({ status, output }) => `${output}\nended with ${status}`;

/**
 * Types a command that asks before it changes anything, and answers: with Return, or with the word it wants. Each of
 * them stops what runs, such as an update.
 */
export async function agree(terminal, command, { asks = /Go on\? \[Y\/n\]/, word = '' } = {}) {
  closes();
  const asked = await terminal.start(command, asks, { timeoutMs: 180_000 });
  // What it asks instead would take the next command for its answer.
  if (!asked.ready) await terminal.interrupt();
  check(asked.ready, `It did not ask.\n${said(asked)}`);
  const done = await terminal.answer(word, { timeoutMs: BUILD_MS });
  return { ...done, output: `${asked.output}\n${done.output}` };
}

/** Which build answers now. */
export const build = async () => (await api('/api/health')).build ?? 'one without a name';

/** Takes away all but the folder with the code: the login service, whatever still answers, the settings and the log. */
export async function takeAway(home) {
  spawnSync('launchctl', ['bootout', `gui/${process.getuid()}/${SERVICE}`]);
  for (let tries = 0, pid = listener(); pid; pid = listener(), tries++) {
    // launchctl comes back before the server has ended.
    if (tries >= 20) signal(pid, 'SIGKILL');
    await sleep(500);
  }
  for (const name of [`Library/LaunchAgents/${SERVICE}.plist`, `Library/Logs/${SERVICE}.log`, `.config/${SERVICE}`]) {
    fs.rmSync(path.join(home, name), { recursive: true, force: true });
  }
}

/** Counts the seconds without an answer until the function it returns is called. */
export function watchSilence() {
  let away = 0;
  let watching = true;
  const watch = (async () => {
    while (watching) {
      const from = Date.now();
      const there = await answers();
      await sleep(100);
      if (!there) away += Date.now() - from;
    }
  })();
  return async () => {
    watching = false;
    await watch;
    return (away / 1000).toFixed(1);
  };
}
