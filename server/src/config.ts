import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BRAND } from '@dusk/shared/brand';
import { defaultOnboardingPreferences } from '@dusk/shared/types';
import { quietHoursFromFile } from './onboarding/quiet-hours.js';
import type { RuntimeConfig, WorkspaceDefinition } from './types.js';

/** The vault updater writes this file, so a folder that has it really is the operator's vault. */
const VAULT_MARKER = path.join('_index', 'source-sync-state.json');

/**
 * The workspaces every inbox started with before Work and Personal, kept exactly for inboxes made
 * then: their cards, history and sorting rules are stored under these IDs.
 */
export const ORIGINAL_WORKSPACES: WorkspaceDefinition[] = [
  {
    id: 'workspace-a',
    label: 'Primary Client',
    description: 'Isolated primary client delivery workstreams',
    threadTitlePatterns: ['^client-a', 'security', 'platform'],
    commsFilePatterns: ['client-a', 'missive'],
    trackerSources: ['plane'],
    isolated: true,
  },
  {
    id: 'workspace-b',
    label: 'Agency & Products',
    description: 'Services, products, and internal ops',
    threadTitlePatterns: ['services', 'launch', 'leads', 'tracker', 'vault'],
    commsFilePatterns: ['whatsapp', 'email'],
    trackerSources: ['linear'],
    isolated: false,
  },
  {
    id: 'personal',
    label: 'Personal',
    description: 'Personal threads and standalone notes',
    threadTitlePatterns: ['health', 'personal', 'diy'],
    commsFilePatterns: ['personal'],
    trackerSources: [],
    isolated: true,
  },
];

/**
 * The workspaces a new install starts with, and the one place to change them. What no pattern names
 * goes to Work. The operator renames or replaces them in workspaces.json.
 */
export const STARTING_WORKSPACES: WorkspaceDefinition[] = [
  {
    id: 'work',
    label: 'Work',
    description: 'Work threads, conversations and trackers',
    threadTitlePatterns: [],
    commsFilePatterns: [],
    trackerSources: ['plane', 'linear'],
    isolated: false,
    fallback: true,
  },
  {
    id: 'personal',
    label: 'Personal',
    description: 'Personal threads and standalone notes',
    threadTitlePatterns: ['health', 'personal', 'diy'],
    commsFilePatterns: ['personal'],
    trackerSources: [],
    isolated: true,
  },
];

export const STARTING_WORKSPACES_KEY = 'starting_workspaces';

/**
 * Picks the built-in workspaces for this inbox, used when workspaces.json names none. A database that
 * existed before this build first ran belongs to an inbox made with the original workspaces, during
 * setup or after it, so it keeps them. A database created now starts with Work and Personal. The
 * choice is stored at the first start even while workspaces.json names workspaces, so an inbox made
 * now that later drops them gets Work and Personal, and every later start reads the same choice.
 */
export function applyStartingWorkspaces(
  config: Pick<RuntimeConfig, 'workspaces'>,
  meta: { getMeta(key: string): string | null; setMeta(key: string, value: string): void },
  databaseExisted: boolean,
): void {
  const stored = meta.getMeta(STARTING_WORKSPACES_KEY);
  let chosen = stored;
  if (chosen !== 'original' && chosen !== 'work-personal') {
    chosen = databaseExisted ? 'original' : 'work-personal';
    // A value this build does not know, such as one a later build wrote, is left for that build to read.
    if (stored === null) meta.setMeta(STARTING_WORKSPACES_KEY, chosen);
  }
  if (config.workspaces !== STARTING_WORKSPACES) return;
  if (chosen === 'original') config.workspaces = ORIGINAL_WORKSPACES;
}

/**
 * Where a thread, conversation or host alert goes when no workspace's patterns name it: the workspace
 * marked `fallback`, else the second, else the first.
 */
export function fallbackWorkspaceId(config: Pick<RuntimeConfig, 'workspaces'>): string {
  return config.workspaces.find((ws) => ws.fallback === true)?.id ?? config.workspaces[1]?.id ?? config.workspaces[0]?.id ?? 'workspace-b';
}

const DEFAULT_META_PATTERNS = [
  '^Vault Updates \\d\\d:\\d\\d$',
  '^Waiting on you$',
  '^Morning brief$',
  '^Fleet health$',
];

/** Files T3 writes into its data folder. A folder that holds one of them is T3's. */
const T3_MARKERS = ['environment-id', 'server-runtime.json', 'statev2.sqlite'] as const;

