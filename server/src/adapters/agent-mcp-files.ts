import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { looksLikeSecretValue } from '../connectors/url-secrets.js';

/**
 * The MCP settings files of known agent apps, read at fixed paths only while a page that lists tools
 * scans this computer. Nothing here lists a folder or opens any other file.
 *
 * What leaves this file is a server's name, its address's host and the words in its command that
 * look like package names, which the scan uses to tell which tool it is. Environment values,
 * headers, full addresses and anything that looks like a secret are never read into the result.
 */

export type AgentApp = 'Claude Code' | 'Codex' | 'Cursor' | 'Claude Desktop';

export interface AgentMcpEntry {
  name: string;
  /** The host of an HTTP server's address, such as `mcp.linear.app`. */
  host: string | null;
  /** Package or command words, such as `@modelcontextprotocol/server-github`. */
  hints: string[];
}

export interface AgentMcpFile {
  agent: AgentApp;
  /** `missing`: no file at the path. `unreadable`: too large, unreadable or not valid. */
  state: 'found' | 'missing' | 'unreadable';
  servers: AgentMcpEntry[];
}

const MAX_FILE_BYTES = 16 * 1024 * 1024;
const MAX_SERVERS = 200;
const NAME = /^[A-Za-z0-9._:@/ -]{1,80}$/;
const HINT = /^[@A-Za-z0-9][@A-Za-z0-9._/-]{1,120}$/;

/** The files read, by agent app, for this platform and home folder. */
export function agentMcpFilePaths(
  home = os.homedir(),
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env
): { agent: AgentApp; file: string; format: 'json' | 'toml' }[] {
  const codexHome = env.CODEX_HOME?.trim() || path.join(home, '.codex');
  const desktop =
    platform === 'darwin'
      ? path.join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')
      : path.join(home, '.config', 'Claude', 'claude_desktop_config.json');
  return [
    { agent: 'Claude Code', file: path.join(home, '.claude.json'), format: 'json' },
    { agent: 'Codex', file: path.join(codexHome, 'config.toml'), format: 'toml' },
    { agent: 'Cursor', file: path.join(home, '.cursor', 'mcp.json'), format: 'json' },
    { agent: 'Claude Desktop', file: desktop, format: 'json' },
  ];
}

function hostOf(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.hostname.toLowerCase() || null;
  } catch {
    return null;
  }
}

/** Command words that can name a package. Flags, paths with secrets and anything token-like are skipped. */
function hintsOf(command: unknown, args: unknown): string[] {
  const words: string[] = [];
  if (typeof command === 'string') words.push(path.posix.basename(command.trim().replace(/\\/g, '/')));
  if (Array.isArray(args)) for (const arg of args.slice(0, 24)) if (typeof arg === 'string') words.push(arg.trim());
  return [...new Set(words.filter((word) => HINT.test(word) && !word.includes('=') && !looksLikeSecretValue(word)))].slice(0, 8);
}

function entry(name: string, value: unknown): AgentMcpEntry | null {
  const trimmed = name.trim();
  if (!NAME.test(trimmed) || looksLikeSecretValue(trimmed)) return null;
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  return { name: trimmed, host: hostOf(raw.url ?? raw.serverUrl ?? raw.endpoint), hints: hintsOf(raw.command, raw.args) };
}

function fromRecord(record: unknown, into: Map<string, AgentMcpEntry>) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return;
  for (const [name, value] of Object.entries(record as Record<string, unknown>)) {
    if (into.size >= MAX_SERVERS) return;
    const parsed = entry(name, value);
    if (parsed && !into.has(parsed.name)) into.set(parsed.name, parsed);
  }
}

/** `mcpServers` at the top, and in Claude Code's per-project settings. */
export function parseJsonMcp(text: string): AgentMcpEntry[] {
  const data = JSON.parse(text) as Record<string, unknown>;
  const found = new Map<string, AgentMcpEntry>();
  fromRecord(data?.mcpServers, found);
  const projects = data?.projects;
  if (projects && typeof projects === 'object' && !Array.isArray(projects)) {
    for (const project of Object.values(projects as Record<string, unknown>).slice(0, 500)) {
      if (project && typeof project === 'object') fromRecord((project as Record<string, unknown>).mcpServers, found);
    }
  }
  return [...found.values()];
}

function tomlString(raw: string): string | null {
  const match = /^\s*"((?:[^"\\]|\\.)*)"|^\s*'([^']*)'/.exec(raw);
  return match ? (match[1] ?? match[2] ?? null) : null;
}

/**
 * Codex's `[mcp_servers.<name>]` tables. Only `command`, `args` and `url` are looked at; a nested
 * table such as `[mcp_servers.<name>.env]` is skipped whole.
 */
export function parseCodexToml(text: string): AgentMcpEntry[] {
  const servers = new Map<string, { command?: string; args?: string[]; url?: string }>();
  let current: string | null = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const header = /^\[\s*mcp_servers\.("(?:[^"\\]|\\.)*"|'[^']*'|[A-Za-z0-9_-]+)\s*(\.[^\]]*)?\]$/.exec(line);
    if (header) {
      const name = header[1].replace(/^["']|["']$/g, '');
      current = header[2] ? null : name;
      if (current && !servers.has(current) && servers.size < MAX_SERVERS) servers.set(current, {});
      continue;
    }
    if (line.startsWith('[')) {
      current = null;
      continue;
    }
    if (!current) continue;
    const pair = /^([A-Za-z0-9_-]+)\s*=\s*(.*)$/.exec(line);
    const target = servers.get(current);
    if (!pair || !target) continue;
    const [, key, value] = pair;
    if (key === 'command') target.command = tomlString(value) ?? undefined;
    else if (key === 'url') target.url = tomlString(value) ?? undefined;
    else if (key === 'args') target.args = [...value.matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'/g)].map((m) => m[1] ?? m[2] ?? '');
  }
  return [...servers.entries()].flatMap(([name, value]) => entry(name, value) ?? []);
}

/** Reads each known file. A missing file is `missing`; nothing is created or changed. */
export function readAgentMcpFiles(
  paths = agentMcpFilePaths()
): AgentMcpFile[] {
  return paths.map(({ agent, file, format }) => {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(file);
    } catch {
      return { agent, state: 'missing', servers: [] };
    }
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return { agent, state: 'unreadable', servers: [] };
    try {
      const text = fs.readFileSync(file, 'utf8');
      return { agent, state: 'found', servers: format === 'toml' ? parseCodexToml(text) : parseJsonMcp(text) };
    } catch {
      return { agent, state: 'unreadable', servers: [] };
    }
  });
}
