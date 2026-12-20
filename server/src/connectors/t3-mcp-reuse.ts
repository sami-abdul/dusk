import { T3_MCP_SERVER_NAME_PATTERN } from '@dusk/shared/types';
import type { ConnectorStore } from './store.js';
import { sanitizeCommandSummary, sanitizeEndpointUrl } from './url-secrets.js';
import type {
  DiscoveredT3McpServer,
  T3McpBridge,
  T3McpReuseEntry,
  WorkspaceRoute,
  WorkspaceRouteMode,
} from './types.js';

const T3_SERVER_NAME_RE = T3_MCP_SERVER_NAME_PATTERN;
const DEFAULT_T3_QUERY_TIMEOUT_MS = 2_500;

export interface T3McpListResult {
  available: boolean;
  servers: DiscoveredT3McpServer[];
  error?: string;
}

/**
 * Injectable Tier A provider interface that queries ONLY the paired T3 API/bridge.
 * NEVER scans local disk config folders (~/.config, ~/.claude, ~/.codex, ~/.aws, etc.).
 */
export interface T3McpProvider {
  listRegisteredServers(): Promise<T3McpListResult>;
}

export function sanitizeT3EndpointSummary(
  rawEndpoint: string | null | undefined,
  transport: DiscoveredT3McpServer['transport']
): string {
  const trimmed = (rawEndpoint ?? '').trim();
  if (!trimmed) return transport === 'stdio' ? 'stdio bridge' : 'paired T3 bridge';

  if (transport === 'stdio' || (!trimmed.startsWith('http://') && !trimmed.startsWith('https://'))) {
    // Only the command's own name: no folder, no arguments, nothing that looks like a token.
    return sanitizeCommandSummary(trimmed, 'stdio');
  }

  // Scheme, host, port and the path before any secret. No user info, query string or fragment.
  const { url } = sanitizeEndpointUrl(trimmed);
  if (!url) return 'paired T3 bridge';
  const parsed = new URL(url);
  const pathname = parsed.pathname === '/' ? '' : parsed.pathname;
  return `${parsed.protocol}//${parsed.host}${pathname}`;
}

export function inferT3Capabilities(name: string, rawCaps?: unknown): string[] {
  if (Array.isArray(rawCaps)) {
    const cleaned = rawCaps
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.trim().toLowerCase())
      .filter((item) => item.length > 0 && item.length <= 32 && /^[a-z0-9._-]+$/.test(item));
    if (cleaned.length > 0) return Array.from(new Set(cleaned)).slice(0, 8);
  }

  const lower = name.toLowerCase();
  if (lower.includes('linear')) return ['issues', 'cycles', 'projects'];
  if (lower.includes('plane')) return ['issues', 'projects', 'modules'];
  if (lower.includes('github')) return ['prs', 'issues', 'repos'];
  if (lower.includes('gitlab')) return ['merge-requests', 'issues', 'pipelines'];
  if (lower.includes('jira')) return ['issues', 'sprints'];
  if (lower.includes('slack')) return ['channels', 'mentions'];
  if (lower.includes('gmail') || lower.includes('mail')) return ['threads', 'drafts'];
  if (lower.includes('missive')) return ['conversations', 'drafts'];
  return ['mcp-tools'];
}

function normalizeT3Transport(raw: unknown): DiscoveredT3McpServer['transport'] {
  if (typeof raw !== 'string') return 'unknown';
  const low = raw.trim().toLowerCase();
  if (low === 'http' || low === 'streamable-http' || low === 'streamable_http') return 'http';
  if (low === 'sse') return 'sse';
  if (low === 'stdio') return 'stdio';
  return 'unknown';
}

function normalizeDiscoveredServer(raw: unknown): DiscoveredT3McpServer | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const name = typeof obj.name === 'string' ? obj.name.trim() : '';
  if (!name || !T3_SERVER_NAME_RE.test(name)) return null;

  const transport = normalizeT3Transport(obj.transport ?? obj.type);
  const rawEndpoint =
    typeof obj.endpointSummary === 'string'
      ? obj.endpointSummary
      : typeof obj.url === 'string'
        ? obj.url
        : typeof obj.endpoint === 'string'
          ? obj.endpoint
          : typeof obj.command === 'string'
            ? obj.command
            : '';

  const rawStatus = typeof obj.status === 'string' ? obj.status.toLowerCase() : 'available';
  const status: DiscoveredT3McpServer['status'] =
    rawStatus === 'degraded'
      ? 'degraded'
      : rawStatus === 'unavailable' || rawStatus === 'error'
        ? 'unavailable'
        : 'available';

  return {
    name,
    transport,
    endpointSummary: sanitizeT3EndpointSummary(rawEndpoint, transport),
    capabilities: inferT3Capabilities(name, obj.capabilities ?? obj.tags),
    status,
    source: 't3_api',
  };
}

function isSafeLoopbackApiUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    const host = parsed.hostname.toLowerCase();
    const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
    if (parsed.protocol === 'http:' && !isLoopback) return null;
    return parsed.toString().replace(/\/$/, '');
  } catch {
    return null;
  }
}

export interface DefaultT3McpProviderOptions {
  /**
   * Optional paired T3 local API base URL (e.g., `http://127.0.0.1:3773`).
   * If omitted, returns an empty unavailable result cleanly without touching disk.
   */
  t3ApiBaseUrl?: string | null;
  /** Optional auth header for paired T3 API. */
  authHeader?: string | null;
  /** Injectable fetch for deterministic tests. */
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/**
 * Safe paired-T3 MCP provider.
 * Queries ONLY the explicitly paired T3 HTTP bridge when configured, and falls back
 * cleanly to `{ available: false, servers: [] }` with zero filesystem sweeps.
 */
export function createPairedT3McpProvider(opts: DefaultT3McpProviderOptions = {}): T3McpProvider {
  const safeBase = opts.t3ApiBaseUrl ? isSafeLoopbackApiUrl(opts.t3ApiBaseUrl) : null;
  const fetchFn = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_T3_QUERY_TIMEOUT_MS;

  return {
    async listRegisteredServers(): Promise<T3McpListResult> {
      if (!safeBase) {
        return { available: false, servers: [] };
      }

      try {
        const headers: Record<string, string> = { Accept: 'application/json' };
        if (opts.authHeader) {
          headers.Authorization = opts.authHeader;
        }
        const res = await fetchFn(`${safeBase}/api/mcp/servers`, {
          method: 'GET',
          headers,
          // The request may carry the bridge's credential, so a redirect elsewhere is refused.
          redirect: 'error',
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) {
          return {
            available: false,
            servers: [],
            error: `Paired T3 API returned HTTP ${res.status}`,
          };
        }
        const payload = (await res.json()) as unknown;
        const rawList = Array.isArray(payload)
          ? payload
          : payload && typeof payload === 'object' && Array.isArray((payload as { servers?: unknown }).servers)
            ? ((payload as { servers: unknown[] }).servers)
            : [];

        const servers: DiscoveredT3McpServer[] = [];
        const seen = new Set<string>();
        for (const item of rawList) {
          const normalized = normalizeDiscoveredServer(item);
          if (!normalized) continue;
          const key = normalized.name.toLowerCase();
          if (seen.has(key)) continue;
          seen.add(key);
          servers.push(normalized);
        }
        return { available: true, servers };
      } catch {
        return {
          available: false,
          servers: [],
          error: 'Paired T3 MCP bridge is currently unreachable',
        };
      }
    },
  };
}

export function t3ConnectorKey(serverName: string): string {
  return `t3:${serverName.trim()}`;
}

export function isValidT3ServerName(name: string): boolean {
  return T3_SERVER_NAME_RE.test(name.trim());
}

/**
 * Tier A service: merges paired-T3 MCP servers with persisted enable/disable toggles
 * and workspace routing bindings stored in Dusk's SQLite database.
 */
export class T3McpReuseService {
  private readonly store: ConnectorStore;
  private readonly provider: T3McpProvider;

  constructor(store: ConnectorStore, provider: T3McpProvider) {
    this.store = store;
    this.provider = provider;
  }

  async listServers(): Promise<T3McpBridge> {
    const discovered = await this.provider.listRegisteredServers();
    const persistedRows = this.store.listConnectors('tier_a');
    const persistedByKey = new Map(persistedRows.map((row) => [row.id, row]));

    const entries: T3McpReuseEntry[] = [];
    const seenKeys = new Set<string>();

    for (const srv of discovered.servers) {
      const key = t3ConnectorKey(srv.name);
      seenKeys.add(key);
      const saved = persistedByKey.get(key);
      const routing = this.store.getWorkspaceRoute(key);
      entries.push({
        ...srv,
        connectorKey: key,
        enabled: saved ? saved.status === 'connected' : false,
        routing,
        updatedAt: saved?.updatedAt ?? null,
      });
    }

    // Keep any previously enabled Tier A bindings visible if T3 is temporarily offline
    for (const saved of persistedRows) {
      if (seenKeys.has(saved.id)) continue;
      if (saved.status !== 'connected') continue;
      const meta = saved.metadata;
      const name =
        typeof meta.serverName === 'string' && meta.serverName.trim()
          ? meta.serverName.trim()
          : saved.id.replace(/^t3:/, '');
      const transport = normalizeT3Transport(meta.transport);
      entries.push({
        name,
        connectorKey: saved.id,
        transport,
        endpointSummary: sanitizeT3EndpointSummary(
          typeof meta.endpointSummary === 'string' ? meta.endpointSummary : '',
          transport
        ),
        capabilities: inferT3Capabilities(name, meta.capabilities),
        status: 'unavailable',
        source: 't3_api',
        enabled: true,
        routing: this.store.getWorkspaceRoute(saved.id),
        updatedAt: saved.updatedAt,
      });
    }

    return {
      available: discovered.available,
      ...(discovered.error ? { error: discovered.error } : {}),
      servers: entries,
    };
  }

  /**
   * Turns on the T3 servers the operator picked in setup. Servers already on, and servers T3 no
   * longer lists, are left alone; nothing is ever turned off here. Returns the names that failed.
   */
  async reuseServers(names: readonly string[]): Promise<string[]> {
    const wanted = [...new Set(names.map((name) => name.trim()).filter(Boolean))];
    if (wanted.length === 0) return [];
    const { available, servers } = await this.listServers();
    // With the bridge unreachable nothing can be turned on, so every pick is reported as failed.
    if (!available) return wanted;
    const listed = new Map(servers.map((server) => [server.name, server]));
    const failed: string[] = [];
    for (const name of wanted) {
      const server = listed.get(name);
      if (!server || server.enabled) continue;
      try {
        await this.toggleServer(name, true);
      } catch {
        failed.push(name);
      }
    }
    return failed;
  }

  async toggleServer(
    rawName: string,
    enabled: boolean,
    routingInput?: { mode?: WorkspaceRouteMode; workspaceIds?: string[] }
  ): Promise<T3McpReuseEntry> {
    const name = rawName.trim();
    if (!isValidT3ServerName(name)) {
      throw new Error('Invalid T3 MCP server name');
    }

    const key = t3ConnectorKey(name);
    const discovered = await this.provider.listRegisteredServers();
    const match = discovered.servers.find((s) => s.name === name);
    const existing = this.store.getConnector(key);

    const transport: DiscoveredT3McpServer['transport'] =
      match?.transport ?? normalizeT3Transport(existing?.metadata?.transport);
    const endpointSummary =
      match?.endpointSummary ??
      sanitizeT3EndpointSummary(
        typeof existing?.metadata?.endpointSummary === 'string'
          ? existing.metadata.endpointSummary
          : '',
        transport
      );
    const capabilities =
      match?.capabilities ?? inferT3Capabilities(name, existing?.metadata?.capabilities);

    const nowIso = new Date().toISOString();
    const saved = this.store.upsertConnector({
      id: key,
      tier: 'tier_a',
      status: enabled ? 'connected' : 'disabled',
      connectedAt: enabled ? (existing?.connectedAt ?? nowIso) : null,
      authMode: 't3_reuse',
      metadata: {
        serverName: name,
        transport,
        endpointSummary,
        capabilities,
      },
      updatedAt: nowIso,
    });

    let routing: WorkspaceRoute;
    if (routingInput) {
      routing = this.store.setWorkspaceRoute(
        key,
        routingInput.mode ?? (routingInput.workspaceIds?.length ? 'selected' : 'all'),
        routingInput.workspaceIds ?? []
      );
    } else {
      routing = this.store.getWorkspaceRoute(key);
    }

    return {
      name,
      connectorKey: key,
      transport,
      endpointSummary,
      capabilities,
      status: match?.status ?? (discovered.available ? 'unavailable' : 'unavailable'),
      source: 't3_api',
      enabled,
      routing,
      updatedAt: saved.updatedAt,
    };
  }

  setRouting(
    rawName: string,
    mode: WorkspaceRouteMode,
    workspaceIds: string[]
  ): WorkspaceRoute {
    const name = rawName.trim();
    if (!isValidT3ServerName(name)) {
      throw new Error('Invalid T3 MCP server name');
    }
    return this.store.setWorkspaceRoute(t3ConnectorKey(name), mode, workspaceIds);
  }
}