/** `~` and `~/...` as T3 itself reads them. Any other path is used as it is. */
export function expandHome(value: string, homeDir: string): string {
  if (value === '~') return homeDir;
  return value.startsWith('~/') ? path.join(homeDir, value.slice(2)) : value;
}

/**
 * The folder T3 and its tools use when no folder is named to them: `$T3CODE_HOME`, else `~/.t3`.
 * Its `userdata` holds T3's runtime state.
 */
export function defaultT3Home(env: NodeJS.ProcessEnv = process.env, homeDir: string = os.homedir()): string {
  const t3Home = env.T3CODE_HOME?.trim();
  return t3Home ? expandHome(t3Home, homeDir) : path.join(homeDir, '.t3');
}

export function hasT3Marker(dir: string): boolean {
  return T3_MARKERS.some((name) => {
    try {
      return fs.statSync(path.join(dir, name)).isFile();
    } catch {
      return false;
    }
  });
}

/**
 * T3's data folder. `T3_DATA_DIR` or the settings file name it outright, and `T3CODE_HOME` moves it
 * the way T3 does. Otherwise it is the first of T3's default folder and, on macOS, the T3 Code
 * application folders that holds one of T3's own files. These are fixed paths, never a search, and
 * with no match T3's default is kept, so T3 can create it later.
 */
export function resolveT3DataDir(
  homeDir: string,
  configured: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): string {
  // The settings file is written by hand and read without a schema.
  const explicit = env.T3_DATA_DIR?.trim() || (typeof configured === 'string' ? configured.trim() : '');
  if (explicit) return expandHome(explicit, homeDir);
  if (env.T3CODE_HOME?.trim()) return path.join(defaultT3Home(env, homeDir), 'userdata');
  const fallback = path.join(homeDir, '.t3', 'userdata');
  const candidates = [
    fallback,
    ...(platform === 'darwin'
      ? // `t3code` and `t3code-v2` there are T3's Electron profiles, not its data folder.
        ['T3 Code', 't3-code'].map((name) => path.join(homeDir, 'Library', 'Application Support', name, 'userdata'))
      : []),
  ];
  return candidates.find(hasT3Marker) ?? fallback;
}

export function isExecutableFile(file: string): boolean {
  try {
    if (!fs.statSync(file).isFile()) return false;
    fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** The folder T3 keeps `userdata`, `bin` and `runtime` in, for the data folder this server reads. */
export function t3HomeFor(dataDir: string, env: NodeJS.ProcessEnv = process.env, homeDir: string = os.homedir()): string {
  return path.basename(dataDir) === 'userdata' ? path.dirname(dataDir) : defaultT3Home(env, homeDir);
}

/** The `t3` launchers T3 lists in `runtime/launchers`, one absolute path per line. */
function listedLaunchers(t3Home: string): string[] {
  try {
    return fs.readFileSync(path.join(t3Home, 'runtime', 'launchers'), 'utf8')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => path.isAbsolute(line) && path.basename(line) === 't3')
      .slice(0, 8);
  } catch {
    return [];
  }
}

/**
 * The binary of the T3 server that runs from this data folder, as T3 installs it on Linux:
 * `runtime/versions/<serverVersion>/t3`. Null when T3 has not named its version.
 */
function runningServerBinary(dataDir: string, t3Home: string): string | null {
  try {
    const runtime = JSON.parse(fs.readFileSync(path.join(dataDir, 'server-runtime.json'), 'utf8')) as unknown;
    const version = runtime && typeof runtime === 'object' ? (runtime as { serverVersion?: unknown }).serverVersion : undefined;
    // A version that could climb out of the versions folder is not one.
    if (typeof version !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._+-]{0,79}$/.test(version) || version.includes('..')) return null;
    return path.join(t3Home, 'runtime', 'versions', version, 't3');
  } catch {
    return null;
  }
}

/**
 * The `t3` command. `T3_CLI_BIN` or the settings file name it outright. Otherwise it is the first
 * executable `t3` in an absolute folder on `PATH`, then where T3 itself puts it: its `bin` folder
 * (`~/.t3/bin`, where T3 on macOS writes its shim) and the launchers it lists in `runtime/launchers`;
 * then the folders T3's installers use, then the binary of the running T3 server. Each path is fixed
 * or written by T3, never a search. With no match the usual install path is kept, and pairing says
 * that the command is missing.
 */
