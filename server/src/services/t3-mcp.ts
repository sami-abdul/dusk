import { execFile } from 'node:child_process';
import http from 'node:http';
import https from 'node:https';
import { promisify } from 'node:util';
import type { RuntimeConfig } from '../types.js';

const execFileAsync = promisify(execFile);

const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const MAX_CLI_BYTES = 512 * 1024;
const URL_CACHE_TTL_MS = 60_000;
const AUTH_REFRESH_MARGIN_MS = 2 * 60_000;
const DEFAULT_PROTOCOL_VERSION = '2025-06-18';
const DEFAULT_CALL_TIMEOUT_MS = 8_000;

export interface T3McpHttpResponse {
  status: number;
  headers: Record<string, string | undefined>;
  body: string;
}

export interface T3McpAuthSession {
  token: string;
  sessionId?: string | null;
  expiresAtMs?: number | null;
}

export interface T3McpTransport {
  resolveMcpUrl(config: Pick<RuntimeConfig, 't3CliBin'>): Promise<string | null>;
  issueSessionToken?(config: Pick<RuntimeConfig, 't3CliBin'>): Promise<T3McpAuthSession | null>;
  revokeSession?(config: Pick<RuntimeConfig, 't3CliBin'>, sessionId: string): Promise<void>;
  postJson(
    url: string,
    headers: Record<string, string>,
    body: string,
    timeoutMs: number
  ): Promise<T3McpHttpResponse>;
}

export type T3McpCallResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string; status?: number; unavailable?: boolean; rejected?: boolean };

function isSafeMcpUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048 || /[\u0000-\u001f\u007f\s]/.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function isLoopbackUrl(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

function getHeader(
  headers: Record<string, string | undefined>,
  name: string
): string | undefined {
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target && typeof value === 'string') return value;
  }
  return undefined;
}

function postJsonOnce(
  targetUrl: URL,
  headers: Record<string, string>,
  body: string,
  timeoutMs: number,
  family?: 4
): Promise<T3McpHttpResponse> {
  return new Promise((resolve, reject) => {
    const mod = targetUrl.protocol === 'https:' ? https : http;
    const payload = Buffer.from(body, 'utf8');
    let settled = false;

    const req = mod.request(
      targetUrl,
      {
        method: 'POST',
        headers: {
          ...headers,
          'Content-Length': String(payload.byteLength),
        },
        ...(family ? { family } : {}),
      },
      (res) => {
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (chunk: Buffer | string) => {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          total += buf.byteLength;
          if (total > MAX_RESPONSE_BYTES) {
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              req.destroy();
              reject(new Error('T3 MCP response exceeded size limit'));
            }
            return;
          }
          chunks.push(buf);
        });
        res.on('end', () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          const outHeaders: Record<string, string | undefined> = {};
          for (const [k, v] of Object.entries(res.headers)) {
            outHeaders[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : v;
          }
          resolve({
            status: res.statusCode ?? 0,
            headers: outHeaders,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
        res.on('error', (err) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reject(err);
        });
      }
    );

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      req.destroy();
      const timeoutErr = new Error(`T3 MCP request timed out after ${timeoutMs}ms`);
      (timeoutErr as Error & { code?: string }).code = 'ETIMEDOUT';
      reject(timeoutErr);
    }, timeoutMs);
    timer.unref?.();

    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });

    req.write(payload);
    req.end();
  });
}

