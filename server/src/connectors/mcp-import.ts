import net from 'node:net';
import { BRAND } from '@dusk/shared/brand';
import path from 'node:path';
import type { ConnectorStore } from './store.js';
import type {
  McpImportPreviewResult,
  McpImportPreviewServer,
  RemoteMcpServerRow,
  RemoteMcpTransport,
  WorkspaceRouteMode,
} from './types.js';

const MAX_IMPORT_BYTES = 512 * 1024;
const MAX_IMPORT_SERVERS = 64;
const SERVER_NAME_MAX_LEN = 80;

const SENSITIVE_ENTRY_KEYS = new Set([
  'authorization',
  'auth',
  'token',
  'accesstoken',
  'access_token',
  'refreshtoken',
  'refresh_token',
  'apikey',
  'api_key',
  'x-api-key',
  'secret',
  'clientsecret',
  'client_secret',
  'password',
  'passwd',
  'bearer',
  'credentials',
  'credential',
  'cookie',
  'cookies',
  'privatekey',
  'private_key',
  'oauthtoken',
  'oauth_token',
  'pat',
  'jwt',
]);

const SENSITIVE_QUERY_KEYS = new Set([
  'token',
  'access_token',
  'refresh_token',
  'key',
  'apikey',
  'api_key',
  'secret',
  'client_secret',
  'auth',
  'authorization',
  'password',
  'passwd',
  'bearer',
  'pat',
  'jwt',
  'sig',
  'signature',
  'private_token',
  'x-api-key',
]);

const SENSITIVE_ARG_PATTERNS = [
  /^--(token|api[-_]?key|secret|password|auth|bearer|client[-_]?secret|pat)\b/i,
  /^bearer\s+/i,
  /^(ghp_|gho_|ghu_|ghs_|ghr_|github_pat_|glpat-|sk-|sk-ant-|lin_api_|xoxb-|xoxp-|xoxa-|AIza|AKIA|ASIA|plane_api_)/,
  /^[A-Z0-9_]*(TOKEN|KEY|SECRET|PASSWORD|AUTH|COOKIE)[A-Z0-9_]*=.+/i,
];

const BLOCKED_INTERNAL_HOSTNAMES = new Set([
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
  'instance-data.ec2.internal',
]);

export class McpImportError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = 'McpImportError';
  }
}

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  if (!net.isIPv4(ip)) return null;
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return null;
  }
  return [parts[0], parts[1], parts[2], parts[3]];
}

function isBlockedIpv4(ip: string, allowLoopback: boolean): boolean {
  const octets = parseIpv4Octets(ip);
  if (!octets) return true;
  const [a, b] = octets;

  // 127.0.0.0/8 loopback
  if (a === 127) {
    return !(allowLoopback && ip === '127.0.0.1');
  }
  // 0.0.0.0/8 this network
  if (a === 0) return true;
  // 10.0.0.0/8 RFC 1918 private
  if (a === 10) return true;
  // 100.64.0.0/10 CGNAT
  if (a === 100 && b >= 64 && b <= 127) return true;
  // 169.254.0.0/16 link-local & cloud metadata (NEVER allowed even in dev)
  if (a === 169 && b === 254) return true;
  // 172.16.0.0/12 RFC 1918 private
  if (a === 172 && b >= 16 && b <= 31) return true;
  // 192.0.0.0/24 & 192.0.2.0/24 IETF / TEST-NET
  if (a === 192 && b === 0) return true;
  // 192.168.0.0/16 RFC 1918 private
  if (a === 192 && b === 168) return true;
  // 198.18.0.0/15 benchmarking
  if (a === 198 && (b === 18 || b === 19)) return true;
  // 224.0.0.0/4 multicast & 240.0.0.0/4 reserved/broadcast
  if (a >= 224) return true;

  return false;
}

