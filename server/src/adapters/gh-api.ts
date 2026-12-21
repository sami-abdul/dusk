import { execFile } from 'node:child_process';
import type { GhApi } from '../linked-accounts/types.js';

const READ_TIMEOUT_MS = 10_000;

/** `gh api <path>` with the GitHub CLI's own sign-in. The token never leaves `gh`. */
export const runGhApi: GhApi = (path) =>
  new Promise((resolve) => {
    execFile(
      'gh',
      ['api', '--include', path],
      { timeout: READ_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, GH_PROMPT_DISABLED: '1', NO_COLOR: '1' } },
      (error, stdout) => {
        const err = error as (NodeJS.ErrnoException & { code?: number | string }) | null;
        if (err && err.code === 'ENOENT') return resolve(null);
        const text = String(stdout);
        const status = Number(/^HTTP\/[\d.]+ (\d{3})/.exec(text)?.[1] ?? (err ? 500 : 200));
        const split = text.search(/\r?\n\r?\n/);
        let body: unknown = null;
        try {
          body = JSON.parse(split >= 0 ? text.slice(split).trim() : text);
        } catch {
          body = null;
        }
        resolve({ status, body });
      }
    );
  });

