import { BRAND } from '@dusk/shared/brand';
import { onboardingStateSchema } from '@dusk/shared/schemas';
import type { FastifyInstance } from 'fastify';
import { getT3DbChangeSignature } from '../collectors/t3.js';
import { t3InstallState } from '../adapters/t3-install.js';
import { hasT3Marker, isExecutableFile } from '../config.js';
import { computerName } from '../this-computer.js';
import type { RuntimeConfig } from '../types.js';
import type { OnboardingScanner } from './scanner.js';
import { OnboardingConflictError, type OnboardingRecord, type OnboardingStore } from './store.js';
import {
  onboardingCompleteSchema,
  onboardingStatePatchSchema,
  scanPreviewRequestSchema,
  type OnboardingPreferences,
  type OnboardingStateDto,
} from './types.js';

/** A choice that was saved but could not be carried out, with a message the operator can act on. */
export class OnboardingApplyError extends Error {}

export type OnboardingEnvironment = OnboardingStateDto['environment'];

export interface OnboardingRouteDeps {
  store: OnboardingStore;
  scanner: OnboardingScanner;
  config: Pick<RuntimeConfig, 't3DataDir' | 't3CliBin'>;
  /**
   * Applies committed preferences to the running inbox. A failure is reported to the client and
   * leaves the commit in place, so a retry or a restart applies it again.
   */
  onCommit?: (preferences: OnboardingPreferences) => void | Promise<void>;
  /** Called after every save, those while setup still runs too, for what starts as soon as a choice is made. */
  onSaved?: () => void;
  environment?: () => OnboardingEnvironment;
}

/** The record as the browser sees it. The shared schema drops anything the contract does not list. */
export function toStateDto(record: OnboardingRecord, environment: OnboardingEnvironment): OnboardingStateDto {
  const finished = record.status === 'completed' || record.status === 'skipped';
  const shouldAutoStart = record.autoStart && !finished;
  return onboardingStateSchema.parse({
    status: record.status,
    installKind: record.installKind,
    currentStep: record.currentStep,
    shouldAutoStart,
    version: record.version,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    completedAt: record.completedAt,
    preferences: record.preferences,
    committedPreferences: record.committedPreferences,
    mobile: {
      paired: record.mobilePaired,
      nudgeDismissed: record.mobileNudgeDismissed,
      showPill: !record.mobilePaired && !record.mobileNudgeDismissed && !shouldAutoStart,
    },
    environment,
  });
}

/**
 * Whether T3 looks installed here: its data folder holds a file T3 writes at runtime, or the
 * resolved `t3` command is an executable file. Both paths come from the config, which already
 * looked in `T3_DATA_DIR`, `T3CODE_HOME`, the usual folders and `PATH`; nothing else is searched.
 */
export function detectLocalT3(config: Pick<RuntimeConfig, 't3DataDir' | 't3CliBin'>): boolean {
  if (config.t3DataDir && hasT3Marker(config.t3DataDir)) return true;
  try {
    if (getT3DbChangeSignature(config as RuntimeConfig) !== null) return true;
  } catch {
    // unreadable data dir
  }
  return Boolean(config.t3CliBin) && isExecutableFile(config.t3CliBin);
}

/**
 * What an earlier build's page sends, without the choices that are gone since: the tools to connect
 * and the workspaces. So a tab that was open during an update still saves its other choices.
 */
function withoutRetired(body: unknown): unknown {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return body ?? {};
  const { connectorIntents: _tools, workspaceOverrides: _workspaces, ...rest } = body as Record<string, unknown>;
  return rest;
}

/**
 * Onboarding API. Only `PATCH /state`, `/complete` and `/reset` write, and only to onboarding's own
 * tables. `/scan-preview` reads T3 and the inbox and writes nothing.
 */
export function registerOnboardingRoutes(app: FastifyInstance, deps: OnboardingRouteDeps): void {
  const environment =
    deps.environment ??
    (() => ({
      localT3Detected: detectLocalT3(deps.config),
      hostLabel: computerName() || 'This device',
      t3: t3InstallState(deps.config),
    }));

  // An earlier build's page takes no answer without a list of workspaces, here and in the scan below.
  // It would then keep an old version, and every later save and the finish would be refused.
  const dto = (record: OnboardingRecord) => {
    const state = toStateDto(record, environment());
    return { ...state, preferences: { ...state.preferences, workspaceOverrides: [] } };
  };

  app.get('/api/onboarding/state', async (_req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    return { ok: true, state: dto(deps.store.read()) };
  });

  app.patch('/api/onboarding/state', async (req, reply) => {
    const body = onboardingStatePatchSchema.parse(withoutRetired(req.body));
    try {
      const record = deps.store.patch(body);
      deps.onSaved?.();
      return { ok: true, state: dto(record) };
    } catch (err) {
      if (err instanceof OnboardingConflictError) {
        return reply.code(409).send({ ok: false, error: err.message, state: dto(err.current) });
      }
      throw err;
    }
  });

  app.post('/api/onboarding/scan-preview', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const preview = await deps.scanner.preview(scanPreviewRequestSchema.parse(withoutRetired(req.body)));
    return { ok: true, preview: { ...preview, clusters: [] } };
  });

  app.post('/api/onboarding/complete', async (req, reply) => {
    const raw = (req.body ?? {}) as { preferences?: unknown };
    const body = onboardingCompleteSchema.parse(raw.preferences ? { ...raw, preferences: withoutRetired(raw.preferences) } : raw);
    let result: ReturnType<OnboardingStore['complete']>;
    try {
      result = deps.store.complete(body);
    } catch (err) {
      if (err instanceof OnboardingConflictError) {
        return reply.code(409).send({ ok: false, error: err.message, state: dto(err.current) });
      }
      throw err;
    }
    let applied = true;
    let applyError: string | null = null;
    if (result.committedChanged && result.committed && deps.onCommit) {
      try {
        await deps.onCommit(result.committed);
      } catch (err) {
        applied = false;
        applyError = err instanceof OnboardingApplyError
          ? err.message
          : `Your choices are saved, but not all in use yet. After a restart ${BRAND.name} uses them, or asks again in Needs You.`;
        app.log.warn('Onboarding preferences were saved but not fully applied');
      }
    }
    deps.onSaved?.();
    return { ok: true, state: dto(result.record), applied, applyError };
  });

  app.post('/api/onboarding/reset', async () => {
    const record = deps.store.reset();
    deps.onSaved?.();
    return { ok: true, state: dto(record) };
  });
}
