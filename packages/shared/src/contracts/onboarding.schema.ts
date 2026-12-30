import { z } from 'zod';
import {
  INSTALL_KINDS, ONBOARDING_STATUSES,
  type AlertRefusal, type AlertSettings, type MaintenanceModelConfig, type OnboardingPreferences,
  type OnboardingStateDto, type QuietHoursConfig, type TidyingFault,
} from './onboarding.js';

/*
 * The onboarding record as it crosses the API. The server validates each request with its own,
 * stricter schemas (`server/src/onboarding/types.ts`), which the compiler binds to these types.
 * This schema checks shape only and drops unknown fields, so a record that picks up a secret by
 * mistake loses it before it is sent.
 */

const maintenanceModelRecord = z.object({
  providerInstanceId: z.string(),
  model: z.string(),
  effort: z.string().nullable(),
}) satisfies z.ZodType<MaintenanceModelConfig>;

const quietHoursRecord = z.object({
  enabled: z.boolean(),
  start: z.string(),
  end: z.string(),
  timezone: z.string().nullable(),
}) satisfies z.ZodType<QuietHoursConfig>;

export const tidyingFaultSchema = z.object({
  plan: z.object({
    providerInstanceId: z.string(),
    displayName: z.string(),
    driver: z.string(),
    quota: z.object({
      headroomPct: z.number().nullable(),
      fiveHourUsedPct: z.number().nullable(),
      sevenDayUsedPct: z.number().nullable(),
      exhausted: z.boolean(),
      healthy: z.boolean(),
      source: z.enum(['t3', 'kit']).nullable(),
      note: z.string().nullable(),
      resetsAt: z.string().nullable().optional(),
      someLess: z.boolean().optional(),
      oneModel: z.boolean().optional(),
    }),
  }).nullable(),
  covered: z.boolean(),
}) satisfies z.ZodType<TidyingFault>;

export const alertSettingsSchema = z.object({
  quietHours: quietHoursRecord,
  alerts: z.object({ humanBlockingAsks: z.boolean(), urgentFailures: z.boolean() }),
}) satisfies z.ZodType<AlertSettings>;

export const alertRefusalSchema = z.object({
  service: z.string(),
  answer: z.string().nullable(),
  at: z.string(),
}) satisfies z.ZodType<AlertRefusal>;

export const onboardingPreferencesRecordSchema = z.object({
  maintenanceModel: maintenanceModelRecord.nullable(),
  declinedPlan: z.literal(true).optional(),
  maintenanceConsent: z.object({ plan: maintenanceModelRecord, profile: z.string(), sorting: z.literal(true).optional(), discovery: z.literal(true).optional(), looking: z.literal(true).optional() }).nullable(),
  quietHours: quietHoursRecord,
  alerts: z.object({
    humanBlockingAsks: z.boolean(),
    urgentFailures: z.boolean(),
    routineAgentTurnsMuted: z.boolean(),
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