function extractMappedIpv4FromIpv6(ip6: string): string | null {
  const lower = ip6.toLowerCase();
  const dotted = lower.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (dotted) return dotted[1];

  const hexPair = lower.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hexPair) {
    const hi = parseInt(hexPair[1], 16);
    const lo = parseInt(hexPair[2], 16);
    return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
  }
  return null;
}

function isBlockedIpv6(rawIp: string, allowLoopback: boolean): boolean {
  const ip = rawIp.toLowerCase().replace(/^\[|\]$/g, '');
  if (!net.isIPv6(ip)) return true;
  if (ip === '::' || ip === '0:0:0:0:0:0:0:0') return true;
  if (ip === '::1' || ip === '0:0:0:0:0:0:0:1') return !allowLoopback;

  const mappedIpv4 = extractMappedIpv4FromIpv6(ip);
  if (mappedIpv4) {
    return isBlockedIpv4(mappedIpv4, allowLoopback);
  }

  // Unique local fc00::/7
  if (/^f[cd][0-9a-f]{2}:/i.test(ip)) return true;
  // Link-local fe80::/10
  if (/^fe[89ab][0-9a-f]:/i.test(ip)) return true;
  // Multicast ff00::/8
  if (/^ff[0-9a-f]{2}:/i.test(ip)) return true;

  return false;
}

function isExplicitLocalhostHostname(host: string): boolean {
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

/**
 * Validates a remote MCP server URL, enforcing HTTPS and blocking SSRF / private /
 * link-local / metadata / internal hostnames except explicit localhost dev override.
 */
export function validateRemoteMcpUrl(
  rawUrl: string,
  opts?: { allowLocalhostDev?: boolean }
): string {
  const allowLocalhostDev = opts?.allowLocalhostDev === true;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048 || /[\u0000-\u001f\u007f\s]/.test(trimmed)) {
    throw new McpImportError(400, 'INVALID_MCP_URL', 'Remote MCP URL is malformed.');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new McpImportError(400, 'INVALID_MCP_URL', 'Remote MCP URL is not a valid URL.');
  }

  if (parsed.username || parsed.password) {
    throw new McpImportError(
      400,
      'URL_CREDENTIALS_FORBIDDEN',
      'Remote MCP URLs must not contain embedded usernames, passwords, or tokens.'
    );
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new McpImportError(
      400,
      'INVALID_PROTOCOL',
      'Remote MCP endpoints must use HTTPS (or HTTP only with explicit localhost dev mode).'
    );
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host) {
    throw new McpImportError(400, 'INVALID_MCP_URL', 'Remote MCP URL is missing a hostname.');
  }

  const isLocalhost = isExplicitLocalhostHostname(host);

  if (parsed.protocol === 'http:') {
    if (!allowLocalhostDev || !isLocalhost) {
      throw new McpImportError(
        400,
        'HTTPS_REQUIRED',
        'Remote MCP endpoints must use HTTPS. Plain HTTP is allowed only for explicit localhost development.'
      );
    }
  }

  if (host === 'localhost' || host.endsWith('.localhost')) {
    if (!allowLocalhostDev || host !== 'localhost') {
      throw new McpImportError(
        400,
        'SSRF_BLOCKED',
        'Localhost remote MCP endpoints require explicit localhost development mode.'
      );
    }
  }

  if (
    BLOCKED_INTERNAL_HOSTNAMES.has(host) ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localdomain')
  ) {
    throw new McpImportError(
      400,
      'SSRF_BLOCKED',
      'Private, link-local, and internal metadata hostnames are blocked for remote MCP servers.'
    );
  }

  if (net.isIPv4(host)) {
    if (isBlockedIpv4(host, allowLocalhostDev)) {
      throw new McpImportError(
        400,
        'SSRF_BLOCKED',
        'Private, loopback, or metadata IP addresses are blocked for remote MCP servers.'
      );
    }
  } else if (net.isIPv6(host)) {
    if (isBlockedIpv6(host, allowLocalhostDev)) {
      throw new McpImportError(
        400,
        'SSRF_BLOCKED',
        'Private, link-local, or loopback IPv6 addresses are blocked for remote MCP servers.'
      );
    }
  } else if (!isLocalhost && !host.includes('.')) {
    // Reject single-label internal hostnames (e.g., `redis`, `intranet`, `consul`)
    throw new McpImportError(
      400,
      'SSRF_BLOCKED',
      'Single-label internal hostnames are not permitted for remote MCP endpoints.'
    );
  }

  // Block secret-looking query parameters in remote MCP registration
  for (const key of parsed.searchParams.keys()) {
    if (SENSITIVE_QUERY_KEYS.has(key.toLowerCase())) {
      throw new McpImportError(
        400,
        'URL_SECRET_QUERY_FORBIDDEN',
        `Remote MCP URLs must not embed secrets in query parameter "${key}". Use OAuth authentication instead.`
      );
    }
  }

  parsed.hash = '';
  return parsed.toString();
}

