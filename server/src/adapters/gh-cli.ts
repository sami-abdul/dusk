import { execFile } from 'node:child_process';
import { commandPath } from './files.js';

/**
 * The GitHub CLI's own sign-in: `ghAccount` reads whose it is from the CLI's settings, and
 * `ghSignIn` asks GitHub. Only the account login leaves this file: the token stays in the CLI's
 * store. A host without the `gh` command gets null, with no error and no search for it.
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

export interface GhSignIn {
  /** False when the `gh` command is not installed. */
  installed: boolean;
  login: string | null;
  /** True when nobody can tell now: `gh` did not answer in time, or GitHub could not check the sign-in. */
  unknown?: boolean;
  /** True when it uses a token whose account only GitHub can name, such as one from the environment. */
  unnamed?: boolean;
  /**
   * Set when GitHub no longer takes the sign-in that `gh` has: the account its settings go on naming
   * for it, and whether it is a token from the environment, which no new sign-in in `gh` replaces.
   */
  refused?: { login: string | null; fromOutside: boolean };
}

/** Why the GitHub CLI's sign-in cannot be used. */
export function ghTrouble({ installed, refused }: GhSignIn): string {
  if (!installed) return 'The GitHub CLI is not on this computer.';
  if (!refused) return 'The GitHub CLI is not signed in to github.com.';
  return `GitHub no longer accepts the ${refused.fromOutside ? 'token in GH_TOKEN or GITHUB_TOKEN, which the GitHub CLI uses' : 'sign-in of the GitHub CLI'}.`;
}

/** `gh` takes a token from the environment before the account it is signed in to. */
const tokenFromOutside = (env: NodeJS.ProcessEnv) => Boolean(env.GH_TOKEN || env.GITHUB_TOKEN);
/** What some versions of `gh` note as the account when they are signed in with a pasted token. */
const NO_NAME = 'x-access-token';
/** How `gh` ends when it would need `gh auth login` first. */
const NOBODY_SIGNED_IN = 4;

/**
 * Whether the GitHub CLI is signed in to github.com, and as whom, by its own settings on this
 * computer. It sends nothing, so a sign-in GitHub no longer takes still counts here. `ghSignIn`
 * finds that out when the sign-in is used.
 */
export async function ghAccount(run: GhRunner = runGh, env: NodeJS.ProcessEnv = process.env): Promise<GhSignIn> {
  const result = await run(['config', 'get', 'user', '-h', 'github.com']);
  if (!result) return { installed: false, login: null };
  const login = result.stdout.trim();
  if (tokenFromOutside(env) || login === NO_NAME) return { installed: true, login: null, unnamed: true };
  if (result.code === 0 && LOGIN.test(login)) return { installed: true, login };
  // `could not find key "user"`, or `not found` from older versions.
  if (result.code === 0 || /not f(?:i|ou)nd/i.test(result.stderr)) return { installed: true, login: null };
  return { installed: true, login: null, unknown: true };
}

/**
 * Whether GitHub takes the GitHub CLI's sign-in, and whose it is. This asks GitHub through the
 * account that Dusk's own reads go through. `gh auth status` would not do: it calls a token invalid
 * also when GitHub cannot be reached, and it lists accounts that `gh` does not use.
 */
export async function ghSignIn(run: GhRunner = runGh, env: NodeJS.ProcessEnv = process.env): Promise<GhSignIn> {
  const result = await run(['api', 'user', '--hostname', 'github.com', '--jq', '.login']);
  if (!result) return { installed: false, login: null };
  const login = result.stdout.trim();
  if (result.code === 0 && LOGIN.test(login)) return { installed: true, login };
  if (result.code === NOBODY_SIGNED_IN) return { installed: true, login: null };
  if (/HTTP 401/.test(result.stderr)) {
    const named = await ghAccount(run, env);
    if (/bad credentials/i.test(result.stderr)) {
      return { installed: true, login: null, refused: { login: named.login, fromOutside: tokenFromOutside(env) } };
    }
    // `gh` sent no token. With no account named here it is signed in to another host only. With one,
    // it could not read the token it has, as with a locked keychain.
    if (!named.login && !named.unnamed) return named;
  }
  return { installed: true, login: null, unknown: true };
}
