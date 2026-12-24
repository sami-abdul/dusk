import { execFile } from 'node:child_process';
import type { GhApi } from '../linked-accounts/types.js';
import { commandPath } from './files.js';

const READ_TIMEOUT_MS = 20_000;

/**
 * `gh api <path>` with the GitHub CLI's own sign-in. The token never leaves `gh`. It answers only
 * once the program has ended, also when it is stopped, so two never run at once for one reader.
 */
export const runGhApi: GhApi = (path, signal, query) =>
  new Promise((resolve) => {
    const child = execFile(
      'gh',
      ['api', '--include', path, ...(query ? ['-f', `query=${query}`] : [])],
      {
        timeout: READ_TIMEOUT_MS, killSignal: 'SIGKILL', maxBuffer: 4 * 1024 * 1024,
        env: { ...process.env, PATH: commandPath(), GH_PROMPT_DISABLED: '1', NO_COLOR: '1' },
      },
      (error, stdout, stderr) => {
        signal?.removeEventListener('abort', stop);
        const err = error as (NodeJS.ErrnoException & { code?: number | string }) | null;
        if (err && err.code === 'ENOENT') return resolve(null);
        resolve(parseGhApiOutput(String(stdout), String(stderr), err ? (typeof err.code === 'number' ? err.code : 1) : 0));
      }
    );
    const stop = () => child.kill('SIGKILL');
    if (signal?.aborted) stop();
    else signal?.addEventListener('abort', stop, { once: true });
  });

/**
 * Reads what `gh api --include` printed. A CLI that is installed but signed out prints no answer,
 * exits with 4 and asks for `gh auth login`: that reads as 401, so the account asks for a new
 * sign-in rather than reporting a server error.
 */
export function parseGhApiOutput(stdout: string, stderr: string, exitCode: number): { status: number; body: unknown } {
  const text = stdout;
  const statusLine = /^HTTP\/[\d.]+ (\d{3})/.exec(text)?.[1];
  if (!statusLine && exitCode !== 0 && (exitCode === 4 || /gh auth login|not logged in|authentication required/i.test(stderr))) {
    return { status: 401, body: null };
  }
  const status = Number(statusLine ?? (exitCode !== 0 ? 500 : 200));
  const split = text.search(/\r?\n\r?\n/);
  let body: unknown = null;
  try {
    body = JSON.parse(split >= 0 ? text.slice(split).trim() : text);
  } catch {
    body = null;
  }
  return { status, body };
}