export function registerRemoteMcpServer(
  store: ConnectorStore,
  input: {
    name: string;
    endpoint: string;
    transport?: 'http' | 'sse';
    allowLocalhostDev?: boolean;
    workspaceMode?: WorkspaceRouteMode;
    workspaceIds?: string[];
    oauthIssuer?: string | null;
    oauthAuthorizationEndpoint?: string | null;
    oauthTokenEndpoint?: string | null;
    oauthScopes?: string[];
  }
): RemoteMcpServerRow {
  const name = sanitizeServerName(input.name);
  const endpoint = validateRemoteMcpUrl(input.endpoint, {
    allowLocalhostDev: input.allowLocalhostDev,
  });
  const transport: 'http' | 'sse' = input.transport === 'sse' ? 'sse' : 'http';

  const oauthIssuer = input.oauthIssuer?.trim()
    ? validateRemoteMcpUrl(input.oauthIssuer, { allowLocalhostDev: input.allowLocalhostDev })
    : null;
  const oauthAuthorizationEndpoint = input.oauthAuthorizationEndpoint?.trim()
    ? validateRemoteMcpUrl(input.oauthAuthorizationEndpoint, {
        allowLocalhostDev: input.allowLocalhostDev,
      })
    : null;
  const oauthTokenEndpoint = input.oauthTokenEndpoint?.trim()
    ? validateRemoteMcpUrl(input.oauthTokenEndpoint, {
        allowLocalhostDev: input.allowLocalhostDev,
      })
    : null;

  const oauthScopes = Array.from(
    new Set(
      (input.oauthScopes ?? [])
        .map((s) => s.trim())
        .filter((s) => s.length > 0 && s.length <= 120)
    )
  ).slice(0, 20);

  return store.createRemoteMcpServer({
    name,
    transport,
    endpoint,
    source: 'remote_oauth',
    oauthIssuer,
    oauthAuthorizationEndpoint,
    oauthTokenEndpoint,
    oauthScopes,
    requiresAuth: true,
    status: 'needs_auth',
    redactedSecretsCount: 0,
    enabled: true,
    workspaceMode: input.workspaceMode ?? (input.workspaceIds?.length ? 'selected' : 'all'),
    workspaceIds: input.workspaceIds ?? [],
  });
}

function sanitizeServerName(raw: string): string {
  const cleaned = raw.trim().replace(/[\u0000-\u001f\u007f]/g, '');
  if (!cleaned) {
    throw new McpImportError(400, 'INVALID_SERVER_NAME', 'MCP server name is required.');
  }
  if (cleaned.length > SERVER_NAME_MAX_LEN) {
    return cleaned.slice(0, SERVER_NAME_MAX_LEN);
  }
  return cleaned;
}

