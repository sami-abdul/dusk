import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { BRAND } from '@dusk/shared/brand';
import { z } from 'zod';
import { t3ProfileProblem } from '../config.js';
import type { RuntimeConfig } from '../types.js';
import { isFile } from './files.js';
import { t3BaseDir } from './t3-cli.js';

/*
 * What only T3's own `t3` command can do for connecting machines: make a session with named
 * permissions and end it again, and name the machines T3 links to before this device is connected.
 * T3's interface has no way to end the session that calls it. Without the command, or on a T3 that
 * is another profile than this inbox's, nothing runs.
 */

/** The command can take many seconds on a busy computer, and T3 waits ten for a machine that sleeps. */
const COMMAND_MS = 25_000;
/** How long T3 keeps the asking session when nothing ends it. */
const ASKING_TTL = '2m';

type Config = Pick<RuntimeConfig, 't3DataDir' | 't3CliBin'> & Partial<Pick<RuntimeConfig, 't3BoundEnvironmentId'>>;

/** Runs `t3` on the T3 this server reads, and returns what it printed. Null when it cannot run there. */
async function t3(config: Config, args: readonly string[], signal: AbortSignal): Promise<string | null> {
  const base = t3BaseDir(config.t3DataDir);
  if (!base || !isFile(config.t3CliBin) || t3ProfileProblem(config)) return null;
  const { stdout } = await promisify(execFile)(config.t3CliBin, [...args, '--base-dir', base],
    { timeout: COMMAND_MS, maxBuffer: 1024 * 1024, signal });
  return stdout;
}

/** A short session on this device's T3. Its token stays in this process. */
export interface AskingSession {
  sessionId: string;
  token: string;
  scopes: string[];
  expiresAt: number;
}

const issued = z.object({
  sessionId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/), token: z.string().min(1).max(16384).regex(/^[!-~]+$/),
  scopes: z.array(z.string()), expiresAt: z.string().datetime(),
});

/** Makes a session with these permissions. Null when the command cannot run here. */
export async function issueT3Session(config: Config, scopes: readonly string[], signal: AbortSignal): Promise<AskingSession | null> {
  const printed = await t3(config, ['auth', 'session', 'issue', ...scopes.flatMap((scope) => ['--scope', scope]),
    '--ttl', ASKING_TTL, '--label', BRAND.name, '--json'], signal);
  if (printed === null) return null;
  const { sessionId, token, scopes: granted, expiresAt } = issued.parse(JSON.parse(printed));
  return { sessionId, token, scopes: granted, expiresAt: Date.parse(expiresAt) };
}

/** Ends a session, so T3 lists it no longer. A failure is tried once more, and the session ends by itself soon after. */
export async function endT3Session(config: Config, sessionId: string): Promise<void> {
  for (let tries = 0; tries < 2; tries++) {
    try {
      await t3(config, ['auth', 'session', 'revoke', sessionId], AbortSignal.timeout(COMMAND_MS));
      return;
    } catch {
      // Tried once more, then left to its time limit.
    }
  }
}

/** The machines this device's T3 links to, as it lists them, or null when T3 cannot be asked this way. */
export async function listT3Links(config: Config, signal: AbortSignal): Promise<unknown[] | null> {
  try {
    const printed = await t3(config, ['environment', 'list', '--json'], signal);
    return printed === null ? null : z.array(z.unknown()).max(500).parse(JSON.parse(printed));
  } catch {
    return null;
  }
}
