import { execFile } from 'node:child_process';

/**
 * The GitHub CLI's own sign-in, read with `gh auth status`. Only the account login leaves this
 * file: the token stays in the CLI's store, and `--show-token` is never passed. A host without the
 * `gh` command gets null, with no error and no search for it.
 */
export type GhRunner = (args: string[]) => Promise<{ code: number; stdout: string; stderr: string } | null>;

export const runGh: GhRunner = (args) =>
  new Promise((resolve) => {
    execFile(
      'gh',
      args,
      { timeout: 10_000, maxBuffer: 1024 * 1024, env: { ...process.env, GH_PROMPT_DISABLED: '1', NO_COLOR: '1' } },
      (error, stdout, stderr) => {
        const err = error as (NodeJS.ErrnoException & { code?: number | string }) | null;
        if (err && err.code === 'ENOENT') return resolve(null);
        const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
        resolve({ code, stdout: String(stdout), stderr: String(stderr) });
      }
    );
  });

const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

/**
 * Reads the login from `gh auth status` output. Older versions print `Logged in to github.com as
 * octocat`, newer ones `Logged in to github.com account octocat (keyring)`. With several accounts,
 * the active one wins.
 */
export function parseGhAuthStatus(output: string): string | null {
  const lines = output.split(/\r?\n/);
  let first: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const match = /Logged in to github\.com (?:account|as) ([^\s(]+)/i.exec(lines[i]);
    if (!match || !LOGIN.test(match[1])) continue;
    first ??= match[1];
    // The account block that follows says whether it is the active one.
    const rest = lines.slice(i + 1);
    const next = rest.findIndex((line) => /Logged in to /i.test(line));
    const block = (next === -1 ? rest : rest.slice(0, next)).slice(0, 4).join('\n');
    if (/Active account:\s*true/i.test(block)) return match[1];
  }
  return first;
}

export interface GhSignIn {
  /** False when the `gh` command is not installed. */
  installed: boolean;
  login: string | null;
}

/** Whether the GitHub CLI is signed in to github.com, and as whom. */
export async function ghSignIn(run: GhRunner = runGh): Promise<GhSignIn> {
  const result = await run(['auth', 'status', '--hostname', 'github.com']);
  if (!result) return { installed: false, login: null };
  if (result.code !== 0) return { installed: true, login: null };
  // `gh` writes this report to stderr on older versions and to stdout on newer ones.
  return { installed: true, login: parseGhAuthStatus(`${result.stdout}\n${result.stderr}`) };
}
