import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BRAND } from '@dusk/shared/brand';
import type { RuntimeConfig, WorkspaceDefinition } from './types.js';

/** The vault updater writes this file, so a folder that has it really is the operator's vault. */
const VAULT_MARKER = path.join('_index', 'source-sync-state.json');

const DEFAULT_WORKSPACES: WorkspaceDefinition[] = [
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

const DEFAULT_META_PATTERNS = [
  '^Vault Updates \\d\\d:\\d\\d$',
  '^Waiting on you$',
  '^Morning brief$',
  '^Fleet health$',
];

function readEnvironmentId(homeDir: string): string {
  const envFile = path.join(homeDir, '.t3', 'userdata', 'environment-id');
  try {
    if (fs.existsSync(envFile)) {
      return fs.readFileSync(envFile, 'utf8').trim();
    }
  } catch {
    // ignore
  }
  return 'local';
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

export function loadConfig(homeDir: string = os.homedir()): RuntimeConfig {
  const configPath =
    process.env.COMMAND_INBOX_CONFIG ?? settingsFile(homeDir, 'workspaces.json');

  let userOverrides: Partial<RuntimeConfig> = {};
  try {
    if (fs.existsSync(configPath)) {
      userOverrides = JSON.parse(fs.readFileSync(configPath, 'utf8')) as Partial<RuntimeConfig>;
    }
  } catch (err) {
    console.warn(`[config] failed to load ${configPath}:`, err);
  }

  const vaultDir = resolveVaultDir(homeDir, userOverrides.vaultDir);
  const port = Number(process.env.COMMAND_INBOX_PORT ?? userOverrides.port ?? 8470);
  const host = process.env.COMMAND_INBOX_HOST ?? userOverrides.host ?? '127.0.0.1';

  return {
    port,
    host,
    tailscaleUrl:
      process.env.COMMAND_INBOX_TAILSCALE_URL ??
      userOverrides.tailscaleUrl ??
      `http://${host}:${port}`,
    apiToken: process.env.COMMAND_INBOX_API_TOKEN ?? userOverrides.apiToken ?? null,
    allowInsecureLan: process.env.COMMAND_INBOX_ALLOW_INSECURE_LAN === '1' || userOverrides.allowInsecureLan === true,
    t3EnvironmentId: userOverrides.t3EnvironmentId ?? readEnvironmentId(homeDir),
    t3DataDir: userOverrides.t3DataDir ?? path.join(homeDir, '.t3', 'userdata'),
    t3HistoryBin:
      userOverrides.t3HistoryBin ??
      path.join(homeDir, '.config', 'wattson-t3', 'global', 'bin', 't3-history'),
    t3CliBin: userOverrides.t3CliBin ?? path.join(homeDir, '.local', 'bin', 't3'),
    t3WatchEntry:
      userOverrides.t3WatchEntry ?? path.join(homeDir, 'Projects', 't3-watch', 'bin', 't3-watch.js'),
    wattsonDir: userOverrides.wattsonDir ?? path.join(homeDir, '.config', 'wattson-t3'),
    vaultDir,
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
    quietHoursPkt: userOverrides.quietHoursPkt ?? { start: 22, end: 7 },
    mediaRoots:
      userOverrides.mediaRoots && userOverrides.mediaRoots.length > 0
        ? userOverrides.mediaRoots
        : [
            ...(vaultDir ? [path.join(vaultDir, 'meetings'), path.join(vaultDir, 'assets')] : []),
            path.join(homeDir, '.t3', 'userdata', 'attachments'),
          ],
    workspaces:
      userOverrides.workspaces && userOverrides.workspaces.length > 0
        ? userOverrides.workspaces
        : DEFAULT_WORKSPACES,
  };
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
      config.workspaces[text === 'plane' ? 0 : 1]?.id ?? config.workspaces[0]?.id ?? 'workspace-b';
  }
  return matchWorkspace(config, text, kind === 'comms' ? 'comms' : 'thread') ??
    config.workspaces[1]?.id ?? config.workspaces[0]?.id ?? 'workspace-b';
}

/** The first workspace whose patterns name this text, or null when none does. No default is chosen. */
export function matchWorkspace(
  config: Pick<RuntimeConfig, 'workspaces'>,
  text: string,
  kind: 'thread' | 'comms' = 'thread'
): string | null {
  const hay = text.toLowerCase();
  for (const ws of config.workspaces) {
    const patterns = kind === 'comms' ? ws.commsFilePatterns : ws.threadTitlePatterns;
    for (const pat of Array.isArray(patterns) ? patterns : []) {
      try {
        if (new RegExp(pat, 'i').test(hay)) {
          return ws.id;
        }
      } catch {
        if (hay.includes(pat.toLowerCase())) {
          return ws.id;
        }
      }
    }
  }
  return null;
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

/** Thread ID prefixes T3 gives to threads that an agent or a project made, not a person. */
export const NON_ROOT_THREAD_PREFIXES = ['thread:project:', 'thread:delegated-task:', 'thread:subagent:'] as const;

/** The origin fields of a T3 thread, as the local projection and a paired machine's stream both carry them. */
export interface ThreadOrigin {
  id: string;
  title: string;
  createdBy?: string | null;
  parentThreadId?: string | null;
  lineage?: { parentThreadId?: string | null; relationshipToParent?: string | null } | null;
  delegatedFrom?: unknown;
}

/**
 * A thread a person started at the top level. Only these raise decision cards: a fork, a subagent,
 * a delegated task or a project thread is an agent's work. The local reader and every paired machine
 * apply this one rule, so the same thread cannot raise a card on one path and not on the other.
 */
export function isOperatorRootThread(config: RuntimeConfig, thread: ThreadOrigin): boolean {
  if (thread.createdBy !== 'user') return false;
  if (thread.parentThreadId || thread.lineage?.parentThreadId) return false;
  const relation = thread.lineage?.relationshipToParent;
  if (relation === 'subagent' || relation === 'fork') return false;
  if (thread.delegatedFrom !== undefined && thread.delegatedFrom !== null) return false;
  if (NON_ROOT_THREAD_PREFIXES.some((prefix) => thread.id.startsWith(prefix))) return false;
  return !isExcludedThreadTitle(config, thread.title) && !isMetaThreadTitle(config, thread.title);
}
