import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { t3MutationStatus } from '../services/t3-mcp.js';
import type { RuntimeConfig } from '../types.js';

const execFileAsync = promisify(execFile);

const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
const THREAD_ID_RE = /^[A-Za-z0-9][A-Za-z0-9:._-]{1,127}$/;
const IDENT_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/;
const GIT_REF_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/;
const OPTION_ID_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const OPTION_VALUE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const MAX_OPTIONS = 24;

function validPair(id: unknown, value: unknown): boolean {
  return typeof id === 'string' && OPTION_ID_RE.test(id) &&
    id !== 'prototype' && !Object.hasOwn(Object.prototype, id) &&
    typeof value === 'string' && OPTION_VALUE_RE.test(value) && !value.includes('..');
}

export function isValidT3Options(raw: unknown): raw is Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const proto = Object.getPrototypeOf(raw);
  if (proto !== Object.prototype && proto !== null) return false;
  const pairs = Object.entries(raw);
  return pairs.length <= MAX_OPTIONS && pairs.every(([id, value]) => validPair(id, value));
}

/** Ignore unsupported values in older projections. Reject an invalid write as a whole. */
export function readT3Options(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const options: Record<string, string> = {};
  const entries = Array.isArray(raw) ? raw : Object.entries(raw).map(([id, value]) => ({ id, value }));
  for (const item of entries) {
    if (item && validPair(item.id, item.value)) options[item.id] = item.value;
  }
  const count = Object.keys(options).length;
  return count > 0 && count <= MAX_OPTIONS ? options : undefined;
}

function optionFlags(options?: Record<string, string>): string[] {
  return Object.entries(options ?? {}).flatMap(([id, value]) => ['--option', `${id}=${value}`]);
}

export function isValidThreadId(threadId: string): boolean {
  return THREAD_ID_RE.test(threadId);
}

export function isValidProjectId(projectId: string): boolean {
  return THREAD_ID_RE.test(projectId) && !projectId.includes('..');
}

export function isValidProviderOrModel(value: string): boolean {
  return IDENT_RE.test(value);
}

export function isValidGitRef(ref: string): boolean {
  if (!GIT_REF_RE.test(ref)) return false;
  if (
    ref.includes('..') ||
    ref.includes('//') ||
    ref.includes('@{') ||
    ref.endsWith('/') ||
    ref.endsWith('.') ||
    ref.endsWith('.lock')
  ) {
    return false;
  }
  return true;
}

export async function dispatchToT3Thread(
  config: RuntimeConfig,
  threadId: string,
  message: string
): Promise<{
  ok: boolean;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
  /** True ONLY when dispatch failed before the CLI process could start (e.g. invalid ID or spawn ENOENT). */
  failedBeforeDelivery?: boolean;
}> {
  if (!isValidThreadId(threadId)) {
    return {
      ok: false,
      stdout: '',
      stderr: 'Invalid thread identifier',
      failedBeforeDelivery: true,
    };
  }

  return new Promise((resolve) => {
    const child = spawn(config.t3CliBin, ['thread', 'send', '--json', threadId, '-'], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let settled = false;
    let spawned = false;
    let stdout = '';
    let stderr = '';
    let killTimer: NodeJS.Timeout | null = null;

    const finish = (result: {
      ok: boolean;
      stdout: string;
      stderr: string;
      timedOut?: boolean;
      failedBeforeDelivery?: boolean;
    }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    child.once('spawn', () => {
      spawned = true;
    });
    child.once('exit', () => {
      if (killTimer) clearTimeout(killTimer);
    });

    const timer = setTimeout(() => {
      // Settle as timedOut BEFORE killing so any post-spawn kill error (e.g. EPERM)
      // can never race ahead and report failedBeforeDelivery: true.
      finish({
        ok: false,
        timedOut: true,
        stdout,
        stderr:
          'T3 send timed out after 60s; check the thread in T3 before retrying to avoid sending twice.',
      });
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      killTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }, 2000);
      killTimer.unref?.();
    }, 60000);

    child.stdout.on('data', (chunk) => {
      if (stdout.length < MAX_OUTPUT_BYTES) {
        stdout += String(chunk).slice(0, MAX_OUTPUT_BYTES - stdout.length);
      }
    });
    child.stderr.on('data', (chunk) => {
      if (stderr.length < MAX_OUTPUT_BYTES) {
        stderr += String(chunk).slice(0, MAX_OUTPUT_BYTES - stderr.length);
      }
    });
    child.stdin.on('error', () => {
      // Prevent uncaught EPIPE if child exits before stdin finishes writing
    });
    child.on('error', (err) => {
      // Only treat errors that occurred before the child process ever spawned (no spawn event
      // and no pid assigned) as certain pre-delivery failures. Post-spawn errors (e.g. kill EPERM)
      // leave delivery uncertain and must NOT release idempotency reservations.
      const preSpawn = !spawned && child.pid === undefined;
      finish({ ok: false, stdout, stderr: err.message, failedBeforeDelivery: preSpawn });
    });
    child.on('close', (code) => {
      finish({
        ok: code === 0,
        stdout: stdout.trim(),
        stderr: stderr.trim(),
        failedBeforeDelivery: false,
      });
    });

    try {
      child.stdin.write(message);
      child.stdin.end();
    } catch {
      // handled by close/error listeners
    }
  });
}

