import os from 'node:os';
import path from 'node:path';
import { defaultT3Home } from '../config.js';
import type { RuntimeConfig } from '../types.js';

/** The folder `t3 --base-dir` takes: T3 keeps its runtime state in `userdata` under it. */
export function t3BaseDir(dataDir: string | undefined): string | null {
  return dataDir && path.basename(dataDir) === 'userdata' ? path.dirname(dataDir) : null;
}

/** Why a `t3` command was not run: it would have acted on another T3 than the one this server reads. */
export const T3_FOLDER_UNREACHABLE =
  'The t3 command cannot reach the T3 folder this server reads, because only a folder named userdata can be named to it. ' +
  'Pair this device with a link from T3: Settings, Sharing & access.';

/**
 * The flag that points a `t3` command at the T3 this server reads. Left to itself the command uses
 * `$T3CODE_HOME`, else `~/.t3`, while this server may have found T3 elsewhere: `T3_DATA_DIR`, the
 * settings file or a macOS folder. The flag goes only where the two differ, so an older command
 * keeps working on the usual layout. A data folder not named `userdata` cannot be named this way,
 * and the command would act on its default T3 instead, so the answer is null and no command runs.
 */
export function t3CliBaseArgs(
  config: Pick<RuntimeConfig, 't3DataDir'>,
  env: NodeJS.ProcessEnv = process.env,
  homeDir: string = os.homedir()
): string[] | null {
  if (!config.t3DataDir) return [];
  const base = t3BaseDir(config.t3DataDir);
  if (!base) return null;
  return path.resolve(base) === path.resolve(defaultT3Home(env, homeDir)) ? [] : ['--base-dir', base];
}