function sanitizeImportedUrl(rawUrl: string): {
  sanitizedUrl: string | null;
  redactedCount: number;
  redactedCategories: string[];
} {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { sanitizedUrl: null, redactedCount: 0, redactedCategories: [] };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { sanitizedUrl: null, redactedCount: 0, redactedCategories: [] };
  }

  let redactedCount = 0;
  const categories = new Set<string>();

  if (parsed.username) {
    parsed.username = '';
    redactedCount++;
    categories.add('URL credentials');
  }
  if (parsed.password) {
    parsed.password = '';
    redactedCount++;
    categories.add('URL credentials');
  }

  const keysToDelete: string[] = [];
  for (const [k, v] of parsed.searchParams.entries()) {
    const low = k.toLowerCase();
    if (
      SENSITIVE_QUERY_KEYS.has(low) ||
      /token|secret|key|auth|pass|bearer/i.test(low) ||
      SENSITIVE_ARG_PATTERNS.some((re) => re.test(v))
    ) {
      keysToDelete.push(k);
    }
  }
  for (const k of keysToDelete) {
    parsed.searchParams.delete(k);
    redactedCount++;
    categories.add('URL query secrets');
  }

  parsed.hash = '';
  return {
    sanitizedUrl: parsed.toString(),
    redactedCount,
    redactedCategories: Array.from(categories),
  };
}

function sanitizeCommandName(rawCommand: string): string {
  const firstToken = rawCommand.trim().split(/\s+/)[0] ?? '';
  const base = path.posix.basename(firstToken.replace(/\\/g, '/'));
  return base.replace(/[^\w.@-]/g, '') || 'stdio-mcp';
}

function extractServerMap(parsed: unknown): Record<string, Record<string, unknown>> {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new McpImportError(
      400,
      'INVALID_MCP_JSON',
      'MCP config must be a JSON object (e.g., { "mcpServers": { ... } }).'
    );
  }
  const root = parsed as Record<string, unknown>;
  const candidate =
    root.mcpServers && typeof root.mcpServers === 'object' && !Array.isArray(root.mcpServers)
      ? (root.mcpServers as Record<string, unknown>)
      : root.servers && typeof root.servers === 'object' && !Array.isArray(root.servers)
        ? (root.servers as Record<string, unknown>)
        : root;

  const out: Record<string, Record<string, unknown>> = {};
  for (const [name, def] of Object.entries(candidate)) {
    if (!def || typeof def !== 'object' || Array.isArray(def)) continue;
    const obj = def as Record<string, unknown>;
    const looksLikeServer =
      typeof obj.url === 'string' ||
      typeof obj.serverUrl === 'string' ||
      typeof obj.httpUrl === 'string' ||
      typeof obj.endpoint === 'string' ||
      typeof obj.command === 'string';
    if (looksLikeServer) {
      out[name] = obj;
    }
  }
  return out;
}

/**
 * Explicit user-initiated `"Import MCP file"` preview parser.
 *
 * Accepts ONLY uploaded/pasted JSON content (NEVER reads paths from disk).
 * Extracts strictly server names, transport type (`http` / `sse` / `stdio`),
 * and sanitized endpoints or command basenames.
 * Strips ALL `env`, `headers`, `Authorization`, API keys, bearer tokens,
 * CLI secret args, and inline URL credentials — returning counts only.
 */
