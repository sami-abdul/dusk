import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { z } from 'zod';
import { isValidProviderOrModel } from '../actions/t3-dispatch.js';
import type { AutomationSettingsState, RuntimeConfig } from '../types.js';
import { t3ProfileProblem } from '../config.js';
import { resolveProviderHomePath } from './provider-catalog.js';

export const EFFORT_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}$/;

/**
 * A failed call. `refused` marks a call the send check stopped before any process started: the run
 * ends quietly with the reason, it is not an error.
 */
export type LlmResult<T> = { ok: true; data: T } | { ok: false; error: string; refused?: true };

/** Why a call may not go out now, or null when it may. Called right before the process starts. */
export type SendCheck = () => string | null;

function execute(binary: string, args: string[], env: NodeJS.ProcessEnv, prompt: string, signal?: AbortSignal) {
  return new Promise<string>((resolve, reject) => {
    const child = execFile(binary, args, {
      env, signal, shell: false, timeout: 45_000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024, encoding: 'utf8',
    }, (error, stdout) => error ? reject(error) : resolve(stdout));
    child.stdin?.on('error', reject);
    child.stdin?.end(prompt);
  });
}

// The caller supplies both the CLI's JSON schema and a validator bound to this batch of IDs.
// Never return raw stdout, stderr, arguments, profile paths or exception text to the client.
export async function runStructuredLlm<T>(
  config: Pick<RuntimeConfig, 't3DataDir'> & Partial<Pick<RuntimeConfig, 't3BoundEnvironmentId'>>,
  settings: Pick<AutomationSettingsState, 'provider' | 'model' | 'effort'>,
  prompt: string,
  schema: Record<string, unknown>,
  validator: z.ZodType<T>,
  signal?: AbortSignal,
  allow?: SendCheck
): Promise<LlmResult<T>> {
  const { provider, model, effort } = settings;
  if (!isValidProviderOrModel(model) || (effort && !EFFORT_PATTERN.test(effort))) {
    return { ok: false, error: 'Invalid model or effort setting.' };
  }
  // Checked again here, at the moment of running: the T3 folder may have moved to another profile
  // since the plan was picked, and that profile's account must not read this inbox's conversations.
  const refused = t3ProfileProblem(config) ?? allow?.() ?? null;
  if (refused) return { ok: false, error: refused, refused: true };
  const profile = resolveProviderHomePath(config, provider);
  if (!profile?.binaryPath || !['claudeAgent', 'claude', 'codex'].includes(profile.driver)) {
    return { ok: false, error: 'The selected automation provider is unavailable or unsupported.' };
  }

  let directory: string | undefined;
  try {
    const schemaJson = JSON.stringify(schema);
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH, HOME: process.env.HOME, USER: process.env.USER, LANG: process.env.LANG,
      TMPDIR: process.env.TMPDIR,
    };
    let args: string[];
    if (profile.driver === 'codex') {
      directory = await mkdtemp(path.join(tmpdir(), 'inbox-schema-'));
      const file = path.join(directory, 'schema.json');
      await writeFile(file, schemaJson, { mode: 0o600 });
      if (profile.homePath) env.CODEX_HOME = profile.homePath;
      args = ['exec', '--ephemeral', '--sandbox', 'read-only', '--model', model,
        ...(effort ? ['-c', 'model_reasoning_effort=' + effort] : []), '--output-schema', file, '-'];
    } else {
      if (profile.homePath) env.CLAUDE_CONFIG_DIR = profile.homePath;
      args = ['--print', '--output-format', 'json', '--json-schema', schemaJson,
        '--tools', '', '--model', model, ...(effort ? ['--effort', effort] : [])];
    }
    // The last check, after every await of the preparation: the T3 folder is read again, since it may
    // have been replaced while the schema was written, then the caller's own check runs.
    const late = (signal?.aborted ? 'Automation was interrupted.' : null) ?? t3ProfileProblem(config) ?? allow?.() ?? null;
    if (late) return { ok: false, error: late, refused: true };
    const raw = await execute(profile.binaryPath, args, env, prompt, signal);
    try {
      const envelope = JSON.parse(raw);
      if (envelope?.is_error) throw new Error();
      const value = envelope?.structured_output ?? envelope?.result ?? envelope;
      const parsed = validator.safeParse(typeof value === 'string' ? JSON.parse(value) : value);
      if (parsed.success) return { ok: true, data: parsed.data };
    } catch {
      // Invalid or non-JSON results fail closed.
    }
    return { ok: false, error: 'The model returned an invalid structured response.' };
  } catch {
    if (signal?.aborted) return { ok: false, error: 'Automation was interrupted.' };
    return { ok: false, error: 'The automation provider failed or timed out.' };
  } finally {
    if (directory) await rm(directory, { recursive: true, force: true });
  }
}