export function createDefaultT3McpTransport(): T3McpTransport {
  return {
    async resolveMcpUrl(config) {
      try {
        const { stdout } = await execFileAsync(
          config.t3CliBin,
          ['mcp', 'url', '--json'],
          { timeout: 5_000, maxBuffer: MAX_CLI_BYTES }
        );
        const trimmed = stdout.trim();
        if (!trimmed) return null;
        try {
          const parsed = JSON.parse(trimmed) as { url?: unknown };
          if (typeof parsed?.url === 'string') {
            return isSafeMcpUrl(parsed.url);
          }
          return null;
        } catch {
          const firstLine = trimmed.split(/\r?\n/)[0] ?? '';
          return isSafeMcpUrl(firstLine);
        }
      } catch {
        return null;
      }
    },

    async issueSessionToken(config) {
      try {
        const { stdout } = await execFileAsync(
          config.t3CliBin,
          [
            'auth',
            'session',
            'issue',
            '--scope',
            'orchestration:read',
            '--scope',
            'orchestration:operate',
            '--ttl',
            '2h',
            '--subject',
            'mcp-client',
            '--label',
            'command-inbox',
            '--json',
          ],
          { timeout: 5_000, maxBuffer: MAX_CLI_BYTES }
        );
        const parsed = JSON.parse(stdout.trim()) as {
          token?: unknown;
          sessionId?: unknown;
          expiresAt?: unknown;
        };
        if (typeof parsed?.token !== 'string' || !parsed.token.trim()) return null;
        const expiresAtMs =
          typeof parsed.expiresAt === 'string' && Number.isFinite(Date.parse(parsed.expiresAt))
            ? Date.parse(parsed.expiresAt)
            : Date.now() + 2 * 3600_000;
        return {
          token: parsed.token.trim(),
          sessionId: typeof parsed.sessionId === 'string' && parsed.sessionId.trim()
            ? parsed.sessionId.trim()
            : null,
          expiresAtMs,
        };
      } catch {
        return null;
      }
    },

    async revokeSession(config, sessionId) {
      if (!sessionId || !/^[A-Za-z0-9._:-]{4,128}$/.test(sessionId)) return;
      try {
        await execFileAsync(
          config.t3CliBin,
          ['auth', 'session', 'revoke', sessionId],
          { timeout: 3_000, maxBuffer: MAX_CLI_BYTES }
        );
      } catch {
        // best-effort cleanup on shutdown
      }
    },

    async postJson(rawUrl, headers, body, timeoutMs) {
      const parsed = new URL(rawUrl);
      const isIpv6Literal = parsed.hostname.startsWith('[') || parsed.hostname.includes(':');
      if (isIpv6Literal) {
        return postJsonOnce(parsed, headers, body, timeoutMs);
      }
      try {
        return await postJsonOnce(parsed, headers, body, timeoutMs, 4);
      } catch (err) {
        const code = (err as { code?: string })?.code;
        if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'EADDRNOTAVAIL') {
          return postJsonOnce(parsed, headers, body, timeoutMs);
        }
        throw err;
      }
    },
  };
}

interface JsonRpcEnvelope {
  id?: unknown;
  result?: unknown;
  error?: { code?: unknown; message?: unknown };
}

/**
 * Parses either a plain `application/json` JSON-RPC body or an MCP `text/event-stream`
 * SSE payload containing `data: {...}` frames, returning the matching JSON-RPC envelope.
 */
export function parseMcpRpcResponse(
  body: string,
  contentType: string | undefined,
  expectedId?: number
): JsonRpcEnvelope | null {
  const trimmed = body.trim();
  if (!trimmed) return null;
  const isSse = (contentType ?? '').toLowerCase().includes('text/event-stream');
  if (!isSse) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as JsonRpcEnvelope;
      }
    } catch {
      // fall through to SSE scan if proxy omitted Content-Type
    }
  }

  const envelopes: JsonRpcEnvelope[] = [];
  const blocks = trimmed.split(/\r?\n\r?\n/);
  for (const block of blocks) {
    const dataLines = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart());
    if (dataLines.length === 0) continue;
    const rawData = dataLines.join('\n').trim();
    if (!rawData || rawData === '[DONE]') continue;
    try {
      const parsed = JSON.parse(rawData) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        envelopes.push(parsed as JsonRpcEnvelope);
      }
    } catch {
      // skip non-JSON SSE event
    }
  }
  if (envelopes.length === 0) return null;
  if (expectedId !== undefined) {
    const exact = envelopes.find((env) => env.id === expectedId);
    if (exact) return exact;
  }
  return envelopes.find((env) => env.result !== undefined || env.error !== undefined) ?? envelopes.at(-1) ?? null;
}

/**
 * A successful JSON-RPC exchange alone does not confirm a write. Check both
 * representations, including contradictory results in a second content block.
 */