export async function configureT3Thread(
  config: RuntimeConfig,
  threadId: string,
  providerInstanceId: string,
  model: string,
  options?: Record<string, string>
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  if (options !== undefined && !isValidT3Options(options)) {
    return { ok: false, stdout: '', stderr: 'Invalid model options' };
  }
  if (
    !isValidThreadId(threadId) ||
    !isValidProviderOrModel(providerInstanceId) ||
    !isValidProviderOrModel(model)
  ) {
    return { ok: false, stdout: '', stderr: 'Invalid thread, provider, or model identifier' };
  }

  try {
    const { stdout, stderr } = await execFileAsync(
      config.t3CliBin,
      [
        'thread',
        'configure',
        '--json',
        threadId,
        '--provider',
        providerInstanceId,
        '--model',
        model,
        ...optionFlags(options),
      ],
      { timeout: 15000, maxBuffer: MAX_OUTPUT_BYTES }
    );
    return { ok: true, stdout: stdout.trim(), stderr: stderr.trim() };
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    return {
      ok: false,
      stdout: (e.stdout ?? '').trim(),
      stderr: (e.stderr ?? e.message ?? 't3 thread configure failed').trim(),
    };
  }
}

function extractJsonError(obj: Record<string, unknown>): string | null {
  if (typeof obj.error === 'string' && obj.error.trim()) return obj.error.trim();
  if (obj.error && typeof obj.error === 'object') {
    const nested = (obj.error as Record<string, unknown>).message;
    if (typeof nested === 'string' && nested.trim()) return nested.trim();
    return 'T3 rejected thread start';
  }
  if (obj.ok === false || obj.success === false) {
    if (typeof obj.message === 'string' && obj.message.trim()) return obj.message.trim();
    return 'T3 rejected thread start';
  }
  return null;
}

function pickThreadIdFromObj(parsed: unknown): string | null {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  if (obj.ok === false || obj.success === false || extractJsonError(obj)) return null;
  const explicit = obj.threadId ?? obj.thread_id;
  if (typeof explicit === 'string' && isValidThreadId(explicit.trim())) {
    return explicit.trim();
  }
  const th = obj.thread as Record<string, unknown> | undefined;
  if (th && typeof th === 'object') {
    const nested = th.threadId ?? th.thread_id ?? th.id;
    if (typeof nested === 'string' && isValidThreadId(nested.trim())) {
      return nested.trim();
    }
  }
  if (!th && typeof obj.id === 'string' && isValidThreadId(obj.id.trim())) {
    return obj.id.trim();
  }
  return null;
}