export function resolveT3Cli(
  homeDir: string,
  configured: string | undefined,
  dataDir: string,
  env: NodeJS.ProcessEnv = process.env
): string {
  const explicit = env.T3_CLI_BIN?.trim() || (typeof configured === 'string' ? configured.trim() : '');
  if (explicit) return expandHome(explicit, homeDir);
  return findT3Cli(homeDir, dataDir, env) ?? path.join(homeDir, '.local', 'bin', 't3');
}

/** The `t3` command found in the places `resolveT3Cli` names, or null when none is there. */
export function findT3Cli(homeDir: string, dataDir: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const t3Home = t3HomeFor(dataDir, env, homeDir);
  // A relative entry such as `.` would run whatever `t3` sits in the working directory.
  const onPath = (env.PATH ?? '').split(path.delimiter).filter((dir) => path.isAbsolute(dir));
  const files = [
    ...[...onPath, path.join(t3Home, 'bin'), path.join(defaultT3Home(env, homeDir), 'bin')].map((dir) => path.join(dir, 't3')),
    ...listedLaunchers(t3Home),
    ...[
      path.join(homeDir, '.local', 'bin'),
      '/opt/homebrew/bin',
      '/usr/local/bin',
      path.join(homeDir, '.t3', 'userdata', 'bin'),
      path.join(dataDir, 'bin'),
    ].map((dir) => path.join(dir, 't3')),
  ];
  for (const file of new Set(files)) {
    if (isExecutableFile(file)) return file;
  }
  const server = runningServerBinary(dataDir, t3Home);
  return server && isExecutableFile(server) ? server : null;
}

/**
 * This device's identity: the ID of the T3 whose data folder the server reads. A configured ID stands
 * in only while that folder holds none, and one that disagrees with the folder never stands, so it
 * never routes an action to another T3.
 */
export function thisDeviceIdentity(dataDir: string | undefined, configured: string | undefined): string {
  const written = dataDir ? readEnvironmentId(dataDir) : 'local';
  return written !== 'local' ? written : configured?.trim() || 'local';
}

/** The ID T3 wrote into its data folder, or `local` until it has written one. */
export function readEnvironmentId(dataDir: string): string {
  try {
    const id = fs.readFileSync(path.join(dataDir, 'environment-id'), 'utf8').trim();
    if (id) return id;
  } catch {
    // T3 has not started here yet.
  }
  return 'local';
}

/** The T3 profile the folder on disk names now, or `local` when it names none or there is no folder. */
export function t3ProfileOnDisk(config: Pick<RuntimeConfig, 't3DataDir'>): string {
  return config.t3DataDir ? readEnvironmentId(config.t3DataDir) : 'local';
}

/**
 * How the T3 on this computer stands against the profile this inbox is bound to: `unbound` until
 * this device's first local pairing, `bound` while T3's folder names that profile, `mismatch` when it
 * names another, and `unreadable` when it names none, such as when its identity files are gone.
 */
export type T3ProfileState = 'unbound' | 'bound' | 'mismatch' | 'unreadable';
type ProfileConfig = Partial<Pick<RuntimeConfig, 't3DataDir' | 't3BoundEnvironmentId'>>;

export function t3ProfileState(config: ProfileConfig): T3ProfileState {
  const bound = config.t3BoundEnvironmentId;
  if (!bound) return 'unbound';
  const found = config.t3DataDir ? readEnvironmentId(config.t3DataDir) : 'local';
  return found === 'local' ? 'unreadable' : found === bound ? 'bound' : 'mismatch';
}

/** What every screen says when the T3 on this computer is another profile than the inbox's. The README leads to the section it names. */
export const T3_PROFILE_MISMATCH = `T3 on this computer is not the one ${BRAND.name} was set up with, so its threads are not shown. ` +
  `Open the T3 you used before, or see "Use another T3" in ${BRAND.name}'s README.`;

/** Why nothing runs on this device's T3 while its profile cannot be read. */
export const T3_PROFILE_UNREADABLE = 'T3 on this computer cannot be identified, so this device is offline. Start T3 and try again.';

/**
 * Why nothing may read, pair or act on the T3 on this computer, or null when it may: it is another
 * profile than the one this inbox is bound to, or its profile cannot be read.
 */
export function t3ProfileProblem(config: ProfileConfig): string | null {
  const state = t3ProfileState(config);
  if (state === 'mismatch') return T3_PROFILE_MISMATCH;
  return state === 'unreadable' ? T3_PROFILE_UNREADABLE : null;
}

