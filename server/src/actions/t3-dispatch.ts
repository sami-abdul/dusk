import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { BRAND, isGitName } from '@dusk/shared';
import { askerStillIn, SIGNED_OUT } from '../access/asker.js';
import { t3CliBaseArgs, t3CliProblem } from '../adapters/t3-cli.js';
import { T3_COMMAND_MISSING } from '../adapters/t3-install.js';
import { cutText } from '../long-texts.js';
import { type T3McpClient, t3MutationStatus } from '../services/t3-mcp.js';
import type { RuntimeConfig } from '../types.js';

const execFileAsync = promisify(execFile);

const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
const THREAD_ID_RE = /^[A-Za-z0-9][A-Za-z0-9:._-]{1,127}$/;
const IDENT_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/;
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

/** The installed command does not take what it was called with, and would say the same again. */
const isUsageError = (diagnostic: string) => /^\s*(?:(?:error|t3):\s*)?(?:invalid option\b|usage:\s*t3\b)/im.test(diagnostic);

/** A nonzero exit alone cannot tell us whether T3 received a write. */
function serverConnectionFailed(code: number | null, stdout: string, stderr: string): boolean {
  if (!code || code === 124) return false; // Success, signal, or CLI timeout.
  // Even a failed command can emit a receipt, including in an earlier JSON line.
  const hasId = /\b(?:(?:message|thread)_?)?id\b["']?\s*[:=]\s*(?!null\b|""|'')\S/i;
  if (hasId.test(stdout) || /\b(?:ok|success)\b["']?\s*:\s*true/i.test(stdout) || parseStartedThreadOutput(stdout).threadId) {
    return false;
  }
  const diagnostic = (stderr + '\n' + stdout).replace(/\bnothing (?:was )?(?:sent|delivered)\b/gi, '');
  // A broken connection can follow a successful write, even if the CLI
  // wraps the socket error in a generic "failed to connect" diagnostic.
  if (/\b(?:timed?\s*out|ETIMEDOUT|ECONNRESET|EPIPE|socket hang up|premature close|terminated|connection reset|broken pipe)\b/i.test(diagnostic) ||
      /\bweb\s*socket\b[^\r\n]*\bclos(?:e[ds]?|ing|ure)\b/i.test(diagnostic) ||
      /\b(?:connected|delivered|submitted|accepted|sent|reconnect(?:ing)?)\b/i.test(diagnostic) ||
      /\bafter (?:connect|dispatch|send|writ)/i.test(diagnostic)) {
    return false;
  }
  return /\b(?:ECONNREFUSED|connection refused|server is not running|no running (?:T3 (?:Code )?)?server|failed to connect|cannot connect)\b/i.test(diagnostic) ||
    isUsageError(diagnostic) ||
    (/\bENOENT\b/i.test(diagnostic) && /(?:\.sock\b|\bsocket\b|\bconnect ENOENT\b)/i.test(diagnostic));
}

export interface T3Dispatch {
  ok: boolean;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
  /** Only validation, spawn or definitive connection failures can safely release a reservation. */
  failedBeforeDelivery?: boolean;
  /** T3 could not be reached just now. The same message may go out later without anyone looking. */
  repeat?: boolean;
  /** T3, or a check of the thread, said no. Another way would not change that. */
  refused?: boolean;
}

export async function dispatchToT3Thread(
  config: RuntimeConfig,
  threadId: string,
  message: string
): Promise<T3Dispatch> {
  if (!isValidThreadId(threadId)) {
    return {
      ok: false,
      stdout: '',
      stderr: 'Invalid thread identifier',
      failedBeforeDelivery: true,
    };
  }
  const base = t3CliBaseArgs(config);
  if (!base) return { ok: false, stdout: '', stderr: t3CliProblem(config, true), failedBeforeDelivery: true };
  if (!askerStillIn()) return { ok: false, stdout: '', stderr: SIGNED_OUT, failedBeforeDelivery: true, refused: true };

  return new Promise((resolve) => {
    const child = spawn(config.t3CliBin, ['thread', 'send', ...base, '--json', threadId, '-'], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let settled = false;
    let spawned = false;
    let stdout = '';
    let stderr = '';
    let killTimer: NodeJS.Timeout | null = null;

    const finish = (result: T3Dispatch) => {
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
        failedBeforeDelivery: false,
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
      const unreached = serverConnectionFailed(code, stdout, stderr);
      finish({
        ok: code === 0,
        stdout: stdout.trim(),
        stderr: stderr.trim(),
        failedBeforeDelivery: unreached,
        repeat: unreached && !isUsageError(stderr + '\n' + stdout),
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
  const base = t3CliBaseArgs(config);
  if (!base) return { ok: false, stdout: '', stderr: t3CliProblem(config) };
  if (!askerStillIn()) return { ok: false, stdout: '', stderr: SIGNED_OUT };

  try {
    const { stdout, stderr } = await execFileAsync(
      config.t3CliBin,
      [
        'thread',
        'configure',
        ...base,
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

/** Where a folder begins: at a root, a home or a drive. A web address has none. */
const FOLDER = String.raw`(?:file:\/\/)?(?:~[\w.-]*|[A-Za-z]:)?[\\/](?![\s/])`;
const IN_BRACKETS = new RegExp(String.raw` ?\((?=${FOLDER})(?:[^()\n]|\([^()\n]*\))*\)`, 'g');
const IN_QUOTES = new RegExp(String.raw`(["'\`])(?=${FOLDER})[^\n]*?\1(?!\w)`, 'g');
const TO_THE_END = new RegExp(String.raw`(?<![\w./\\~)-])${FOLDER}[^\n]*`, 'g');

/** More of it than this nobody reads. */
const MAX_SAID = 2_000;

/**
 * What the `t3` command said, without the folders it names, which hold the person's name. A name may have spaces, so
 * what follows a folder on its line goes too, unless quotes or brackets say where it ends.
 */
export const withoutFolders = (said: string): string =>
  cutText(said, MAX_SAID).replace(IN_BRACKETS, '').replace(IN_QUOTES, '$1…$1').replace(TO_THE_END, '…');

/** Why the `t3` command did not even begin. The system's own words name its folder. */
const notBegun = ({ code }: NodeJS.ErrnoException) =>
  code === 'ENOENT' ? T3_COMMAND_MISSING : `${BRAND.name} could not run T3's t3 command${code ? ` (${code})` : ''}.`;

/**
 * Starts a thread through the `t3` command. `stderr` says why it failed, for the person to read: in this app's own words,
 * or in T3's without the folders.
 */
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
  /** Only validation, spawn or definitive connection failures can safely release a reservation. */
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
  if (opts.worktree && !isGitName(opts.worktree.trim())) {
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
    if (!isGitName(opts.branch.trim())) {
      return {
        ok: false,
        threadId: null,
        stdout: '',
        stderr: 'Invalid branch name',
        failedBeforeDelivery: true,
      };
    }
  }

  const base = t3CliBaseArgs(config);
  if (!base) return { ok: false, threadId: null, stdout: '', stderr: t3CliProblem(config), failedBeforeDelivery: true };
  if (!askerStillIn()) return { ok: false, threadId: null, stdout: '', stderr: SIGNED_OUT, failedBeforeDelivery: true };
  const args: string[] = ['thread', 'start', ...base, '--json'];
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
        stderr: preSpawn ? notBegun(err) : withoutFolders(err.message),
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
          stderr: withoutFolders(trimmedErr || (!parsed.ok && parsed.error ? parsed.error : 'Failed to start T3 thread')),
          failedBeforeDelivery: serverConnectionFailed(code, trimmedOut, trimmedErr),
        });
        return;
      }
      if (!parsed.ok || !parsed.threadId) {
        finish({
          ok: false,
          threadId: null,
          stdout: trimmedOut,
          stderr: withoutFolders(parsed.error || trimmedErr || 'T3 did not confirm a new thread ID'),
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
  const base = t3CliBaseArgs(config);
  if (!base) return { ok: false, data: null, error: t3CliProblem(config) };
  try {
    const { stdout } = await execFileAsync(
      config.t3CliBin,
      ['thread', 'show', ...base, '--json', '--messages', String(safeLimit), threadId],
      { timeout: 15000, maxBuffer: 8 * 1024 * 1024 }
    );
    return { ok: true, data: JSON.parse(stdout) };
  } catch (err) {
    return { ok: false, data: null, error: (err as Error).message };
  }
}

export async function settleT3Thread(
  client: T3McpClient, threadId: string
): Promise<{ ok: true } | { ok: false; error: string; timedOut?: boolean; requiresT3Action?: boolean }> {
  if (!isValidThreadId(threadId)) return { ok: false, error: 'Invalid thread identifier' };
  const result = await client.callTool('t3_thread_organize', { threadId, action: 'settle' }, {
    timeoutMs: 15_000, rawResult: true,
  });
  if (!result.ok && result.runtimeModeEscalationDenied) {
    return {
      ok: false, requiresT3Action: true,
      error: 'T3 requires settling full-access threads directly in T3. Open the thread in T3 to settle it.',
    };
  }
  // Nothing was sent, and the reason is the T3 folder, not T3.
  if (!result.ok && result.unreachable) return { ok: false, requiresT3Action: true, error: result.error };
  if (!result.ok && result.timedOut) {
    return { ok: false, timedOut: true, error: 'T3 MCP timed out. Check the thread in T3 before retrying.' };
  }
  if (!result.ok || t3MutationStatus(result.data, 'settled', threadId) !== 'confirmed') {
    return { ok: false, error: 'T3 did not confirm settlement. Check the thread in T3 and retry.' };
  }
  return { ok: true };
}