export function parseStartedThreadOutput(rawOut: string): {
  ok: boolean;
  threadId: string | null;
  error: string | null;
} {
  const trimmed = rawOut.trim();
  if (!trimmed) {
    return { ok: false, threadId: null, error: 'T3 did not confirm a new thread ID' };
  }

  const evaluateJsonObj = (
    parsed: unknown
  ): { ok: boolean; threadId: string | null; error: string | null } | null => {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const obj = parsed as Record<string, unknown>;
    const jsonErr = extractJsonError(obj);
    if (jsonErr) {
      return { ok: false, threadId: null, error: jsonErr };
    }
    const id = pickThreadIdFromObj(obj);
    if (id) {
      return { ok: true, threadId: id, error: null };
    }
    return { ok: false, threadId: null, error: 'T3 did not confirm a new thread ID' };
  };

  // 1. Whole stdout is a single JSON document
  try {
    const evaluated = evaluateJsonObj(JSON.parse(trimmed));
    if (evaluated) return evaluated;
  } catch {
    // try line-by-line JSON extraction (handles progress lines printed before JSON output)
  }

  // 2. Scan lines from bottom to top for a JSON object line
  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (line.startsWith('{') && line.endsWith('}')) {
      try {
        const evaluated = evaluateJsonObj(JSON.parse(line));
        if (evaluated) return evaluated;
      } catch {
        // continue scanning
      }
    }
  }

  // 3. Fallback: strictly single-line thread-shaped ID (UUID or prefixed id, never "OK" / "Done")
  if (lines.length === 1) {
    const sole = lines[0];
    if (isValidThreadId(sole) && (sole.includes(':') || sole.includes('-')) && sole.length >= 8) {
      return { ok: true, threadId: sole, error: null };
    }
  }
  return { ok: false, threadId: null, error: 'T3 did not confirm a new thread ID' };
}

export function extractStartedThreadId(rawOut: string): string | null {
  const parsed = parseStartedThreadOutput(rawOut);
  return parsed.ok ? parsed.threadId : null;
}