/**
 * Finds one settings file. The brand's folders under `~/.config` are tried in order and the first one
 * that has the file wins, so a host keeps its settings when a second folder appears. When no folder
 * has it, this is its place in the first folder.
 */
export function settingsFile(homeDir: string, name: string): string {
  const candidates = BRAND.configDirNames.map((dir) => path.join(homeDir, '.config', dir, name));
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? candidates[0];
}

/**
 * The vault to read, or `''` for none. A folder named in the settings is used as it is. The default
 * `~/vault` counts only when it carries the vault updater's file, because the name is common and an
 * unrelated folder must not be read or served.
 */
export function resolveVaultDir(homeDir: string, configured?: string | null): string {
  if (typeof configured === 'string') return configured;
  const fallback = path.join(homeDir, 'vault');
  return fs.existsSync(path.join(fallback, VAULT_MARKER)) ? fallback : '';
}

/** What a settings file may hold. Its quiet hours are hours of Pakistan time, as in earlier versions. */
type SettingsFile = Partial<Omit<RuntimeConfig, 'quietHours'>> & { quietHoursPkt?: { start: number; end: number } };

/**
 * The server's settings: the environment, then the settings file, then defaults. Fields in `given`
 * win over all three. This device's identity is settled last, from the folder the result reads.
 */
export function loadConfig(
  homeDir: string = os.homedir(),
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  given: Partial<RuntimeConfig> = {}
): RuntimeConfig {
  const configPath =
    env.COMMAND_INBOX_CONFIG ?? settingsFile(homeDir, 'workspaces.json');

  let userOverrides: SettingsFile = {};
  try {
    if (fs.existsSync(configPath)) {
      userOverrides = JSON.parse(fs.readFileSync(configPath, 'utf8')) as SettingsFile;
    }
  } catch (err) {
    console.warn(`[config] failed to load ${configPath}:`, err);
  }

  const vaultDir = resolveVaultDir(homeDir, userOverrides.vaultDir);
  const port = Number(env.COMMAND_INBOX_PORT ?? userOverrides.port ?? 8470);
  const host = env.COMMAND_INBOX_HOST ?? userOverrides.host ?? '127.0.0.1';
  const t3DataDir = resolveT3DataDir(homeDir, userOverrides.t3DataDir, env, platform);
  const t3Cli = env.T3_CLI_BIN?.trim() || (typeof userOverrides.t3CliBin === 'string' ? userOverrides.t3CliBin.trim() : '');

  const config: RuntimeConfig = {
    port,
    host,
    tailscaleUrl:
      env.COMMAND_INBOX_TAILSCALE_URL ??
      userOverrides.tailscaleUrl ??
      `http://${host.includes(':') && !host.startsWith('[') ? `[${host}]` : host}:${port}`,
    // Written by hand, so one login without the list works too, and anything else is left out.
    tailscaleUsers: [userOverrides.tailscaleUsers].flat().filter((login) => typeof login === 'string'),
    apiToken: env.COMMAND_INBOX_API_TOKEN ?? userOverrides.apiToken ?? null,
    allowInsecureLan: env.COMMAND_INBOX_ALLOW_INSECURE_LAN === '1' || userOverrides.allowInsecureLan === true,
    t3EnvironmentId: 'local',
    t3DataDir,
    t3HistoryBin:
      userOverrides.t3HistoryBin ??
      path.join(homeDir, '.config', 'wattson-t3', 'global', 'bin', 't3-history'),
    t3CliBin: resolveT3Cli(homeDir, t3Cli, t3DataDir, env),
    t3CliConfigured: Boolean(t3Cli),
    t3WatchEntry:
      userOverrides.t3WatchEntry ?? path.join(homeDir, 'Projects', 't3-watch', 'bin', 't3-watch.js'),
    wattsonDir: userOverrides.wattsonDir ?? path.join(homeDir, '.config', 'wattson-t3'),
    vaultDir,
    ...(typeof userOverrides.flowFile === 'string' && userOverrides.flowFile.trim()
      ? { flowFile: expandHome(userOverrides.flowFile.trim(), homeDir) } : {}),
    linearEnvFile: userOverrides.linearEnvFile ?? settingsFile(homeDir, 'linear.env'),
    linearEnvVar: userOverrides.linearEnvVar ?? 'LINEAR_API_KEY',
    planeEnvFile: userOverrides.planeEnvFile ?? settingsFile(homeDir, 'plane.env'),
    planeBaseUrl: userOverrides.planeBaseUrl ?? '',
    planeWorkspaceSlug: userOverrides.planeWorkspaceSlug ?? '',
    operatorNames:
      userOverrides.operatorNames && userOverrides.operatorNames.length > 0
        ? userOverrides.operatorNames
        : ['me', 'you'],
    operatorEmail: userOverrides.operatorEmail ?? '',
    excludeThreadTitlePatterns: userOverrides.excludeThreadTitlePatterns ?? [],
    metaThreadTitlePatterns:
      userOverrides.metaThreadTitlePatterns && userOverrides.metaThreadTitlePatterns.length > 0
        ? userOverrides.metaThreadTitlePatterns
        : DEFAULT_META_PATTERNS,
    prReviewerRules: userOverrides.prReviewerRules ?? [],
    // Until the person saves their own: setup's default night, on this server's own clock.
    quietHours: userOverrides.quietHoursPkt
      ? quietHoursFromFile(userOverrides.quietHoursPkt) : defaultOnboardingPreferences().quietHours,
    mediaRoots:
      userOverrides.mediaRoots && userOverrides.mediaRoots.length > 0
        ? userOverrides.mediaRoots
        : [
            ...(vaultDir ? [path.join(vaultDir, 'meetings'), path.join(vaultDir, 'assets')] : []),
            path.join(t3DataDir, 'attachments'),
          ],
    workspaces:
      userOverrides.workspaces && userOverrides.workspaces.length > 0
        ? userOverrides.workspaces
        : STARTING_WORKSPACES,
  };
  if (!t3Cli) lookUpOnUse(config, () => resolveT3Cli(homeDir, undefined, config.t3DataDir || t3DataDir, env));
  // Assigned, not spread, so a `t3` command looked up on use stays looked up on use.
  Object.assign(config, given);
  // The T3 whose folder this server reads names this device. A configured ID stands in only while
  // that folder holds none, so a folder given here is read for its own ID.
  config.t3EnvironmentId = thisDeviceIdentity(config.t3DataDir, given.t3EnvironmentId ?? userOverrides.t3EnvironmentId);
  return config;
}

