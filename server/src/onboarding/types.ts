import { z } from 'zod';
import {
  INSTALL_KINDS, OAUTH_CONNECTOR_IDS, ONBOARDING_STATUSES, ONBOARDING_STEP_COUNT, findMergeCycle,
  normalizeClusterLabel, T3_MCP_SERVER_NAME_PATTERN,
  type AlertPreferences, type ConnectorIntents, type MaintenanceModelConfig, type OnboardingCompleteInput,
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
  ONBOARDING_STEP_COUNT, ONBOARDING_STEP_IDS, OAUTH_CONNECTOR_IDS, defaultOnboardingPreferences, findMergeCycle,
} from '@dusk/shared/types';
export type {
  AlertPreferences, ConnectorIntents, InstallKind, MaintenanceModelCandidate, MaintenanceModelConfig,
  MobilePairRedeemRequest, MobilePairSession, OAuthConnectorId, OnboardingCompleteInput, OnboardingPreferences, OnboardingPreferencesPatch,
  OnboardingStateDto, OnboardingStatePatch, OnboardingStatus, OnboardingStepId, QuietHoursConfig,
  ScanPreviewRequest, ScanPreviewResult, WorkspaceCluster, WorkspaceClusterOverride,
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
 * The model that runs background cleanup (card reconciliation, comms triage, health triage).
 * `rulesOnly` keeps maintenance deterministic and spends no tokens.
 */
export const maintenanceModelConfigSchema = z.discriminatedUnion('rulesOnly', [
  z.object({ rulesOnly: z.literal(true) }).strict(),
  z
    .object({
      rulesOnly: z.literal(false),
      providerInstanceId: identifier,
      model: identifier,
      effort: effort.nullable(),
    })
    .strict(),
]) satisfies z.ZodType<MaintenanceModelConfig>;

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

const uniqueStrings = <T extends string>(values: T[]) => Array.from(new Set(values));

/**
 * What the operator asked for on the connectors screen. Recording intent only: the connectors
 * platform performs any OAuth or MCP import, each behind its own consent step.
 */
export const connectorIntentsSchema = z
  .object({
    reuseT3: z
      .array(z.string().regex(T3_MCP_SERVER_NAME_PATTERN, 'Invalid MCP id'))
      .max(50)
      .transform(uniqueStrings),
    oauth: z.array(z.enum(OAUTH_CONNECTOR_IDS)).max(OAUTH_CONNECTOR_IDS.length).transform(uniqueStrings),
    mcpFileImportRequested: z.boolean(),
  })
  .strict() satisfies z.ZodType<ConnectorIntents>;

export const onboardingPreferencesSchema = z
  .object({
    maintenanceModel: maintenanceModelConfigSchema.nullable(),
    quietHours: quietHoursConfigSchema,
    alerts: alertPreferencesSchema,
    workspaceOverrides: workspaceOverridesSchema,
    connectorIntents: connectorIntentsSchema,
  })
  .strict() satisfies z.ZodType<OnboardingPreferences>;

export const onboardingPreferencesPatchSchema = z
  .object({
    maintenanceModel: maintenanceModelConfigSchema.nullable().optional(),
    quietHours: quietHoursConfigSchema.partial().strict().optional(),
    alerts: alertPreferencesSchema.partial().strict().optional(),
    workspaceOverrides: workspaceOverridesSchema.optional(),
    connectorIntents: z
      .object({
        reuseT3: connectorIntentsSchema.shape.reuseT3.optional(),
        oauth: connectorIntentsSchema.shape.oauth.optional(),
        mcpFileImportRequested: z.boolean().optional(),
      })
      .strict()
      .optional(),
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
  })
  .strict() satisfies z.ZodType<ScanPreviewRequest>;

export const mobilePairRedeemSchema = z
  .object({
    /** The QR secret or the typed short code. The store hashes it and never keeps it. */
    code: z.string().trim().min(1).max(128),
  })
  .strict() satisfies z.ZodType<MobilePairRedeemRequest>;