export async function startT3Thread(
  config: RuntimeConfig,
  opts: {
    projectId: string;
    message: string;
    title?: string;
    providerInstanceId?: string;
    model?: string;
    options?: Record<string, string>;
    worktree?: string;
    branch?: string;
  }
): Promise<{
  ok: boolean;
  threadId: string | null;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
  /** True ONLY when launch failed before the CLI process ever started (validation error or pre-spawn error). */
  failedBeforeDelivery?: boolean;
}> {
  if (!isValidProjectId(opts.projectId)) {
    return {
      ok: false,
      threadId: null,
      stdout: '',
      stderr: 'Invalid project identifier',
      failedBeforeDelivery: true,
    };
  }
  const hasProvider = Boolean(opts.providerInstanceId?.trim());
  const hasModel = Boolean(opts.model?.trim());
  if (opts.options !== undefined && (!isValidT3Options(opts.options) ||
      (Object.keys(opts.options).length > 0 && !(hasProvider && hasModel)))) {
    return {
      ok: false,
      threadId: null,
      stdout: '',
      stderr: 'Invalid model options or missing provider and model',
      failedBeforeDelivery: true,
    };
  }
  if (hasProvider !== hasModel) {
    return {
      ok: false,
      threadId: null,
      stdout: '',
      stderr: 'Provider and model must be specified together',
      failedBeforeDelivery: true,
    };
  }
  if (
    hasProvider &&
    hasModel &&
    (!isValidProviderOrModel(opts.providerInstanceId!.trim()) ||
      !isValidProviderOrModel(opts.model!.trim()))
  ) {
    return {
      ok: false,
      threadId: null,
      stdout: '',
      stderr: 'Invalid provider or model identifier',
      failedBeforeDelivery: true,
    };
  }
  if (opts.worktree && !isValidGitRef(opts.worktree.trim())) {
    return {
      ok: false,
      threadId: null,
      stdout: '',
      stderr: 'Invalid worktree base ref',
      failedBeforeDelivery: true,
    };
  }
  if (opts.branch) {
    if (!opts.worktree) {
      return {
        ok: false,
        threadId: null,
        stdout: '',
        stderr: 'Branch requires a worktree base ref',
        failedBeforeDelivery: true,
      };
    }
    if (!isValidGitRef(opts.branch.trim())) {
      return {
        ok: false,
        threadId: null,
        stdout: '',
        stderr: 'Invalid branch name',
        failedBeforeDelivery: true,
      };
    }
  }

  const args: string[] = ['thread', 'start', '--json'];
  const cleanTitle = opts.title?.replace(/[\r\n\0\t]+/g, ' ').trim();
  if (cleanTitle) {
    args.push(`--title=${cleanTitle.slice(0, 160)}`);
  } else {
    args.push('--generate-title');
  }
  if (hasProvider && hasModel) {
    args.push('--provider', opts.providerInstanceId!.trim(), '--model', opts.model!.trim());
    args.push(...optionFlags(opts.options));
  }
  if (opts.worktree) {
    args.push('--worktree', opts.worktree.trim());
  }
  if (opts.branch) {
    args.push('--branch', opts.branch.trim());
  }
  args.push(opts.projectId, '-');

  return new Promise((resolve) => {
    const child = spawn(config.t3CliBin, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let settled = false;
    let spawned = false;
    let stdout = '';
    let stderr = '';
    let killTimer: NodeJS.Timeout | null = null;

    const finish = (result: {
      ok: boolean;
      threadId: string | null;
      stdout: string;
      stderr: string;
      timedOut?: boolean;
      failedBeforeDelivery?: boolean;
    }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    child.once('spawn', () => {
      spawned = true;
    });
    child.once('exit', () => {
      if (killTimer) clearTimeout(killTimer);
    });

    const timer = setTimeout(() => {
      // Settle as timedOut BEFORE killing so any post-spawn kill error can never
      // report failedBeforeDelivery: true and release idempotency protection.
      finish({
        ok: false,
        threadId: null,
        timedOut: true,
        failedBeforeDelivery: false,
        stdout,
        stderr:
          'T3 thread start timed out after 60s; check T3 before retrying to avoid starting duplicate threads.',
      });
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      killTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }, 2000);
      killTimer.unref?.();
    }, 60000);

    child.stdout.on('data', (chunk) => {
      if (stdout.length < MAX_OUTPUT_BYTES) {
        stdout += String(chunk).slice(0, MAX_OUTPUT_BYTES - stdout.length);
      }
    });
    child.stderr.on('data', (chunk) => {
      if (stderr.length < MAX_OUTPUT_BYTES) {
        stderr += String(chunk).slice(0, MAX_OUTPUT_BYTES - stderr.length);
      }
    });
    child.stdin.on('error', () => {
      // Prevent uncaught EPIPE if child exits before stdin finishes writing
    });
    child.on('error', (err) => {
      const preSpawn = !spawned && child.pid === undefined;
      finish({
        ok: false,
        threadId: null,
        stdout,
        stderr: err.message,
        failedBeforeDelivery: preSpawn,
      });
    });
    child.on('close', (code) => {
      const trimmedOut = stdout.trim();
      const trimmedErr = stderr.trim();
      const parsed = parseStartedThreadOutput(trimmedOut);
      if (code !== 0) {
        finish({
          ok: false,
          threadId: null,
          stdout: trimmedOut,
          stderr: trimmedErr || (!parsed.ok && parsed.error ? parsed.error : 'Failed to start T3 thread'),
          failedBeforeDelivery: false,
        });
        return;
      }
      if (!parsed.ok || !parsed.threadId) {
        finish({
          ok: false,
          threadId: null,
          stdout: trimmedOut,
          stderr: parsed.error || trimmedErr || 'T3 did not confirm a new thread ID',
          failedBeforeDelivery: false,
        });
        return;
      }
      finish({
        ok: true,
        threadId: parsed.threadId,
        stdout: trimmedOut,
        stderr: trimmedErr,
      });
    });

    try {
      child.stdin.write(opts.message);
      child.stdin.end();
    } catch {
      // handled by close/error listeners
    }
  });
}

export async function getT3ThreadMessages(
  config: RuntimeConfig,
  threadId: string,
  limit = 12
): Promise<{ ok: boolean; data: unknown; error?: string }> {
  if (!isValidThreadId(threadId)) {
    return { ok: false, data: null, error: 'Invalid thread identifier' };
  }
  const safeLimit = Math.max(1, Math.min(50, Math.floor(limit)));
  try {
    const { stdout } = await execFileAsync(
      config.t3CliBin,
      ['thread', 'show', '--json', '--messages', String(safeLimit), threadId],
      { timeout: 15000, maxBuffer: 8 * 1024 * 1024 }
    );
    return { ok: true, data: JSON.parse(stdout) };
  } catch (err) {
    return { ok: false, data: null, error: (err as Error).message };
  }
}

