import { z } from 'zod';
import {
  INSTALL_KINDS, OAUTH_CONNECTOR_IDS, ONBOARDING_STATUSES,
  type MaintenanceModelConfig, type OnboardingPreferences, type OnboardingStateDto,
} from './onboarding.js';

/*
 * The onboarding record as it crosses the API. The server validates each request with its own,
 * stricter schemas (`server/src/onboarding/types.ts`), which the compiler binds to these types.
 * This schema checks shape only and drops unknown fields, so a record that picks up a secret by
 * mistake loses it before it is sent.
 */

const maintenanceModelRecord = z.discriminatedUnion('rulesOnly', [
  z.object({ rulesOnly: z.literal(true) }),
  z.object({
    rulesOnly: z.literal(false),
    providerInstanceId: z.string(),
    model: z.string(),
    effort: z.string().nullable(),
  }),
]) satisfies z.ZodType<MaintenanceModelConfig>;

export const onboardingPreferencesRecordSchema = z.object({
  maintenanceModel: maintenanceModelRecord.nullable(),
  quietHours: z.object({
    enabled: z.boolean(),
    start: z.string(),
    end: z.string(),
    timezone: z.string().nullable(),
  }),
  alerts: z.object({
    humanBlockingAsks: z.boolean(),
    urgentFailures: z.boolean(),
    routineAgentTurnsMuted: z.boolean(),
  }),
  workspaceOverrides: z.array(z.object({
    clusterId: z.string(),
    label: z.string().optional(),
    mergeInto: z.string().optional(),
  })),
  connectorIntents: z.object({
    reuseT3: z.array(z.string()),
    oauth: z.array(z.enum(OAUTH_CONNECTOR_IDS)),
    mcpFileImportRequested: z.boolean(),
  }),
}) satisfies z.ZodType<OnboardingPreferences>;

export const onboardingStateSchema = z.object({
  status: z.enum(ONBOARDING_STATUSES),
  installKind: z.enum(INSTALL_KINDS),
  currentStep: z.number().int().min(1),
  shouldAutoStart: z.boolean(),
  version: z.number().int().min(0),
  createdAt: z.string(),
  updatedAt: z.string(),
  completedAt: z.string().nullable(),
  preferences: onboardingPreferencesRecordSchema,
  committedPreferences: onboardingPreferencesRecordSchema.nullable(),
  mobile: z.object({
    paired: z.boolean(),
    nudgeDismissed: z.boolean(),
    showPill: z.boolean(),
  }),
  environment: z.object({
    localT3Detected: z.boolean(),
    hostLabel: z.string(),
    t3: z.enum(['ready', 'not_opened', 'not_installed']).optional(),
  }),
}) satisfies z.ZodType<OnboardingStateDto>;
