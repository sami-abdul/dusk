import { execFile, type ExecFileException } from 'node:child_process';
import { askedWaitMs } from '../connectors/sign-in/http.js';
import type { GhApi, LinkedHttpResponse } from '../linked-accounts/types.js';
import { commandPath } from './files.js';

export const READ_TIMEOUT_MS = 20_000;

/**
 * `gh api <path>` with the GitHub CLI's own sign-in. The token never leaves `gh`. It answers only
 * once the program has ended, also when it is stopped, so two never run at once for one reader.
 */
export function ghApiCall(path: string, signal?: AbortSignal, query?: string, timeoutMs = READ_TIMEOUT_MS): Promise<LinkedHttpResponse | null> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'gh',
      ['api', '--include', path, ...(query ? ['-f', `query=${query}`] : [])],
      {
        timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 4 * 1024 * 1024,
        env: { ...process.env, PATH: commandPath(), GH_PROMPT_DISABLED: '1', NO_COLOR: '1' },
      },
      (error, stdout, stderr) => {
        signal?.removeEventListener('abort', stop);
        const err = error as (ExecFileException & { code?: number | string }) | null;
        if (err && err.code === 'ENOENT') return resolve(null);
        if (signal?.aborted) return reject(signal.reason);
        if ((err?.killed || child.killed) && err?.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
          return reject(new DOMException('gh took too long', 'TimeoutError'));
        }
        const answer = parseGhApiOutput(String(stdout), String(stderr), err ? (typeof err.code === 'number' ? err.code : 1) : 0);
        if (answer) resolve(answer);
        else reject(new TypeError('gh got no answer'));
      }
    );
    const stop = () => child.kill('SIGKILL');
    if (signal?.aborted) stop();
    else signal?.addEventListener('abort', stop, { once: true });
  });
}

export const runGhApi: GhApi = (path, signal, query) => ghApiCall(path, signal, query);

/**
 * Reads what `gh api --include` printed. A CLI that is installed but signed out prints no answer,
 * exits with 4 and asks for `gh auth login`: that reads as 401, so the account asks for a new
 * sign-in rather than reporting a server error. Null when GitHub did not answer, as without a network.
 */
export function parseGhApiOutput(stdout: string, stderr: string, exitCode: number): LinkedHttpResponse | null {
  const status = /^HTTP\/[\d.]+ (\d{3})/.exec(stdout)?.[1];
  if (!status) {
    const signedOut = exitCode !== 0 && (exitCode === 4 || /gh auth login|not logged in|authentication required/i.test(stderr));
    return signedOut ? { status: 401, body: null } : null;
  }
  const [head] = stdout.split(/\r?\n\r?\n/, 1);
  let body: unknown = null;
  try {
    body = JSON.parse(stdout.slice(head.length));
  } catch {
    body = null;
  }
  const limits = [...head.matchAll(/^(retry-after|x-ratelimit-(?:remaining|reset)): *(\d+)\r?$/gim)];
  const headers = new Headers(limits.map(([, name, value]): [string, string] => [name, value]));
  return { status: Number(status), body, retryAfterMs: askedWaitMs(headers, Date.now(), Number(status)) ?? undefined };
}
