import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { RuntimeConfig, WorkspaceDefinition } from './types.js';

const HOME = os.homedir();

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

function readEnvironmentId(): string {
  const envFile = path.join(HOME, '.t3', 'userdata', 'environment-id');
  try {
    if (fs.existsSync(envFile)) {
      return fs.readFileSync(envFile, 'utf8').trim();
    }
  } catch {
    // ignore
  }
  return 'local';
}

export function loadConfig(): RuntimeConfig {
  const configPath =
    process.env.COMMAND_INBOX_CONFIG ??
    path.join(HOME, '.config', 'command-inbox', 'workspaces.json');

  let userOverrides: Partial<RuntimeConfig> = {};
  try {
    if (fs.existsSync(configPath)) {
      userOverrides = JSON.parse(fs.readFileSync(configPath, 'utf8')) as Partial<RuntimeConfig>;
    }
  } catch (err) {
    console.warn(`[config] failed to load ${configPath}:`, err);
  }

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
    t3EnvironmentId: userOverrides.t3EnvironmentId ?? readEnvironmentId(),
    t3DataDir: userOverrides.t3DataDir ?? path.join(HOME, '.t3', 'userdata'),
    t3HistoryBin:
      userOverrides.t3HistoryBin ??
      path.join(HOME, '.config', 'wattson-t3', 'global', 'bin', 't3-history'),
    t3CliBin: userOverrides.t3CliBin ?? path.join(HOME, '.local', 'bin', 't3'),
    t3WatchEntry:
      userOverrides.t3WatchEntry ?? path.join(HOME, 'Projects', 't3-watch', 'bin', 't3-watch.js'),
    wattsonDir: userOverrides.wattsonDir ?? path.join(HOME, '.config', 'wattson-t3'),
    vaultDir: userOverrides.vaultDir ?? path.join(HOME, 'vault'),
    linearEnvFile:
      userOverrides.linearEnvFile ?? path.join(HOME, '.config', 'command-inbox', 'linear.env'),
    linearEnvVar: userOverrides.linearEnvVar ?? 'LINEAR_API_KEY',
    planeEnvFile:
      userOverrides.planeEnvFile ?? path.join(HOME, '.config', 'command-inbox', 'plane.env'),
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
            path.join(userOverrides.vaultDir ?? path.join(HOME, 'vault'), 'meetings'),
            path.join(userOverrides.vaultDir ?? path.join(HOME, 'vault'), 'assets'),
            path.join(HOME, '.t3', 'userdata', 'attachments'),
          ],
    workspaces:
      userOverrides.workspaces && userOverrides.workspaces.length > 0
        ? userOverrides.workspaces
        : DEFAULT_WORKSPACES,
  };
}

/** The venture a workspace names in workspaces.json, or null when it stands on its own. */
export function workspaceVentureName(ws: WorkspaceDefinition): string | null {
  for (const name of [ws.venture, ws.group]) {
    // The file is written by hand and read without a schema.
    if (typeof name === 'string' && name.trim()) return name.trim();
  }
  return null;
}

export function classifyWorkspace(
  config: RuntimeConfig,
  text: string,
  kind: 'thread' | 'comms' | 'tracker' = 'thread'
): string {
  if (kind === 'tracker' && (text === 'linear' || text === 'plane')) {
    return config.workspaces.find((ws) => ws.trackerSources.includes(text))?.id ??
      config.workspaces[text === 'plane' ? 0 : 1]?.id ?? config.workspaces[0]?.id ?? 'workspace-b';
  }
  const hay = text.toLowerCase();
  for (const ws of config.workspaces) {
    const patterns = kind === 'comms' ? ws.commsFilePatterns : ws.threadTitlePatterns;
    for (const pat of patterns) {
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
  return config.workspaces[1]?.id ?? config.workspaces[0]?.id ?? 'workspace-b';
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
