import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import type { RuntimeConfig } from '../types.js';

const execFileAsync = promisify(execFile);

const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
const THREAD_ID_RE = /^[A-Za-z0-9][A-Za-z0-9:._-]{1,127}$/;
const IDENT_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/;

export function isValidThreadId(threadId: string): boolean {
  return THREAD_ID_RE.test(threadId);
}

export function isValidProviderOrModel(value: string): boolean {
  return IDENT_RE.test(value);
}

export async function dispatchToT3Thread(
  config: RuntimeConfig,
  threadId: string,
  message: string
): Promise<{ ok: boolean; stdout: string; stderr: string; timedOut?: boolean }> {
  if (!isValidThreadId(threadId)) {
    return { ok: false, stdout: '', stderr: 'Invalid thread identifier' };
  }

  return new Promise((resolve) => {
    const child = spawn(config.t3CliBin, ['thread', 'send', '--json', threadId, '-'], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let settled = false;
    let stdout = '';
    let stderr = '';
    let killTimer: NodeJS.Timeout | null = null;

    const finish = (result: { ok: boolean; stdout: string; stderr: string; timedOut?: boolean }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      resolve(result);
    };

    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      killTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }, 2000);
      finish({
        ok: false,
        timedOut: true,
        stdout,
        stderr:
          'T3 send timed out after 60s; check the thread in T3 before retrying to avoid sending twice.',
      });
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
      finish({ ok: false, stdout, stderr: err.message });
    });
    child.on('close', (code) => {
      finish({ ok: code === 0, stdout: stdout.trim(), stderr: stderr.trim() });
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
  model: string
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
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
