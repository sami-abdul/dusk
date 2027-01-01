import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BRAND } from '@dusk/shared/brand';
import { T3_SETUP_GUIDANCE, type T3InstallState } from '@dusk/shared/types';
import { defaultT3Home, hasT3Marker, isExecutableFile } from '../config.js';
import type { RuntimeConfig } from '../types.js';
import { isDirectory, isFile } from './files.js';

export type { T3InstallState };

/** What a newcomer reads when this machine has no T3 at all. */
export const T3_NOT_INSTALLED = T3_SETUP_GUIDANCE.not_installed;
/** T3 is on the machine but has never run, so it has no data folder yet. */
export const T3_NOT_OPENED = T3_SETUP_GUIDANCE.not_opened;
/** T3 has run here before but no T3 server answers now. */
export const T3_NOT_RUNNING = 'T3 Code is not running on this machine. Open T3 Code, then try again.';
/** T3 has run here, and the `t3` command it sets up is not where T3 puts it. */
export const T3_COMMAND_MISSING =
  `${BRAND.name} could not find T3's t3 command. Open T3 Code once so it sets the command up, then try again. ` +
  'Or pair with a link from T3: Settings, Sharing & access.';

/**
 * The `t3` command the user named in `T3_CLI_BIN` or the settings file is not there. Opening T3 does
 * not help, because a named command is never looked up, so this says which path to fix.
 */
export function configuredCommandMissing(file: string): string {
  return `No t3 command was found at ${file}, the path set in T3_CLI_BIN or the settings file. ` +
    `Fix that path, or remove it so ${BRAND.name} finds T3's own command, then try again.`;
}

/**
 * Which run of T3 has this data folder, from the file T3 writes as it starts and removes as it ends. Another run can be
 * another version, and has read its settings anew. Empty while T3 is closed.
 */
export function t3Run(config: Pick<RuntimeConfig, 't3DataDir'>): string {
  return t3Runtime(config)?.run ?? '';
}

/** Undefined when absent, null when present but unreadable. A partial write can hide a local origin. */
export function t3Runtime({ t3DataDir }: Pick<RuntimeConfig, 't3DataDir'>) {
  if (!t3DataDir) return undefined;
  try {
    const { pid, startedAt, origin } = JSON.parse(fs.readFileSync(path.join(t3DataDir, 'server-runtime.json'), 'utf8')) as Record<string, unknown>;
    return { run: `${pid} ${startedAt}`, origin: typeof origin === 'string' ? origin : undefined };
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? undefined : null;
  }
}

/** Folders a macOS user installs apps into. Only their top level is read, for a T3 Code app. */
const MAC_APP_FOLDERS = (homeDir: string) => ['/Applications', path.join(homeDir, 'Applications')];

/** Whether a T3 Code app, any channel such as `T3 Code (Nightly).app`, sits in one of the app folders. */
function macAppInstalled(homeDir: string): boolean {
  return MAC_APP_FOLDERS(homeDir).some((dir) => {
    try {
      return fs.readdirSync(dir).some((name) => /^T3 Code\b.*\.app$/i.test(name));
    } catch {
      return false;
    }
  });
}

/**
 * Whether the T3 Code app that ran here last is still there. On Linux it writes a file on each start that names the
 * program for links to its threads. An AppImage writes a small script for that, which stays when the app is deleted.
 */
function linuxAppInstalled(env: NodeJS.ProcessEnv, homeDir: string): boolean {
  const entry = path.join(env.XDG_DATA_HOME || path.join(homeDir, '.local', 'share'), 'applications', 'com.t3tools.T3Code.desktop');
  try {
    const program = /^Exec="?(.+?)"? %U$/m.exec(fs.readFileSync(entry, 'utf8'))?.[1] ?? '';
    if (path.basename(program) !== 'open-url') return isFile(program);
    return isFile(/^app='(.+)'$/m.exec(fs.readFileSync(program, 'utf8'))?.[1] ?? '');
  } catch {
    return false;
  }
}

/** Whether T3's desktop app is on this computer, so that a link to a thread opens it there. */
export function t3AppInstalled(
  env: NodeJS.ProcessEnv = process.env,
  homeDir: string = os.homedir(),
  platform: NodeJS.Platform = process.platform
): boolean {
  return platform === 'darwin' ? macAppInstalled(homeDir) : platform === 'linux' && linuxAppInstalled(env, homeDir);
}

/**
 * How far T3 is set up on this machine, judged from fixed paths only: `ready` once its data folder
 * holds T3's own files, `not_opened` when only its command, its `bin` shim, its runtime folder or
 * its macOS app is there, and `not_installed` when none is.
 */
export function t3InstallState(
  config: Pick<RuntimeConfig, 't3DataDir' | 't3CliBin'>,
  env: NodeJS.ProcessEnv = process.env,
  homeDir: string = os.homedir(),
  platform: NodeJS.Platform = process.platform
): T3InstallState {
  if (config.t3DataDir && hasT3Marker(config.t3DataDir)) return 'ready';
  const homes = new Set([defaultT3Home(env, homeDir)]);
  if (config.t3DataDir && path.basename(config.t3DataDir) === 'userdata') homes.add(path.dirname(config.t3DataDir));
  const installed =
    (Boolean(config.t3CliBin) && isExecutableFile(config.t3CliBin)) ||
    [...homes].some((home) => isExecutableFile(path.join(home, 'bin', 't3')) || isDirectory(path.join(home, 'runtime', 'versions'))) ||
    (platform === 'darwin' && macAppInstalled(homeDir));
  return installed ? 'not_opened' : 'not_installed';
}

/**
 * Whether this computer has no T3 and this inbox never belonged to one either. That is no fault, so nothing says
 * that T3 or a plan is missing. A T3 that was here before is another matter.
 */
export const withoutT3 = (config: Pick<RuntimeConfig, 't3DataDir' | 't3CliBin' | 't3BoundEnvironmentId'>): boolean =>
  !config.t3BoundEnvironmentId && t3InstallState(config) !== 'ready';

/** What to tell a newcomer when this device's T3 did not answer, by how far T3 is set up. */
export function t3NotAnsweringMessage(state: T3InstallState): string {
  return state === 'not_installed' ? T3_NOT_INSTALLED : state === 'not_opened' ? T3_NOT_OPENED : T3_NOT_RUNNING;
}

/** What the terminal says under the address when this computer's T3 is not ready. The server runs all the same. */
export function t3StartLine(state: Exclude<T3InstallState, 'ready'>): string {
  return state === 'not_installed'
    ? 'T3 Code is not installed on this computer. Install it and open it once, or link T3 on another computer in setup.'
    : 'T3 Code has not been opened on this computer yet. Open it once, or link T3 on another computer in setup.';
}