export function previewMcpImport(rawJsonText: string): McpImportPreviewResult {
  if (typeof rawJsonText !== 'string' || !rawJsonText.trim()) {
    throw new McpImportError(400, 'EMPTY_IMPORT', 'Provide MCP config JSON content to preview.');
  }
  if (Buffer.byteLength(rawJsonText, 'utf8') > MAX_IMPORT_BYTES) {
    throw new McpImportError(
      413,
      'IMPORT_TOO_LARGE',
      'MCP config JSON exceeds the 512 KB size limit.'
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJsonText);
  } catch {
    throw new McpImportError(400, 'INVALID_JSON', 'Could not parse JSON. Paste a valid MCP JSON file.');
  }

  const serverMap = extractServerMap(parsed);
  const entries = Object.entries(serverMap);
  if (entries.length === 0) {
    throw new McpImportError(
      400,
      'NO_SERVERS_FOUND',
      'No MCP servers were found. Expected an object with "mcpServers" or "servers".'
    );
  }

  const warnings: string[] = [];
  if (entries.length > MAX_IMPORT_SERVERS) {
    warnings.push(`Showing first ${MAX_IMPORT_SERVERS} servers out of ${entries.length}.`);
  }

  const servers: McpImportPreviewServer[] = [];
  let totalRedactedSecrets = 0;
  const allCategories = new Set<string>();

  for (const [rawName, def] of entries.slice(0, MAX_IMPORT_SERVERS)) {
    let name: string;
    try {
      name = sanitizeServerName(rawName);
    } catch {
      continue;
    }

    let redactedCount = 0;
    const categories = new Set<string>();

    // Strip env
    if (def.env !== undefined) {
      if (def.env && typeof def.env === 'object' && !Array.isArray(def.env)) {
        const count = Object.keys(def.env as Record<string, unknown>).length;
        if (count > 0) {
          redactedCount += count;
          categories.add('env variables');
        }
      } else if (def.env) {
        redactedCount += 1;
        categories.add('env variables');
      }
    }

    // Strip headers
    if (def.headers !== undefined) {
      if (def.headers && typeof def.headers === 'object' && !Array.isArray(def.headers)) {
        const count = Object.keys(def.headers as Record<string, unknown>).length;
        if (count > 0) {
          redactedCount += count;
          categories.add('HTTP headers');
        }
      } else if (def.headers) {
        redactedCount += 1;
        categories.add('HTTP headers');
      }
    }

    // Strip any top-level secret/credential fields
    for (const [k, v] of Object.entries(def)) {
      if (k === 'env' || k === 'headers') continue;
      const low = k.toLowerCase();
      if (SENSITIVE_ENTRY_KEYS.has(low) || /secret|token|apikey|api_key|password|authorization/i.test(low)) {
        if (v !== undefined && v !== null && v !== '') {
          redactedCount += 1;
          categories.add('tokens & credentials');
        }
      }
    }

    // Never persist CLI args; count any secret-looking arg so user knows it was dropped
    if (Array.isArray(def.args)) {
      for (const arg of def.args) {
        if (typeof arg === 'string' && SENSITIVE_ARG_PATTERNS.some((re) => re.test(arg.trim()))) {
          redactedCount += 1;
          categories.add('CLI argument secrets');
        }
      }
    }

    const rawUrl =
      typeof def.url === 'string'
        ? def.url
        : typeof def.serverUrl === 'string'
          ? def.serverUrl
          : typeof def.httpUrl === 'string'
            ? def.httpUrl
            : typeof def.endpoint === 'string'
              ? def.endpoint
              : null;

    let transport: RemoteMcpTransport;
    let endpoint: string;

    if (rawUrl && rawUrl.trim()) {
      const urlRes = sanitizeImportedUrl(rawUrl);
      if (!urlRes.sanitizedUrl) {
        warnings.push(`Skipped "${name}": unsupported or invalid URL scheme.`);
        continue;
      }
      redactedCount += urlRes.redactedCount;
      for (const cat of urlRes.redactedCategories) categories.add(cat);

      const declaredType = String(def.transport ?? def.type ?? '').toLowerCase();
      const pathname = new URL(urlRes.sanitizedUrl).pathname.toLowerCase();
      transport = declaredType === 'sse' || pathname.endsWith('/sse') ? 'sse' : 'http';
      endpoint = urlRes.sanitizedUrl;
    } else if (typeof def.command === 'string' && def.command.trim()) {
      transport = 'stdio';
      endpoint = sanitizeCommandName(def.command);
    } else {
      warnings.push(`Skipped "${name}": missing both URL and command.`);
      continue;
    }

    const catList = Array.from(categories);
    for (const c of catList) allCategories.add(c);
    totalRedactedSecrets += redactedCount;

    servers.push({
      name,
      transport,
      endpoint,
      redactedSecretsCount: redactedCount,
      redactedCategories: catList,
      requiresAuth: true,
      authGuidance:
        transport === 'stdio'
          ? 'Command name imported only (no env or args copied). Reuse this server via paired T3 or configure OAuth.'
          : 'Endpoint imported without credentials. Sign in cleanly via OAuth when connecting.',
    });
  }

  if (servers.length === 0) {
    throw new McpImportError(
      400,
      'NO_VALID_SERVERS',
      'No valid MCP servers could be extracted from the provided JSON.'
    );
  }

  const notice =
    totalRedactedSecrets > 0
      ? `${BRAND.name} stripped ${totalRedactedSecrets} credential/env/header field${totalRedactedSecrets === 1 ? '' : 's'} and will NEVER copy secrets from imported files. Authenticate cleanly via OAuth or paired T3 reuse.`
      : `${BRAND.name} imports only server names, transport types, and sanitized endpoints — never secrets or environment variables.`;

  return {
    servers,
    redactedSecretsCount: totalRedactedSecrets,
    redactedCategories: Array.from(allCategories),
    notice,
    warnings,
  };
}

