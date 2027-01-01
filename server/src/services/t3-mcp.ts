import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { RuntimeConfig } from '../types.js';
import { askerStillIn, SIGNED_OUT } from '../access/asker.js';
import { t3CliBaseArgs, t3CliProblem } from '../adapters/t3-cli.js';
import { t3Runtime } from '../adapters/t3-install.js';
import { isExecutableFile, t3ProfileProblem } from '../config.js';
import { descriptor, environmentId } from '../t3-host/types.js';
import { clientName } from '../this-computer.js';

const execFileAsync = promisify(execFile);

const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const MAX_CLI_BYTES = 512 * 1024;
const URL_CACHE_TTL_MS = 60_000;
const AUTH_REFRESH_MARGIN_MS = 2 * 60_000;
const DEFAULT_PROTOCOL_VERSION = '2025-06-18';
const DEFAULT_CALL_TIMEOUT_MS = 8_000;
const END_SESSION_MS = 1500;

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

type McpConfig = Pick<RuntimeConfig, 't3CliBin' | 't3DataDir'> & Partial<Pick<RuntimeConfig, 't3EnvironmentId' | 't3BoundEnvironmentId'>>;

export interface T3McpTransport {
  verifyEndpoint?(config: McpConfig, url: string, timeoutMs: number): Promise<void>;
  resolveMcpUrl(config: McpConfig): Promise<string | null>;
  issueSessionToken?(config: Pick<RuntimeConfig, 't3CliBin' | 't3DataDir'>): Promise<T3McpAuthSession | null>;
  revokeSession?(config: Pick<RuntimeConfig, 't3CliBin' | 't3DataDir'>, sessionId: string): Promise<void>;
  readonly authOnChallenge?: boolean;
  endSession?(url: string, headers: Record<string, string>): Promise<void>;
  postJson(
    url: string,
    headers: Record<string, string>,
    body: string,
    timeoutMs: number
  ): Promise<T3McpHttpResponse>;
}

type McpFailure = {
  ok: false;
  error: string;
  status?: number;
  unavailable?: boolean;
  rejected?: boolean;
  runtimeModeEscalationDenied?: boolean;
  timedOut?: boolean;
  /** Nothing was sent: the `t3` command cannot name the T3 folder this server reads, so it has no endpoint to give. */
  unreachable?: boolean;
};

type InitResult = { ok: true } | McpFailure;
type CallOptions = {
  timeoutMs?: number;
  rawResult?: boolean;
  expectedQuestionsHash?: string;
  expectedTurnItemId?: string;
};
export type T3McpCallResult<T> = { ok: true; data: T } | McpFailure;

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

