import os from 'node:os';
import path from 'node:path';
import { defaultT3Home, t3ProfileProblem } from '../config.js';
import type { RuntimeConfig } from '../types.js';

/** The folder `t3 --base-dir` takes: T3 keeps its runtime state in `userdata` under it. */
export function t3BaseDir(dataDir: string | undefined): string | null {
  return dataDir && path.basename(dataDir) === 'userdata' ? path.dirname(dataDir) : null;
}

const UNREACHABLE = 'The t3 command cannot reach the T3 folder this server reads, because only a folder named userdata can be named to it.';

/** Why a reply was not sent through the `t3` command: it would have reached another T3 than the one this server reads. */
export const T3_FOLDER_UNREACHABLE =
  UNREACHABLE + ' Reply in T3, or pair this device with a link from T3, under Settings, Sharing & access, so replies go over its interface.';

/**
 * Why a settlement, a change of model, a new thread or a read through the `t3` command or T3's MCP
 * endpoint was not made. Only replies have another way in, so these are done in T3 itself.
 */
export const T3_FOLDER_ACTION = UNREACHABLE + ' Do this in T3 itself.';

/**
 * Why the `t3` command did not run for the T3 this server reads: that T3 is another profile than
 * this inbox's, or its profile cannot be read, or its folder cannot be named to the command. `reply`
 * picks the folder message that points to the other way in for replies.
 */
export function t3CliProblem(config: Partial<Pick<RuntimeConfig, 't3DataDir' | 't3BoundEnvironmentId'>>, reply = false): string {
  return t3ProfileProblem(config) ?? (reply ? T3_FOLDER_UNREACHABLE : T3_FOLDER_ACTION);
}

/**
 * The flag that points a `t3` command at the T3 this server reads. Left to itself the command uses
 * `$T3CODE_HOME`, else `~/.t3`, while this server may have found T3 elsewhere: `T3_DATA_DIR`, the
 * settings file or a macOS folder. The flag goes only where the two differ, so an older command
 * keeps working on the usual layout. A data folder not named `userdata` cannot be named this way,
 * and the command would act on its default T3 instead, so the answer is null and no command runs.
 */
export function t3CliBaseArgs(
  config: Pick<RuntimeConfig, 't3DataDir'> & Partial<Pick<RuntimeConfig, 't3BoundEnvironmentId'>>,
  env: NodeJS.ProcessEnv = process.env,
  homeDir: string = os.homedir()
): string[] | null {
  // No command runs on a T3 that is another profile than this inbox's, or whose profile cannot be read.
  if (t3ProfileProblem(config)) return null;
  if (!config.t3DataDir) return [];
  const base = t3BaseDir(config.t3DataDir);
  if (!base) return null;
  return path.resolve(base) === path.resolve(defaultT3Home(env, homeDir)) ? [] : ['--base-dir', base];
}
