import { z } from 'zod';
import {
  INSTALL_KINDS, ONBOARDING_STATUSES, ONBOARDING_STEP_COUNT, findMergeCycle,
  normalizeClusterLabel,
  type AlertPreferences, type AlertSettingsPatch, type MaintenanceConsent, type MaintenanceModelConfig, type OnboardingCompleteInput,
  type OnboardingPreferences, type OnboardingPreferencesPatch, type OnboardingStatePatch, type QuietHoursConfig,
  type MobilePairRedeemRequest, type ScanPreviewRequest, type WorkspaceClusterOverride,
} from '@dusk/shared/types';
import { isValidProviderOrModel } from '../actions/t3-dispatch.js';
import { EFFORT_PATTERN } from '../services/automation-llm.js';

/*
 * The records and the rules both sides apply live in `@dusk/shared` (contracts/onboarding.ts). This
 * file holds the server's request validation, and `satisfies` keeps each schema equal to its type.
 */
export {
  ONBOARDING_STEP_COUNT, ONBOARDING_STEP_IDS, defaultOnboardingPreferences, findMergeCycle,
} from '@dusk/shared/types';
export type {
  AlertPreferences, AlertSettings, AlertSettingsPatch, InstallKind, MaintenanceModelCandidate, MaintenanceModelConfig,
  MobilePairRedeemRequest, MobilePairSession, OnboardingCompleteInput, OnboardingPreferences, OnboardingPreferencesPatch,
  OnboardingStateDto, OnboardingStatePatch, OnboardingStatus, OnboardingStepId, QuietHoursConfig,
  ScanPreviewRequest, ScanPreviewResult, TidyingPlans, WorkspaceCluster, WorkspaceClusterOverride,
} from '@dusk/shared/types';

export const onboardingStatusSchema = z.enum(ONBOARDING_STATUSES);
export const installKindSchema = z.enum(INSTALL_KINDS);

const identifier = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .refine(isValidProviderOrModel, 'Use letters, numbers, dots, colons, slashes, underscores or hyphens.');

const effort = z
  .string()
  .trim()
  .regex(EFFORT_PATTERN, 'Use up to 32 letters, numbers, underscores or hyphens.');

/**
 * The subscription that runs background tidying (card reconciliation, comms triage, health triage).
 * There is no rules-only choice: the fixed rules always run first, and the subscription takes the
 * unclear cases.
 */
export const maintenanceModelConfigSchema = z
  .object({
    providerInstanceId: identifier,
    model: identifier,
    effort: effort.nullable(),
  })
  .strict() satisfies z.ZodType<MaintenanceModelConfig>;

/**
 * A maintenance choice as an earlier build stored it. `{rulesOnly: true}` reads as no choice, so the
 * planner picks a subscription; `rulesOnly: false` is dropped and the choice kept.
 */
export function upgradeStoredMaintenance(value: unknown): unknown {
  if (!value || typeof value !== 'object' || !('rulesOnly' in value)) return value;
  const { rulesOnly, ...rest } = value as Record<string, unknown>;
  return rulesOnly === false ? rest : null;
}

export function isValidTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

const clockTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a 24-hour time such as 22:00.');
const timeZone = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z][A-Za-z0-9_+/-]*$/, 'Unknown time zone')
  .refine(isValidTimeZone, 'Unknown time zone');

/** Quiet hours in the operator's own time zone. `timezone: null` reads the times in the server's own zone. */
export const quietHoursConfigSchema = z
  .object({
    enabled: z.boolean(),
    start: clockTime,
    end: clockTime,
    timezone: timeZone.nullable(),
  })
  .strict() satisfies z.ZodType<QuietHoursConfig>;

/** Tier-1 push alerts. Routine agent turns stay muted unless the operator opts in. */
export const alertPreferencesSchema = z
  .object({
    humanBlockingAsks: z.boolean(),
    urgentFailures: z.boolean(),
    routineAgentTurnsMuted: z.boolean(),
  })
  .strict() satisfies z.ZodType<AlertPreferences>;

/** What Settings changes about alerts after setup. */
export const alertSettingsPatchSchema = z
  .object({
    quietHours: quietHoursConfigSchema.partial().strict().optional(),
    alerts: alertPreferencesSchema.pick({ humanBlockingAsks: true, urgentFailures: true }).partial().strict().optional(),
  })
  .strict() satisfies z.ZodType<AlertSettingsPatch>;

const CLUSTER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,95}$/;
const clusterId = z.string().regex(CLUSTER_ID_RE, 'Invalid workspace id');

// The label shows in the sidebar. Collapse whitespace and refuse control characters.
const clusterLabel = z
  .string()
  .transform(normalizeClusterLabel)
  .pipe(
    z
      .string()
      .min(1, 'A workspace name cannot be empty.')
      .max(40, 'Keep workspace names to 40 characters.')
      .refine((value) => !/[\p{Cc}\p{Cf}]/u.test(value), 'Workspace names cannot hold control characters.')
  );

