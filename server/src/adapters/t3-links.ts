import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { z } from 'zod';
import { t3ProfileProblem } from '../config.js';
import { clientName } from '../this-computer.js';
import type { RuntimeConfig } from '../types.js';
import { isFile } from './files.js';
import { t3BaseDir } from './t3-cli.js';

/*
 * What only T3's own `t3` command can do for connecting machines: make a session with named
 * permissions, end one, and name the machines T3 links to before this device is connected. T3's
 * interface refuses to end the session that calls it, so the command ends this app's own too. Without
 * the command, or on a T3 that is another profile than this inbox's, nothing runs.
 */

/** How long the command may take, in milliseconds. */
export const T3_COMMAND_BOUNDS = {
  /** It can take many seconds on a busy computer. */
  runMs: 25_000,
  /** A list waits for each linked machine too, ten seconds for one that sleeps, and nobody waits for the list. */
  listMs: 60_000,
};
/** How long T3 keeps the asking session when nothing ends it. */
const ASKING_TTL = '2m';

type Config = Pick<RuntimeConfig, 't3DataDir' | 't3CliBin'> & Partial<Pick<RuntimeConfig, 't3BoundEnvironmentId'>>;

/** Runs `t3` on the T3 this server reads, and returns what it printed. Null when it cannot run there. */
async function t3(config: Config, args: readonly string[], signal: AbortSignal, timeout = T3_COMMAND_BOUNDS.runMs): Promise<string | null> {
  const base = t3BaseDir(config.t3DataDir);
  if (!base || !isFile(config.t3CliBin) || t3ProfileProblem(config)) return null;
  const { stdout } = await promisify(execFile)(config.t3CliBin, [...args, '--base-dir', base],
    { timeout, maxBuffer: 1024 * 1024, signal });
  return stdout;
}

/** A short session on this device's T3. Its token stays in this process. */
export interface AskingSession {
  sessionId: string;
  token: string;
  scopes: string[];
  expiresAt: number;
}

/** A session's ID. It starts with a letter or a digit, so the command never takes it for an option. */
const sessionId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);

const issued = z.object({
  sessionId, token: z.string().min(1).max(16384).regex(/^[!-~]+$/),
  scopes: z.array(z.string()), expiresAt: z.string().datetime(),
});

/** Makes a session with these permissions. Null when the command cannot run here. */
export async function issueT3Session(config: Config, scopes: readonly string[], signal: AbortSignal): Promise<AskingSession | null> {
  const printed = await t3(config, ['auth', 'session', 'issue', ...scopes.flatMap((scope) => ['--scope', scope]),
    '--ttl', ASKING_TTL, '--label', clientName(), '--json'], signal);
  if (printed === null) return null;
  const { scopes: granted, expiresAt, ...session } = issued.parse(JSON.parse(printed));
  return { ...session, scopes: granted, expiresAt: Date.parse(expiresAt) };
}

/** Which session a token is for. T3 writes its ID in the token, in plain sight. Null when it names none. */
export function t3SessionId(token: string): string | null {
  try {
    const claims = z.object({ sid: sessionId }).parse(JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString()));
    return claims.sid;
  } catch {
    return null;
  }
}

/** Ends a session of this device's T3, so T3 takes and lists it no longer. A failure is tried once more. False when it could not. */
export async function endT3Session(config: Config, id: string): Promise<boolean> {
  for (let tries = 0; tries < 2; tries++) {
    try {
      return await t3(config, ['auth', 'session', 'revoke', id], AbortSignal.timeout(T3_COMMAND_BOUNDS.runMs)) !== null;
    } catch {
      // Tried once more, then left to its time limit.
    }
  }
  return false;
}

/** What T3's command says when it does not know the words before `--json`. Before 0.1.4 it had no `environment`. */
const UNKNOWN_COMMAND = /\bUnrecognized flag: --json\b/;

/**
 * The machines this device's T3 links to, as it lists them. Null when T3 cannot be asked this way: no
 * command here, another profile, or a T3 from before it linked machines. Running out of time or any
 * other failure on the way says nothing about the links, so it is thrown, for the caller to try again.
 */
export async function listT3Links(config: Config, signal: AbortSignal): Promise<unknown[] | null> {
  let printed: string | null;
  try {
    printed = await t3(config, ['environment', 'list', '--json'], signal, T3_COMMAND_BOUNDS.listMs);
  } catch (error) {
    if (UNKNOWN_COMMAND.test(String((error as { stderr?: unknown }).stderr))) return null;
    throw error;
  }
  return printed === null ? null : z.array(z.unknown()).parse(JSON.parse(printed));
}