export function t3MutationStatus(
  result: unknown,
  operation: 'responded' | 'settled',
  threadId: string,
  requestId?: string
): 'confirmed' | 'rejected' | 'unknown' {
  const isRecord = (value: unknown): value is Record<string, unknown> =>
    !!value && typeof value === 'object' && !Array.isArray(value);
  if (!isRecord(result)) return 'unknown';
  const parts = [result];
  if (result.structuredContent !== undefined) {
    if (!isRecord(result.structuredContent)) return 'unknown';
    parts.push(result.structuredContent);
  }
  if (result.content !== undefined) {
    if (!Array.isArray(result.content)) return 'unknown';
    for (const block of result.content) {
      if (!isRecord(block) || block.type !== 'text' || typeof block.text !== 'string') return 'unknown';
      try {
        const parsed: unknown = JSON.parse(block.text);
        if (!isRecord(parsed)) return 'unknown';
        parts.push(parsed);
      } catch {
        // Structured results can include a human-readable summary as well.
        if (!result.structuredContent) return 'unknown';
      }
    }
  }
  let confirmed = false;
  for (const part of parts) {
    if (('threadId' in part && part.threadId !== threadId) ||
        (requestId !== undefined && 'requestId' in part && part.requestId !== requestId)) {
      return 'unknown';
    }
    if (part.isError === true || part.ok === false || part.success === false || part[operation] === false ||
        (typeof part.error === 'string' ? part.error.trim() : part.error)) {
      return 'rejected';
    }
    if (part.ok === true || part.success === true || part[operation] === true) confirmed = true;
  }
  return confirmed ? 'confirmed' : 'unknown';
}

function extractToolPayload<T>(result: unknown): { ok: true; data: T } | { ok: false; error: string } {
  if (!result || typeof result !== 'object') {
    return { ok: false, error: 'Malformed MCP tool result' };
  }
  const obj = result as {
    isError?: unknown;
    structuredContent?: unknown;
    content?: unknown;
  };
  const contentList = Array.isArray(obj.content) ? obj.content : [];
  const textParts = contentList
    .filter((item): item is { type?: unknown; text?: unknown } => Boolean(item && typeof item === 'object'))
    .filter((item) => item.type === 'text' && typeof item.text === 'string')
    .map((item) => String(item.text));

  if (obj.isError === true) {
    const errText = textParts.join(' ').trim();
    if (errText) {
      try {
        const parsedErr = JSON.parse(errText) as { error?: unknown; message?: unknown };
        if (typeof parsedErr?.message === 'string' && parsedErr.message.trim()) {
          return { ok: false, error: parsedErr.message.trim() };
        }
        if (typeof parsedErr?.error === 'string' && parsedErr.error.trim()) {
          return { ok: false, error: parsedErr.error.trim() };
        }
      } catch {
        // plain error text
      }
      return { ok: false, error: errText.slice(0, 400) };
    }
    return { ok: false, error: 'T3 MCP tool returned an error' };
  }

  if (obj.structuredContent && typeof obj.structuredContent === 'object') {
    return { ok: true, data: obj.structuredContent as T };
  }

  for (const part of textParts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    try {
      return { ok: true, data: JSON.parse(trimmed) as T };
    } catch {
      // try next block
    }
  }
  if (textParts.length > 0) {
    return { ok: true, data: { text: textParts.join('\n') } as T };
  }
  return { ok: true, data: obj as T };
}

export class T3McpClient {
  private readonly transport: T3McpTransport;
  private cachedUrl: { url: string; fetchedAtMs: number } | null = null;
  private cachedAuth: T3McpAuthSession | null = null;
  private initialized = false;
  private mcpSessionId: string | null = null;
  private mcpProtocolVersion: string = DEFAULT_PROTOCOL_VERSION;
  private nextRpcId = 1;
  private inFlightAuth: Promise<T3McpAuthSession | null> | null = null;
  private inFlightInit: Promise<{ ok: true } | { ok: false; error: string; status?: number; unavailable?: boolean }> | null = null;

  constructor(
    private readonly config: Pick<RuntimeConfig, 't3CliBin'>,
    transport?: T3McpTransport
  ) {
    this.transport = transport ?? createDefaultT3McpTransport();
  }

  private async resolveUrl(force = false): Promise<string | null> {
    if (!force && this.cachedUrl && Date.now() - this.cachedUrl.fetchedAtMs < URL_CACHE_TTL_MS) {
      return this.cachedUrl.url;
    }
    const url = await this.transport.resolveMcpUrl(this.config);
    if (!url) {
      this.cachedUrl = null;
      return null;
    }
    const safe = isSafeMcpUrl(url);
    if (!safe) {
      this.cachedUrl = null;
      return null;
    }
    this.cachedUrl = { url: safe, fetchedAtMs: Date.now() };
    return safe;
  }

  private isAuthFresh(): boolean {
    if (!this.cachedAuth?.token) return false;
    if (this.cachedAuth.expiresAtMs == null) return true;
    return this.cachedAuth.expiresAtMs - Date.now() > AUTH_REFRESH_MARGIN_MS;
  }

