import os from 'node:os';
import { BRAND } from '@dusk/shared/brand';
import { onboardingStateSchema } from '@dusk/shared/schemas';
import type { FastifyInstance } from 'fastify';
import { getT3DbChangeSignature } from '../collectors/t3.js';
import { t3InstallState } from '../adapters/t3-install.js';
import { hasT3Marker, isExecutableFile } from '../config.js';
import type { RuntimeConfig } from '../types.js';
import { encodeQr, qrRows, qrToSvg, svgDataUri } from './qr.js';
import type { OnboardingScanner } from './scanner.js';
import { OnboardingConflictError, type OnboardingRecord, type OnboardingStore } from './store.js';
import {
  mobilePairRedeemSchema,
  onboardingCompleteSchema,
  onboardingStatePatchSchema,
  scanPreviewRequestSchema,
  type MobilePairSession,
  type OnboardingPreferences,
  type OnboardingStateDto,
} from './types.js';

export const PAIR_CODE_TTL_SECONDS = 10 * 60;

/** A choice that was saved but could not be carried out, with a message the operator can act on. */
export class OnboardingApplyError extends Error {}
const PAIR_CODES_PER_MINUTE = 6;
/**
 * Redeem attempts the whole host accepts in a minute. The short code has 32^8 values and lives ten
 * minutes, so this bounds a guesser to about a hundred tries per code.
 */
export const PAIR_REDEEMS_PER_MINUTE = 10;

export type OnboardingEnvironment = OnboardingStateDto['environment'];

export interface OnboardingRouteDeps {
  store: OnboardingStore;
  scanner: OnboardingScanner;
  config: Pick<RuntimeConfig, 'tailscaleUrl' | 't3DataDir' | 't3CliBin'>;
  /**
   * Applies committed preferences to the running inbox. A failure is reported to the client and
   * leaves the commit in place, so a retry or a restart applies it again.
   */
  onCommit?: (preferences: OnboardingPreferences) => void | Promise<void>;
  environment?: () => OnboardingEnvironment;
  installLinks?: MobilePairSession['install'];
  pairTtlSeconds?: number;
  now?: () => Date;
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

/** Store links come from the environment so a build never points at a page that does not exist. */
export function installLinksFromEnv(env: NodeJS.ProcessEnv = process.env): MobilePairSession['install'] {
  const link = (value: string | undefined) => {
    if (!value) return null;
    try {
      const url = new URL(value);
      return url.protocol === 'https:' ? url.toString() : null;
    } catch {
      return null;
    }
  };
  return {
    appStore: link(env.DUSK_MOBILE_IOS_URL),
    testFlight: link(env.DUSK_MOBILE_TESTFLIGHT_URL),
    android: link(env.DUSK_MOBILE_ANDROID_URL),
  };
}

export function buildPairPayload(host: string, token: string): string {
  return `dusk://pair?v=1&host=${encodeURIComponent(host)}&code=${encodeURIComponent(token)}`;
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
 * Onboarding API. Only `PATCH /state`, `/complete`, `/reset`, `/mobile-pair-code` and
 * `/mobile-pair-redeem` write, and only to onboarding's own tables. `/scan-preview` reads T3 and the
 * inbox and writes nothing.
 */
export function registerOnboardingRoutes(app: FastifyInstance, deps: OnboardingRouteDeps): void {
  const now = deps.now ?? (() => new Date());
  const environment =
    deps.environment ??
    (() => ({
      localT3Detected: detectLocalT3(deps.config),
      hostLabel: os.hostname().slice(0, 64) || 'This device',
      t3: t3InstallState(deps.config),
    }));
  const installLinks = deps.installLinks ?? installLinksFromEnv();
  const ttl = deps.pairTtlSeconds ?? PAIR_CODE_TTL_SECONDS;
  const pairIssuedAt: number[] = [];
  const redeemAttemptsAt: number[] = [];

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
      return { ok: true, state: dto(deps.store.patch(body)) };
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
    return { ok: true, state: dto(result.record), applied, applyError };
  });

  app.post('/api/onboarding/reset', async () => {
    return { ok: true, state: dto(deps.store.reset()) };
  });

  app.post('/api/onboarding/mobile-pair-code', async (_req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const nowMs = now().getTime();
    while (pairIssuedAt.length && nowMs - pairIssuedAt[0] > 60_000) pairIssuedAt.shift();
    if (pairIssuedAt.length >= PAIR_CODES_PER_MINUTE) {
      return reply.code(429).send({ ok: false, error: 'Too many pairing codes. Wait a minute and try again.' });
    }
    pairIssuedAt.push(nowMs);
    const issue = deps.store.issuePairCode(ttl);
    const payload = buildPairPayload(deps.config.tailscaleUrl, issue.token);
    const matrix = encodeQr(payload, { errorCorrection: 'M' });
    const session: MobilePairSession = {
      shortCode: issue.shortCode,
      expiresAt: issue.expiresAt,
      ttlSeconds: ttl,
      payload,
      qr: {
        version: matrix.version,
        size: matrix.size,
        modules: qrRows(matrix),
        svgDataUri: svgDataUri(qrToSvg(matrix)),
      },
      install: installLinks,
    };
    return { ok: true, session };
  });

  /**
   * The phone app redeems the code it scanned or the operator typed. It has no session yet, so the
   * API token gate lets this one route through: the single-use code is the credential. Every attempt
   * counts toward the limit, and the reply never says why a code failed, so a guess learns nothing.
   */
  app.post('/api/onboarding/mobile-pair-redeem', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const nowMs = now().getTime();
    while (redeemAttemptsAt.length && nowMs - redeemAttemptsAt[0] > 60_000) redeemAttemptsAt.shift();
    if (redeemAttemptsAt.length >= PAIR_REDEEMS_PER_MINUTE) {
      return reply.code(429).send({ ok: false, error: 'Too many pairing attempts. Wait a minute and try again.' });
    }
    redeemAttemptsAt.push(nowMs);
    const { code } = mobilePairRedeemSchema.parse(req.body ?? {});
    if (!deps.store.redeemPairCode(code)) {
      return reply
        .code(400)
        .send({ ok: false, error: 'This pairing code does not work any more. Show a new code and try again.' });
    }
    return { ok: true, paired: true };
  });
}