async function readRpcBody(response: Response, expectedId?: number): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const isStream = response.headers.get('content-type')?.toLowerCase().includes('text/event-stream');
  let total = 0;
  let buffer = '';
  try {
    // Notifications have no JSON-RPC response. A server can keep the HTTP stream open.
    if (isStream && (expectedId === undefined || !response.ok)) return '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) return buffer + decoder.decode();
      total += value.byteLength;
      if (total > MAX_RESPONSE_BYTES) throw new Error('T3 MCP response exceeded size limit');
      buffer += decoder.decode(value, { stream: true });
      if (!isStream) continue;
      const events = buffer.split(/\r?\n\r?\n/);
      buffer = events.pop()!;
      for (const event of events) {
        const rpc = parseMcpRpcResponse(event, 'text/event-stream', expectedId);
        if (rpc && rpc.id === expectedId && ('result' in rpc || 'error' in rpc)) return event;
      }
    }
  } finally {
    // Do not wait for EOF or for the peer to acknowledge cancellation.
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

// Undefined leaves discovery to the command. A file in the middle of a write must wait.
function localOrigin(config: McpConfig): string | null | undefined {
  const runtime = t3Runtime(config);
  if (!runtime) return runtime;
  const origin = runtime.origin && isSafeMcpUrl(runtime.origin);
  if (!origin || !isLoopbackUrl(origin)) return undefined;
  const url = new URL(origin);
  return url.pathname === '/' && !url.search && !url.hash ? url.origin : undefined;
}

export function createDefaultT3McpTransport(): T3McpTransport {
  let direct = false;
  let plainEndpoint = false;
  return {
    // Older CLIs return a bare URL for local sessions. Negotiate credentials
    // on challenge there, and preauthenticate remote JSON endpoints.
    get authOnChallenge() { return plainEndpoint; },

    async resolveMcpUrl(config) {
      const base = t3CliBaseArgs(config);
      // A folder the command cannot be pointed at would give the URL of another T3.
      if (!base) return null;
      const useLocal = (origin: string | null) => {
        const bin = config.t3CliBin;
        const installed = bin.includes(path.sep) ? isExecutableFile(bin)
          : process.env.PATH?.split(path.delimiter).some(dir => isExecutableFile(path.join(dir, bin)));
        if (!origin || !installed) return null;
        direct = true;
        plainEndpoint = true;
        return origin + '/mcp';
      };
      const here = localOrigin(config);
      if (here !== undefined) return useLocal(here);
      for (const args of [['mcp', 'url', ...base], ['mcp', 'url', ...base, '--json']]) {
        try {
          const { stdout } = await execFileAsync(config.t3CliBin, args, {
            timeout: 5_000, maxBuffer: MAX_CLI_BYTES,
          });
          // T3 can start while the command is running and print a relay for a local server.
          const started = localOrigin(config);
          if (started !== undefined) return useLocal(started);
          direct = false;
          const trimmed = stdout.trim();
          const plain = isSafeMcpUrl(trimmed.split(/\r?\n/)[0]);
          if (plain) {
            plainEndpoint = true;
            return plain;
          }
          const parsed = JSON.parse(trimmed) as { url?: unknown };
          if (typeof parsed?.url === 'string') {
            plainEndpoint = false;
            return isSafeMcpUrl(parsed.url);
          }
        } catch {
          // Retry discovery with JSON output when the bare command is unavailable.
        }
      }
      return null;
    },

    // A cached port can belong to another program, even between a 401 and issuing a token.
    async verifyEndpoint(config, url, timeoutMs) {
      const origin = localOrigin(config);
      if (!direct && origin === undefined) return;
      if (!direct || !origin || !config.t3DataDir || url !== origin + '/mcp' || t3ProfileProblem(config)) {
        throw new Error('The local T3 endpoint changed.');
      }
      const id = environmentId.parse(readFileSync(path.join(config.t3DataDir, 'environment-id'), 'utf8').trim());
      if (config.t3EnvironmentId && config.t3EnvironmentId !== 'local' && config.t3EnvironmentId !== id) {
        throw new Error('The local T3 identity changed.');
      }
      const response = await fetch(origin + '/.well-known/t3/environment', {
        headers: { Accept: 'application/json', 'x-t3-orchestration-protocol': '2' },
        redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
      });
      const body = await readRpcBody(response);
      if (response.status !== 200 || descriptor.parse(JSON.parse(body)).environmentId !== id) {
        throw new Error('The local T3 identity changed.');
      }
    },

    async issueSessionToken(config) {
      const base = t3CliBaseArgs(config);
      if (!base) return null;
      try {
        const { stdout } = await execFileAsync(
          config.t3CliBin,
          [
            'auth',
            'session',
            'issue',
            ...base,
            '--scope',
            'orchestration:read',
            '--scope',
            'orchestration:operate',
            '--ttl',
            '2h',
            '--subject',
            'mcp-client',
            '--label',
            clientName(),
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
      const base = t3CliBaseArgs(config);
      if (!base) return;
      try {
        await execFileAsync(
          config.t3CliBin,
          ['auth', 'session', 'revoke', ...base, sessionId],
          { timeout: 3_000, maxBuffer: MAX_CLI_BYTES }
        );
      } catch {
        // best-effort cleanup on shutdown
      }
    },

    async postJson(rawUrl, headers, body, timeoutMs) {
      const wireHeaders: Record<string, string> = { ...headers };
      for (const name of ['Mcp-Session-Id', 'MCP-Protocol-Version']) {
        const value = headers[name.toLowerCase()];
        if (value) {
          delete wireHeaders[name.toLowerCase()];
          wireHeaders[name] = value;
        }
      }
      const response = await fetch(rawUrl, {
        method: 'POST', headers: wireHeaders, body, redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
      });
      return {
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: await readRpcBody(response, JSON.parse(body).id),
      };
    },

    async endSession(url, headers) {
      const response = await fetch(url, {
        method: 'DELETE', headers, redirect: 'error', signal: AbortSignal.timeout(END_SESSION_MS),
      });
      await response.body?.cancel();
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

type ToolPart = Record<string, unknown>;

function isRecord(value: unknown): value is ToolPart {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

// Inspect every representation before choosing a payload. Structured content and
// JSON text can disagree, and either one can contain further result wrappers.
export function inspectT3Result(result: unknown) {
  const parts: ToolPart[] = [];
  const queue: unknown[] = [];
  const envelopeIds: unknown[] = [];
  // Only envelopes can use "id" as a request alias. Questions and options
  // have independent IDs, but still need all the other nested checks.
  const enqueueEnvelope = (value: unknown) => {
    if (isRecord(value) && 'id' in value) envelopeIds.push(value.id);
    queue.push(value);
  };
  enqueueEnvelope(result);
  let malformed = !isRecord(result);
  let failed = false;
  for (const value of queue) {
    if (Array.isArray(value)) {
      for (const entry of value) if (entry && typeof entry === 'object') queue.push(entry);
      continue;
    }
    if (!isRecord(value)) continue;
    parts.push(value);
    if (value.isError === true || value.ok === false || value.success === false ||
        (typeof value.error === 'string' ? value.error.trim() : value.error)) failed = true;
    if ('structuredContent' in value && !isRecord(value.structuredContent)) malformed = true;
    for (const [key, child] of Object.entries(value)) {
      if (key !== 'content') {
        if (child && typeof child === 'object') {
          if (['structuredContent', 'request', 'result', 'payload', 'data', 'response'].includes(key)) {
            enqueueEnvelope(child);
          } else queue.push(child);
        }
        continue;
      }
      if (!Array.isArray(child)) {
        malformed = true;
        continue;
      }
      for (const block of child) {
        if (!isRecord(block) || (block.type !== undefined && block.type !== 'text') || typeof block.text !== 'string') {
          malformed = true;
          continue;
        }
        queue.push(block);
        try {
          const parsed: unknown = JSON.parse(block.text);
          if (isRecord(parsed)) enqueueEnvelope(parsed);
          else malformed = true;
        } catch {
          // A structured result may include a plain-language summary.
          if (!isRecord(value.structuredContent) || /^\s*[\[{]/.test(block.text)) malformed = true;
        }
      }
    }
  }
  return { parts, malformed, failed, envelopeIds };
}

export function pendingRequestIdentity(
  { parts, envelopeIds }: ReturnType<typeof inspectT3Result>,
  requestId: string,
  turnItemId?: string
): 'match' | 'conflict' | 'missing' {
  if (parts.some((part) =>
    ('requestId' in part && part.requestId !== requestId) ||
    (turnItemId !== undefined && 'turnItemId' in part && part.turnItemId !== turnItemId)
  ) || envelopeIds.some((id) => id !== requestId && (turnItemId === undefined || id !== turnItemId))) return 'conflict';
  return envelopeIds.length || parts.some((part) => part.requestId === requestId) ? 'match' : 'missing';
}

const modeDenied = (value: unknown) =>
  typeof value === 'string' && /\bruntime_mode_escalation_denied\b/i.test(value);

// T3 can return this refusal as a JSON-RPC error, a structured tool error,
// or an isError text block. Never infer it from question text or a generic 403.
function runtimeModeFailure(
  envelope: { error?: unknown; result?: unknown }, args: Record<string, unknown>,
  expectedQuestionsHash?: string, expectedTurnItemId?: string
): McpFailure | undefined {
  const inspected = inspectT3Result(envelope.error ?? envelope.result);
  const { parts, failed } = inspected;
  const diagnostic = failed || Boolean(envelope.error);
  const refusal = parts.some((part) => {
    if (modeDenied(part.code) || modeDenied(part.errorCode) || modeDenied(part.error)) return true;
    if (!diagnostic) return false;
    if (modeDenied(part.message) || modeDenied(part.type) || modeDenied(part.data) || modeDenied(part.reason)) return true;
    return typeof part.text === 'string' && !/^\s*[\[{]/.test(part.text) && modeDenied(part.text);
  });
  if (!refusal && !modeDenied(envelope.error)) return;
  // A contradictory acknowledgement or a different target cannot authorize a second write.
  if ((envelope.error && envelope.result) ||
      (typeof args.requestId === 'string' &&
        pendingRequestIdentity(inspected, args.requestId, expectedTurnItemId) === 'conflict') ||
      parts.some((part) => part.responded === true || part.settled === true || part.success === true ||
        part.ok === true || typeof part.sequence === 'number' ||
        ('threadId' in part && part.threadId !== args.threadId) ||
        (expectedQuestionsHash && 'questionsHash' in part && part.questionsHash !== expectedQuestionsHash))) {
    return { ok: false, error: 'T3 returned conflicting evidence. Check the thread in T3.' };
  }
  return {
    ok: false, error: 'T3 denied the requested runtime mode.', rejected: true,
    runtimeModeEscalationDenied: true,
  };
}

export function t3MutationStatus(
  result: unknown,
  operation: 'responded' | 'settled',
  threadId: string,
  requestId?: string,
  expectedQuestionsHash?: string,
  expectedTurnItemId?: string
): 'confirmed' | 'rejected' | 'unknown' {
  const inspected = inspectT3Result(result);
  const { parts, malformed, failed } = inspected;
  if (requestId !== undefined && pendingRequestIdentity(inspected, requestId, expectedTurnItemId) === 'conflict') {
    return 'unknown';
  }
  if (parts.some((part) =>
    ('threadId' in part && part.threadId !== threadId) ||
    (expectedQuestionsHash && 'questionsHash' in part &&
      (typeof part.questionsHash !== 'string' || part.questionsHash.toLowerCase() !== expectedQuestionsHash))
  )) return 'unknown';
  // MCP tool errors can carry a plain-text diagnostic instead of JSON.
  if (failed || parts.some((part) => part.settled === false || part.responded === false)) return 'rejected';
  if (malformed) return 'unknown';
  // Both respond and settle can acknowledge the write with just its event sequence.
  return parts.some((part) => part[operation] === true || part.ok === true || part.success === true ||
    (typeof part.sequence === 'number' && Number.isInteger(part.sequence) && part.sequence >= 0))
    ? 'confirmed' : 'unknown';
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
  private runtime?: ReturnType<typeof t3Runtime>;
  private cachedAuth: T3McpAuthSession | null = null;
  private initialized = false;
  private mcpSessionId: string | null = null;
  private mcpProtocolVersion: string = DEFAULT_PROTOCOL_VERSION;
  private nextRpcId = 1;
  private activeCalls = 0;
  private inFlightAuth: Promise<T3McpAuthSession | null> | null = null;
  private inFlightInit: Promise<InitResult> | null = null;

  constructor(
    private readonly config: McpConfig,
    transport?: T3McpTransport
  ) {
    this.transport = transport ?? createDefaultT3McpTransport();
  }

  private async resolveUrl(): Promise<string | null> {
    const current = t3Runtime(this.config);
    if (current === null) { this.cachedUrl = null; return null; }
    // A new run can use the same port. A command-only runtime can also gain an origin.
    if (current?.run !== this.runtime?.run || current?.origin !== this.runtime?.origin) {
      this.cachedUrl = null;
      this.initialized = false;
      this.mcpSessionId = null;
    }
    this.runtime = current;
    if (this.cachedUrl && Date.now() - this.cachedUrl.fetchedAtMs < URL_CACHE_TTL_MS) {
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
    this.runtime = t3Runtime(this.config);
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
    timeoutMs: number,
    /** Whether it changes something in T3, for the browser that asked for that. */
    changes = false
  ): Promise<{ ok: true; response: T3McpHttpResponse } | McpFailure> {
    let token: string | null = this.isAuthFresh() ? this.cachedAuth!.token : null;
    // Remote HTTPS MCP relay endpoints require a bearer credential; issue upfront when available
    // to avoid an extra 401 round-trip over the network.
    if (!token && this.transport.issueSessionToken &&
        (this.cachedAuth || (!this.transport.authOnChallenge && !isLoopbackUrl(url)))) {
      token = await this.ensureAuthToken(false);
    }
    const doPost = async (authToken: string | null) =>
      this.transport.postJson(url, this.buildHeaders(authToken, includeSession), body, timeoutMs);

    let res: T3McpHttpResponse;
    try {
      await this.transport.verifyEndpoint?.(this.config, url, timeoutMs);
      if (changes && !askerStillIn()) return { ok: false, error: SIGNED_OUT, rejected: true };
      res = await doPost(token);
    } catch (err) {
      this.cachedUrl = null;
      this.initialized = false;
      this.mcpSessionId = null;
      return {
        ok: false, unavailable: true, timedOut: err instanceof Error && err.name === 'TimeoutError',
        error: 'T3 MCP connection failed',
      };
    }

    if (res.status === 401 && this.transport.issueSessionToken) {
      this.initialized = false;
      this.mcpSessionId = null;
      const freshToken = await this.ensureAuthToken(true);
      if (freshToken && !includeSession) {
        try {
          await this.transport.verifyEndpoint?.(this.config, url, timeoutMs);
          res = await doPost(freshToken);
        } catch (err) {
          this.cachedUrl = null;
          return {
            ok: false, unavailable: true, timedOut: err instanceof Error && err.name === 'TimeoutError',
            error: 'T3 MCP connection failed',
          };
        }
      }
    }

    return { ok: true, response: res };
  }

  private async ensureInitialized(
    url: string,
    timeoutMs: number
  ): Promise<InitResult> {
    if (this.initialized) return { ok: true };
    if (this.inFlightInit) return this.inFlightInit;

    const run = async (): Promise<InitResult> => {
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
        return { ok: false, error: 'T3 MCP authentication rejected', status: response.status, unavailable: true, rejected: true };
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
      if (!env || env.id !== initId || !isRecord(env.result)) {
        return { ok: false, error: 'Invalid T3 MCP initialization response' };
      }
      const resultProto = env.result.protocolVersion;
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
    opts: CallOptions = {}
  ): Promise<T3McpCallResult<T>> {
    this.activeCalls++;
    try {
      return await this.invoke<T>(toolName, args, opts);
    } finally {
      this.activeCalls--;
      // End the protocol session after a row action only when no other call
      // uses it. The scoped bearer remains available until app shutdown.
      if (toolName === 't3_thread_organize' && !this.activeCalls && this.transport.endSession) {
        await this.endSession();
      }
    }
  }

  private async endSession(): Promise<void> {
    if (!this.mcpSessionId || !this.cachedUrl || !this.transport.endSession) return;
    const headers = this.buildHeaders(this.cachedAuth?.token ?? null, true);
    this.initialized = false;
    this.mcpSessionId = null;
    const { url } = this.cachedUrl;
    try {
      await this.transport.verifyEndpoint?.(this.config, url, END_SESSION_MS);
      await this.transport.endSession(url, headers);
    } catch { /* Never send cleanup credentials to a replacement listener. */ }
  }

  private async invoke<T>(
    toolName: string, args: Record<string, unknown>,
    { timeoutMs = DEFAULT_CALL_TIMEOUT_MS, rawResult, expectedQuestionsHash, expectedTurnItemId }: CallOptions
  ): Promise<T3McpCallResult<T>> {
    // An endpoint found before T3 turned out to be another profile, or became unidentifiable, is not used.
    const refused = t3ProfileProblem(this.config);
    if (refused) return { ok: false, error: refused, unavailable: true, unreachable: true };
    const url = await this.resolveUrl();
    if (!url) {
      // The `t3` command cannot be pointed at the T3 folder this server reads, so it gives no endpoint.
      if (!t3CliBaseArgs(this.config)) return { ok: false, error: t3CliProblem(this.config), unavailable: true, unreachable: true };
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
      const posted = await this.postWithAuthRetry(url, payload, true, timeoutMs, responding || toolName === 't3_thread_organize');
      if (!posted.ok) return posted;
      const { response } = posted;
      const envelope = parseMcpRpcResponse(response.body, getHeader(response.headers, 'content-type'), rpcId);
      if (modeDenied(response.body) && (toolName === 't3_pending_request' || toolName === 't3_thread_organize')) {
        // A bare HTTP refusal has no RPC ID. Never use another call's error.
        const bareRefusal = response.status === 403 && envelope?.id == null;
        if (envelope?.id === rpcId || bareRefusal) {
          const result = bareRefusal ? { error: envelope ?? response.body } : envelope!;
          const denied = runtimeModeFailure(result, args, expectedQuestionsHash, expectedTurnItemId);
          if (denied) return denied;
        }
      }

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
        // Authentication failed before tool execution. Leave retry to the caller.
        return {
          ok: false,
          error: 'T3 MCP authentication rejected',
          status: response.status,
          unavailable: true,
          rejected: true,
        };
      }
      if (response.status < 200 || response.status >= 300) {
        return {
          ok: false,
          error: `T3 MCP call failed (HTTP ${response.status})`,
          status: response.status,
          rejected: responding && (response.status === 400 || response.status === 422),
          unavailable: response.status >= 500,
        };
      }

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
        // Invalid params fail validation before the tool runs. Other RPC errors
        // can occur after the write and must keep duplicate protection.
        return { ok: false, error: msg, rejected: responding && envelope.error.code === -32602 };
      }
      if (responding) {
        const status = t3MutationStatus(
          envelope.result, 'responded', String(args.threadId), String(args.requestId), expectedQuestionsHash, expectedTurnItemId
        );
        if (status !== 'confirmed') {
          return { ok: false, rejected: status === 'rejected', error: 'T3 did not confirm the answer. Check the request in T3.' };
        }
      }
      if (rawResult && isRecord(envelope.result) && envelope.result.isError !== true) {
        return { ok: true, data: envelope.result as T };
      }
      return extractToolPayload<T>(envelope.result);
    }

    return { ok: false, error: 'T3 MCP session could not be established', unavailable: true };
  }

  async close(): Promise<void> {
    await this.inFlightAuth;
    await this.endSession();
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