  private async ensureAuthToken(force = false): Promise<string | null> {
    if (!force && this.isAuthFresh()) {
      return this.cachedAuth!.token;
    }
    if (!this.transport.issueSessionToken) return null;
    if (this.inFlightAuth) {
      const res = await this.inFlightAuth;
      return res?.token ?? null;
    }
    const previousSessionId = this.cachedAuth?.sessionId ?? null;
    if (force) {
      this.cachedAuth = null;
    }
    this.inFlightAuth = this.transport
      .issueSessionToken(this.config)
      .then((session) => {
        if (session?.token) {
          this.cachedAuth = session;
          if (previousSessionId && previousSessionId !== session.sessionId && this.transport.revokeSession) {
            void this.transport.revokeSession(this.config, previousSessionId);
          }
          return session;
        }
        return null;
      })
      .catch(() => null)
      .finally(() => {
        this.inFlightAuth = null;
      });
    const issued = await this.inFlightAuth;
    return issued?.token ?? null;
  }

  private buildHeaders(token: string | null, includeSession: boolean): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    if (includeSession && this.mcpSessionId) {
      headers['mcp-session-id'] = this.mcpSessionId;
    }
    if (includeSession && this.mcpProtocolVersion) {
      headers['mcp-protocol-version'] = this.mcpProtocolVersion;
    }
    return headers;
  }

  private async postWithAuthRetry(
    url: string,
    body: string,
    includeSession: boolean,
    timeoutMs: number
  ): Promise<{ ok: true; response: T3McpHttpResponse } | { ok: false; error: string; status?: number; unavailable?: boolean }> {
    let token: string | null = this.isAuthFresh() ? this.cachedAuth!.token : null;
    // Remote HTTPS MCP relay endpoints require a bearer credential; issue upfront when available
    // to avoid an extra 401 round-trip over the network.
    if (!token && !isLoopbackUrl(url) && this.transport.issueSessionToken) {
      token = await this.ensureAuthToken(false);
    }

    const doPost = async (authToken: string | null) =>
      this.transport.postJson(url, this.buildHeaders(authToken, includeSession), body, timeoutMs);

    let res: T3McpHttpResponse;
    try {
      res = await doPost(token);
    } catch (err) {
      this.cachedUrl = null;
      this.initialized = false;
      this.mcpSessionId = null;
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'T3 MCP connection failed',
        unavailable: true,
      };
    }

    if (res.status === 401 && this.transport.issueSessionToken) {
      this.initialized = false;
      this.mcpSessionId = null;
      const freshToken = await this.ensureAuthToken(true);
      if (freshToken && !includeSession) {
        try {
          res = await doPost(freshToken);
        } catch (err) {
          this.cachedUrl = null;
          return {
            ok: false,
            error: err instanceof Error ? err.message : 'T3 MCP connection failed',
            unavailable: true,
          };
        }
      }
    }

    return { ok: true, response: res };
  }

  private async ensureInitialized(
    url: string,
    timeoutMs: number
  ): Promise<{ ok: true } | { ok: false; error: string; status?: number; unavailable?: boolean }> {
    if (this.initialized) return { ok: true };
    if (this.inFlightInit) return this.inFlightInit;

    const run = async (): Promise<
      { ok: true } | { ok: false; error: string; status?: number; unavailable?: boolean }
    > => {
      const initId = this.nextRpcId++;
      const initPayload = JSON.stringify({
        jsonrpc: '2.0',
        id: initId,
        method: 'initialize',
        params: {
          protocolVersion: DEFAULT_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: 'command-inbox', version: '0.1.0' },
        },
      });
      const posted = await this.postWithAuthRetry(url, initPayload, false, timeoutMs);
      if (!posted.ok) return posted;
      const { response } = posted;
      if (response.status === 401 || response.status === 403) {
        return { ok: false, error: 'T3 MCP authentication rejected', status: response.status, unavailable: true };
      }
      if (response.status < 200 || response.status >= 300) {
        return {
          ok: false,
          error: `T3 MCP initialize failed (HTTP ${response.status})`,
          status: response.status,
          unavailable: response.status >= 500,
        };
      }

      const sessionHeader = getHeader(response.headers, 'mcp-session-id');
      const protoHeader = getHeader(response.headers, 'mcp-protocol-version');
      const env = parseMcpRpcResponse(response.body, getHeader(response.headers, 'content-type'), initId);
      if (env?.error) {
        return {
          ok: false,
          error: typeof env.error.message === 'string' ? env.error.message : 'T3 MCP initialize error',
        };
      }
      const resultProto =
        env?.result && typeof env.result === 'object'
          ? (env.result as { protocolVersion?: unknown }).protocolVersion
          : undefined;
      this.mcpProtocolVersion =
        (typeof protoHeader === 'string' && protoHeader.trim()) ||
        (typeof resultProto === 'string' && resultProto.trim()) ||
        DEFAULT_PROTOCOL_VERSION;
      this.mcpSessionId = sessionHeader?.trim() || null;
      this.initialized = true;

      // Fire notifications/initialized (best-effort; MCP Streamable HTTP expects 202/200).
      const notifPayload = JSON.stringify({
        jsonrpc: '2.0',
        method: 'notifications/initialized',
      });
      await this.postWithAuthRetry(url, notifPayload, true, Math.min(timeoutMs, 5_000)).catch(() => undefined);
      return { ok: true };
    };

    this.inFlightInit = run().finally(() => {
      this.inFlightInit = null;
    });
    return this.inFlightInit;
  }

  async callTool<T>(
    toolName: string,
    args: Record<string, unknown>,
    opts?: { timeoutMs?: number }
  ): Promise<T3McpCallResult<T>> {
    const timeoutMs = opts?.timeoutMs ?? DEFAULT_CALL_TIMEOUT_MS;
    const url = await this.resolveUrl(false);
    if (!url) {
      return { ok: false, error: 'T3 MCP endpoint unavailable', unavailable: true };
    }

    const responding = toolName === 't3_pending_request' && args.action === 'respond';
    // Never replay a write when a proxy or a stale session loses its reply.
    for (let attempt = 0; attempt < 2; attempt++) {
      const init = await this.ensureInitialized(url, timeoutMs);
      if (!init.ok) return init;

      const rpcId = this.nextRpcId++;
      const payload = JSON.stringify({
        jsonrpc: '2.0',
        id: rpcId,
        method: 'tools/call',
        params: {
          name: toolName,
          arguments: args,
        },
      });
      const posted = await this.postWithAuthRetry(url, payload, true, timeoutMs);
      if (!posted.ok) return posted;
      const { response } = posted;

      // Session expired, auth refreshed, or unknown session on server -> re-initialize once and retry.
      if (
        !responding && attempt === 0 &&
        (response.status === 404 ||
          (response.status === 401 && this.isAuthFresh()) ||
          (response.status === 400 && /session/i.test(response.body)))
      ) {
        this.initialized = false;
        this.mcpSessionId = null;
        continue;
      }

      if (response.status === 401 || response.status === 403) {
        return {
          ok: false,
          error: 'T3 MCP authentication rejected',
          status: response.status,
          unavailable: true,
        };
      }
      if (response.status < 200 || response.status >= 300) {
        return {
          ok: false,
          error: `T3 MCP call failed (HTTP ${response.status})`,
          status: response.status,
          unavailable: response.status >= 500,
        };
      }

      const envelope = parseMcpRpcResponse(
        response.body,
        getHeader(response.headers, 'content-type'),
        rpcId
      );
      if (!envelope || envelope.id !== rpcId) {
        return { ok: false, error: 'Malformed JSON-RPC response from T3 MCP' };
      }
      if (envelope.error) {
        const msg =
          typeof envelope.error.message === 'string' && envelope.error.message.trim()
            ? envelope.error.message.trim()
            : 'T3 MCP JSON-RPC error';
        if (!responding && attempt === 0 && /session/i.test(msg)) {
          this.initialized = false;
          this.mcpSessionId = null;
          continue;
        }
        return { ok: false, error: msg };
      }
      if (responding) {
        const status = t3MutationStatus(envelope.result, 'responded', String(args.threadId), String(args.requestId));
        if (status !== 'confirmed') {
          return { ok: false, rejected: status === 'rejected', error: 'T3 did not confirm the answer. Check the request in T3.' };
        }
      }
      return extractToolPayload<T>(envelope.result);
    }

    return { ok: false, error: 'T3 MCP session could not be established', unavailable: true };
  }

  async close(): Promise<void> {
    const sessionId = this.cachedAuth?.sessionId ?? null;
    this.cachedAuth = null;
    this.cachedUrl = null;
    this.initialized = false;
    this.mcpSessionId = null;
    if (sessionId && this.transport.revokeSession) {
      await this.transport.revokeSession(this.config, sessionId);
    }
  }
}