/** Streamable HTTP may return JSON or an event stream that stays open after our reply. */
async function readMcpResult(response: Response, id: number): Promise<Record<string, unknown>> {
  function resultOf(message: unknown): Record<string, unknown> | null {
    if (!message || typeof message !== 'object' || !('id' in message) || message.id !== id) return null;
    if (!('jsonrpc' in message) || message.jsonrpc !== '2.0' || 'error' in message ||
        !('result' in message) || !message.result || typeof message.result !== 'object') {
      throw new Error('Invalid MCP response');
    }
    return message.result as Record<string, unknown>;
  }

  if (response.headers.get('content-type')?.includes('text/event-stream') && response.body) {
    let buffer = '';
    const decoder = new TextDecoder();
    for await (const chunk of response.body) {
      buffer += decoder.decode(chunk, { stream: true });
      if (buffer.length > MAX_OUTPUT_BYTES) throw new Error('Oversized MCP response');
      const events = buffer.split(/\r?\n\r?\n/);
      buffer = events.pop()!;
      for (const event of events) {
        const data = event.split(/\r?\n/).filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trimStart()).join('\n');
        if (!data) continue;
        const result = resultOf(JSON.parse(data));
        if (result) return result;
      }
    }
  } else {
    const result = resultOf(await response.json());
    if (result) return result;
  }
  throw new Error('Missing MCP response');
}

export async function settleT3Thread(
  config: RuntimeConfig, threadId: string
): Promise<{ ok: true } | { ok: false; error: string; timedOut?: boolean }> {
  if (!isValidThreadId(threadId)) return { ok: false, error: 'Invalid thread identifier' };
  const signal = AbortSignal.timeout(15_000);
  let failure = 'T3 MCP is unavailable. Check that t3 mcp url returns an endpoint.';
  try {
    // The CLI prints a single URL. Never log the endpoint or pass it through to the client.
    const { stdout } = await execFileAsync(config.t3CliBin, ['mcp', 'url'], {
      signal, timeout: 5000, maxBuffer: 16_384,
    });
    const endpoint = new URL(stdout.trim());
    if (!['https:', 'http:'].includes(endpoint.protocol) || endpoint.username || endpoint.password) {
      return { ok: false, error: failure };
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
    };
    const post = async (message: Record<string, unknown>) => {
      const response = await fetch(endpoint, {
        method: 'POST', headers: { ...headers }, signal, redirect: 'error',
        body: JSON.stringify({ jsonrpc: '2.0', ...message }),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error('MCP request failed');
      }
      return response;
    };
    failure = 'Could not initialize T3 MCP. Check the local T3 connection.';
    const init = await post({
      id: 1, method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'command-inbox', version: '0.1.0' } },
    });
    const session = init.headers.get('mcp-session-id');
    if (session) headers['Mcp-Session-Id'] = session;
    try {
      const { protocolVersion } = await readMcpResult(init, 1);
      if (typeof protocolVersion !== 'string' || !protocolVersion) return { ok: false, error: failure };
      headers['MCP-Protocol-Version'] = protocolVersion;
      const ready = await post({ method: 'notifications/initialized' });
      await ready.body?.cancel();
      failure = 'T3 did not confirm settlement. Check the thread in T3 and retry.';
      const result = await readMcpResult(await post({
        id: 2, method: 'tools/call',
        params: { name: 't3_thread_organize', arguments: { threadId, action: 'settle' } },
      }), 2);
      if (t3MutationStatus(result, 'settled', threadId) !== 'confirmed') {
        return { ok: false, error: failure };
      }
      return { ok: true };
    } finally {
      // End stateful sessions without turning a successful settle into a retry.
      if (session) {
        await fetch(endpoint, { method: 'DELETE', headers, redirect: 'error', signal: AbortSignal.timeout(1500) })
          .then((res) => res.body?.cancel()).catch(() => {});
      }
    }
  } catch (err) {
    if (signal.aborted || (err instanceof Error && (err.name === 'TimeoutError' || ('killed' in err && err.killed)))) {
      return { ok: false, timedOut: true, error: 'T3 MCP timed out. Check the thread in T3 before retrying.' };
    }
    return { ok: false, error: failure };
  }
}
