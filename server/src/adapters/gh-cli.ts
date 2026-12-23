import { execFile } from 'node:child_process';
import { commandPath } from './files.js';

/**
 * The GitHub CLI's own sign-in: `ghAccount` reads it from the CLI's settings, and `ghSignIn` has
 * GitHub check it. Only the account login leaves this file: the token stays in the CLI's store, and
 * `--show-token` is never passed. A host without the `gh` command gets null, with no error and no
 * search for it.
 */
export type GhRunner = (args: string[]) => Promise<{ code: number; stdout: string; stderr: string } | null>;

/** No question on a screen, and none of the CLI's own requests for a new version or on how it is used. */
const QUIET = { GH_PROMPT_DISABLED: '1', NO_COLOR: '1', GH_NO_UPDATE_NOTIFIER: '1', GH_TELEMETRY: 'false', DO_NOT_TRACK: '1' };

export const runGh: GhRunner = (args) =>
  new Promise((resolve) => {
    execFile(
      'gh',
      args,
      { timeout: 10_000, maxBuffer: 1024 * 1024, env: { ...process.env, PATH: commandPath(), ...QUIET } },
      (error, stdout, stderr) => {
        const err = error as (NodeJS.ErrnoException & { code?: number | string }) | null;
        if (err && err.code === 'ENOENT') return resolve(null);
        // A timeout or a kill leaves no exit code; -1 marks it so it is not read as a sign-out.
        const code = err ? (typeof err.code === 'number' ? err.code : -1) : 0;
        resolve({ code, stdout: String(stdout), stderr: String(stderr) });
      }
    );
  });

/** A GitHub login. One a company manages ends in an underscore and the company's short name. */
const LOGIN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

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
  /** True when `gh` ran but its answer says neither signed in nor signed out: a timeout or a network error. */
  unknown?: boolean;
  /** True when it is signed in with a token from the environment, and only GitHub can say whose it is. */
  unnamed?: boolean;
  /** True when GitHub no longer takes the sign-in that `gh` has. */
  refused?: boolean;
}

/**
 * Whether the GitHub CLI is signed in to github.com, and as whom, by its own settings on this
 * computer. It sends nothing, so a sign-in GitHub no longer takes still counts here. `ghSignIn`
 * finds that out when the sign-in is used.
 */
export async function ghAccount(run: GhRunner = runGh, env: NodeJS.ProcessEnv = process.env): Promise<GhSignIn> {
  const result = await run(['config', 'get', 'user', '-h', 'github.com']);
  if (!result) return { installed: false, login: null };
  // `gh` takes such a token before the account it is signed in to.
  if (env.GH_TOKEN || env.GITHUB_TOKEN) return { installed: true, login: null, unnamed: true };
  const login = result.stdout.trim();
  if (result.code === 0 && LOGIN.test(login)) return { installed: true, login };
  // `could not find key "user"`, or `not found` from older versions.
  if (result.code === 0 || /not f(?:i|ou)nd/i.test(result.stderr)) return { installed: true, login: null };
  return { installed: true, login: null, unknown: true };
}

const REFUSED = /Failed to log in to github\.com/i;
const SIGNED_OUT = /not logged in|not logged into any/i;

/** Whether the GitHub CLI is signed in to github.com, and as whom. GitHub is asked, so this needs the network. */
export async function ghSignIn(run: GhRunner = runGh): Promise<GhSignIn> {
  const result = await run(['auth', 'status', '--hostname', 'github.com']);
  if (!result) return { installed: false, login: null };
  // `gh` writes this report to stderr on older versions and to stdout on newer ones. Newer versions
  // also exit 1 when any other account on the host has a bad token, so the output decides.
  const output = `${result.stdout}\n${result.stderr}`;
  const login = parseGhAuthStatus(output);
  if (login) return { installed: true, login };
  if (REFUSED.test(output)) return { installed: true, login: null, refused: true };
  if (result.code === 0 || SIGNED_OUT.test(output)) return { installed: true, login: null };
  return { installed: true, login: null, unknown: true };
}