/**
 * Makes `t3CliBin` a lookup done each time it is read, so a `t3` installed after the server started,
 * in a folder on `PATH`, is found without a restart. Setting the field names the command outright.
 */
function lookUpOnUse(config: RuntimeConfig, find: () => string) {
  let named: string | null = null;
  Object.defineProperty(config, 't3CliBin', {
    enumerable: true,
    configurable: true,
    get: () => named ?? find(),
    set: (value: string) => {
      named = value;
    },
  });
}

/** The context a workspace names in workspaces.json, or null when it stands on its own. */
export function workspaceContextName(ws: WorkspaceDefinition): string | null {
  for (const name of [ws.context, ws.venture]) {
    // The file is written by hand and read without a schema.
    if (typeof name === 'string' && name.trim()) return name.trim();
  }
  return null;
}

export function classifyWorkspace(
  config: Pick<RuntimeConfig, 'workspaces'>,
  text: string,
  kind: 'thread' | 'comms' | 'tracker' = 'thread'
): string {
  if (kind === 'tracker' && (text === 'linear' || text === 'plane')) {
    return config.workspaces.find((ws) => ws.trackerSources.includes(text))?.id ??
      (text === 'plane' ? config.workspaces[0]?.id : null) ?? fallbackWorkspaceId(config);
  }
  return matchWorkspace(config, text, kind === 'comms' ? 'comms' : 'thread') ?? fallbackWorkspaceId(config);
}

/** The first workspace whose patterns name this text, or null when none does. No default is chosen. */
export function matchWorkspace(
  config: Pick<RuntimeConfig, 'workspaces'>,
  text: string,
  kind: 'thread' | 'comms' = 'thread'
): string | null {
  return config.workspaces.find((ws) => namesWorkspace(ws, text, kind))?.id ?? null;
}

/** Every workspace that a text names, where `matchWorkspace` takes the first one. */
export const matchWorkspaces = (config: Pick<RuntimeConfig, 'workspaces'>, text: string, kind: 'thread' | 'comms' = 'thread'): string[] =>
  config.workspaces.filter((ws) => namesWorkspace(ws, text, kind)).map(({ id }) => id);

/** The workspace that something is filed under by these texts: the first of them that names one decides. Comms and a look both file a note by this. */
export const workspaceNamedBy = (config: Pick<RuntimeConfig, 'workspaces'>, hints: readonly string[]): string | null =>
  hints.reduce<string | null>((found, hint) => found ?? matchWorkspace(config, hint, 'comms'), null);

