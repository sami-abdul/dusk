import { execFile } from 'node:child_process';
import { askedWaitMs } from '../linked-accounts/ask.js';
import type { GhApi, LinkedHttpResponse } from '../linked-accounts/types.js';

const READ_TIMEOUT_MS = 20_000;

/**
 * `gh api <path>` with the GitHub CLI's own sign-in. The token never leaves `gh`. It answers only
 * once the program has ended, also when it is stopped, so two never run at once for one reader.
 */
export const runGhApi: GhApi = (path, signal) =>
  new Promise((resolve, reject) => {
    const child = execFile(
      'gh',
      ['api', '--include', path],
      {
        timeout: READ_TIMEOUT_MS, killSignal: 'SIGKILL', maxBuffer: 4 * 1024 * 1024,
        env: { ...process.env, GH_PROMPT_DISABLED: '1', NO_COLOR: '1' },
      },
      (error, stdout, stderr) => {
        signal?.removeEventListener('abort', stop);
        const err = error as (NodeJS.ErrnoException & { code?: number | string }) | null;
        if (err && err.code === 'ENOENT') return resolve(null);
        const answer = parseGhApiOutput(String(stdout), String(stderr), err ? (typeof err.code === 'number' ? err.code : 1) : 0);
        if (answer) resolve(answer);
        else reject(new TypeError('gh got no answer from GitHub'));
      }
    );
    const stop = () => child.kill('SIGKILL');
    if (signal?.aborted) stop();
    else signal?.addEventListener('abort', stop, { once: true });
  });

/**
 * Reads what `gh api --include` printed, or null when it got no answer. A CLI that is installed but
 * signed out prints none either, exits with 4 and asks for `gh auth login`: that reads as 401, so the
 * account asks for a new sign-in rather than reporting a lost connection.
 */
export function parseGhApiOutput(text: string, stderr: string, exitCode: number): LinkedHttpResponse | null {
  const statusLine = /^HTTP\/[\d.]+ (\d{3})/.exec(text)?.[1];
  if (!statusLine && exitCode !== 0) {
    return exitCode === 4 || /gh auth login|not logged in|authentication required/i.test(stderr) ? { status: 401, body: null } : null;
  }
  const status = Number(statusLine ?? 200);
  const split = text.search(/\r?\n\r?\n/);
  let body: unknown = null;
  try {
    body = JSON.parse(split >= 0 ? text.slice(split).trim() : text);
  } catch {
    // Cut off, or no JSON at all.
  }
  if (status < 400) return { status, body };
  const headers = new Headers();
  for (const line of text.slice(0, Math.max(0, split)).split(/\r?\n/).slice(1)) {
    const [, name, value] = /^([\w-]+):\s*(.*)$/.exec(line) ?? [];
    if (name) headers.append(name, value);
  }
  return { status, body, retryAfterMs: askedWaitMs(headers) };
}