/** Rename a detected workspace cluster, merge it into another cluster, or both. */
export const workspaceClusterOverrideSchema = z
  .object({
    clusterId,
    label: clusterLabel.optional(),
    mergeInto: clusterId.optional(),
  })
  .strict()
  .refine((o) => o.label !== undefined || o.mergeInto !== undefined, 'Give a new name or a workspace to merge into.')
  .refine((o) => o.mergeInto !== o.clusterId, 'A workspace cannot merge into itself.') satisfies z.ZodType<WorkspaceClusterOverride>;

export const workspaceOverridesSchema = z
  .array(workspaceClusterOverrideSchema)
  .max(100, 'Too many workspace changes.')
  .superRefine((list, ctx) => {
    const ids = new Set<string>();
    for (const o of list) {
      if (ids.has(o.clusterId)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Workspace ${o.clusterId} appears twice.` });
        return;
      }
      ids.add(o.clusterId);
    }
    if (findMergeCycle(list)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'These merges loop back on themselves.' });
    }
  });

/** What the person agreed to on the tidying step: the plan on its button and the T3 profile it was read under. */
export const maintenanceConsentSchema = z
  .object({ plan: maintenanceModelConfigSchema, profile: z.string().trim().min(1).max(200) })
  .strict() satisfies z.ZodType<MaintenanceConsent>;

/**
 * Consent as a request sends it. A bare true or false, from a page an earlier build left open, names
 * no plan and no profile, so it reads as no consent rather than an error.
 */
const consentPatchSchema = (z.preprocess(
  (value) => (typeof value === 'boolean' ? null : value),
  maintenanceConsentSchema.nullable()
) as unknown as z.ZodType<MaintenanceConsent | null>);

export const onboardingPreferencesSchema = z
  .object({
    maintenanceModel: maintenanceModelConfigSchema.nullable(),
    maintenanceConsent: maintenanceConsentSchema.nullable(),
    quietHours: quietHoursConfigSchema,
    alerts: alertPreferencesSchema,
    workspaceOverrides: workspaceOverridesSchema,
  })
  .strict() satisfies z.ZodType<OnboardingPreferences>;

export const onboardingPreferencesPatchSchema = z
  .object({
    // A page an earlier build left open or cached still sends `rulesOnly`: read it as a stored record is.
    // The cast keeps the declared input type; the preprocess only reshapes that older form.
    maintenanceModel: (z.preprocess(upgradeStoredMaintenance, maintenanceModelConfigSchema.nullable()) as unknown as z.ZodType<
      MaintenanceModelConfig | null
    >).optional(),
    maintenanceConsent: consentPatchSchema.optional(),
    quietHours: quietHoursConfigSchema.partial().strict().optional(),
    alerts: alertPreferencesSchema.partial().strict().optional(),
    workspaceOverrides: workspaceOverridesSchema.optional(),
  })
  .strict() satisfies z.ZodType<OnboardingPreferencesPatch>;

export const onboardingStatePatchSchema = onboardingPreferencesPatchSchema
  .extend({
    currentStep: z.number().int().min(1).max(ONBOARDING_STEP_COUNT).optional(),
    mobileNudgeDismissed: z.boolean().optional(),
    /** Optimistic concurrency: reject the write when another tab saved first. */
    expectedVersion: z.number().int().min(0).optional(),
  })
  .strict() satisfies z.ZodType<OnboardingStatePatch>;

export const onboardingCompleteSchema = z
  .object({
    /** Leave onboarding without committing the draft preferences. */
    skipped: z.boolean().optional(),
    /** Final edits, applied to the draft before it is committed. */
    preferences: onboardingPreferencesPatchSchema.optional(),
    /** The operator closed the mobile nudge with "later" rather than pairing. */
    mobileNudgeDismissed: z.boolean().optional(),
    expectedVersion: z.number().int().min(0).optional(),
  })
  .strict() satisfies z.ZodType<OnboardingCompleteInput>;

export const scanPreviewRequestSchema = z
  .object({
    /** Overrides to preview without saving them (preview mode never writes). */
    workspaceOverrides: workspaceOverridesSchema.optional(),
    /** Skip the short-lived scan cache. */
    refresh: z.boolean().optional(),
    /** Ask T3 for the plans again too, as when the person presses "Check again". */
    freshPlans: z.boolean().optional(),
  })
  .strict() satisfies z.ZodType<ScanPreviewRequest>;

export const mobilePairRedeemSchema = z
  .object({
    /** The QR secret or the typed short code. The store hashes it and never keeps it. */
    code: z.string().trim().min(1).max(128),
  })
  .strict() satisfies z.ZodType<MobilePairRedeemRequest>;