export interface ConfirmMcpImportServerInput {
  name: string;
  transport: RemoteMcpTransport;
  endpoint: string;
  redactedSecretsCount?: number;
}

/**
 * Persists user-approved MCP servers from the consent checklist.
 * Re-validates and re-sanitizes every field server-side so crafted payloads can never smuggle secrets.
 */
export function confirmMcpImport(
  store: ConnectorStore,
  input: {
    consentConfirmed: boolean;
    servers: ConfirmMcpImportServerInput[];
    allowLocalhostDev?: boolean;
    workspaceMode?: WorkspaceRouteMode;
    workspaceIds?: string[];
  }
): RemoteMcpServerRow[] {
  if (input.consentConfirmed !== true) {
    throw new McpImportError(
      400,
      'CONSENT_REQUIRED',
      'Explicit consent confirmation is required before importing MCP servers.'
    );
  }
  if (!Array.isArray(input.servers) || input.servers.length === 0) {
    throw new McpImportError(
      400,
      'NO_SERVERS_SELECTED',
      'Select at least one MCP server to import.'
    );
  }

  const imported: RemoteMcpServerRow[] = [];
  for (const raw of input.servers.slice(0, MAX_IMPORT_SERVERS)) {
    const name = sanitizeServerName(raw.name);
    const transport: RemoteMcpTransport =
      raw.transport === 'sse' ? 'sse' : raw.transport === 'stdio' ? 'stdio' : 'http';

    let cleanEndpoint: string;
    let extraRedacted = 0;

    if (transport === 'stdio') {
      cleanEndpoint = sanitizeCommandName(raw.endpoint);
    } else {
      const sanitized = sanitizeImportedUrl(raw.endpoint);
      if (!sanitized.sanitizedUrl) {
        throw new McpImportError(
          400,
          'INVALID_MCP_URL',
          `Invalid endpoint URL for imported MCP server "${name}".`
        );
      }
      extraRedacted = sanitized.redactedCount;
      cleanEndpoint = validateRemoteMcpUrl(sanitized.sanitizedUrl, {
        allowLocalhostDev: input.allowLocalhostDev,
      });
    }

    const row = store.createRemoteMcpServer({
      name,
      transport,
      endpoint: cleanEndpoint,
      source: 'imported_mcp',
      requiresAuth: true,
      status: 'needs_auth',
      redactedSecretsCount: Math.max(0, Math.floor(raw.redactedSecretsCount ?? 0)) + extraRedacted,
      enabled: true,
      workspaceMode: input.workspaceMode ?? (input.workspaceIds?.length ? 'selected' : 'all'),
      workspaceIds: input.workspaceIds ?? [],
    });
    imported.push(row);
  }

  return imported;
}