function namesWorkspace(ws: WorkspaceDefinition, text: string, kind: 'thread' | 'comms'): boolean {
  const hay = text.toLowerCase();
  const patterns = kind === 'comms' ? ws.commsFilePatterns : ws.threadTitlePatterns;
  return (Array.isArray(patterns) ? patterns : []).some((pat) => {
    try {
      return new RegExp(pat, 'i').test(hay);
    } catch {
      return hay.includes(pat.toLowerCase());
    }
  });
}

export function isExcludedThreadTitle(config: RuntimeConfig, title: string): boolean {
  for (const pat of config.excludeThreadTitlePatterns) {
    try {
      if (new RegExp(pat, 'i').test(title)) return true;
    } catch {
      if (title.toLowerCase().includes(pat.toLowerCase())) return true;
    }
  }
  return false;
}

export function isMetaThreadTitle(config: RuntimeConfig, title: string): boolean {
  const trimmed = title.trim();
  for (const pat of config.metaThreadTitlePatterns) {
    try {
      if (new RegExp(pat, 'i').test(trimmed)) return true;
    } catch {
      if (trimmed.toLowerCase() === pat.toLowerCase()) return true;
    }
  }
  return false;
}

/** Prefixes of the IDs T3 gives to threads in which an agent works for another thread. */
export const NON_ROOT_THREAD_PREFIXES = ['thread:delegated-task:', 'thread:subagent:'] as const;

/** The origin fields of a T3 thread, as the local projection and a paired machine's stream both carry them. */
export interface ThreadOrigin {
  id: string;
  title: string;
  createdBy?: string | null;
  parentThreadId?: string | null;
  lineage?: { parentThreadId?: string | null; relationshipToParent?: string | null } | null;
  delegatedFrom?: unknown;
  /** `departed` once the thread goes on on another machine. Then this is its old copy. */
  handoff?: { state?: string | null } | null;
  /** When the person last wrote in it. T3 counts nothing here that an agent, a script or a clock sent. */
  latestUserAuthoredMessageAt?: string | null;
  /** No thread sent its first message, so somebody opened it with T3's own command, `t3 thread start`. */
  byCommand?: boolean;
  /** The person's Flow list named this thread on this computer. */
  byFlow?: boolean;
}

/** The person's from the start if they opened it, used T3's command or named it in Flow. Scheduled tasks open in their name. */
export const isOpenedByPerson = ({ id, createdBy, byCommand, byFlow }: Pick<ThreadOrigin, 'id' | 'createdBy' | 'byCommand' | 'byFlow'>): boolean =>
  (createdBy === 'user' && !id.startsWith('thread:project:')) || Boolean(byCommand || byFlow);

/**
 * Whose a thread is, or null for one that never shows: a fork, one in which an agent works for another thread, the old
 * copy of one that moved to another machine, or one with an excluded title.
 *
 * A thread they opened or named in Flow counts from the start. One they wrote in counts from their first word.
 * Any other is an agent's, and speaks to the thread that opened it, so its reports are
 * for nobody here. But where T3 itself waits for an answer or an approval, it waits for a person, whosever the thread is.
 *
 * The local reader and every paired machine apply this one rule, so the same thread cannot raise a card on one path and
 * not on the other. `TOP_THREAD_SQL` and `OWN_THREAD_SQL` put it in the reader's words.
 */
export function threadOwner(config: RuntimeConfig, thread: ThreadOrigin): 'person' | 'agent' | null {
  if (thread.parentThreadId || thread.lineage?.parentThreadId) return null;
  const relation = thread.lineage?.relationshipToParent;
  if (relation === 'subagent' || relation === 'fork') return null;
  if (thread.delegatedFrom !== undefined && thread.delegatedFrom !== null) return null;
  if (thread.handoff?.state === 'departed') return null;
  if (NON_ROOT_THREAD_PREFIXES.some((prefix) => thread.id.startsWith(prefix))) return null;
  if (isExcludedThreadTitle(config, thread.title) || isMetaThreadTitle(config, thread.title)) return null;
  return isOpenedByPerson(thread) || thread.latestUserAuthoredMessageAt ? 'person' : 'agent';
}

/** A thread that is the person's. Only these raise cards for what an agent writes. */
export const isOperatorRootThread = (config: RuntimeConfig, thread: ThreadOrigin) => threadOwner(config, thread) === 'person';
